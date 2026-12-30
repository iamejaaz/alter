use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{
    mpsc::{channel, sync_channel, Receiver, Sender, TryRecvError},
    Mutex,
};

struct Terminal {
    output: Receiver<Vec<u8>>,
    input: Sender<String>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    cwd: String,
    previews: Option<crate::previews::Root>,
}

static ACTIVE: Mutex<BTreeMap<String, Terminal>> = Mutex::new(BTreeMap::new());

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 500),
        rows: rows.clamp(1, 250),
        ..Default::default()
    }
}

impl Terminal {
    fn open(cwd: &Path, cols: u16, rows: u16) -> Result<Self, String> {
        if !cwd.is_absolute() || !cwd.is_dir() {
            return Err("Choose an existing project folder.".into());
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|e| e.to_string())?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let mut command = {
            let root =
                std::env::var_os("SystemRoot").ok_or("Windows system directory unavailable.")?;
            CommandBuilder::new(
                Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
            )
        };
        #[cfg(all(unix, not(test)))]
        let mut command = CommandBuilder::new_default_prog();
        #[cfg(all(unix, test))]
        let mut command = CommandBuilder::new("/bin/sh");
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        let unset = |name| std::env::var_os(name).is_none_or(|value| value.is_empty());
        if cfg!(target_os = "macos") && ["LC_ALL", "LC_CTYPE", "LANG"].into_iter().all(unset) {
            command.env("LANG", "en_US.UTF-8");
        }
        if let Some(source) = crate::worktree::source_folder(cwd) {
            command.env("ALTER_SOURCE", source);
        }
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| e.to_string())?;
        drop(pair.slave);
        #[cfg(not(test))]
        if let Some(pid) = child.process_id() {
            crate::children::track(pid);
        }
        let (send, output) = sync_channel(32);
        let (input, recv) = channel::<String>();
        std::thread::spawn(move || {
            let mut buf = [0; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || send.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        std::thread::spawn(move || {
            for text in recv {
                if writer
                    .write_all(text.as_bytes())
                    .and_then(|_| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });
        Ok(Self {
            master: pair.master,
            child,
            output,
            input,
            cwd: cwd.to_string_lossy().into_owned(),
            previews: None,
        })
    }

    fn read(&mut self) -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        while bytes.len() < 32 * 1024 {
            match self.output.try_recv() {
                Ok(chunk) => bytes.extend(chunk),
                Err(TryRecvError::Disconnected) if bytes.is_empty() => return None,
                Err(_) => break,
            }
        }
        if bytes.is_empty() && self.child.try_wait().ok().flatten().is_some() {
            return None;
        }
        Some(bytes)
    }

    #[cfg(unix)]
    fn busy(&mut self) -> bool {
        let shell = self.child.process_id().map(|pid| pid as libc::pid_t);
        matches!(self.child.try_wait(), Ok(None)) && self.master.process_group_leader() != shell
    }

    #[cfg(windows)]
    fn busy(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None)) && self.child.process_id().is_some_and(crate::children::has_child)
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            #[cfg(unix)]
            if let Some(group) = self.master.process_group_leader().filter(|p| *p > 1) {
                unsafe {
                    libc::kill(-group, libc::SIGHUP);
                }
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[tauri::command]
pub async fn terminal_start(cwd: String, cols: u16, rows: u16) -> Result<String, String> {
    crate::plugin_page::ready().await;
    tauri::async_runtime::spawn_blocking(move || {
        let shell = Terminal::open(Path::new(&cwd), cols, rows)?;
        let id = uuid::Uuid::new_v4().to_string();
        ACTIVE.lock().map_err(|e| e.to_string())?.insert(id.clone(), shell);
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminal_io(
    id: String,
    input: Option<String>,
    resize: Option<(u16, u16)>,
) -> Result<Option<Vec<u8>>, String> {
    let mut guard = ACTIVE.lock().map_err(|e| e.to_string())?;
    let shell = guard.get_mut(&id).ok_or("Terminal closed.")?;
    if let Some(text) = input {
        if text.len() > 65536 {
            return Err("Paste up to 64 KB at a time.".into());
        }
        shell
            .input
            .send(text)
            .map_err(|_| "Terminal closed.")?;
    }
    if let Some((cols, rows)) = resize {
        shell
            .master
            .resize(size(cols, rows))
            .map_err(|e| e.to_string())?;
    }
    Ok(shell.read())
}

#[tauri::command]
pub async fn terminal_busy(id: String) -> bool {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id).is_some_and(Terminal::busy)
}

pub fn any_busy() -> bool {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).values_mut().any(Terminal::busy)
}

#[tauri::command]
pub async fn terminal_chat(id: String, chat: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let known = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).get(&id).map(|t| (t.child.process_id(), t.cwd.clone()));
        let Some((pid, cwd)) = known else { return };
        let root = crate::previews::Root::terminal(&chat, pid, &cwd);
        if let Some(shell) = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
            shell.previews = Some(root);
        }
    })
    .await;
}

#[tauri::command]
pub async fn terminal_close(id: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let shell = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        drop(shell);
    })
    .await;
}

