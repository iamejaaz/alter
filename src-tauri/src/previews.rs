#[cfg(unix)]
use crate::children::{group_left, start_times};
#[cfg(not(unix))]
fn start_times(_: &[u32]) -> Vec<(u32, String)> { Vec::new() }
#[cfg(not(unix))]
fn group_left(_: u32) -> bool { false }

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

static ROOTS: Mutex<Vec<Arc<Owner>>> = Mutex::new(Vec::new());

struct Owner {
    chat: String,
    pid: u32,
    started: String,
    cwd: String,
    terminal: bool,
}

pub struct Root(Option<Arc<Owner>>);

impl Root {
    pub fn new(chat: &str, pid: Option<u32>, cwd: &str) -> Self {
        Self::open(chat, pid, cwd, false)
    }

    pub fn terminal(chat: &str, pid: Option<u32>, cwd: &str) -> Self {
        Self::open(chat, pid, cwd, true)
    }

    fn open(chat: &str, pid: Option<u32>, cwd: &str, terminal: bool) -> Self {
        let Some(pid) = pid.filter(|p| *p > 1 && !chat.is_empty() && cfg!(unix)) else { return Self(None) };
        let Some((_, started)) = start_times(&[pid]).pop() else { return Self(None) };
        let owner = Arc::new(Owner { chat: chat.into(), pid, started, cwd: cwd.into(), terminal });
        ROOTS.lock().unwrap_or_else(|e| e.into_inner()).push(owner.clone());
        Self(Some(owner))
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        if let Some(owner) = &self.0 {
            ROOTS.lock().unwrap_or_else(|e| e.into_inner()).retain(|r| (!Arc::ptr_eq(r, owner) && Arc::strong_count(r) > 1) || (!r.terminal && group_left(r.pid)));
        }
    }
}

#[derive(serde::Serialize)]
pub struct Preview {
    pid: u32,
    port: u16,
    started: String,
    cwd: String,
    host: String,
}

fn bench_serve<'a>(mut args: impl Iterator<Item = &'a str>) -> bool {
    while let Some(arg) = args.next() {
        match arg {
            "frappe" => continue,
            "--site" | "--bench-path" => { args.next(); }
            "serve" => return true,
            flag if flag.starts_with('-') => continue,
            _ => return false,
        }
    }
    false
}

fn script(path: &str) -> String {
    let package = path.rsplit_once("/node_modules/").map(|(_, rest)| rest).or_else(|| path.strip_prefix("node_modules/"))
        .map(|rest| rest.strip_prefix(".bin/../").unwrap_or(rest)).filter(|rest| !rest.starts_with(".bin/"));
    let name = match package.map(|rest| rest.split('/').collect::<Vec<_>>()).as_deref() {
        Some(["@angular", "cli", ..]) => "ng",
        Some(["@storybook", "cli", ..]) => "storybook",
        Some([package @ ("react-scripts" | "storybook" | "astro" | "nuxt" | "parcel" | "serve" | "webpack-dev-server"), ..]) => package,
        _ => path.rsplit('/').next().unwrap_or(""),
    };
    name.to_ascii_lowercase()
}

