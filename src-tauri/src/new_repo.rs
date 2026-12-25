use crate::worktree::{blocking, command, git, NO_HOOKS};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static RUNNING: Mutex<Option<HashMap<String, Option<u32>>>> = Mutex::new(None);

fn running<T>(change: impl FnOnce(&mut HashMap<String, Option<u32>>) -> T) -> T {
    change(RUNNING.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

struct Running<'a>(&'a str);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        running(|all| all.remove(self.0));
    }
}

struct Unfinished(PathBuf);

impl Drop for Unfinished {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn target(parent: &str, name: &str) -> Result<PathBuf, String> {
    let parent = Path::new(parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("Choose the folder to put it in.".into());
    }
    let bad = |c: char| c.is_control() || r#"/\<>:"|?*"#.contains(c);
    if name.is_empty() || name.trim() != name || name.starts_with('-') || name.ends_with('.') || name.contains(bad) || name.eq_ignore_ascii_case(".git") {
        return Err("Choose another folder name.".into());
    }
    let dir = parent.join(name);
    if dir.symlink_metadata().is_ok() {
        return Err(format!("{} already exists. Choose another folder name.", dir.display()));
    }
    Ok(dir)
}

fn address(url: &str) -> Result<(), String> {
    let web = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")).or_else(|| url.strip_prefix("ssh://"));
    let scp = !url.contains("://") && url.split_once(':').is_some_and(|(host, path)| host.contains('@') && !host.contains('/') && !path.is_empty() && !path.starts_with(':'));
    if url.contains(|c: char| c.is_control()) || url.starts_with('-') || !(web.is_some_and(|rest| !rest.is_empty()) || scp || Path::new(url).is_absolute()) {
        return Err("Enter a repository link, or owner/name for GitHub.".into());
    }
    let login = web.and_then(|rest| rest.split('/').next()).and_then(|host| host.rsplit_once('@')).map(|(login, _)| login);
    if login.is_some_and(|login| login.contains(':')) {
        return Err("Leave the password out of the link. Alter uses your own Git sign-in.".into());
    }
    Ok(())
}

fn reason(text: &str) -> String {
    let lines: Vec<&str> = text.split(['\r', '\n']).map(str::trim).filter(|line| !line.is_empty() && !line.contains('%')).collect();
    let told = lines.iter().rev().find(|line| line.starts_with("fatal:") || line.starts_with("ERROR:")).or(lines.last()).copied().unwrap_or("Git stopped.");
    let sign_in = ["could not read Username", "Authentication failed", "Permission denied (publickey", "Repository not found", "Host key verification failed"].iter().any(|part| text.contains(part));
    format!("{}{}", told.trim_start_matches("fatal:").trim(), if sign_in { "\nCheck the link, and that Git on this computer can sign in to it." } else { "" })
}

fn clone(id: &str, url: &str, parent: &str, name: &str, mut progress: impl FnMut(String)) -> Result<PathBuf, String> {
    address(url)?;
    let dir = target(parent, name)?;
    if running(|all| all.insert(id.to_string(), None)).is_some() {
        return Err("This repository is being cloned already.".into());
    }
    let _running = Running(id);
    let part = Unfinished(dir.with_file_name(format!(".{name}.cloning-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])));
    let mut cmd = command(Path::new(parent));
    cmd.env("SSH_ASKPASS_REQUIRE", "never")
        .args(NO_HOOKS)
        .args(["-c", "protocol.ext.allow=never", "clone", "--progress", "--no-recurse-submodules", "--"])
        .arg(url)
        .arg(&part.0);
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not run Git: {e}"))?;
    let pid = child.id();
    #[cfg(not(test))]
    crate::children::track(pid);
    let stopped = running(|all| all.get_mut(id).map(|entry| *entry = Some(pid)).is_none());
    if stopped {
        crate::kill_tree(pid);
    }
    let mut text = Vec::new();
    let mut said = Instant::now() - Duration::from_secs(1);
    if let Some(mut pipe) = child.stderr.take() {
        let mut chunk = [0; 4096];
        while let Ok(n @ 1..) = pipe.read(&mut chunk) {
            text.extend_from_slice(&chunk[..n]);
            if text.len() > 32_000 {
                text.drain(..text.len() - 16_000);
            }
            if said.elapsed() < Duration::from_millis(200) {
                continue;
            }
            let last = String::from_utf8_lossy(&text).split(['\r', '\n']).rfind(|line| line.contains('%')).map(|line| line.trim_start_matches("remote:").trim().to_string());
            if let Some(line) = last {
                said = Instant::now();
                progress(line);
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if running(|all| !all.contains_key(id)) {
        return Err("Stopped.".into());
    }
    if !status.success() {
        return Err(reason(&String::from_utf8_lossy(&text)));
    }
    target(parent, name)?;
    std::fs::rename(&part.0, &dir).map_err(|e| format!("Could not put the repository in {}: {e}", dir.display()))?;
    Ok(dir)
}

fn create(parent: &str, name: &str) -> Result<PathBuf, String> {
    let dir = target(parent, name)?;
    std::fs::create_dir(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    if let Err(e) = git(&dir, &["init", "--quiet"]) {
        let _ = std::fs::remove_dir_all(dir.join(".git"));
        let _ = std::fs::remove_dir(&dir);
        return Err(e);
    }
    Ok(dir)
}

#[tauri::command]
pub async fn clone_repo(id: String, url: String, parent: String, name: String, on_progress: tauri::ipc::Channel<String>) -> Result<PathBuf, String> {
    blocking(move || clone(&id, &url, &parent, &name, |line| { let _ = on_progress.send(line); })).await
}

#[tauri::command]
pub async fn stop_clone(id: String) {
    if let Some(Some(pid)) = running(|all| all.remove(&id)) {
        let _ = tauri::async_runtime::spawn_blocking(move || crate::kill_tree(pid)).await;
    }
}

#[tauri::command]
pub async fn create_repo(parent: String, name: String) -> Result<PathBuf, String> {
    blocking(move || create(&parent, &name)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn left(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_clone_lands_complete_or_not_at_all() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap();
        let (from, to) = (root.join("from"), root.join("to"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        git(&from, &["init", "-q"]).unwrap();
        std::fs::write(from.join("a.txt"), "hello").unwrap();
        git(&from, &["add", "."]).unwrap();
        git(&from, &["-c", "user.name=Example", "-c", "user.email=a@example.com", "commit", "-qm", "First"]).unwrap();
        let (url, parent) = (from.to_str().unwrap(), to.to_str().unwrap());

        let dir = clone("one", url, parent, "copy", |_| {}).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "hello");
        assert_eq!(git(&dir, &["remote", "get-url", "origin"]).unwrap(), url);
        assert_eq!(git(&dir, &["status", "--porcelain"]).unwrap(), "");
        assert_eq!(left(&to), ["copy"]);

        std::fs::write(dir.join("mine.txt"), "keep").unwrap();
        assert!(clone("two", url, parent, "copy", |_| {}).unwrap_err().contains("already exists"));
        assert_eq!(std::fs::read_to_string(dir.join("mine.txt")).unwrap(), "keep");
        assert!(clone("three", root.join("missing").to_str().unwrap(), parent, "other", |_| {}).is_err());
        assert_eq!(left(&to), ["copy"]);
        assert!(running(|all| all.is_empty()));
    }

    #[cfg(unix)]
    #[test]
    fn stopping_a_clone_ends_git_and_removes_the_part() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().canonicalize().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/repo.git", listener.local_addr().unwrap().port());
        let parent = root.to_str().unwrap().to_string();
        let work = std::thread::spawn(move || clone("stop-me", &url, &parent, "slow", |_| {}));
        let _open = listener.accept().unwrap();
        let pid = running(|all| all.get("stop-me").copied().flatten()).unwrap();
        tauri::async_runtime::block_on(stop_clone("stop-me".into()));
        assert_eq!(work.join().unwrap().unwrap_err(), "Stopped.");
        assert!(!crate::children::group_left(pid));
        assert!(left(&root).is_empty());
    }

    #[test]
    fn unsafe_names_and_links_are_refused() {
        let base = tempfile::tempdir().unwrap();
        let parent = base.path().to_str().unwrap();
        for name in ["", ".", "..", "../up", "a/b", "a\\b", "-x", ".git", " a", "a\n"] {
            assert!(target(parent, name).is_err(), "{name:?}");
        }
        assert!(target("relative", "ok").is_err());
        assert!(target(parent, "ok").is_ok());
        for url in ["", "ext::sh -c id", "--upload-pack=x", "file:///etc", "git@host", "host:path", "https://", "https://me:secret@example.com/a.git", "me@host:a\nb"] {
            assert!(address(url).is_err(), "{url:?}");
        }
        for url in ["https://example.com/a/b.git", "https://me@example.com/a/b", "git@example.com:a/b.git", "ssh://git@example.com:22/a/b"] {
            assert!(address(url).is_ok(), "{url:?}");
        }
    }

    #[test]
    fn a_new_repository_never_takes_an_existing_folder() {
        let base = tempfile::tempdir().unwrap();
        let parent = base.path().to_str().unwrap();
        let dir = create(parent, "fresh").unwrap();
        assert!(dir.join(".git").is_dir());
        std::fs::create_dir(base.path().join("full")).unwrap();
        std::fs::write(base.path().join("full/a"), "x").unwrap();
        assert!(create(parent, "full").is_err());
        assert_eq!(left(&base.path().join("full")), ["a"]);
    }

    #[test]
    fn a_failure_says_what_to_check() {
        assert_eq!(reason("Cloning into 'x'...\nfatal: unable to access 'https://x/': Could not resolve host: x\n"), "unable to access 'https://x/': Could not resolve host: x");
        assert!(reason("fatal: could not read Username for 'https://github.com': terminal prompts disabled").ends_with("can sign in to it."));
        assert!(reason("ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.").contains("Check the link"));
    }
}