pub fn stop() {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_requires_an_existing_absolute_folder() {
        assert!(Terminal::open(Path::new("."), 80, 24).is_err());
        assert_eq!(size(0, 0).rows, 1);
    }

    #[test]
    #[cfg(unix)]
    fn shell_starts_in_project_and_accepts_input() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("test-data"), "terminal-ok\n").unwrap();
        let mut shell = Terminal::open(dir.path(), 80, 24).unwrap();
        shell.input.send("cat test-data\r".into()).unwrap();
        let mut output = Vec::new();
        for _ in 0..250 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            output.extend(shell.read().unwrap_or_default());
            if String::from_utf8_lossy(&output).contains("terminal-ok") {
                return;
            }
        }
        panic!("Terminal did not show the project file.");
    }

    #[test]
    #[cfg(unix)]
    fn keys_that_no_program_reads_keep_the_terminal_open() {
        let dir = tempfile::tempdir().unwrap();
        let mut shell = Terminal::open(dir.path(), 80, 24).unwrap();
        shell.input.send("sleep 60\r".into()).unwrap();
        for _ in 0..5000 {
            shell.input.send("\r".into()).unwrap();
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(shell.read().is_some());
        shell.input.send("\r".into()).unwrap();
    }

    #[tokio::test]
    #[cfg(unix)]
    #[ignore = "requires python3 and lsof"]
    async fn a_server_typed_in_the_terminal_is_listed() {
        let dir = tempfile::tempdir().unwrap();
        let shell = Terminal::open(dir.path(), 80, 24).unwrap();
        shell.input.send("python3 -m http.server 0 --bind 127.0.0.1\r".into()).unwrap();
        ACTIVE.lock().unwrap().insert("listed".into(), shell);
        terminal_chat("listed".into(), "test-draft".into()).await;
        terminal_chat("listed".into(), "test-typed".into()).await;
        let mut found = 0;
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            found = crate::previews::chat_previews("test-typed".into()).await.len();
            if found > 0 { break; }
        }
        assert_eq!(found, 1);
        assert!(crate::previews::chat_previews("test-draft".into()).await.is_empty());
        terminal_close("listed".into()).await;
        assert!(crate::previews::chat_previews("test-typed".into()).await.is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn shell_knows_when_a_program_runs() {
        let dir = tempfile::tempdir().unwrap();
        let mut shell = Terminal::open(dir.path(), 80, 24).unwrap();
        for (input, expected) in [("", false), ("sleep 60\r", true), ("\u{3}", false)] {
            shell.input.send(input.into()).unwrap();
            assert!((0..250).any(|step| {
                if input == "\u{3}" && step % 50 == 49 { shell.input.send(input.into()).unwrap(); }
                std::thread::sleep(std::time::Duration::from_millis(20));
                shell.busy() == expected
            }), "{input:?}");
        }
    }
}