fn server(command: &[String]) -> bool {
    let mut args = command.iter().map(String::as_str);
    let exe = script(args.next().unwrap_or(""));
    let program = if matches!(exe.as_str(), "node" | "nodejs" | "bun" | "deno") {
        let path = args.next().unwrap_or("");
        if matches!(exe.as_str(), "node" | "nodejs")
            && (path == "apps/frappe/socketio.js" || path.ends_with("/apps/frappe/socketio.js")) {
            return true;
        }
        script(path)
    } else if exe.starts_with("python") && exe[6..].chars().all(|c| c.is_ascii_digit() || c == '.') {
        match args.next() {
            Some("-m") => match args.next() {
                Some("http.server" | "uvicorn") => return true,
                Some("frappe.utils.bench_helper") => return bench_serve(args),
                Some(module @ ("gunicorn" | "flask" | "fastapi")) => module.to_string(),
                _ => return false,
            },
            Some(path) if script(path) == "manage.py" => return args.next() == Some("runserver"),
            Some(path) if matches!(script(path).as_str(), "uvicorn" | "bench" | "gunicorn" | "flask" | "fastapi") => script(path),
            _ => return false,
        }
    } else { exe };
    match program.as_str() {
        "bench" => bench_serve(args),
        "gunicorn" => args.any(|arg| arg == "frappe.app:application"),
        "gunicorn:" => args.next() == Some("master") && args.next() == Some("[frappe.app:application]"),
        "vite" | "vite.js" | "next-server" | "webpack-dev-server" | "http-server" | "uvicorn" | "parcel" | "serve" | "react-scripts" => true,
        "ng" => matches!(args.next(), Some("serve" | "s" | "dev")),
        "storybook" => args.next() == Some("dev"),
        "flask" => args.any(|arg| arg == "run"),
        "fastapi" => matches!(args.next(), Some("dev" | "run")),
        "php" => args.next() == Some("-S"),
        "next" | "astro" | "nuxt" | "nuxi" | "svelte-kit" => matches!(args.next(), Some("dev" | "start" | "preview")),
        _ => false,
    }
}

#[cfg(target_os = "macos")]
fn raw_args(pid: u32) -> Option<Vec<u8>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as i32];
    let mut size = 0;
    let read = |mib: &mut [i32; 3], buffer: *mut libc::c_void, size: &mut usize| unsafe {
        libc::sysctl(mib.as_mut_ptr(), 3, buffer, size, std::ptr::null_mut(), 0) == 0
    };
    if !read(&mut mib, std::ptr::null_mut(), &mut size) { return None; }
    let mut data = vec![0u8; size];
    if !read(&mut mib, data.as_mut_ptr().cast(), &mut size) { return None; }
    data.truncate(size);
    let count = i32::from_ne_bytes(data.get(..4)?.try_into().ok()?) as usize;
    let path = data[4..].iter().position(|b| *b == 0)? + 4;
    let start = data[path..].iter().position(|b| *b != 0)? + path;
    Some(data[start..].split_inclusive(|b| *b == 0).take(count).flatten().copied().collect())
}

#[cfg(not(target_os = "macos"))]
fn raw_args(pid: u32) -> Option<Vec<u8>> {
    std::fs::read(format!("/proc/{pid}/cmdline")).ok()
}

fn command_args(raw: &[u8]) -> Vec<String> {
    let args: Vec<String> = raw.split(|b| *b == 0).filter(|arg| !arg.is_empty()).map(|arg| String::from_utf8_lossy(arg).into_owned()).collect();
    match args.as_slice() {
        [title] if !title.starts_with('/') => title.split_whitespace().map(String::from).collect(),
        _ => args,
    }
}

fn sockets(output: &str) -> Vec<(u32, u16, String)> {
    let (mut pid, mut ipv6) = (None, false);
    let mut found = Vec::new();
    for line in output.lines() {
        if let Some(p) = line.strip_prefix('p') { pid = p.parse().ok(); }
        if let Some(t) = line.strip_prefix('t') { ipv6 = t == "IPv6"; }
        let Some((host, port)) = line.strip_prefix('n').and_then(|n| n.rsplit_once(':')) else { continue };
        let (Some(pid), Ok(port)) = (pid, port.parse::<u16>()) else { continue };
        let host = match host {
            "*" if ipv6 => "[::1]",
            "*" | "0.0.0.0" | "127.0.0.1" => "127.0.0.1",
            "[::]" | "[::1]" => "[::1]",
            _ => continue,
        };
        if !matches!(port, 0 | 9229 | 9230) { found.push((pid, port, host.to_string())); }
    }
    found.sort();
    found.dedup_by_key(|s| (s.0, s.1));
    found
}

type Tree = HashMap<u32, (u32, String)>;

fn owner_of(mut pid: u32, tree: &Tree, roots: &[Arc<Owner>]) -> Option<Arc<Owner>> {
    for _ in 0..64 {
        if pid <= 1 { break; }
        let (parent, started) = tree.get(&pid)?;
        if let Some(root) = roots.iter().find(|r| r.pid == pid && &r.started == started) {
            return Some(root.clone());
        }
        pid = *parent;
    }
    None
}

fn left_behind(group: Option<&u32>, tree: &Tree, roots: &[Arc<Owner>]) -> Option<Arc<Owner>> {
    roots.iter().find(|r| Some(&r.pid) == group && tree.get(&r.pid).is_none_or(|(_, started)| started == &r.started)).cloned()
}

fn output(command: &str, args: &[&str]) -> String {
    std::process::Command::new(command).args(args).output()
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default()
}

fn scan(chat: &str) -> Vec<(Preview, Arc<Owner>)> {
    let roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if !roots.iter().any(|r| r.chat == chat) { return Vec::new(); }
    let mut groups = HashMap::new();
    let tree: Tree = output("ps", &["-axo", "pid=,ppid=,pgid=,lstart="]).lines().filter_map(|line| {
        let (pid, rest) = line.trim().split_once(char::is_whitespace)?;
        let (parent, rest) = rest.trim().split_once(char::is_whitespace)?;
        let (group, start) = rest.trim().split_once(char::is_whitespace)?;
        let pid = pid.parse().ok()?;
        groups.insert(pid, group.parse::<u32>().ok()?);
        Some((pid, (parent.parse().ok()?, start.trim().to_owned())))
    }).collect();
    let owned: HashMap<_, _> = tree.keys().filter_map(|&pid| {
        owner_of(pid, &tree, &roots).or_else(|| left_behind(groups.get(&pid), &tree, &roots)).filter(|r| r.chat == chat).map(|r| (pid, r))
    }).collect();
    if owned.is_empty() { return Vec::new(); }
    let pids = owned.keys().filter(|&&pid| raw_args(pid).is_some_and(|raw| server(&command_args(&raw))))
        .map(u32::to_string).collect::<Vec<_>>().join(",");
    if pids.is_empty() { return Vec::new(); }
    let listeners = output("lsof", &["-nP", "-a", "-p", &pids, "-iTCP", "-sTCP:LISTEN", "-Fptn"]);
    let found = sockets(&listeners);
    let under_listed = |pid: u32, port: u16| tree.get(&pid).is_some_and(|(parent, _)| found.iter().any(|s| s.0 == *parent && s.1 == port));
    found.iter().filter(|s| !under_listed(s.0, s.1)).cloned().filter_map(|(pid, port, host)| {
        let owner = owned.get(&pid)?.clone();
        let started = tree.get(&pid)?.1.clone();
        Some((Preview { pid, port, host, started, cwd: owner.cwd.clone() }, owner))
    }).collect()
}

pub fn stop_chat(chat: &str) {
    let mut pids: Vec<u32> = ROOTS.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|r| r.chat == chat && !r.terminal).map(|r| r.pid).collect();
    pids.sort_unstable();
    pids.dedup();
    for pid in &pids {
        crate::children::stop(*pid);
    }
    ROOTS.lock().unwrap_or_else(|e| e.into_inner()).retain(|r| r.chat != chat || !pids.contains(&r.pid));
}

#[tauri::command]
pub async fn chat_previews(conv_id: String) -> Vec<Preview> {
    tauri::async_runtime::spawn_blocking(move || scan(&conv_id).into_iter().map(|(p, _)| p).collect::<Vec<_>>())
        .await.unwrap_or_default()
}

#[tauri::command]
pub async fn stop_preview(conv_id: String, pid: u32, port: u16, started: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let stale = "This preview is no longer running in this chat.";
        let (_, owner) = scan(&conv_id).into_iter().find(|(p, _)| p.pid == pid && p.port == port && p.started == started).ok_or(stale)?;
        let roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner());
        if pid <= 1 || pid > i32::MAX as u32 || !roots.iter().any(|r| Arc::ptr_eq(r, &owner))
            || !start_times(&[pid]).contains(&(pid, started)) {
            return Err(stale.to_string());
        }
        #[cfg(unix)]
        if unsafe { libc::kill(pid as i32, libc::SIGTERM) } == 0 { return Ok(()); }
        Err("Could not stop this preview.".to_string())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires python3 and lsof"]
    async fn disposable_preview() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let dir = tempfile::tempdir().unwrap();
        let mut child = tokio::process::Command::new("python3")
            .args(["-m", "http.server", "0", "--bind", "127.0.0.1"])
            .current_dir(dir.path()).env("PYTHONUNBUFFERED", "1")
            .stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let ready = tokio::time::timeout(std::time::Duration::from_secs(8), lines.next_line()).await.unwrap().unwrap().unwrap();
        let _root = Root::new("test-a", child.id(), "/sample");
        assert!(scan("test-b").is_empty());
        let (p, _) = scan("test-a").pop().expect("local server");
        assert!(ready.contains(&p.port.to_string()));
        assert!(stop_preview("test-b".into(), p.pid, p.port, p.started.clone()).await.is_err());
        assert!(stop_preview("test-a".into(), p.pid, p.port, "stale".into()).await.is_err());
        stop_preview("test-a".into(), p.pid, p.port, p.started).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(4), child.wait()).await.unwrap().unwrap();
        assert!(scan("test-a").is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "requires python3 and lsof"]
    async fn server_left_by_a_finished_command() {
        let mut cmd = crate::own_group(std::process::Command::new("/bin/sh"));
        cmd.args(["-c", "python3 -m http.server 0 --bind 127.0.0.1 >/dev/null 2>&1 &"]);
        let mut child = tokio::process::Command::from(cmd).spawn().unwrap();
        let group = child.id().unwrap();
        let root = Root::new("test-left", Some(group), "/sample");
        child.wait().await.unwrap();
        drop(root);
        let mut found = Vec::new();
        for _ in 0..40 {
            found = scan("test-left");
            if !found.is_empty() { break; }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        let (p, _) = found.pop().expect("server left running");
        stop_preview("test-left".into(), p.pid, p.port, p.started).await.unwrap();
        for _ in 0..40 {
            if !group_left(group) { break; }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(scan("test-left").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn deleting_a_chat_stops_what_its_command_left_running() {
        let left = |chat: &str| {
            let mut child = crate::own_group(std::process::Command::new("/bin/sh")).args(["-c", "sleep 0.5; sleep 300 >/dev/null 2>&1 &"]).spawn().unwrap();
            let group = child.id();
            crate::children::track_only(group);
            let root = Root::new(chat, Some(group), "/sample");
            child.wait().unwrap();
            drop(root);
            assert!(group_left(group));
            group
        };
        let (gone, kept) = (left("test-gone"), left("test-kept"));
        stop_chat("test-gone");
        assert!(!group_left(gone));
        assert!(group_left(kept));
        stop_chat("test-kept");
        assert!(!group_left(kept));
    }

    #[cfg(unix)]
    #[test]
    fn a_terminal_outlives_the_agent_of_its_chat() {
        let mut child = crate::own_group(std::process::Command::new("/bin/sleep")).arg("300").spawn().unwrap();
        let root = Root::terminal("test-terminal", Some(child.id()), "/sample");
        let listed = || ROOTS.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|r| r.chat == "test-terminal");
        stop_chat("test-terminal");
        assert!(listed() && matches!(child.try_wait(), Ok(None)));
        drop(root);
        assert!(!listed());
        child.kill().unwrap();
        child.wait().unwrap();
    }

    #[test]
    fn nearest_live_root_owns_server() {
        let root = |pid, chat: &str| Arc::new(Owner { pid, chat: chat.into(), started: "now".into(), cwd: "/same".into(), terminal: false });
        let roots = [root(3, "a"), root(4, "b")];
        let mut tree = Tree::from([(3, (1, "now".into())), (4, (3, "now".into())), (5, (4, "now".into()))]);
        assert_eq!(owner_of(5, &tree, &roots).unwrap().chat, "b");
        tree.insert(3, (1, "new".into()));
        assert!(owner_of(3, &tree, &roots).is_none());
        assert!(owner_of(6, &tree, &roots).is_none());
    }

    fn server(command: &str) -> bool {
        super::server(&command.split(' ').map(String::from).collect::<Vec<_>>())
    }

    #[test]
    fn bench_web_and_socketio_listeners_only() {
        for cmd in [
            "bench serve --port 8000",
            "bench --site demo.local serve --port 8000",
            "python -m frappe.utils.bench_helper frappe --site demo.local serve",
            "python -m frappe.utils.bench_helper --site demo.local serve",
            "python3 /opt/homebrew/bin/bench serve",
            "/bench/env/bin/python -m frappe.utils.bench_helper frappe serve --port 8000",
            "python3.13 -m frappe.utils.bench_helper serve",
            "python /bench/env/bin/gunicorn -b 127.0.0.1:8000 frappe.app:application",
            "gunicorn: master [frappe.app:application]",
            "/opt/homebrew/bin/node apps/frappe/socketio.js",
            "node /bench/apps/frappe/socketio.js",
        ] {
            assert!(server(cmd), "{cmd}");
        }
        for cmd in [
            "bench --site serve worker", "bench --site demo.local worker", "bench start", "honcho start", "bench worker --queue short",
            "python -m frappe.utils.bench_helper frappe worker", "python -m other serve",
            "gunicorn other:app", "gunicorn: worker [frappe.app:application]",
            "node apps/other/socketio.js", "node notapps/frappe/socketio.js",
        ] {
            assert!(!server(cmd), "{cmd}");
        }
    }

    #[test]
    fn dev_servers_only_and_local_urls_only() {
        for cmd in ["node /project/node_modules/.bin/vite", "next-server (v16)", "/usr/bin/python3 -m http.server 8000",
            "python3 -m flask --app hello run", "python /app/.venv/bin/flask run", "python /app/.venv/bin/fastapi dev", "php -S localhost:8000",
            "ng serve --port 4200", "node /app/node_modules/@angular/cli/bin/ng.js serve", "node /app/node_modules/.bin/ng serve",
            "node /app/node_modules/react-scripts/scripts/start.js", "node /app/node_modules/.bin/storybook dev -p 6006",
            "node /app/node_modules/storybook/dist/bin/dispatcher.js dev", "node /app/node_modules/.bin/../astro/astro.js dev",
            "node /app/node_modules/.bin/../.pnpm/astro@5.0.0/node_modules/astro/astro.js dev", "node /app/node_modules/.pnpm/nuxt@4.0.0/node_modules/nuxt/bin/nuxt.mjs dev",
            "node /app/node_modules/serve/build/main.js dist"] {
            assert!(server(cmd), "{cmd}");
        }
        for cmd in ["bash -c node vite", "node inspector.js", "python -m debugger", "postgres", "claude", "codex app-server",
            "node server.js", "node /app/node_modules/@anthropic-ai/claude-code/cli.js", "node /app/node_modules/.bin/storybook-mcp dev",
            "claude --append-system-prompt /app/node_modules/.bin/vite", "node mcp.js /app/node_modules/.bin/vite", "php mcp.php -S"] {
            assert!(!server(cmd), "{cmd}");
        }
        let listed = |raw: &[u8]| super::server(&command_args(raw));
        assert!(listed(b"node\0/work/My Projects/app/node_modules/.bin/vite\0--port\05173\0"));
        assert!(listed(b"/work/My Projects/app/.venv/bin/python\0-m\0flask\0run\0"));
        assert!(listed(b"next-server (v16)\0\0\0"));
        assert!(!listed(b"claude\0-p\0Run node /app/node_modules/.bin/vite\0"));
        assert_eq!(sockets("p8\ntIPv4\nn*:5173\nn127.0.0.1:9229\nn192.168.0.2:5678\np9\ntIPv6\nn[::1]:8090\n"),
            vec![(8, 5173, "127.0.0.1".into()), (9, 8090, "[::1]".into())]);
    }
}
