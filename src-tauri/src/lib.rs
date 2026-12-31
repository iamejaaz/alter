const PAGE: usize = 28_000;

fn is_binary(bytes: &[u8]) -> bool {
    bytes.starts_with(b"%PDF-") || bytes.iter().take(8000).any(|byte| *byte == 0)
}

fn read_page(path: &str, offset: usize, limit: Option<usize>) -> Result<String, String> {
    use std::io::BufRead;
    let mut file = std::io::BufReader::new(std::fs::File::open(path).map_err(|e| e.to_string())?);
    if is_binary(file.fill_buf().map_err(|e| e.to_string())?) {
        return Err("This is a binary file, not text.".into());
    }
    let first = offset.max(1);
    let limit = limit.unwrap_or(usize::MAX).max(1);
    let (mut page, mut size, mut last, mut total) = (String::new(), 0, first - 1, 0);
    let (mut full, mut cut) = (false, "");
    let mut line = Vec::new();
    while file.read_until(b'\n', &mut line).map_err(|e| e.to_string())? > 0 {
        total += 1;
        if total >= first && total - first < limit && !full {
            let text = String::from_utf8_lossy(&line);
            let length = text.encode_utf16().count();
            full = size + length > PAGE;
            if !full {
                page.push_str(&text);
                (size, last) = (size + length, total);
            } else if size == 0 {
                page = text.chars().scan(0, |used, c| { *used += c.len_utf16(); (*used <= PAGE).then_some(c) }).collect();
                last = total;
                cut = " The rest of this long line is not shown, use run_command to read it.";
            }
        }
        line.clear();
    }
    if total == 0 {
        return Ok("[The file is empty.]".into());
    }
    if first > total {
        return Err(format!("The file has only {total} lines."));
    }
    if first == 1 && last == total && cut.is_empty() {
        return Ok(page);
    }
    let next = if last < total { format!(" Use offset {} to continue.", last + 1) } else { String::new() };
    Ok(format!("{page}{}[Lines {first} to {last} of {total}.{cut}{next}]", if page.ends_with('\n') { "" } else { "\n" }))
}

#[tauri::command(async)]
fn read_file(path: String, offset: Option<usize>, limit: Option<usize>) -> Result<String, String> {
    use std::io::Read;
    if !std::fs::metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("Choose a regular file.".into());
    }
    if let Some(offset) = offset {
        return read_page(&path, offset, limit);
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(100_001).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() <= 100_000 {
        return String::from_utf8(bytes).map_err(|e| e.to_string());
    }
    bytes.truncate(100_000);
    if let Err(e) = std::str::from_utf8(&bytes) {
        if e.error_len().is_some() {
            return Err(e.to_string());
        }
        bytes.truncate(e.valid_up_to());
    }
    let mut text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    text.push_str("\n[truncated]");
    Ok(text)
}

pub const DISCLAIM_FLAG: &str = "--alter-run-disclaimed";
pub const REAP_FLAG: &str = "--alter-reap";

#[cfg(unix)]
pub fn reap_after_exit(parent: u32, free: impl FnOnce() -> bool) {
    while unsafe { libc::getppid() } as u32 == parent {
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    children::sweep_when(free);
}

fn group(cmd: &mut std::process::Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0200);
    }
}

pub fn own_group(mut cmd: std::process::Command) -> std::process::Command {
    group(&mut cmd);
    cmd
}

fn drain(pipe: Option<impl std::io::Read + Send + 'static>) -> (std::sync::Arc<Mutex<Vec<u8>>>, std::sync::mpsc::Receiver<()>) {
    let bytes = std::sync::Arc::new(Mutex::new(Vec::new()));
    let (open, closed) = std::sync::mpsc::channel();
    if let Some(mut pipe) = pipe {
        let bytes = bytes.clone();
        std::thread::spawn(move || {
            let mut chunk = [0; 8192];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                bytes.lock().unwrap_or_else(|e| e.into_inner()).extend_from_slice(&chunk[..n]);
            }
            drop(open);
        });
    }
    (bytes, closed)
}

pub(crate) fn wait_within(mut child: std::process::Child, seconds: u64) -> std::io::Result<std::process::Output> {
    let pid = child.id();
    #[cfg(not(test))]
    children::track(pid);
    let (done, timer) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if timer.recv_timeout(std::time::Duration::from_secs(seconds)) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
            kill_tree(pid);
        }
    });
    let pipes = [drain(child.stdout.take()), drain(child.stderr.take())];
    let status = child.wait();
    drop(done);
    let grace = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let [stdout, stderr] = pipes.map(|(bytes, closed)| {
        let _ = closed.recv_timeout(grace.saturating_duration_since(std::time::Instant::now()));
        std::mem::take(&mut *bytes.lock().unwrap_or_else(|e| e.into_inner()))
    });
    Ok(std::process::Output { status: status?, stdout, stderr })
}

pub(crate) fn run_within(cmd: &mut std::process::Command, seconds: u64) -> std::io::Result<std::process::Output> {
    group(cmd);
    let child = cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn()?;
    wait_within(child, seconds)
}

pub(crate) fn kill_tree(pid: u32) {
    #[cfg(unix)]
    {
        let (started, groups) = children::tree(pid);
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL); }
        for group in groups {
            unsafe { libc::kill(-(group as i32), libc::SIGKILL); }
        }
        for pid in started {
            unsafe { libc::kill(pid as i32, libc::SIGKILL); }
        }
    }
    #[cfg(windows)]
    let _ = own_group(std::process::Command::new("taskkill")).args(["/PID", &pid.to_string(), "/T", "/F"]).status();
}

pub(crate) async fn stop_group(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        #[cfg(unix)]
        kill_tree(pid);
        #[cfg(windows)]
        let _ = tokio::process::Command::from(own_group(std::process::Command::new("taskkill"))).args(["/PID", &pid.to_string(), "/T", "/F"]).status().await;
    }
    let _ = child.kill().await;
}

pub(crate) async fn output_within(mut child: tokio::process::Child, seconds: u64) -> Option<std::io::Result<std::process::Output>> {
    use tokio::io::AsyncReadExt;
    let pid = child.id();
    let (mut out, mut err) = (child.stdout.take(), child.stderr.take());
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let status = {
        let pipes = async {
            tokio::join!(
                async { if let Some(pipe) = out.as_mut() { let _ = pipe.read_to_end(&mut stdout).await; } },
                async { if let Some(pipe) = err.as_mut() { let _ = pipe.read_to_end(&mut stderr).await; } },
            );
        };
        tokio::pin!(pipes);
        let run = async {
            let mut closed = false;
            let status = loop {
                tokio::select! {
                    _ = &mut pipes, if !closed => closed = true,
                    status = child.wait() => break status,
                }
            };
            if !closed {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(1), &mut pipes).await;
            }
            status
        };
        tokio::time::timeout(std::time::Duration::from_secs(seconds), run).await.ok()
    };
    if let (None, Some(pid)) = (&status, pid) {
        kill_tree(pid);
    }
    Some(status?.map(|status| std::process::Output { status, stdout, stderr }))
}

#[cfg(not(target_os = "macos"))]
pub const SHOW_REQUEST: &str = "show.request";

pub fn data_dir() -> std::path::PathBuf {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    #[cfg(target_os = "macos")]
    let base = home.join("Library/Application Support");
    #[cfg(target_os = "linux")]
    let base = std::env::var("XDG_DATA_HOME").ok().filter(|d| !d.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".local/share"));
    #[cfg(windows)]
    let base = std::env::var("APPDATA").map(std::path::PathBuf::from).unwrap_or_else(|_| home.join("AppData/Roaming"));
    base.join("com.ejaaz.alter")
}

pub fn agent_cmd(bin: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[cfg(all(target_os = "macos", not(test)))]
    if let Ok(exe) = std::env::current_exe() {
        let mut c = std::process::Command::new(exe);
        c.arg(DISCLAIM_FLAG).arg(bin);
        return c;
    }
    std::process::Command::new(bin)
}

#[tauri::command]
fn write_file(path: String, content: String) -> Result<String, String> {
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(format!("wrote {}", path))
}

#[tauri::command]
fn edit_file(path: String, old_string: String, new_string: String, replace_all: bool, apply: bool) -> Result<usize, String> {
    if !std::fs::metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("Choose a regular file.".into());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let count = if old_string.is_empty() { 0 } else { text.matches(&old_string).count() };
    if apply && (count == 1 || (count > 1 && replace_all)) {
        std::fs::write(&path, text.replace(&old_string, &new_string)).map_err(|e| e.to_string())?;
    }
    Ok(count)
}

#[tauri::command]
fn reads_inside(path: String, folder: String) -> bool {
    let real = std::path::Path::new(&path).ancestors().find_map(|p| p.canonicalize().ok());
    real.zip(std::fs::canonicalize(folder).ok()).is_some_and(|(real, folder)| real.starts_with(folder))
}

fn edit_target(root: &std::path::Path, path: &str) -> Option<String> {
    use std::path::Component;
    let path = root.join(path);
    if agent_browser::on_other_computer(&path, root) || path.components().any(|part| part == Component::ParentDir) {
        return None;
    }
    let (existing, real) = path.ancestors().find_map(|p| Some((p, p.canonicalize().ok()?)))?;
    let rest = path.strip_prefix(existing).ok()?;
    if rest.components().next().is_some_and(|part| existing.join(part).symlink_metadata().is_ok()) {
        return None;
    }
    let target = if rest.as_os_str().is_empty() { real } else { real.join(rest) };
    let inside = target.strip_prefix(root).ok()?;
    let names = |path: &std::path::Path| path.components().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect::<Vec<_>>();
    let guarded = |name: &str| matches!(name, ".git" | ".claude" | ".codex" | ".vscode" | ".idea" | ".husky" | ".mcp.json" | ".claude.json" | ".envrc" | ".gitmodules" | ".github" | ".gitlab-ci.yml" | ".circleci");
    let folder = names(root);
    if folder.iter().enumerate().any(|(i, name)| guarded(name) && folder.get(i + 1).is_none_or(|next| next != "worktrees")) {
        return None;
    }
    if names(inside).iter().any(|name| guarded(name) || name.ends_with(['.', ' ']) || (cfg!(windows) && name.contains(':'))) {
        return None;
    }
    Some(target.to_string_lossy().into_owned())
}

fn holds_home(root: &std::path::Path, home: &str) -> bool {
    !home.is_empty() && std::fs::canonicalize(home).is_ok_and(|home| home.starts_with(root))
}

#[tauri::command]
async fn edit_targets(folder: String, paths: Vec<String>) -> Option<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = std::fs::canonicalize(folder).ok()?;
        if holds_home(&root, &std::env::var("HOME").unwrap_or_default()) {
            return None;
        }
        paths.iter().map(|path| edit_target(&root, path).filter(|_| !path.starts_with('~'))).collect()
    }).await.ok().flatten()
}

#[cfg(unix)]
#[test]
fn accepted_edits_stay_inside_the_folder() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();
    let root = base.join("project");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join(".git/hooks")).unwrap();
    std::fs::create_dir_all(base.join("project-two")).unwrap();
    std::fs::write(root.join("src/a.txt"), "").unwrap();
    std::os::unix::fs::symlink(&base, root.join("out")).unwrap();
    std::os::unix::fs::symlink(root.join(".git"), root.join("inner")).unwrap();
    std::os::unix::fs::symlink(base.join("later.txt"), root.join("dangling")).unwrap();
    let target = |path: &str| edit_target(&root, path);
    assert_eq!(target("src/a.txt"), Some(root.join("src/a.txt").to_string_lossy().into_owned()));
    assert!(target(root.join("new/deep/b.txt").to_str().unwrap()).is_some());
    for path in ["../project-two/x", "out/x", "dangling", "inner/hooks/pre-commit", ".git/hooks/pre-commit", ".claude/settings.json",
        ".VSCode/tasks.json", ".mcp.json", ".github/workflows/check.yml", ".gitlab-ci.yml", ".circleci/config.yml", "src/../../x", "/etc/hosts"] {
        assert!(target(path).is_none(), "{path}");
    }
    assert!(target(base.join("project-two/x").to_str().unwrap()).is_none());
    assert!(target("new./a.txt").is_none());
    for (folder, path, accepted) in [(".codex", "config.toml", false), (".claude/skills", "a/SKILL.md", false), (".claude/worktrees/task", "src/a.txt", true), (".claude/worktrees/task", ".vscode/tasks.json", false)] {
        let root = base.join(folder);
        std::fs::create_dir_all(&root).unwrap();
        assert_eq!(edit_target(&root, path).is_some(), accepted, "{folder} {path}");
    }
    assert!(holds_home(&base, root.to_str().unwrap()) && holds_home(&root, root.to_str().unwrap()));
    assert!(!holds_home(&root.join("src"), root.to_str().unwrap()));
}

fn folder_problem(path: &str) -> Option<std::io::ErrorKind> {
    if path.is_empty() { return None; }
    match std::fs::metadata(std::path::Path::new(path).join(".")) {
        Ok(found) if found.is_dir() => None,
        Ok(_) => Some(std::io::ErrorKind::NotADirectory),
        Err(e) => Some(e.kind()),
    }
}

fn missing_folder(path: &str) -> bool {
    folder_problem(path).is_some_and(|kind| kind != std::io::ErrorKind::PermissionDenied)
}

fn require_folder(path: &str) -> Result<(), String> {
    if let Some(kind) = folder_problem(path) {
        if kind == std::io::ErrorKind::PermissionDenied {
            return Err(format!("Alter is not allowed to open this folder: {path}. Choose another folder or change its permissions."));
        }
        return Err(format!("This chat's folder was moved or deleted: {path}. Choose another folder for this chat, then try again."));
    }
    Ok(())
}

#[tauri::command]
async fn folder_gone(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || missing_folder(&path)).await.unwrap_or(false)
}

#[test]
fn a_missing_folder_is_refused() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("project");
    let text = path.to_str().unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(require_folder(text).is_ok());
    std::fs::remove_dir(&path).unwrap();
    assert!(require_folder(text).unwrap_err().contains(text));
    std::fs::write(&path, "").unwrap();
    assert!(require_folder(text).is_err());
    assert!(require_folder("").is_ok());
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut names: Vec<String> = entries
        .filter_map(|e| e.ok())
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if e.path().is_dir() {
                format!("{}/", name)
            } else {
                name
            }
        })
        .collect();
    names.sort();
    Ok(names)
}

#[tauri::command(async)]
fn folder_opens(path: String) -> Result<(), String> {
    std::fs::read_dir(path).map(drop).map_err(|e| e.to_string())
}

mod account_info;
mod codex_once;
mod app_signin;
mod awake;
mod bridge;
mod agent_inbox;
mod codex_follow_up;
mod codex_goal;
mod claude_follow_up;
#[cfg(all(test, not(windows)))]
mod follow_up_check;
mod local_cli;
mod cli_updates;
mod dictation;
mod notices;
mod chat_store;
mod session_import;
mod credentials;
mod skills_off;
mod usage_history;
mod profiles;
mod agent_env;
mod local_runs;
mod browser;
mod agent_browser;
mod browser_link;
mod tab_control;
mod extension;
mod task_state;
mod mentions;
mod attached_files;
mod browser_pane;
mod pane_link;
mod html_preview;
mod project_terminal;
mod open_in;
mod peer_inbox;
#[cfg(any(windows, test))]
mod peer_registry;
#[cfg(unix)]
mod peers;
#[cfg(windows)]
#[path = "peers_windows.rs"]
mod peers;
mod updater;
mod window;
mod window_place;
mod worktree;
mod repos;
mod new_repo;
mod link_draft;
mod link_place;
mod worktree_cleanup;
mod checkpoint;
mod rewind;
mod previews;
mod plugins;
mod plugin_page;
mod panels;
mod panel_chat;
mod panel_limits;
#[cfg(target_os = "macos")]
mod remote;
#[cfg(not(target_os = "macos"))]
#[path = "remote_other.rs"]
mod remote;
#[cfg(all(feature = "remote-test", not(debug_assertions)))]
compile_error!("The remote-test feature is only for test builds.");
#[cfg(unix)]
mod children;
#[cfg(windows)]
#[path = "children_windows.rs"]
mod children;

const BLOCKS: &[&str] = &[
    "br", "p", "div", "ul", "ol", "li", "tr", "table", "section", "article", "header", "footer", "nav", "main", "aside", "blockquote",
    "dt", "dd", "title", "form", "hr", "option", "h1", "h2", "h3", "h4", "h5", "h6",
];

fn new_line(out: &mut String) {
    if out.ends_with("\n- ") {
        return;
    }
    out.truncate(out.trim_end_matches(' ').len());
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn push_words(out: &mut String, text: &str) {
    for c in text.chars() {
        if !c.is_whitespace() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with([' ', '\n']) {
            out.push(' ');
        }
    }
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = tag.split_once(char::is_whitespace)?.1;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
        let (key, after) = rest.split_at(rest.find(|c: char| c.is_whitespace() || "=>".contains(c))?);
        let Some(value) = after.trim_start().strip_prefix('=').map(str::trim_start) else {
            if key.is_empty() {
                return None;
            }
            rest = after;
            continue;
        };
        let (value, next) = match value.chars().next()? {
            quote @ ('"' | '\'') => value[1..].split_once(quote)?,
            _ => value.split_at(value.find(|c: char| c.is_whitespace() || c == '>')?),
        };
        if key.eq_ignore_ascii_case(name) {
            return Some(value);
        }
        rest = next;
    }
}

pub(crate) fn html_to_text(html: &str, address: &str) -> String {
    let address = reqwest::Url::parse(address).ok();
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len() / 2);
    let mut link: Option<(usize, String)> = None;
    let (mut pre, mut menus) = (false, 0usize);
    let mut at = 0;
    while at < html.len() {
        let is_tag = lower[at..].starts_with('<') && lower[at + 1..].starts_with(|c: char| c.is_ascii_alphabetic() || "/!?".contains(c));
        if !is_tag {
            let first = html[at..].chars().next().map_or(1, char::len_utf8);
            let end = html[at + first..].find('<').map_or(html.len(), |i| at + first + i);
            let text = decode_entities(&html[at..end]);
            if pre { out.push_str(&text) } else { push_words(&mut out, &text) }
            at = end;
            continue;
        }
        let skip = [("<script", "</script>"), ("<style", "</style>"), ("<!--", "-->")].into_iter().find(|(open, _)| lower[at..].starts_with(open));
        let close = skip.map_or(">", |(_, close)| close);
        let end = lower[at..].find(close).map_or(html.len(), |i| at + i + close.len());
        let tag = &html[at..end];
        let name = lower[at + 1..end].split(|c: char| !c.is_ascii_alphanumeric() && c != '/').next().unwrap_or_default().trim_end_matches('/');
        at = end;
        if skip.is_some() {
            continue;
        }
        match name {
            "nav" | "header" | "footer" => menus += 1,
            "/nav" | "/header" | "/footer" => menus = menus.saturating_sub(1),
            _ => {}
        }
        match name {
            "pre" | "/pre" => {
                new_line(&mut out);
                pre = name == "pre";
            }
            "li" => {
                new_line(&mut out);
                if !out.ends_with("\n- ") {
                    out.push_str("- ");
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                new_line(&mut out);
                out.push_str(&"#".repeat(name[1..].parse().unwrap_or(1)));
                out.push(' ');
            }
            "a" => {
                let href = decode_entities(attribute(tag, "href").unwrap_or_default());
                let target = address.as_ref().and_then(|page| page.join(&href).ok()).filter(|to| menus == 0 && !href.is_empty() && !href.starts_with('#') && ["http", "https"].contains(&to.scheme()));
                link = target.map(|to| (out.len(), to.to_string()));
            }
            "/a" => {
                if let Some((start, to)) = link.take() {
                    if out.get(start..).is_some_and(|text| !text.trim().is_empty()) {
                        out.truncate(out.trim_end().len());
                        out.push_str(&format!(" ({to})"));
                    }
                }
            }
            _ if BLOCKS.contains(&name.trim_start_matches('/')) => new_line(&mut out),
            _ if !pre => push_words(&mut out, " "),
            _ => {}
        }
    }
    out.trim().to_string()
}

pub(crate) fn first_page(mut text: String) -> String {
    if text.len() > PAGE {
        text.truncate(text.floor_char_boundary(PAGE));
        text.push_str("\n[truncated]");
    }
    text
}

#[test]
fn page_text_keeps_structure_code_and_links() {
    let html = r##"<title>API</title><style>/* 💡 */</style><!-- <p>old</p> --><h2>İstanbul भारत</h2><p>See <a href="/docs/auth?a=1&amp;b=2"><b>auth</b></a>
        and <a href="#top">top</a>.<br>R&amp;D &amp;lt; 5</p><script>let x = '中'</script><pre><code>def f(x):
    if x &lt; 3:
        <span>return</span> 1
</code></pre><ul><li></li><li><p>one</p></li><li>two</li></ul><p><A class=menu data-href="/no" HREF=/intro>Intro</A> <a name=x>here</a></p><p>1 < 2 日本語"##;
    assert_eq!(html_to_text(html, "https://example.com/guide"), "API\n## İstanbul भारत\nSee auth (https://example.com/docs/auth?a=1&b=2) and top.\nR&D &lt; 5\ndef f(x):\n    if x < 3:\n        return 1\n- one\n- two\nIntro (https://example.com/intro) here\n1 < 2 日本語");
}

use std::collections::HashSet;
use std::sync::Mutex;

// Per-conversation cancellation: a set of conversation ids whose stream should stop.
// Keyed by id so stopping one chat never affects another running concurrently.
#[derive(Default)]
pub struct ChatCancel(pub Mutex<HashSet<String>>);

impl ChatCancel {
    fn request(&self, id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.insert(id.to_string());
        }
    }
    fn clear(&self, id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.remove(id);
        }
    }
    fn is_cancelled(&self, id: &str) -> bool {
        self.0.lock().map(|s| s.contains(id)).unwrap_or(false)
    }
}

struct LocalTurnCancel<'a> {
    state: &'a ChatCancel,
    conv_id: &'a str,
    run_id: &'a str,
}

impl<'a> LocalTurnCancel<'a> {
    fn new(state: &'a ChatCancel, conv_id: &'a str, run_id: &'a str) -> Self {
        state.clear(conv_id);
        Self { state, conv_id, run_id }
    }

    fn stopped(&self) -> bool {
        self.state.is_cancelled(self.run_id) || self.state.is_cancelled(self.conv_id)
    }
}

impl Drop for LocalTurnCancel<'_> {
    fn drop(&mut self) {
        self.state.clear(self.run_id);
    }
}

async fn prepare_browser(
    mcp: &mut Option<serde_json::Value>,
    stop: &LocalTurnCancel<'_>,
    run: &local_runs::Run,
) {
    let stopped = async {
        while !stop.stopped() && !run.interrupt_requested() {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        _ = async {
            let failed = credentials::fill_connectors(mcp).await;
            for error in failed {
                run.send(serde_json::json!({ "type": "alter_connector_error", "message": error }).to_string());
            }
            if let Err(error) = agent_browser::prepare(mcp).await {
                run.send(serde_json::json!({ "type": "alter_browser_error", "message": error }).to_string());
            }
        } => {}
        _ = stopped => {}
    }
}

// One warm, long-lived Claude Code or Codex process per conversation, keyed by conv id.
// Kept alive between messages so follow-up turns skip the cold start + cache rebuild.
// Each conversation has its own slot lock, so two chats can stream at the same time
// without killing each other's process.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageAttachment {
    media_type: String,
    data: String,
}

struct ClaudeProc {
    _config: Option<agent_browser::PrivateConfig>,
    _previews: previews::Root,
    session_id: Option<String>,
    model: String,
    cwd: String,
    made: Option<std::time::SystemTime>,
    effort: String,
    fast: bool,
    chrome: bool,
    perm: String,
    mcp: String,
    setup: String,
    api_key: String,
    alter_profile: profiles::Profile,
    untrusted: bool,
    signins: u64,
    last_used: std::time::Instant,
    pid: Option<u32>,
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    rx: tokio::sync::mpsc::UnboundedReceiver<String>,
    held: std::collections::VecDeque<String>,
    open: HashSet<String>,
    errors: Option<tokio::task::JoinHandle<String>>,
    told: bool,
    codex: Option<CodexThread>,
}

struct CodexThread {
    key: String,
    errors: tokio::task::JoinHandle<String>,
    history: Option<std::path::PathBuf>,
    history_len: u64,
}

impl CodexThread {
    fn continued_elsewhere(&self) -> bool {
        use std::io::{Read, Seek, SeekFrom};
        let Some(mut file) = self.history.as_ref().and_then(|path| std::fs::File::open(path).ok()) else { return false };
        let mut added = Vec::new();
        file.seek(SeekFrom::Start(self.history_len)).is_err()
            || file.read_to_end(&mut added).is_err()
            || String::from_utf8_lossy(&added).contains("\"task_started\"")
    }
}

fn finished_command(line: &str) -> bool {
    line.contains("command_lifecycle") && serde_json::from_str::<serde_json::Value>(line)
        .is_ok_and(|v| v["type"] == "command_lifecycle" && matches!(v["state"].as_str(), Some("completed" | "cancelled")))
}

fn starts_turn(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line).is_ok_and(|v| match v["type"].as_str() {
        Some("assistant" | "user" | "stream_event" | "result") => true,
        Some("system") => v["subtype"] == "status" && v["status"] == "requesting",
        Some("control_request") => v["request"]["subtype"] == "can_use_tool",
        _ => false,
    })
}

impl ClaudeProc {
    fn woke(&mut self) -> bool {
        if self.codex.is_some() {
            return false;
        }
        while let Ok(line) = self.rx.try_recv() {
            if !finished_command(&line) {
                self.held.push_back(line);
            }
        }
        self.held.iter().any(|line| starts_turn(line))
    }

    fn open_commands(&mut self) -> HashSet<String> {
        self.woke();
        let mut turn = ClaudeTurn { open: self.open.clone(), ..ClaudeTurn::default() };
        for line in &self.held {
            turn.event(line);
        }
        turn.open
    }

    fn working(&mut self) -> bool {
        self.woke() || !self.open_commands().is_empty()
    }

    fn unread_turns(&mut self) -> usize {
        self.woke();
        let mut ended = 0;
        let mut open = false;
        for line in &self.held {
            if serde_json::from_str::<serde_json::Value>(line).is_ok_and(|v| v["type"] == "result") {
                ended += 1;
                open = false;
            } else {
                open |= starts_turn(line);
            }
        }
        ended + usize::from(open)
    }

    async fn answer(&mut self, id: &str, seconds: u64, stopped: impl Fn() -> bool) -> serde_json::Value {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
        while !stopped() && std::time::Instant::now() < deadline {
            let Ok(line) = tokio::time::timeout(std::time::Duration::from_millis(100), self.rx.recv()).await else { continue };
            let Some(line) = line else { break };
            if line.contains(id) {
                if let Ok(answer) = serde_json::from_str::<serde_json::Value>(&line) {
                    if answer["type"] == "control_response" && answer["response"]["request_id"] == id {
                        return answer["response"].clone();
                    }
                }
            }
            self.held.push_back(line);
        }
        serde_json::Value::Null
    }

    async fn next_line(&mut self) -> Option<String> {
        match self.held.pop_front() {
            Some(line) => Some(line),
            None => self.rx.recv().await,
        }
    }
}

fn watch_claude<R: tauri::Runtime>(app: tauri::AppHandle<R>, slot: ClaudeSlot, pid: Option<u32>, mut output: tokio::sync::watch::Receiver<()>) {
    tokio::spawn(async move {
        while output.changed().await.is_ok() {
            let mut guard = slot.lock().await;
            let Some(p) = guard.as_mut().filter(|p| p.pid == pid) else { return };
            if !p.told && p.woke() {
                p.told = true;
                drop(guard);
                let _ = app.emit("alter://claude-woke", ());
            }
        }
    });
}

#[test]
fn only_a_turn_claude_starts_wakes_an_idle_chat() {
    for (line, wakes) in [
        (r#"{"type":"command_lifecycle","state":"completed"}"#, false),
        (r#"{"type":"command_lifecycle","state":"started","wakeup_source":"schedule_wakeup"}"#, false),
        (r#"{"type":"control_response","response":{"request_id":"alter-status"}}"#, false),
        (r#"{"type":"control_response","response":{"request_id":"alter-thinking"}}"#, false),
        (r#"{"type":"control_request","request":{"subtype":"hook_callback"}}"#, false),
        (r#"{"type":"system","subtype":"hook_started"}"#, false),
        (r#"{"type":"system","subtype":"task_notification","task_id":"a"}"#, false),
        (r#"{"type":"system","subtype":"init"}"#, false),
        (r#"{"type":"rate_limit_event"}"#, false),
        (r#"{"type":"system","subtype":"status","status":"requesting"}"#, true),
        (r#"{"type":"control_request","request":{"subtype":"can_use_tool"}}"#, true),
        (r#"{"type":"stream_event"}"#, true),
        (r#"{"type":"result"}"#, true),
    ] {
        assert_eq!(starts_turn(line), wakes, "{line}");
    }
    assert!(finished_command(r#"{"type":"command_lifecycle","state":"cancelled"}"#));
    assert!(!finished_command(r#"{"type":"command_lifecycle","state":"started"}"#));
}

fn read_lines(stdout: tokio::process::ChildStdout, seen: tokio::sync::watch::Sender<()>) -> tokio::sync::mpsc::UnboundedReceiver<String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            if tx.send(l).is_err() {
                break;
            }
            seen.send_replace(());
        }
    });
    rx
}

const COPY_SESSION: &str = "fork:";

fn resume_args(session: &str) -> Vec<String> {
    match session.strip_prefix(COPY_SESSION) {
        Some(id) => vec!["--resume".into(), id.into(), "--fork-session".into()],
        None => vec!["--resume".into(), session.into()],
    }
}

#[test]
fn an_imported_session_continues_as_a_copy() {
    assert_eq!(resume_args("fork:abc"), ["--resume", "abc", "--fork-session"]);
    assert_eq!(resume_args("abc"), ["--resume", "abc"]);
}

const CLAUDE_SETTINGS: &str = "alter-settings";

fn claude_default(settings: &serde_json::Value) -> Option<serde_json::Value> {
    let effective = &settings["effective"];
    if effective["env"]["ANTHROPIC_MODEL"].as_str().is_some_and(|model| !model.is_empty()) {
        return None;
    }
    let model = effective["model"].as_str().filter(|model| !model.is_empty()).unwrap_or("default");
    Some(serde_json::json!({ "type": "control_request", "request_id": "alter-model", "request": { "subtype": "apply_flag_settings", "settings": { "model": model } } }))
}

fn claude_moved_to(line: &str) -> Option<String> {
    if !line.contains("model_refusal_fallback") {
        return None;
    }
    let event: serde_json::Value = serde_json::from_str(line).ok()?;
    let moved = event["type"] == "system" && event["subtype"] == "model_refusal_fallback" && event["scope"] != "local";
    event["fallback_model"].as_str().filter(|_| moved).map(String::from)
}

fn claude_mode(line: &str) -> Option<String> {
    if !line.contains("permissionMode") {
        return None;
    }
    let event: serde_json::Value = serde_json::from_str(line).ok()?;
    let mode = event["permissionMode"].as_str()?;
    (event["type"] == "system" && event["subtype"] == "status" && matches!(mode, "plan" | "default" | "acceptEdits")).then(|| mode.into())
}

#[test]
fn a_resumed_chat_on_default_gets_the_model_a_new_chat_would_use() {
    let moved = |scope| claude_moved_to(&serde_json::json!({ "type": "system", "subtype": "model_refusal_fallback", "scope": scope, "fallback_model": "claude-opus-4-8" }).to_string());
    assert_eq!(moved("session").as_deref(), Some("claude-opus-4-8"));
    assert!(moved("local").is_none());
    let model = |settings| claude_default(&settings).map(|line| line["request"]["settings"]["model"].clone());
    assert_eq!(model(serde_json::json!({ "effective": {} })).unwrap(), "default");
    assert_eq!(model(serde_json::json!({ "effective": { "model": "claude-sonnet-5-5" } })).unwrap(), "claude-sonnet-5-5");
    assert!(model(serde_json::json!({ "effective": { "model": "opus", "env": { "ANTHROPIC_MODEL": "claude-haiku-5-5" } } })).is_none());
    let models = serde_json::json!([
        { "id": "gpt-6.3-astra", "isDefault": true, "defaultReasoningEffort": "medium" },
        { "id": "gpt-6-luna", "defaultReasoningEffort": "low" },
    ]);
    let codex = |config, model| codex_default(&config, &models, model);
    let own = serde_json::json!({ "model": "gpt-6-luna", "model_reasoning_effort": "high" });
    assert_eq!(codex(own.clone(), None), (Some("gpt-6-luna".into()), Some("high".into())));
    assert_eq!(codex(own, Some("gpt-6.3-astra")), (Some("gpt-6.3-astra".into()), Some("high".into())));
    assert_eq!(codex(serde_json::json!({}), None), (Some("gpt-6.3-astra".into()), Some("medium".into())));
    assert_eq!(codex(serde_json::json!({}), Some("gpt-6-luna")), (Some("gpt-6-luna".into()), Some("low".into())));
    assert_eq!(codex_default(&serde_json::Value::Null, &serde_json::Value::Null, None), (None, None));
}

fn codex_default(config: &serde_json::Value, models: &serde_json::Value, chosen: Option<&str>) -> (Option<String>, Option<String>) {
    let models = models.as_array().map(Vec::as_slice).unwrap_or_default();
    let text = |value: &serde_json::Value| value.as_str().filter(|text| !text.is_empty()).map(String::from);
    let model = chosen.map(String::from).or_else(|| text(&config["model"]))
        .or_else(|| models.iter().find(|m| m["isDefault"] == true).and_then(|m| text(&m["id"])));
    let effort = text(&config["model_reasoning_effort"])
        .or_else(|| models.iter().find(|m| text(&m["id"]) == model).and_then(|m| text(&m["defaultReasoningEffort"])));
    (model, effort)
}

fn same_claude_session(requested: Option<&str>, running: Option<&str>) -> bool {
    requested.is_some_and(|id| !id.is_empty() && Some(id) == running)
}

async fn close_claude(slot: &mut Option<ClaudeProc>) {
    if let Some(mut p) = slot.take() {
        #[cfg(unix)]
        if let Some(pid) = p.pid.filter(|pid| p.child.id().is_none() && children::group_left(*pid)) {
            kill_tree(pid);
        }
        stop_group(&mut p.child).await;
    }
}

type ClaudeSlot = std::sync::Arc<tokio::sync::Mutex<Option<ClaudeProc>>>;
#[derive(Default)]
pub struct ClaudeState {
    signins: Mutex<std::collections::HashMap<(bool, profiles::Profile), u64>>,
    slots: tokio::sync::Mutex<std::collections::HashMap<String, ClaudeSlot>>,
    follow_ups: Mutex<std::collections::HashMap<(String, String), tokio::sync::mpsc::Sender<ClaudeFollowUp>>>,
}

struct ClaudeFollowUp {
    stop: bool,
    id: String,
    text: String,
    reply: Option<tokio::sync::oneshot::Sender<bool>>,
}

impl Drop for ClaudeFollowUp {
    fn drop(&mut self) {
        if let Some(reply) = self.reply.take() {
            let _ = reply.send(false);
        }
    }
}

struct ClaudeInbox<'a> {
    state: &'a ClaudeState,
    key: (String, String),
    rx: tokio::sync::mpsc::Receiver<ClaudeFollowUp>,
}

impl Drop for ClaudeInbox<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.state.follow_ups.lock() {
            active.remove(&self.key);
        }
    }
}

const CLAUDE_UNCONFIRMED: &str = "Claude did not confirm the follow-up. Check the chat before sending it again.";

#[tauri::command]
async fn claude_follow_up(
    procs: tauri::State<'_, ClaudeState>,
    conv_id: String,
    run_id: String,
    follow_up_id: String,
    text: String,
) -> Result<bool, String> {
    tab_control::message_sent(&conv_id, &follow_up_id);
    procs.follow_up(conv_id, run_id, follow_up_id, text).await
}

#[tauri::command]
async fn claude_stop_task(
    procs: tauri::State<'_, ClaudeState>,
    conv_id: String,
    run_id: String,
    child: String,
) -> Result<bool, String> {
    if procs.dispatch(conv_id.clone(), run_id, child.clone(), String::new(), true).await? {
        return Ok(true);
    }
    procs.stop_idle(&conv_id, &child).await
}

#[tauri::command]
async fn claude_commands(procs: tauri::State<'_, ClaudeState>) -> Result<std::collections::HashMap<String, Option<HashSet<String>>>, String> {
    let slots = procs.slots.lock().await;
    Ok(slots.iter().filter_map(|(id, slot)| {
        let Ok(mut guard) = slot.try_lock() else { return Some((id.clone(), None)) };
        let p = guard.as_mut()?;
        Some((id.clone(), if p.woke() { None } else { Some(p.open_commands()) }))
    }).collect())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WokenClaude {
    conv_id: String,
    model: String,
    effort: String,
    permission_mode: String,
    alter_profile: profiles::Profile,
    api_key: bool,
}

#[tauri::command]
async fn claude_woken(procs: tauri::State<'_, ClaudeState>) -> Result<Vec<WokenClaude>, String> {
    let slots = procs.slots.lock().await;
    Ok(slots.iter().filter_map(|(id, slot)| {
        let mut guard = slot.try_lock().ok()?;
        let p = guard.as_mut()?;
        p.woke().then(|| WokenClaude {
            conv_id: id.clone(),
            model: p.model.clone(),
            effort: p.effort.clone(),
            permission_mode: p.perm.clone(),
            alter_profile: p.alter_profile,
            api_key: !p.api_key.is_empty(),
        })
    }).collect())
}

#[tauri::command]
async fn claude_wake<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    conv_id: String,
    run_id: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<bool, String> {
    let slot = app.state::<ClaudeState>().slot(&conv_id).await;
    let mut guard = slot.lock_owned().await;
    if !guard.as_mut().is_some_and(ClaudeProc::woke) {
        return Err("Claude is not working in this chat.".into());
    }
    let alter_profile = guard.as_ref().map(|p| p.alter_profile).unwrap_or_default();
    let started = app.state::<local_runs::Registry>().start(&conv_id, &run_id, "claude", alter_profile, on_chunk);
    if !started.as_ref().is_ok_and(|run| !run.interrupt_requested()) {
        close_claude(&mut guard).await;
    }
    let run = started?;
    let on_chunk = run.clone();
    run.execute(async move {
        let _awake = awake::chat_job(&conv_id);
        let cancel = app.state::<ChatCancel>();
        let stop = LocalTurnCancel::new(&cancel, &conv_id, &run_id);
        app.state::<AskReplies>().take(&conv_id);
        let mut mcp = guard.as_ref().and_then(|p| serde_json::from_str(&p.mcp).ok());
        prepare_browser(&mut mcp, &stop, &on_chunk).await;
        claude_turn(&app, &mut guard, ClaudeTurn::default(), &conv_id, &run_id, &stop, &on_chunk).await
    }).await
}

#[derive(Default)]
pub struct AskReplies(Mutex<std::collections::HashMap<String, Vec<String>>>);

impl AskReplies {
    fn push(&self, conv_id: &str, line: String) {
        if let Ok(mut m) = self.0.lock() {
            m.entry(conv_id.to_string()).or_default().push(line);
        }
    }
    fn take(&self, conv_id: &str) -> Vec<String> {
        self.0.lock().ok().and_then(|mut m| m.remove(conv_id)).unwrap_or_default()
    }
}

// Upper bound on idle warm processes; the least recently used idle one is killed
// when a new conversation needs a slot beyond this.
const MAX_WARM_PROCS: usize = 4;
const WARM_IDLE: std::time::Duration = std::time::Duration::from_secs(30 * 60);

impl ClaudeState {
    fn signins(&self, codex: bool, alter_profile: profiles::Profile) -> u64 {
        self.signins.lock().unwrap_or_else(|e| e.into_inner()).get(&(codex, alter_profile)).copied().unwrap_or(0)
    }

    pub(crate) fn app_signins_changed(&self, codex: bool, alter_profile: profiles::Profile) {
        *self.signins.lock().unwrap_or_else(|e| e.into_inner()).entry((codex, alter_profile)).or_default() += 1;
    }

    fn inbox(&self, conv_id: &str, run_id: String) -> ClaudeInbox<'_> {
        let (tx, rx) = tokio::sync::mpsc::channel(16);
        let key = (conv_id.to_string(), run_id);
        if let Ok(mut active) = self.follow_ups.lock() {
            active.insert(key.clone(), tx);
        }
        ClaudeInbox { state: self, key, rx }
    }

    async fn follow_up(&self, conv_id: String, run_id: String, id: String, text: String) -> Result<bool, String> {
        self.dispatch(conv_id, run_id, id, text, false).await
    }

    async fn dispatch(&self, conv_id: String, run_id: String, id: String, text: String, stop: bool) -> Result<bool, String> {
        let tx = self.follow_ups.lock().ok().and_then(|m| m.get(&(conv_id, run_id)).cloned());
        let Some(tx) = tx else { return Ok(false) };
        if (!stop && text.trim().is_empty()) || id.is_empty() {
            return Ok(false);
        }
        let (reply, result) = tokio::sync::oneshot::channel();
        if tx.try_send(ClaudeFollowUp { id, text, stop, reply: Some(reply) }).is_err() {
            return Ok(false);
        }
        match tokio::time::timeout(std::time::Duration::from_secs(10), result).await {
            Ok(Ok(written)) => Ok(written),
            _ if stop => Err("Claude did not confirm the stop request.".into()),
            _ => Err(CLAUDE_UNCONFIRMED.to_string()),
        }
    }

    async fn slot(&self, conv_id: &str) -> ClaudeSlot {
        let mut map = self.slots.lock().await;
        map.entry(conv_id.to_string()).or_default().clone()
    }

    pub(crate) async fn close_idle(&self, codex: bool) -> bool {
        let slots: Vec<ClaudeSlot> = self.slots.lock().await.values().cloned().collect();
        let mut idle = Vec::new();
        for slot in &slots {
            let Ok(mut guard) = slot.try_lock() else { continue };
            if let Some(p) = guard.as_mut().filter(|p| p.codex.is_some() == codex) {
                if p.working() {
                    return false;
                }
                idle.push(guard);
            }
        }
        for mut guard in idle {
            close_claude(&mut guard).await;
        }
        true
    }

    async fn close_stale(&self) {
        let slots: Vec<ClaudeSlot> = self.slots.lock().await.values().cloned().collect();
        for slot in slots {
            if let Ok(mut guard) = slot.try_lock() {
                if guard.as_mut().is_some_and(|p| {
                    (p.last_used.elapsed() >= WARM_IDLE && !p.working()) || p.codex.as_ref().is_some_and(CodexThread::continued_elsewhere)
                }) {
                    close_claude(&mut guard).await;
                }
            }
        }
    }

    // Kill the oldest idle process(es) so at most MAX_WARM_PROCS stay warm.
    // A slot mid-turn holds its own lock and is never touched here.
    async fn evict_idle(&self, keep: &str) {
        let map = self.slots.lock().await;
        let mut idle: Vec<(std::time::Instant, ClaudeSlot)> = Vec::new();
        let mut live = 0usize;
        for (id, slot) in map.iter() {
            if id == keep {
                live += 1;
                continue;
            }
            match slot.try_lock() {
                Ok(mut g) => {
                    if let Some(p) = g.as_mut() {
                        live += 1;
                        if !p.working() {
                            idle.push((p.last_used, slot.clone()));
                        }
                    }
                }
                Err(_) => live += 1,
            }
        }
        if live <= MAX_WARM_PROCS {
            return;
        }
        idle.sort_by_key(|(t, _)| *t);
        for (_, slot) in idle.into_iter().take(live - MAX_WARM_PROCS) {
            if let Ok(mut g) = slot.try_lock() {
                if !g.as_mut().is_some_and(ClaudeProc::working) {
                    close_claude(&mut g).await;
                }
            }
        }
    }

    pub fn waking(&self) -> bool {
        self.slots.try_lock().map_or(true, |slots| {
            slots.values().any(|slot| slot.try_lock().map_or(true, |mut g| g.as_mut().is_some_and(ClaudeProc::working)))
        })
    }

    async fn stop_idle(&self, conv_id: &str, child: &str) -> Result<bool, String> {
        use tokio::io::AsyncWriteExt;
        const UNCONFIRMED: &str = "Claude did not confirm the stop request.";
        let Some(slot) = self.slots.lock().await.get(conv_id).cloned() else { return Ok(false) };
        let Ok(mut guard) = tokio::time::timeout(std::time::Duration::from_secs(1), slot.lock()).await else { return Ok(false) };
        let Some(p) = guard.as_mut() else { return Ok(false) };
        if !p.open_commands().contains(child) {
            return Ok(false);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let line = stop_task(&id, child);
        let write = async {
            p.stdin.write_all(line.as_bytes()).await?;
            p.stdin.flush().await
        };
        if !matches!(tokio::time::timeout(std::time::Duration::from_secs(5), write).await, Ok(Ok(()))) {
            return Err(UNCONFIRMED.into());
        }
        let answer = p.answer(&id, 10, || false).await;
        if answer.is_null() {
            return Err(UNCONFIRMED.into());
        }
        if answer["subtype"] != "success" {
            return Ok(false);
        }
        p.open = p.open_commands();
        p.open.remove(child);
        p.held.retain(|line| !serde_json::from_str::<serde_json::Value>(line).is_ok_and(|v| {
            v["subtype"] == "background_tasks_changed" || v["task_id"] == child
        }));
        Ok(true)
    }

    async fn close(&self, conv_id: &str) {
        let slot = { self.slots.lock().await.remove(conv_id) };
        if let Some(slot) = slot {
            let mut guard = slot.lock().await;
            close_claude(&mut guard).await;
        }
    }
}

// Soft interrupt: ask the running turn to stop at the CLI's next boundary. The
// process and its session survive, so the next message continues with full context.
#[tauri::command]
fn agent_reply(registry: tauri::State<'_, local_runs::Registry>, replies: tauri::State<'_, AskReplies>, conv_id: String, message: serde_json::Value) {
    registry.answered(&conv_id, &message);
    replies.push(&conv_id, message.to_string());
}

#[tauri::command]
fn claude_interrupt(registry: tauri::State<'_, local_runs::Registry>, conv_id: String, run_id: String) {
    tab_control::stopped(&conv_id);
    registry.stop(&conv_id, Some(&run_id), Some("claude"));
}

#[tauri::command]
async fn claude_close(
    registry: tauri::State<'_, local_runs::Registry>,
    cancel: tauri::State<'_, ChatCancel>,
    procs: tauri::State<'_, ClaudeState>,
    conv_id: String,
) -> Result<(), String> {
    registry.stop(&conv_id, None, None);
    cancel.request(&conv_id);
    procs.close(&conv_id).await;
    tauri::async_runtime::spawn_blocking(move || previews::stop_chat(&conv_id)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn cancel_chat(registry: tauri::State<'_, local_runs::Registry>, state: tauri::State<ChatCancel>, id: String, run_id: Option<String>) {
    tab_control::stopped(&id);
    if let Some(run_id) = run_id.as_deref() { registry.stop(&id, Some(run_id), None); }
    state.request(run_id.as_deref().unwrap_or(&id));
}

#[tauri::command]
fn codex_interrupt(registry: tauri::State<'_, local_runs::Registry>, conv_id: String, run_id: String) {
    tab_control::stopped(&conv_id);
    registry.stop(&conv_id, Some(&run_id), Some("codex"));
}

#[derive(Debug, PartialEq)]
enum ChatEvent {
    Idle,
    Progress,
    Closing,
    Finished,
}

fn chat_event(line: &str) -> ChatEvent {
    let event = line.trim();
    let data = event.strip_prefix("data:").map(str::trim).unwrap_or(event);
    if data == "[DONE]" {
        return ChatEvent::Finished;
    }
    if !data.starts_with('{') {
        return ChatEvent::Idle;
    }
    let Ok(response) = serde_json::from_str::<serde_json::Value>(data) else {
        return ChatEvent::Idle;
    };
    let choice = &response["choices"][0];
    if response["type"] == "error"
        || !response["error"].is_null()
        || !choice["error"].is_null()
        || choice["message"].is_object()
    {
        return ChatEvent::Finished;
    }
    if choice["finish_reason"].as_str().is_some_and(|reason| !reason.is_empty()) {
        return ChatEvent::Closing;
    }
    if choice["delta"].as_object().is_some_and(|delta| {
        delta.values().any(|v| !v.is_null() && v != "")
    }) {
        return ChatEvent::Progress;
    }
    ChatEvent::Idle
}

fn error_body(text: &str, key: &str, most: usize) -> String {
    let key = key.trim();
    if key.len() < 16 { return error_text(text, most, 3); }
    error_text(&text.replace(key, "[API key]"), most, 3)
}

fn error_text(text: &str, most: usize, deep: u8) -> String {
    if deep == 0 || text.chars().nth(most).is_none() { return text.chars().take(most).collect(); }
    let short = |value: &serde_json::Value| match value {
        serde_json::Value::String(text) if !text.is_empty() => Some(error_text(text, most, deep - 1).into()),
        serde_json::Value::Number(_) => Some(value.clone()),
        _ => None,
    };
    let pick = |from: &serde_json::Value| ["message", "detail", "title", "error_description", "reason", "param", "type", "code", "status"].into_iter()
        .filter_map(|key| Some((key.to_owned(), short(from.get(key)?)?))).collect::<serde_json::Map<_, _>>();
    let said = |map: &serde_json::Map<String, serde_json::Value>| map.contains_key("message") || map.contains_key("detail");
    let body: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let first = body.get(0).unwrap_or(&body);
    let mut out = pick(first);
    if let Some(error) = first.get("error") {
        let mut inner = pick(error);
        let raw = error.pointer("/metadata/raw").map(|raw| if raw.is_object() { raw.to_string().into() } else { raw.clone() });
        if let Some(raw) = raw.as_ref().and_then(short) {
            inner.insert("metadata".into(), serde_json::json!({ "raw": raw }));
        }
        if let Some(text) = short(error) {
            out.insert("error".into(), text);
        } else if !inner.is_empty() && (said(&out) || said(&inner) || inner.contains_key("metadata")) {
            out.insert("error".into(), inner.into());
        }
    }
    if said(&out) || out.contains_key("error") { return serde_json::Value::from(out).to_string(); }
    text.chars().take(most).collect()
}

#[test]
fn a_long_provider_error_keeps_its_sentence_only() {
    let long = "payment context window 404 ".repeat(60);
    let read = |body: serde_json::Value| error_body(&body.to_string(), "", 400);
    let echoed = read(serde_json::json!({"error": {"details": long, "message": "Your balance is too low.", "code": 402}}));
    assert_eq!(serde_json::from_str::<serde_json::Value>(&echoed).unwrap(), serde_json::json!({"error": {"message": "Your balance is too low.", "code": 402}}));
    assert!(read(serde_json::json!({"error": {"message": "Not supported.", "param": "reasoning_effort", "input": long}})).contains("reasoning_effort"));
    let raw = serde_json::json!({"error": {"message": "Bad model", "input": long}}).to_string();
    let nested = read(serde_json::json!([{"error": {"message": "Provider returned error", "metadata": {"raw": raw}}}]));
    assert!(nested.contains("Bad model") && !nested.contains("payment"));
    assert_eq!(read(serde_json::json!({"detail": [{"input": long}]})).chars().count(), 400);
    assert_eq!(error_body(&long, "", 400).chars().count(), 400);
    assert_eq!(error_body("short", "", 400), "short");
    let deep = (0..12).fold(long, |text, _| serde_json::json!({"message": text}).to_string().replace("\\\"", "\\u0022").replace("\\\\", "\\u005c"));
    assert!(error_body(&deep, "", 400).len() < 2000);
    assert_eq!(error_body("Bad key example-key-000000", "example-key-000000", 400), "Bad key [API key]");
}

#[tauri::command]
async fn stream_chat(
    state: tauri::State<'_, ChatCancel>,
    id: String,
    url: String,
    api_key: String,
    body: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    let _awake = awake::job();
    use futures_util::StreamExt;
    state.clear(&id);
    let (client, api_key) = credentials::provider(api_key, &url).await?;
    let request = async {
        let resp = with_api_key(client.post(&url), &api_key)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        if !status.is_success() {
            let wait = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()?.parse::<u32>().ok())
                .map(|s| format!(" Retry after {s}s.")).unwrap_or_default();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("HTTP {} — {}{wait}", status.as_u16(), error_body(&text, &api_key, if status.as_u16() == 429 { 2000 } else { 400 })));
        }
        Ok(resp)
    };
    let response = tokio::time::timeout(std::time::Duration::from_secs(120), request);
    tokio::pin!(response);
    let resp = loop {
        tokio::select! {
            result = &mut response => break result.map_err(|_| "Timed out waiting for the model to respond.")??,
            _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                if state.is_cancelled(&id) {
                    return Ok(());
                }
            }
        }
    };
    let mut stream = resp.bytes_stream();
    let mut buffer = Vec::<u8>::new();
    let mut last_event = std::time::Instant::now();
    let mut closing = None;
    loop {
        if state.is_cancelled(&id) {
            break;
        }
        if closing.is_some_and(|at: std::time::Instant| at.elapsed() > std::time::Duration::from_secs(2)) {
            return Ok(());
        }
        if last_event.elapsed() > std::time::Duration::from_secs(180) {
            return Err("No response from the model (timed out after 180s without a data event).".into());
        }
        let next = match tokio::time::timeout(std::time::Duration::from_millis(100), stream.next()).await {
            Ok(c) => c,
            Err(_) => continue,
        };
        let chunk = match next {
            Some(c) => c,
            None => break,
        };
        let bytes = match chunk {
            Ok(bytes) => bytes,
            Err(_) if closing.is_some() => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        let previous_len = buffer.len();
        buffer.extend_from_slice(&bytes);
        let mut start = 0;
        for (i, byte) in buffer.iter().enumerate().skip(previous_len) {
            if *byte == b'\n' {
                let line = String::from_utf8_lossy(&buffer[start..=i]).into_owned();
                let event = chat_event(&line);
                let _ = on_chunk.send(line);
                match event {
                    ChatEvent::Finished => return Ok(()),
                    ChatEvent::Closing => closing = closing.or(Some(std::time::Instant::now())),
                    ChatEvent::Progress => last_event = std::time::Instant::now(),
                    ChatEvent::Idle => {}
                }
                start = i + 1;
            }
        }
        buffer.drain(..start);
    }
    if !buffer.is_empty() {
        let _ = on_chunk.send(String::from_utf8_lossy(&buffer).into_owned());
    }
    Ok(())
}

// ---- Claude Code (local) mode ---------------------------------------------
// Drives the locally-installed `claude` CLI in headless mode so Alter can use
// the user's Claude Code subscription as a backend. Only ever runs the `claude`
// binary with fixed flags — never an arbitrary shell command.

#[tauri::command]
async fn app_update() -> serde_json::Value {
    tokio::task::spawn_blocking(bridge::self_update).await.unwrap_or_else(|e| serde_json::json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
fn app_version_info() -> serde_json::Value {
    let root = bridge::repo_root();
    let releases = updater::use_releases();
    let auto = updater::signed::supported();
    let head = if releases {
        String::new()
    } else {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["log", "-1", "--format=%h %cr"])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    };
    serde_json::json!({
        "root": if releases { String::new() } else { root.display().to_string() },
        "head": head,
        "version": env!("CARGO_PKG_VERSION"),
        "releases": releases && !auto,
        "autoSupported": auto,
        "windows": cfg!(windows),
        "debPackage": cfg!(target_arch = "x86_64") && updater::signed::deb_package(),
        "autoEnabled": updater::signed::enabled(),
    })
}

#[tauri::command]
fn claude_mcp_servers() -> Vec<serde_json::Value> {
    let Ok(home) = std::env::var("HOME") else { return Vec::new() };
    let Ok(raw) = std::fs::read_to_string(std::path::Path::new(&home).join(".claude.json")) else { return Vec::new() };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else { return Vec::new() };
    claude_servers(&v)
}

fn claude_servers(config: &serde_json::Value) -> Vec<serde_json::Value> {
    let keys = |values: &serde_json::Value| values.as_object().map(|v| v.keys().cloned().collect::<Vec<_>>());
    config["mcpServers"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, s)| match (s["url"].as_str(), s["command"].as_str()) {
            (Some(url), _) if s["type"] == "sse" => serde_json::json!({ "name": name, "what": url }),
            (Some(url), _) => serde_json::json!({ "name": name, "what": url, "url": url, "keys": keys(&s["headers"]) }),
            (_, command) => {
                let command = command.unwrap_or_default();
                serde_json::json!({ "name": name, "what": command.rsplit('/').next().unwrap_or(command), "command": command, "args": s["args"], "keys": keys(&s["env"]) })
            }
        })
        .collect()
}

#[test]
fn claude_servers_are_listed_without_their_secret_values() {
    let config = serde_json::json!({ "mcpServers": {
        "local": { "command": "/usr/bin/npx", "args": ["-y", "a b"], "env": { "TOKEN": "hidden-value" } },
        "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "hidden-value" } },
        "old": { "type": "sse", "url": "https://example.com/sse", "headers": { "Authorization": "hidden-value" } },
    } });
    let listed = claude_servers(&config);
    assert!(!serde_json::to_string(&listed).unwrap().contains("hidden-value"));
    let by = |name: &str| listed.iter().find(|s| s["name"] == name).unwrap();
    assert_eq!((&by("local")["what"], &by("local")["args"][1], &by("local")["keys"][0]), (&"npx".into(), &"a b".into(), &"TOKEN".into()));
    assert_eq!(by("remote")["keys"][0], "Authorization");
    assert!(by("old")["url"].is_null());
}

#[cfg(target_os = "macos")]
#[link(name = "Speech", kind = "framework")]
extern "C" {}

#[cfg(target_os = "macos")]
fn speech_text(s: *mut objc2::runtime::AnyObject) -> String {
    use objc2::msg_send;
    if s.is_null() {
        return String::new();
    }
    unsafe {
        let p: *const std::os::raw::c_char = msg_send![s, UTF8String];
        if p.is_null() {
            String::new()
        } else {
            std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }
}

#[cfg(target_os = "macos")]
#[link(name = "AVFAudio", kind = "framework")]
extern "C" {}

#[cfg(target_os = "macos")]
struct Dictation {
    session: u64,
    request: *mut objc2::runtime::AnyObject,
    task: *mut objc2::runtime::AnyObject,
    format: *mut objc2::runtime::AnyObject,
    ended: bool,
}
#[cfg(target_os = "macos")]
unsafe impl Send for Dictation {}
#[cfg(target_os = "macos")]
impl Drop for Dictation {
    fn drop(&mut self) {
        for object in [self.request, self.task, self.format] {
            unsafe { objc2::ffi::objc_release(object) };
        }
    }
}

#[cfg(target_os = "macos")]
static RECOGNIZER: std::sync::Mutex<Option<(String, usize)>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
static DICTATION: std::sync::Mutex<Option<Dictation>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn speech_authorized() -> bool {
    use block2::RcBlock;
    use objc2::runtime::AnyClass;
    use objc2::{class, msg_send};
    let cls: &AnyClass = class!(SFSpeechRecognizer);
    unsafe {
        let status: isize = msg_send![cls, authorizationStatus];
        if status != 0 {
            return status == 3;
        }
        let (tx, rx) = std::sync::mpsc::channel::<isize>();
        let block = RcBlock::new(move |s: isize| {
            let _ = tx.send(s);
        });
        let _: () = msg_send![cls, requestAuthorization: &*block];
        rx.recv_timeout(std::time::Duration::from_secs(120)).unwrap_or(0) == 3
    }
}

#[tauri::command]
async fn dictation_start(app: tauri::AppHandle, session: u64, sample_rate: f64, words: Vec<String>, language: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !tokio::task::spawn_blocking(speech_authorized).await.map_err(|e| e.to_string())? {
            return Err("SPEECH_DENIED".into());
        }
        use block2::RcBlock;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{class, msg_send};
        use tauri::Emitter;
        unsafe {
            let mut shared = RECOGNIZER.lock().unwrap_or_else(|e| e.into_inner());
            {
                let mut current = DICTATION.lock().unwrap_or_else(|e| e.into_inner());
                if current.as_ref().is_some_and(|d| d.session > session) {
                    return Ok(());
                }
                if let Some(old) = current.take() {
                    let _: () = msg_send![old.task, cancel];
                }
            }
            let wanted = language.clone().unwrap_or_else(dictation::system_language);
            if shared.as_ref().is_some_and(|(kept, _)| *kept != wanted) {
                if let Some((_, old)) = shared.take() {
                    objc2::ffi::objc_release(old as *mut AnyObject);
                }
            }
            let recognizer = match &*shared {
                Some((_, kept)) => *kept as *mut AnyObject,
                None => dictation::new_recognizer(language.as_deref()),
            };
            if recognizer.is_null() {
                return Err("Speech recognition does not support this language. Choose another one in Settings, General, Dictation language.".into());
            }
            *shared = Some((wanted, recognizer as usize));
            let available: Bool = msg_send![recognizer, isAvailable];
            if !available.as_bool() {
                return Err("Speech recognition is not available right now. Check the internet connection, or turn on dictation in System Settings, Keyboard.".into());
            }
            let request: *mut AnyObject = msg_send![class!(SFSpeechAudioBufferRecognitionRequest), new];
            let _: () = msg_send![request, setShouldReportPartialResults: Bool::YES];
            let punctuates: Bool = msg_send![request, respondsToSelector: objc2::sel!(setAddsPunctuation:)];
            if punctuates.as_bool() {
                let _: () = msg_send![request, setAddsPunctuation: Bool::YES];
            }
            dictation::expect_words(request, &words);
            let fmt_alloc: *mut AnyObject = msg_send![class!(AVAudioFormat), alloc];
            let format: *mut AnyObject = msg_send![fmt_alloc, initStandardFormatWithSampleRate: sample_rate, channels: 1u32];
            let heard = std::sync::Mutex::new(dictation::Heard::default());
            let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                if !result.is_null() {
                    let best: *mut AnyObject = msg_send![result, bestTranscription];
                    let text: *mut AnyObject = msg_send![best, formattedString];
                    let fin: Bool = msg_send![result, isFinal];
                    let segments: *mut AnyObject = msg_send![best, segments];
                    let first: *mut AnyObject = msg_send![segments, firstObject];
                    let last: *mut AnyObject = msg_send![segments, lastObject];
                    let (start, end) = if last.is_null() { (0.0, 0.0) } else {
                        let start: f64 = msg_send![first, timestamp];
                        let at: f64 = msg_send![last, timestamp];
                        let length: f64 = msg_send![last, duration];
                        (start, at + length)
                    };
                    let text = heard.lock().unwrap_or_else(|e| e.into_inner()).add(speech_text(text), start, end);
                    let _ = app.emit("alter://dictation", serde_json::json!({ "session": session, "text": text, "final": fin.as_bool() }));
                } else if !error.is_null() {
                    let desc: *mut AnyObject = msg_send![error, localizedDescription];
                    let domain: *mut AnyObject = msg_send![error, domain];
                    let code: isize = msg_send![error, code];
                    let nothing = speech_text(domain) == "kAFAssistantErrorDomain" && matches!(code, 216 | 1110);
                    let _ = app.emit("alter://dictation", serde_json::json!({ "session": session, "error": speech_text(desc), "nothing": nothing, "final": true }));
                }
            });
            let task = objc2::rc::autoreleasepool(|_| {
                let task: *mut AnyObject = msg_send![recognizer, recognitionTaskWithRequest: request, resultHandler: &*handler];
                objc2::ffi::objc_retain(task)
            });
            *DICTATION.lock().unwrap_or_else(|e| e.into_inner()) = Some(Dictation { session, request, task, format, ended: false });
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, session, sample_rate, language);
        dictation::set_words(words);
        dictation::recognizer().map(|_| ())
    }
}

#[tauri::command]
fn dictation_feed(session: u64, samples: Vec<f32>) {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let guard = DICTATION.lock().unwrap_or_else(|e| e.into_inner());
        let Some(d) = guard.as_ref().filter(|d| d.session == session && !d.ended) else { return };
        if samples.is_empty() {
            return;
        }
        let n = samples.len() as u32;
        let alloc: *mut AnyObject = msg_send![objc2::class!(AVAudioPCMBuffer), alloc];
        let buf: *mut AnyObject = msg_send![alloc, initWithPCMFormat: d.format, frameCapacity: n];
        if buf.is_null() {
            return;
        }
        let _: () = msg_send![buf, setFrameLength: n];
        let channels: *const *mut f32 = msg_send![buf, floatChannelData];
        if !channels.is_null() {
            std::ptr::copy_nonoverlapping(samples.as_ptr(), *channels, samples.len());
            let _: () = msg_send![d.request, appendAudioPCMBuffer: buf];
        }
        objc2::ffi::objc_release(buf);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (session, samples);
}

#[tauri::command]
fn dictation_stop(session: u64, cancel: bool) {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::msg_send;
        let mut current = DICTATION.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(d) = current.as_mut().filter(|d| d.session == session) {
            if cancel {
                let _: () = msg_send![d.task, cancel];
                *current = None;
            } else if !d.ended {
                d.ended = true;
                let _: () = msg_send![d.request, endAudio];
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (session, cancel);
}

#[tauri::command]
fn open_privacy_settings(pane: String) -> Result<(), String> {
    let anchor = if pane == "speech" { "Privacy_SpeechRecognition" } else { "Privacy_Microphone" };
    std::process::Command::new("open")
        .arg(format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"))
        .spawn()
        .map(reap)
        .map_err(|e| e.to_string())
}

fn reap(mut child: std::process::Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}
fn external_url(raw: &str) -> Result<reqwest::Url, String> {
    let invalid = "Only valid web and mail links can be opened.";
    if raw.chars().any(char::is_control) || raw.contains('\\') {
        return Err(invalid.into());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| invalid)?;
    if url.scheme() == "mailto" && !url.has_host() && url.path().contains('@') {
        let safe = url.as_str().replace('"', "%22").replace(' ', "%20").replace('<', "%3C").replace('>', "%3E");
        return reqwest::Url::parse(&safe).map_err(|_| invalid.into());
    }
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() || !raw.contains("://")
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err(invalid.into());
    }
    Ok(url)
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    open_default(external_url(&url)?.as_str().as_ref())
}

fn open_default(target: &std::ffi::OsStr) -> Result<(), String> {
    #[cfg(unix)]
    std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" })
        .arg(target)
        .spawn()
        .map(reap)
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let wide: Vec<u16> = target.encode_wide().chain([0]).collect();
        let result = unsafe { ShellExecuteW(null_mut(), null(), wide.as_ptr(), null(), null(), SW_SHOWNORMAL) };
        if result as isize <= 32 {
            return Err("Could not open this with the default app.".into());
        }
    }
    Ok(())
}

// If the working folder is a git repo with an open PR for the current branch,
// return its {number,title,url} JSON via `gh`, or an empty string without a PR.
#[tauri::command]
async fn git_pr(cwd: String) -> Result<String, String> {
    use std::process::Command;
    if cwd.is_empty() {
        return Ok(String::new());
    }
    // `gh` is a network call. A sync command runs on the main thread, which
    // freezes the window until it answers, so the work goes to a blocking task.
    tauri::async_runtime::spawn_blocking(move || {
    let out = run_within(Command::new("gh")
        .args(["pr", "view", "--json", "number,title,url"])
        .current_dir(&cwd), bridge::CLI_SECS);
    match out {
        Ok(o) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()),
        Ok(o) => {
            let error = String::from_utf8_lossy(&o.stderr).trim().to_string();
            let none = ["no pull requests found", "not on any branch"].iter().any(|text| error.contains(text));
            if none { Ok(String::new()) } else { Err(error) }
        }
        Err(e) => Err(e.to_string()),
    }
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

fn check_events(v: &serde_json::Value) -> (usize, usize, usize, Vec<String>) {
    let (mut pass, mut fail, mut pend) = (0, 0, 0);
    let mut events = Vec::new();
    for c in v["statusCheckRollup"].as_array().into_iter().flatten() {
        let verdict = c["conclusion"].as_str().or_else(|| c["state"].as_str()).unwrap_or("");
        match verdict {
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => pass += 1,
            "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" => {
                fail += 1;
                events.push(serde_json::json!([
                    "check", v["headRefOid"], c["name"], c["context"],
                    c["detailsUrl"], c["targetUrl"], c["completedAt"], c["createdAt"], verdict
                ]).to_string());
            },
            _ => pend += 1,
        }
    }
    (pass, fail, pend, events)
}

fn conflict_event(pr: &serde_json::Value, head: &serde_json::Value) -> Option<String> {
    (pr["mergeable"] == "CONFLICTING" && head.is_string()).then(|| serde_json::json!(["conflict", head]).to_string())
}

#[test]
fn a_conflict_is_one_event_for_each_head_commit() {
    let event = |state: &str, head: &str| conflict_event(&serde_json::json!({ "mergeable": state }), &serde_json::json!(head));
    assert!(event("CONFLICTING", "a").is_some());
    assert_eq!(event("CONFLICTING", "a"), event("CONFLICTING", "a"));
    assert_ne!(event("CONFLICTING", "a"), event("CONFLICTING", "b"));
    assert!(event("UNKNOWN", "a").is_none() && event("MERGEABLE", "a").is_none());
    assert!(conflict_event(&serde_json::Value::Null, &serde_json::json!("a")).is_none());
}

fn check_word(pass: usize, fail: usize, pend: usize) -> &'static str {
    if fail > 0 {
        "failing"
    } else if pend > 0 {
        "pending"
    } else if pass > 0 {
        "passing"
    } else {
        "none"
    }
}

fn gh_view(kind: &str, repo: &str, num: &str, fields: &str, seconds: u64) -> Result<serde_json::Value, String> {
    let out = run_within(std::process::Command::new("gh").args([kind, "view", num, "-R", repo, "--json", fields]), seconds)
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Install the GitHub CLI to see details here." } else { "GitHub did not answer in time." })?;
    if !out.status.success() {
        let said = String::from_utf8_lossy(&out.stderr);
        return Err(if said.contains("gh auth login") {
            "Sign in to the GitHub CLI to see details here."
        } else {
            "Could not load this from GitHub."
        }.into());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}

#[tauri::command]
async fn link_preview(repo: String, number: String, pull: bool) -> Result<serde_json::Value, String> {
    if !bridge::valid_pr(&repo, &number) {
        return Err("This is not a pull request or issue link.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        const ISSUE: &str = "title,state,author,createdAt,url";
        let repo = format!("github.com/{repo}");
        let mut v = if pull { serde_json::Value::Null } else { gh_view("issue", &repo, &number, ISSUE, 15)? };
        let pull = pull || v["url"].as_str().is_some_and(|url| url.contains("/pull/"));
        if pull {
            v = gh_view("pr", &repo, &number, &format!("{ISSUE},isDraft,additions,deletions,statusCheckRollup"), 15)?;
        }
        let (pass, fail, pend, _) = check_events(&v);
        Ok(serde_json::json!({
            "pull": pull,
            "title": v["title"],
            "state": v["state"],
            "isDraft": v["isDraft"] == true,
            "author": v["author"]["login"],
            "createdAt": v["createdAt"],
            "additions": v["additions"],
            "deletions": v["deletions"],
            "ci": check_word(pass, fail, pend),
        }))
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

// Metadata for the PR chips above the composer: one `gh pr view` per ref
// ("owner/repo#123"), with the check rollup folded into a single word. A ref that
// gh can't read (deleted, no access, gh missing) comes back with the reason only.
#[tauri::command]
async fn pr_meta(refs: Vec<String>) -> Vec<serde_json::Value> {
    use std::process::Command;
    // Two `gh` calls per PR: off the main thread, or the window stops painting
    // for as long as GitHub takes to answer.
    tauri::async_runtime::spawn_blocking(move || {
    refs.iter()
        .take(12)
        .filter_map(|r| {
            let (repo, num) = r.split_once('#')?;
            let v = gh_view("pr", repo, num, "number,title,headRefName,headRefOid,additions,deletions,state,isDraft,url,statusCheckRollup,reviewDecision", bridge::CLI_SECS);
            let v = match v {
                Ok(v) => v,
                Err(error) => return Some(serde_json::json!({ "key": r, "error": error })),
            };
            let (pass, fail, pend, mut events) = check_events(&v);
            let mut threads = 0;
            let mut feedback_ok = false;
            let mut conflicts = false;
            let (owner, name) = repo.split_once('/').unwrap_or(("", ""));
            if v["state"] == "OPEN" {
                if let Ok(t) = run_within(Command::new("gh")
                    .args([
                        "api", "graphql", "-f", &format!("o={owner}"), "-f", &format!("r={name}"),
                        "-F", &format!("n={num}"), "-f",
                        "query=query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ pullRequest(number:$n){
                          mergeable
                          comments(last:100){nodes{id updatedAt viewerDidAuthor authorAssociation}}
                          reviews(last:100){nodes{id updatedAt viewerDidAuthor authorAssociation state bodyText}}
                          reviewThreads(last:100){nodes{isResolved isOutdated comments(last:1){nodes{id updatedAt viewerDidAuthor authorAssociation}}}}
                        } } }",
                    ]), bridge::CLI_SECS)
                {
                    if t.status.success() {
                        if let Ok(result) = serde_json::from_slice::<serde_json::Value>(&t.stdout) {
                            let pr = &result["data"]["repository"]["pullRequest"];
                            feedback_ok = pr.is_object() && result["errors"].is_null();
                            let conflict = conflict_event(pr, &v["headRefOid"]);
                            conflicts = conflict.is_some();
                            events.extend(conflict);
                            let mut record = |c: &serde_json::Value| {
                                let trusted = matches!(c["authorAssociation"].as_str(), Some("OWNER" | "MEMBER" | "COLLABORATOR"));
                                if trusted && c["viewerDidAuthor"] == false && c["id"].is_string() {
                                    events.push(format!("{}:{}", c["id"], c["updatedAt"]));
                                }
                            };
                            for c in pr["comments"]["nodes"].as_array().into_iter().flatten() {
                                record(c);
                            }
                            for c in pr["reviews"]["nodes"].as_array().into_iter().flatten() {
                                if c["state"] == "CHANGES_REQUESTED" || (c["state"] == "COMMENTED" && !c["bodyText"].as_str().unwrap_or("").trim().is_empty()) {
                                    record(c);
                                }
                            }
                            for thread in pr["reviewThreads"]["nodes"].as_array().into_iter().flatten() {
                                if thread["isResolved"] == false && thread["isOutdated"] == false {
                                    threads += 1;
                                    record(&thread["comments"]["nodes"][0]);
                                }
                            }
                        }
                    }
                }
            }
            let ci = check_word(pass, fail, pend);
            Some(serde_json::json!({
                "key": r,
                "repo": repo,
                "number": v["number"],
                "title": v["title"],
                "branch": v["headRefName"],
                "headSha": v["headRefOid"],
                "reviewDecision": v["reviewDecision"],
                "additions": v["additions"],
                "deletions": v["deletions"],
                "state": v["state"],
                "isDraft": v["isDraft"],
                "url": v["url"],
                "ci": ci,
                "ciPassed": pass,
                "ciTotal": pass + fail + pend,
                "threads": threads,
                "events": events,
                "feedbackOk": feedback_ok,
                "conflicts": conflicts,
            }))
        })
        .collect()
    })
    .await
    .unwrap_or_default()
}

fn merge_ready(state: &str) -> Result<bool, String> {
    match state {
        "CLEAN" | "HAS_HOOKS" => Ok(true),
        "UNSTABLE" => Err("Some checks have failed or are still running, and GitHub would merge without waiting for them.".into()),
        "DIRTY" => Err("Resolve the merge conflicts first.".into()),
        _ => Ok(false),
    }
}

fn merge_method(repo: &serde_json::Value) -> Result<&'static str, String> {
    [("squashMergeAllowed", "squash"), ("mergeCommitAllowed", "merge"), ("rebaseMergeAllowed", "rebase")]
        .into_iter()
        .find_map(|(key, method)| (repo[key] == true).then_some(method))
        .ok_or_else(|| "This repository allows no merge method.".into())
}

fn gh_json(args: &[&str]) -> Result<serde_json::Value, String> {
    let out = run_within(std::process::Command::new("gh").args(args), bridge::CLI_SECS).map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}

fn merge_plan(repo: &str, num: &str) -> Result<(&'static str, bool), String> {
    let pr = gh_json(&["pr", "view", num, "-R", repo, "--json", "mergeStateStatus"])?;
    let ready = merge_ready(pr["mergeStateStatus"].as_str().unwrap_or_default())?;
    let allowed = gh_json(&["repo", "view", repo, "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"])?;
    Ok((merge_method(&allowed)?, ready))
}

#[tauri::command]
async fn pr_merge_plan(pr: String) -> Result<(&'static str, bool), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (repo, num) = pr.split_once('#').ok_or("bad pr ref")?;
        merge_plan(repo, num)
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

#[test]
fn merge_waits_for_unfinished_checks_and_uses_an_allowed_method() {
    assert_eq!(merge_ready("CLEAN"), Ok(true));
    assert_eq!(merge_ready("BLOCKED"), Ok(false));
    assert!(merge_ready("UNSTABLE").is_err());
    assert_eq!(merge_method(&serde_json::json!({"squashMergeAllowed": false, "mergeCommitAllowed": false, "rebaseMergeAllowed": true})), Ok("rebase"));
    assert_eq!(merge_method(&serde_json::json!({"squashMergeAllowed": true, "mergeCommitAllowed": true})), Ok("squash"));
    assert!(merge_method(&serde_json::json!({})).is_err());
}

#[tauri::command]
async fn pr_auto_merge(pr: String, head: String, on: bool, plan: Option<(String, bool)>) -> Result<String, String> {
    use std::process::Command;
    tauri::async_runtime::spawn_blocking(move || {
    let (repo, num) = pr.split_once('#').ok_or("bad pr ref")?;
    let mut cmd = Command::new("gh");
    cmd.args(["pr", "merge", num, "-R", repo]);
    if on {
        let (method, ready) = merge_plan(repo, num)?;
        if plan != Some((method.to_string(), ready)) {
            return Err("The pull request changed. Try again.".into());
        }
        cmd.args(["--auto", &format!("--{method}"), "--match-head-commit", &head]);
    } else {
        cmd.arg("--disable-auto");
    }
    let out = run_within(&mut cmd, bridge::CLI_SECS).map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

// Generate a short chat title from the first message (HTTP providers).
#[tauri::command]
async fn quick_complete(url: String, api_key: String, model: String, prompt: String) -> Result<String, String> {
    let (client, api_key) = credentials::provider(api_key, &url).await?;
    let base = url.trim_end_matches('/');
    let body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false
    });
    let resp = client
        .post(format!("{}/chat/completions", base))
        .bearer_auth(&api_key)
        .timeout(std::time::Duration::from_secs(20))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let text = resp.text().await.unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(v["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string())
}

fn storage_dir(dir: std::path::PathBuf) -> Result<std::path::PathBuf, String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !dir.symlink_metadata().map_err(|e| e.to_string())?.is_dir() {
        return Err("Invalid storage directory.".into());
    }
    Ok(dir)
}

fn chats_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("chats"))
}

fn storage_file(path: std::path::PathBuf) -> Result<std::path::PathBuf, String> {
    match path.symlink_metadata() {
        Ok(meta) if !meta.is_file() => Err("Expected a regular storage file.".into()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(path),
    }
}

fn replace_storage_file(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing storage directory")?)
        .map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn storage_id(id: &str) -> bool {
    if id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return false;
    }
    let upper = id.to_ascii_uppercase();
    !matches!(upper.as_str(), "AUX" | "CON" | "NUL" | "PRN")
        && !matches!(upper.as_bytes(), [b'C', b'O', b'M', b'0'..=b'9'] | [b'L', b'P', b'T', b'0'..=b'9'])
}

fn chat_file(dir: &std::path::Path, id: &str) -> Result<std::path::PathBuf, String> {
    if id.eq_ignore_ascii_case("_order") || !storage_id(id) {
        return Err("bad chat id".into());
    }
    storage_file(dir.join(format!("{id}.json")))
}

fn pair_surrogates(json: &str) -> String {
    let unit = |at: usize| {
        json.get(at..at + 6).filter(|e| e.starts_with("\\u")).and_then(|e| u16::from_str_radix(&e[2..], 16).ok())
    };
    let bytes = json.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        let len = match unit(i) {
            Some(0xD800..=0xDBFF) if matches!(unit(i + 6), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                out.extend_from_slice(b"\\ufffd");
                i += 6;
                continue;
            }
            Some(_) => 6,
            None => 2,
        };
        let end = (i + len).min(bytes.len());
        out.extend_from_slice(&bytes[i..end]);
        i = end;
    }
    String::from_utf8(out).unwrap_or_else(|_| json.to_string())
}

#[cfg(test)]
mod local_boundary_tests {
    use super::*;
    use std::fs;

    #[test]
    fn external_links_only_accept_mail_and_web_urls_without_credentials() {
        for raw in ["file:///tmp/example", "javascript:alert(1)", "https://", "https://a@b.example", "https://a.example/\na", "https://a.example\\b", "mailto:", "mailto://a@b.example", "mailto:a@b.example\nx"] {
            assert!(external_url(raw).is_err(), "{raw}");
        }
        let link = "https://example.com/search?q=two%20words&lang=en#results";
        assert_eq!(external_url(link).unwrap().as_str(), link);
        let mail = "mailto:help@example.com?subject=Hello";
        assert_eq!(external_url(mail).unwrap().as_str(), mail);
        assert_eq!(external_url("mailto:help@example.com\" /a \"C:/Users/x/secret.txt").unwrap().as_str(), "mailto:help@example.com%22%20/a%20%22C:/Users/x/secret.txt");
    }

    #[test]
    fn invalid_ids_cannot_replace_the_chat_index() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("_order.json"), "[]").unwrap();
        for id in ["_ORDER", "../chat", "..\\chat", "/tmp/chat", "NUL", "com1", "x:y", ""] {
            assert!(chat_file(dir.path(), id).is_err());
            assert!(chat_store::write_chats(dir.path(), vec![id.into()], vec![], vec![], vec![]).is_err());
        }
        assert_eq!(fs::read_to_string(dir.path().join("_order.json")).unwrap(), "[]");
        assert!(storage_id("chat-12_A"));
    }

    #[test]
    fn temporary_images_are_unique_and_removed_on_drop() {
        let image = |mime: &str| ImageAttachment { media_type: mime.into(), data: "YWJj".into() };
        assert!(codex_image(&image("image/..\\test")).is_err());
        let a = codex_image(&image("image/png")).unwrap();
        let b = codex_image(&image("image/png")).unwrap();
        let path = a.path().to_owned();
        assert_ne!(path, b.path());
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        drop(a);
        assert!(!path.exists());
    }

    #[test]
    fn routine_state_replaces_existing_files_privately() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        fs::write(&file, b"old").unwrap();
        replace_storage_file(&file, br#"{"routines":[]}"#).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"routines":[]}"#);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn text_reads_end_at_a_complete_character() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.txt");
        let prefix = "a".repeat(99_999);
        fs::write(&file, format!("{prefix}💻more")).unwrap();
        assert_eq!(read_file(file.display().to_string(), None, None).unwrap(), format!("{prefix}\n[truncated]"));
    }

    #[test]
    fn pages_join_back_to_the_whole_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("large.txt");
        let read = |offset, limit| read_file(file.display().to_string(), Some(offset), limit);
        let body: String = (1..=5600).map(|i| format!("{i} {}💻\n", "é".repeat(i % 60))).collect();
        fs::write(&file, &body).unwrap();
        let (mut joined, mut next, mut pages) = (String::new(), 1, 0);
        while next <= 5600 {
            let page = read(next, None).unwrap();
            assert!(page.encode_utf16().count() < 30_000);
            let (text, note) = page.rsplit_once("[Lines ").unwrap();
            joined.push_str(text);
            next = note.split_once("Use offset ").map_or(5601, |(_, rest)| rest.split(' ').next().unwrap().parse().unwrap());
            pages += 1;
        }
        assert_eq!(joined, body);
        assert!(pages > 5);
        assert_eq!(read(5599, Some(1)).unwrap(), format!("{}\n[Lines 5599 to 5599 of 5600. Use offset 5600 to continue.]", body.lines().nth(5598).unwrap()));
        assert_eq!(read(5601, None).unwrap_err(), "The file has only 5600 lines.");

        fs::write(&file, format!("one\n{}\nthree", "é".repeat(40_000))).unwrap();
        assert_eq!(read(1, None).unwrap(), "one\n[Lines 1 to 1 of 3. Use offset 2 to continue.]");
        let long = read(2, None).unwrap();
        assert!(long.starts_with(&format!("{}\n[Lines 2 to 2 of 3. The rest of this long line", "é".repeat(PAGE))));
        assert!(long.ends_with("Use offset 3 to continue.]"));
        assert_eq!(read(3, None).unwrap(), "three\n[Lines 3 to 3 of 3.]");

        fs::write(&file, "short\n").unwrap();
        assert_eq!(read(1, None).unwrap(), "short\n");
        fs::write(&file, "").unwrap();
        assert_eq!(read(1, None).unwrap(), "[The file is empty.]");
        fs::write(&file, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        assert_eq!(read(1, None).unwrap_err(), "This is a binary file, not text.");
    }

    #[test]
    fn edits_keep_the_whole_of_a_large_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("large.txt");
        let path = file.display().to_string();
        let body = "line\n".repeat(40_000);
        fs::write(&file, format!("{body}needle\n{body}tail")).unwrap();
        assert_eq!(edit_file(path.clone(), "needle".into(), "found".into(), false, false).unwrap(), 1);
        assert!(fs::read_to_string(&file).unwrap().contains("needle"));
        assert_eq!(edit_file(path.clone(), "needle".into(), "found".into(), false, true).unwrap(), 1);
        assert_eq!(fs::read_to_string(&file).unwrap(), format!("{body}found\n{body}tail"));
        assert_eq!(edit_file(path.clone(), "line".into(), "row".into(), false, true).unwrap(), 80_000);
        assert_eq!(fs::read_to_string(&file).unwrap(), format!("{body}found\n{body}tail"));
        assert_eq!(edit_file(path, "missing".into(), "x".into(), true, true).unwrap(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn local_storage_and_recursive_search_skip_symlinks() {
        use std::os::unix::fs::symlink;
        let base = tempfile::tempdir().unwrap();
        let inside = storage_dir(base.path().join("inside")).unwrap();
        let outside = base.path().join("outside.txt");
        fs::write(&outside, "marker").unwrap();
        symlink(&outside, inside.join("chat.json")).unwrap();
        symlink(base.path(), inside.join("loop")).unwrap();
        symlink(&outside, inside.join("_order.json.tmp")).unwrap();
        assert!(chat_file(&inside, "chat").is_err());
        assert!(storage_dir(inside.join("loop")).is_err());
        assert!(search_files(inside.display().to_string(), "marker".into()).unwrap().starts_with("No matches"));
        assert!(search_files(outside.display().to_string(), "MARK".into()).unwrap().ends_with("outside.txt:1: marker"));
        assert!(search_files(base.path().join("missing").display().to_string(), "marker".into()).is_err());
        fs::write(base.path().join("many.txt"), "marker\n".repeat(201)).unwrap();
        assert!(search_files(base.path().display().to_string(), "marker".into()).unwrap().ends_with("narrow the query]"));
        let large = base.path().join("large.log");
        fs::write(&large, "marker\n".repeat(300_000)).unwrap();
        assert!(search_files(large.display().to_string(), "marker".into()).is_err());
        assert!(search_files(base.path().display().to_string(), "absent".into()).unwrap().ends_with("[files over 2 MB not searched: 1]"));
        fs::write(base.path().join("image.bin"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(search_files(base.path().join("image.bin").display().to_string(), "marker".into()).is_err());
        chat_store::write_chats(&inside, vec![], vec![], vec![], vec![]).unwrap();
        assert_eq!(fs::read_to_string(outside).unwrap(), "marker");
    }

    #[test]
    fn project_search_takes_patterns_and_leaves_out_ignored_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let search = |path: &std::path::Path, query: &str| search_files(path.display().to_string(), query.into()).unwrap().replace('\\', "/");
        for folder in ["src", "dist", "node_modules/x", ".github"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        fs::write(root.join("src/app.js"), "alpha()\nbeta()\nfoo(1)\nxfoo\ngetUser(id)\nitems[0]\n").unwrap();
        fs::write(root.join(".github/ci.yml"), "deploy: beta\n").unwrap();
        assert!(search(root, "alpha|beta").contains("plain text, not a pattern]\n[hidden files not searched]"));

        assert!(run_within(std::process::Command::new("git").current_dir(root).args(["init", "-q"]), 10).unwrap().status.success());
        fs::write(root.join(".gitignore"), "dist/\n").unwrap();
        fs::write(root.join("dist/bundle.js"), "alpha() bundled\n".repeat(300)).unwrap();
        fs::write(root.join("node_modules/x/index.js"), "alpha()\n").unwrap();
        let app = root.join("src/app.js").display().to_string().replace('\\', "/");
        assert_eq!(search(root, "alpha\\(|xfoo"), format!("{app}:1: alpha()\n{app}:4: xfoo"));
        assert_eq!(search(&root.join("src"), r"\bfoo"), format!("{app}:3: foo(1)"));
        assert_eq!(search(&root.join("src/app.js"), "ALPHA|beta"), format!("{app}:1: alpha()\n{app}:2: beta()"));
        assert_eq!(search(root, "foo("), format!("{app}:3: foo(1)\n[not a valid pattern, searched as plain text]"));
        for (line, text) in [(5, "getUser(id)"), (6, "items[0]")] {
            for place in [root.to_path_buf(), root.join("src/app.js")] {
                assert_eq!(search(&place, text), format!("{app}:{line}: {text}\n[no match as a pattern, searched as plain text]"));
            }
        }
        assert!(search(root, "deploy").ends_with("ci.yml:1: deploy: beta"));
        assert!(search(&root.join("dist"), "bundled").ends_with("[more matches not shown, narrow the query]"));
        assert!(search(root, "bundled").contains("in ignored files or nested repositories]"));
        assert_eq!(search(root, "absent"), "No matches for \"absent\".");
    }

    #[test]
    fn a_folder_full_of_files_does_not_hide_the_rest_of_the_tree() {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["a_data/z_sub", "src"] {
            fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        for i in 0..2500 {
            fs::write(dir.path().join(format!("a_data/{i}.csv")), "").unwrap();
        }
        fs::write(dir.path().join("src/main.py"), "").unwrap();
        let tree = list_tree(dir.path().display().to_string(), None).unwrap();
        assert!(tree.contains("  z_sub/\n  [2400 more files]\nsrc/\n  main.py"), "{tree}");
        for i in 0..2000 {
            fs::create_dir(dir.path().join(format!("a_data/{i}"))).unwrap();
        }
        assert!(list_tree(dir.path().display().to_string(), None).unwrap().ends_with("[more entries not shown, list a subfolder]"));
    }
}

#[tauri::command]
fn keep_awake(busy: bool, working: bool, waiting: Vec<String>) {
    updater::BUSY.store(busy, std::sync::atomic::Ordering::SeqCst);
    awake::chats(working || busy && remote::on(), waiting);
}

fn feed_prompt(child: &mut tokio::process::Child, prompt: String) {
    if let Some(mut stdin) = child.stdin.take() {
        tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(prompt.as_bytes()).await;
        });
    }
}

// Generate a short chat title via a cheap Claude Code (haiku) call.
#[tauri::command]
async fn claude_title(text: String, alter_profile: Option<profiles::Profile>) -> Result<String, String> {
    let snippet: String = text.chars().take(500).collect();
    let prompt = format!(
        "Generate a 3-6 word title in Title Case (no quotes, no trailing punctuation) for a chat that starts with this message. Reply with ONLY the title.\n\nMessage: {snippet}"
    );
    let out = claude_once(alter_profile.unwrap_or_default(), "", "haiku", prompt, 120)
        .await?
        .ok_or("Claude Code took too long to name the chat.")?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

// One-shot, non-streaming completion on a given connection — used to turn a
// natural-language routine description into structured JSON. Claude Code runs
// `claude -p`; everything else is an OpenAI-compatible call.
#[tauri::command]
async fn complete_once(
    alter_profile: Option<profiles::Profile>,
    base_url: String,
    api_key: String,
    model: String,
    system: String,
    prompt: String,
) -> Result<String, String> {
    complete(alter_profile, base_url, api_key, model, system, prompt).await
}

fn claude_once_args(model: &str) -> Vec<&str> {
    let mut args = vec!["-p", "--permission-mode", "default", "--setting-sources", "user", "--tools", "", "--strict-mcp-config"];
    if !model.is_empty() && model != "claude-code" {
        args.extend(["--model", model]);
    }
    args
}

async fn claude_once(
    alter_profile: profiles::Profile,
    api_key: &str,
    model: &str,
    text: String,
    seconds: u64,
) -> Result<Option<std::process::Output>, String> {
    agent_env::ready(false, alter_profile, !api_key.is_empty()).await?;
    let mut command = agent_cmd(crate::local_cli::claude_bin());
    local_cli::apply_profile(&mut command, alter_profile, api_key)?;
    let mut cmd = tokio::process::Command::from(own_group(command));
    cmd.kill_on_drop(true).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    if !api_key.is_empty() {
        cmd.env("ANTHROPIC_API_KEY", api_key);
    }
    cmd.env("CLAUDE_CODE_SKIP_PROMPT_HISTORY", "1");
    cmd.args(claude_once_args(model)).current_dir(std::env::temp_dir());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    feed_prompt(&mut child, text);
    output_within(child, seconds).await.transpose().map_err(|e| e.to_string())
}

async fn complete(
    alter_profile: Option<profiles::Profile>,
    base_url: String,
    api_key: String,
    model: String,
    system: String,
    prompt: String,
) -> Result<String, String> {
    let _awake = awake::job();
    if base_url.starts_with("claude-code") {
        let api_key = credentials::resolve(api_key, credentials::CLAUDE).await?;
        let full = if system.is_empty() { prompt } else { format!("{system}\n\n{prompt}") };
        let out = claude_once(alter_profile.unwrap_or_default(), &api_key, &model, full, 300)
            .await?
            .ok_or("Claude Code timed out after five minutes.")?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            let text = |bytes: &[u8]| Some(String::from_utf8_lossy(bytes).trim().to_string()).filter(|s| !s.is_empty());
            Err(text(&out.stderr).or_else(|| text(&out.stdout)).unwrap_or_else(|| "Claude Code stopped without an answer.".into()))
        }
    } else if base_url.starts_with("codex") {
        let full = if system.is_empty() { prompt } else { format!("{system}\n\n{prompt}") };
        codex_once::answer(alter_profile.unwrap_or_default(), &model, full).await
    } else {
        let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
        let (client, api_key) = credentials::provider(api_key, &url).await?;
        let body = serde_json::json!({
            "model": model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
            "stream": false
        });
        let resp = with_api_key(client.post(&url), &api_key).json(&body).timeout(std::time::Duration::from_secs(120)).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| format!("HTTP {status}: {e}"))?;
        if !status.is_success() {
            return Err(format!("HTTP {} — {}", status.as_u16(), error_body(&text, &api_key, 400)));
        }
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("HTTP {status}: {e}"))?;
        v["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| v["error"]["message"].as_str().unwrap_or("no response").to_string())
    }
}

#[derive(serde::Serialize)]
struct FrappeCreds {
    site: String,
    api_key: String,
    api_secret: String,
}

#[tauri::command]
async fn import_frappe_credentials(profile: Option<String>) -> Result<FrappeCreds, String> {
    tauri::async_runtime::spawn_blocking(move || frappe_credentials(profile)).await.map_err(|e| e.to_string())?
}

fn frappe_credentials(profile: Option<String>) -> Result<FrappeCreds, String> {
    use std::process::Command;

    let base = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config")
        });
    let raw = std::fs::read_to_string(base.join("frappe").join("config.json"))
        .map_err(|_| "No frappectl config found — run `fr auth login <url>` first.".to_string())?;
    let cfg: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("Couldn't parse frappectl config: {e}"))?;

    let name = match profile {
        Some(p) if !p.is_empty() => p,
        _ => cfg
            .get("default")
            .and_then(|v| v.as_str())
            .ok_or("No default frappectl profile set.")?
            .to_string(),
    };
    let entry = cfg
        .get("profiles")
        .and_then(|p| p.get(&name))
        .ok_or_else(|| format!("Profile '{name}' not found in frappectl config."))?;
    if entry.get("auth").and_then(|v| v.as_str()) == Some("oauth") {
        return Err(format!(
            "Profile '{name}' uses OAuth, not an API key — paste the key/secret manually."
        ));
    }
    let site = entry
        .get("site")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    let read_secret = |service: &str| -> Option<String> {
        let out = Command::new("security")
            .args(["find-generic-password", "-w", "-s", service, "-a", &name])
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !s.is_empty()).then_some(s)
    };
    let secret = read_secret("frappectl")
        .or_else(|| read_secret("frappe-cli"))
        .ok_or("Couldn't read the credential from the macOS keychain (prompt cancelled?).")?;

    let (api_key, api_secret) = secret
        .split_once(':')
        .ok_or("Stored credential isn't in key:secret form.")?;
    Ok(FrappeCreds {
        site,
        api_key: api_key.to_string(),
        api_secret: api_secret.to_string(),
    })
}

type CodexLines = tokio::sync::mpsc::UnboundedReceiver<String>;

async fn codex_send(stdin: &mut tokio::process::ChildStdin, msg: serde_json::Value) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let mut line = msg.to_string();
    line.push('\n');
    let write = async {
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await
    };
    match tokio::time::timeout(std::time::Duration::from_secs(10), write).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err("Codex closed unexpectedly.".to_string()),
        Err(_) => Err("Codex did not accept the request in time.".to_string()),
    }
}

async fn codex_result(lines: &mut CodexLines, id: u64, cancel: &LocalTurnCancel<'_>) -> Result<serde_json::Value, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        if cancel.stopped() {
            return Err("cancelled".into());
        }
        if std::time::Instant::now() > deadline {
            return Err("Codex didn't start within a minute.".into());
        }
        match tokio::time::timeout(std::time::Duration::from_millis(100), lines.recv()).await {
            Ok(Some(line)) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                if v.get("method").is_some() || v.get("id").and_then(|x| x.as_u64()) != Some(id) {
                    continue;
                }
                if let Some(e) = v.get("error") {
                    return Err(e.get("message").and_then(|m| m.as_str()).unwrap_or("Codex refused the request.").to_string());
                }
                return Ok(v.get("result").cloned().unwrap_or_default());
            }
            Ok(None) => return Err("Codex closed unexpectedly.".into()),
            Err(_) => continue,
        }
    }
}

fn codex_turn_matches(event: &serde_json::Value, thread: &str, turn: Option<&str>) -> bool {
    let params = &event["params"];
    if params["threadId"].as_str().is_some_and(|id| id != thread) {
        return false;
    }
    let id = params["turn"]["id"].as_str().or_else(|| params["turnId"].as_str());
    !matches!((turn, id), (Some(expected), Some(actual)) if expected != actual)
}

fn codex_progress_matches(event: &serde_json::Value, thread: &str, turn: Option<&str>) -> bool {
    let params = &event["params"];
    turn.is_some() && params["threadId"].as_str() == Some(thread) && params["turnId"].as_str() == turn
}

fn codex_image(img: &ImageAttachment) -> Result<tempfile::NamedTempFile, String> {
    use std::io::Write;
    let ext = match img.media_type.as_str() {
        "image/png" => ".png",
        "image/jpeg" | "image/jpg" => ".jpg",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        _ => return Err("Attach a PNG, JPEG, WebP or GIF image to Codex.".into()),
    };
    let bytes = bridge::base64_decode(&img.data).filter(|b| !b.is_empty()).ok_or("Could not decode the attached image. Please attach it again.")?;
    let mut file = tempfile::Builder::new().prefix("alter-codex-").suffix(ext).tempfile().map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| format!("Could not prepare the attached image: {e}"))?;
    Ok(file)
}

#[tauri::command]
async fn codex_chat<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    run_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    speed: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    alter_profile: Option<profiles::Profile>,
    fork: Option<bool>,
    rewind: Option<rewind::Rewind>,
    goal: Option<codex_goal::Goal>,
    unattended: Option<bool>,
    away: Option<bool>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<bool, String> {
    let run = app.state::<local_runs::Registry>().start(&conv_id, &run_id, "codex", alter_profile.unwrap_or_default(), on_chunk)?;
    let on_chunk = run.clone();
    run.execute(run_codex(app, prompt, cwd, conv_id, run_id, session_id, model, effort, speed, permission_mode, images, identity, mcp, alter_profile, fork.unwrap_or(false), rewind, goal, unattended.unwrap_or(false), away.unwrap_or(false), on_chunk)).await
}

async fn run_codex<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    run_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    speed: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    alter_profile: Option<profiles::Profile>,
    fork: bool,
    rewind: Option<rewind::Rewind>,
    goal: Option<codex_goal::Goal>,
    unattended: bool,
    away: bool,
    on_chunk: std::sync::Arc<local_runs::Run>,
) -> Result<bool, String> {
    let _awake = awake::chat_job(&conv_id);
    let cancel = app.state::<ChatCancel>();
    let routes = app.state::<codex_follow_up::Routes>();
    let procs = app.state::<ClaudeState>();
    let replies = app.state::<AskReplies>();
    let states = app.state::<task_state::TaskStates>();
    let stop = LocalTurnCancel::new(&cancel, &conv_id, &run_id);
    if stop.stopped() {
        return Ok(true);
    }
    while cli_updates::updating("codex") {
        if stop.stopped() {
            return Ok(true);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let mut follow_ups = routes.attach(&conv_id, &run_id)?;
    replies.take(&conv_id);
    let bin = local_cli::find("codex").ok_or("Codex isn't installed. Settings, Connections, Codex has an Install button.")?;
    let limits = panel_chat::limited(&conv_id, cwd.as_deref().unwrap_or_default()).then(panel_limits::Codex::new);
    let cwd = if limits.is_some() {
        let program = bin.clone();
        let off = tauri::async_runtime::spawn_blocking(move || panel_limits::codex_off(Some(program), &data_dir())).await.map_err(|e| e.to_string())?;
        if !off.is_empty() {
            return Err(off.into());
        }
        Some(panel_chat::folder(&conv_id)?.display().to_string())
    } else {
        cwd
    };
    require_folder(cwd.as_deref().unwrap_or_default())?;
    let keeps_folder = cwd.as_ref().is_some_and(|d| !d.is_empty());
    let dir = cwd
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| std::env::var("HOME").unwrap_or_else(|_| "/".into()));
    let auto_reply = permission_mode.as_deref() == Some("reply");
    let mut mcp = if auto_reply || permission_mode.as_deref() == Some("chat") { None } else { mcp };
    if let Some(servers) = mcp.as_mut().filter(|_| limits.is_some()).and_then(|m| m.as_object_mut()) {
        servers.retain(|name, _| name == "tabs");
    }
    let (policy, sandbox) = match permission_mode.as_deref() {
        Some("reply") => ("never", CODEX_REPLY_PROFILE),
        Some("auto") => ("never", "danger-full-access"),
        Some("ask") => ("untrusted", "workspace-write"),
        _ => ("never", "read-only"),
    };
    let model = model.filter(|m| !m.is_empty() && m != "codex");
    let effort = effort.filter(|e| !e.is_empty()).map(|e| match e.as_str() {
        "low" => "low",
        "medium" => "medium",
        "xhigh" => "xhigh",
        "max" => "max",
        _ => "high",
    });
    let (mut turn_model, mut turn_effort) = (model.clone(), effort.map(String::from));

    let compact = prompt == "/compact" && session_id.as_ref().is_some_and(|id| !id.is_empty());
    let mut input = vec![serde_json::json!({ "type": "text", "text": prompt })];
    let mut temp_images = Vec::new();
    for img in images.unwrap_or_default() {
        let file = codex_image(&img)?;
        input.push(serde_json::json!({ "type": "localImage", "path": file.path().display().to_string() }));
        temp_images.push(file);
    }

    prepare_browser(&mut mcp, &stop, &on_chunk).await;
    if stop.stopped() {
        return Ok(true);
    }
    let own_folder = if keeps_folder { dir.as_str() } else { "" };
    if unattended {
        tab_control::leave_out(&mut mcp);
    }
    tab_control::start_turn(&mut mcp, &conv_id, &run_id, own_folder, sandbox == "danger-full-access");
    let mut overrides: Vec<String> = Vec::new();
    for o in agent_browser::codex_overrides(&mcp) {
        overrides.push("-c".into());
        overrides.push(o);
    }
    if keeps_folder && limits.is_none() {
        let Some(trusted) = trust_answer(&app, &dir, CODEX_FILES, unattended || away || auto_reply, &stop).await else { return Ok(true) };
        if !trusted {
            overrides.extend(["-c".into(), codex_trust(std::path::Path::new(&dir), "untrusted")]);
            on_chunk.send(serde_json::json!({ "type": "alter_untrusted" }).to_string());
        } else if !auto_reply && folder_runs_code(std::path::Path::new(&dir), CODEX_FILES) {
            overrides.extend(["-c".into(), codex_trust(std::path::Path::new(&dir), "trusted")]);
        }
    }
    let alter_profile = alter_profile.unwrap_or_default();
    agent_env::ready(true, alter_profile, false).await?;
    let mut cmd = agent_cmd(&bin);
    local_cli::apply_cli_profile(&mut cmd, "codex", alter_profile)?;
    let token = if auto_reply { String::new() } else { bridge::chat_key(&conv_id) };
    if !token.is_empty() {
        cmd.env(agent_browser::BRIDGE_TOKEN_ENV, &token);
    }
    let setup = codex_setup_changes(&cmd, &bin, &dir);
    let signins = procs.signins(true, alter_profile);
    let key = format!("{:?}", ((&dir, &overrides), policy, sandbox, &model, effort, &identity, &mcp, alter_profile, &token, setup, signins, skills_off::key() + &plugin_page::key() + &agent_env::key(true, alter_profile, false) + &limits.as_ref().map(|limits| limits.key()).unwrap_or_default()));
    let slot = procs.slot(&conv_id).await;
    let mut guard = slot.lock().await;
    let reuse = !fork && rewind.is_none() && guard.as_mut().is_some_and(|p| {
        matches!(p.child.try_wait(), Ok(None))
            && same_claude_session(session_id.as_deref(), p.session_id.as_deref())
            && p.codex.as_ref().is_some_and(|codex| codex.key == key && !codex.continued_elsewhere())
    });
    if !reuse {
        close_claude(&mut guard).await;
        procs.evict_idle(&conv_id).await;
        let mut child = tokio::process::Command::from(own_group(cmd))
            .args(["app-server", "--enable", "default_mode_request_user_input"])
            .args(&overrides)
            .current_dir(&dir)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Couldn't start Codex ({e})"))?;
        if let Some(pid) = child.id() {
            children::track(pid);
        }
        let stdin = child.stdin.take().ok_or("Codex gave no input stream")?;
        let stdout = child.stdout.take().ok_or("Codex gave no output stream")?;
        let stderr = child.stderr.take().ok_or("Codex gave no error stream")?;
        *guard = Some(ClaudeProc {
            _previews: previews::Root::new(&conv_id, child.id(), &dir),
            _config: None,
            session_id: None,
            model: model.clone().unwrap_or_default(),
            cwd: dir.clone(),
            made: None,
            effort: effort.unwrap_or_default().into(),
            fast: false,
            chrome: false,
            perm: sandbox.into(),
            mcp: String::new(),
            setup: String::new(),
            api_key: String::new(),
            alter_profile,
            untrusted: false,
            signins,
            last_used: std::time::Instant::now(),
            pid: child.id(),
            child,
            stdin,
            rx: read_lines(stdout, Default::default()),
            held: Default::default(),
            open: Default::default(),
            errors: None,
            told: false,
            codex: Some(CodexThread { key, errors: tokio::spawn(last_errors(stderr)), history: None, history_len: 0 }),
        });
    }
    let p = guard.as_mut().unwrap();
    p.session_id = None;
    let mut stdin = &mut p.stdin;
    let mut lines = &mut p.rx;
    while reuse && lines.try_recv().is_ok() {}
    let codex = p.codex.as_mut().unwrap();
    let mut started = false;
    let mut kept = None;
    let mut goal_thread = None;

    let outcome: Result<bool, String> = async {
        let thread_id = if let Some(id) = session_id.as_ref().filter(|_| reuse) {
            id.clone()
        } else {
            codex_send(
                &mut stdin,
                serde_json::json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "alter", "title": "Alter", "version": env!("CARGO_PKG_VERSION") } } }),
            )
            .await?;
            codex_result(&mut lines, 1, &stop).await?;
            codex_send(&mut stdin, serde_json::json!({ "method": "initialized" })).await?;

            let mut thread = serde_json::json!({ "cwd": dir, "approvalPolicy": policy });
            let own_default = session_id.as_ref().is_some_and(|id| !id.is_empty()) && (model.is_none() || effort.is_none());
            let mut setup = serde_json::Value::Null;
            if auto_reply || limits.is_some() || own_default {
                codex_send(&mut stdin, serde_json::json!({ "id": 6, "method": "config/read", "params": { "cwd": dir } })).await?;
                match codex_result(&mut lines, 6, &stop).await {
                    Ok(found) => setup = found,
                    Err(error) if auto_reply || limits.is_some() || stop.stopped() => return Err(error),
                    Err(_) => {}
                }
            }
            if own_default {
                let mut own = codex_default(&setup["config"], &serde_json::Value::Null, model.as_deref());
                if own.0.is_none() || (effort.is_none() && own.1.is_none()) {
                    codex_send(&mut stdin, codex_model_list(9)).await?;
                    let models = codex_result(&mut lines, 9, &stop).await.unwrap_or_default();
                    own = codex_default(&setup["config"], &models["data"], model.as_deref());
                }
                turn_model = own.0;
                turn_effort = turn_effort.or(own.1);
            }
            if auto_reply || limits.is_some() {
                codex_send(&mut stdin, serde_json::json!({ "id": 7, "method": "skills/list", "params": { "cwds": [dir], "forceReload": true } })).await?;
                let skills = codex_result(&mut lines, 7, &stop).await?;
                let servers = &setup["config"]["mcp_servers"];
                if let Some(limits) = limits.as_ref().filter(|_| !auto_reply) {
                    let mut config = agent_browser::codex_config(&mcp);
                    skills_off::codex_config(&mut config);
                    thread = limits.thread(&dir, policy, config, servers, &skills["data"], mcp.as_ref().is_some_and(|m| m.get("tabs").is_some()), sandbox == "danger-full-access");
                } else {
                    thread["config"] = codex_reply_config(servers, &skills["data"], &dir);
                }
            } else {
                thread["sandbox"] = sandbox.into();
                thread["config"] = agent_browser::codex_config(&mcp);
                skills_off::codex_config(&mut thread["config"]);
            }
            if let Some(id) = identity.as_deref().filter(|i| !i.is_empty()) {
                thread["developerInstructions"] = serde_json::Value::String(id.to_string());
            }
            if let Some(m) = &turn_model {
                thread["model"] = serde_json::Value::String(m.clone());
            }
            let mut forked = None;
            if let (Some(back), Some(sid)) = (&rewind, session_id.as_deref()) {
                let mut fork = thread.clone();
                fork["threadId"] = sid.into();
                fork["lastTurnId"] = back.at.as_str().into();
                codex_send(&mut stdin, serde_json::json!({ "id": 8, "method": "thread/fork", "params": fork })).await?;
                forked = codex_result(&mut lines, 8, &stop).await.ok().filter(|opened| rewind::codex_ends_at(opened, &back.at));
                if stop.stopped() {
                    return Ok(false);
                }
                if forked.is_none() {
                    input[0]["text"] = back.prompt.as_str().into();
                }
            }
            let opened = if let Some(opened) = forked {
                opened
            } else if let Some(sid) = session_id.as_deref().filter(|s| !s.is_empty() && rewind.is_none()) {
                let copy = sid.strip_prefix(COPY_SESSION);
                thread["threadId"] = serde_json::Value::String(copy.unwrap_or(sid).to_string());
                let method = if fork || copy.is_some() { "thread/fork" } else { "thread/resume" };
                codex_send(&mut stdin, serde_json::json!({ "id": 2, "method": method, "params": thread })).await?;
                codex_result(&mut lines, 2, &stop).await
                    .map_err(|e| format!("Could not resume this Codex chat. Retry, or use /compact to start from a summary. {e}"))?
            } else {
                codex_send(&mut stdin, serde_json::json!({ "id": 3, "method": "thread/start", "params": thread })).await?;
                codex_result(&mut lines, 3, &stop).await?
            };
            if auto_reply && opened["activePermissionProfile"]["id"] != CODEX_REPLY_PROFILE {
                return Err("The installed Codex cannot limit this reply to the chat's folder. Update Codex and try again.".into());
            }
            if limits.is_some() && !auto_reply {
                panel_limits::Codex::check(&opened)?;
            }
            codex.history = opened["thread"]["path"].as_str().map(Into::into);
            opened["thread"]["id"].as_str().ok_or("Codex didn't open a session.")?.to_string()
        };
        on_chunk.send(serde_json::json!({ "type": "alter_thread", "thread_id": thread_id }).to_string());

        if let Some(goal) = &goal {
            codex_send(&mut stdin, goal.before_turn(&thread_id)).await?;
            let answer = codex_result(&mut lines, codex_goal::BEFORE_TURN, &stop).await;
            if stop.stopped() {
                return Ok(false);
            }
            if goal.check(answer)? {
                on_chunk.send(serde_json::json!({ "type": "alter_goal_cleared" }).to_string());
                return Ok(true);
            }
        }

        let mut turn = serde_json::json!({ "threadId": thread_id, "input": input });
        if let Some(e) = &turn_effort {
            turn["effort"] = serde_json::Value::String(e.clone());
        }
        if let Some(m) = &turn_model {
            turn["model"] = serde_json::Value::String(m.clone());
        }
        if let Some(tier) = &speed {
            turn["serviceTier"] = if tier.is_empty() { serde_json::Value::Null } else { tier.as_str().into() };
        }
        if stop.stopped() {
            return Ok(false);
        }
        let start = if compact {
            serde_json::json!({ "id": 4, "method": "thread/compact/start", "params": { "threadId": thread_id } })
        } else {
            serde_json::json!({ "id": 4, "method": "turn/start", "params": turn })
        };
        codex_send(&mut stdin, start).await?;

        let mut turn_id: Option<String> = None;
        let mut last_signal: Option<(&str, std::time::Instant)> = None;
        let mut compaction = task_state::CodexCompaction::default();
        let mut interrupt_sent: Option<std::time::Instant> = None;
        let mut requested_at = std::time::Instant::now();
        let mut goal_sent = goal.is_none();
        let mut goal_next = false;
        loop {
            if stop.stopped() || (goal_next && turn_id.is_none() && on_chunk.interrupt_requested()) {
                return Ok(false);
            }
            if interrupt_sent.is_some_and(|t| t.elapsed().as_secs() >= 10) {
                return Ok(false);
            }
            if turn_id.is_none() && requested_at.elapsed().as_secs() >= 60 {
                if goal_next {
                    return Ok(true);
                }
                return Err("Codex did not acknowledge the turn within a minute.".into());
            }
            if interrupt_sent.is_none() && on_chunk.interrupt_requested() {
                if let Some(id) = turn_id.as_ref() {
                    codex_send(
                        &mut stdin,
                        serde_json::json!({ "id": 5, "method": "turn/interrupt", "params": { "threadId": thread_id, "turnId": id } }),
                    )
                    .await?;
                    interrupt_sent = Some(std::time::Instant::now());
                }
            }
            if !goal_sent && turn_id.is_some() {
                goal_sent = true;
                goal_thread = Some(thread_id.clone());
                follow_ups.start_goal();
                codex_send(&mut stdin, codex_goal::status(&thread_id, "active")).await?;
            }
            for reply in replies.take(&conv_id) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&reply) {
                    codex_send(&mut stdin, v).await?;
                }
            }
            if interrupt_sent.is_none() {
                if let Some(id) = turn_id.as_deref() {
                    if let Some(request) = follow_ups.next(&thread_id, id) {
                        codex_send(&mut stdin, request).await?;
                    }
                }
            }
            let line = match tokio::time::timeout(std::time::Duration::from_millis(100), lines.recv()).await {
                Ok(Some(l)) => l,
                Ok(None) => return Err("Codex stopped without an answer.".into()),
                Err(_) => {
                    if interrupt_sent.is_none() && on_chunk.probe_due() {
                        let request = serde_json::json!({"id":"alter-status","method":"thread/loaded/list","params":{"limit":1}});
                        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), codex_send(&mut stdin, request)).await;
                    }
                    continue;
                }
            };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
            follow_ups.observe(&thread_id, &v);
            if matches!(method, "turn/started" | "turn/completed")
                && !codex_turn_matches(&v, &thread_id, turn_id.as_deref())
            {
                continue;
            }
            if method == "turn/started" {
                if let Some(id) = v["params"]["turn"]["id"].as_str() {
                    turn_id = Some(id.to_string());
                    started = true;
                }
                if std::mem::take(&mut goal_next) {
                    on_chunk.send(serde_json::json!({ "type": "alter_goal_next" }).to_string());
                }
                continue;
            }
            if method.is_empty() {
                if v["id"] == codex_goal::STATUS {
                    if let Some(e) = v["error"]["message"].as_str() {
                        return Err(format!("Codex could not start the goal. {e}"));
                    }
                    continue;
                }
                if v["id"] == "alter-status" {
                    on_chunk.probe_reply();
                    continue;
                }
                follow_ups.acknowledge(&v, |line| {
                    tab_control::message_read(&conv_id, &line);
                    on_chunk.send(line);
                });
                let reply_id = v.get("id").and_then(|x| x.as_u64());
                if reply_id == Some(5) {
                    if v.get("error").is_some() {
                        return Ok(false);
                    }
                    continue;
                }
                if reply_id == Some(4) {
                    if let Some(e) = v.get("error") {
                        return Err(e.get("message").and_then(|m| m.as_str()).unwrap_or("Codex refused the request.").to_string());
                    }
                    if let Some(id) = v["result"]["turn"]["id"].as_str() {
                        turn_id = Some(id.to_string());
                        started = true;
                    }
                }
                continue;
            }
            if method.ends_with("outputDelta") || method.starts_with("item/reasoning") {
                if !codex_progress_matches(&v, &thread_id, turn_id.as_deref()) {
                    continue;
                }
                let phase = if method.starts_with("item/reasoning") { "thinking" } else { "output" };
                if !last_signal.is_some_and(|(prev, at)| prev == phase && at.elapsed().as_secs() < 3) {
                    last_signal = Some((phase, std::time::Instant::now()));
                    on_chunk.send(serde_json::json!({"type":"alter_progress","phase":phase}).to_string());
                }
                continue;
            }
            if (method.starts_with("mcpServer/") && method != "mcpServer/startupStatus/updated" && v.get("id").is_none()) || (method.starts_with("account/") && method != "account/rateLimits/updated") {
                continue;
            }
            if method == "mcpServer/elicitation/request" && (v["params"]["mode"] != "form" || v["params"]["_meta"]["codex_approval_kind"] != "mcp_tool_call") {
                codex_send(&mut stdin, serde_json::json!({ "id": v["id"], "result": { "action": "decline", "content": null, "_meta": null } })).await?;
                on_chunk.send(serde_json::json!({ "type": "alter_declined", "server": v["params"]["serverName"] }).to_string());
                continue;
            }
            let carry_on = method == "turn/completed" && goal.is_some() && follow_ups.goal_active()
                && interrupt_sent.is_none() && v["params"]["turn"]["status"] == "completed";
            if method == "turn/completed" && !carry_on {
                codex.history_len = codex.history.as_ref().and_then(|path| path.metadata().ok()).map_or(0, |file| file.len());
                let quiet = follow_ups.finish(&mut lines, |event| { on_chunk.send(event); }).await;
                if interrupt_sent.is_none() && v["params"]["turn"]["status"] == "completed" {
                    let commands = follow_ups.commands();
                    if quiet && !auto_reply {
                        kept = Some(thread_id.clone());
                    } else if !commands.is_empty() {
                        on_chunk.send(serde_json::json!({ "type": "alter_commands_stopped", "commands": commands }).to_string());
                    }
                }
            }
            if compaction.note_due(&v, &thread_id) && !on_chunk.interrupt_requested() && !stop.stopped() {
                if let Some(note) = states.codex_note(&conv_id, &thread_id) {
                    codex_send(&mut stdin, note).await?;
                    if method == "turn/completed" && !carry_on {
                        let saved = tokio::time::timeout(std::time::Duration::from_secs(5), codex_result(&mut lines, 0, &stop)).await;
                        if !matches!(saved, Ok(Ok(_))) {
                            kept = None;
                        }
                    }
                }
            }
            let picture = if method == "item/completed" { agent_browser::media_dir(&app).ok().and_then(|media| agent_browser::keep_codex_picture(&v, own_folder, media)) } else { None };
            on_chunk.send(picture.unwrap_or(line));
            if carry_on {
                turn_id = None;
                goal_next = true;
                requested_at = std::time::Instant::now();
                continue;
            }
            if method == "turn/completed" {
                let turn = &v["params"]["turn"];
                return match turn["status"].as_str() {
                    Some("failed") => Err(turn["error"]["message"].as_str().unwrap_or("Codex failed.").to_string()),
                    _ => Ok(true),
                };
            }
        }
    }
    .await;

    drop(temp_images);
    if let Some(thread) = goal_thread.filter(|_| follow_ups.goal_active()) {
        codex_goal::pause(&mut p.stdin, &mut p.rx, &thread).await;
    }
    let mut errors = None;
    if kept.is_some() {
        p.session_id = kept;
        p.last_used = std::time::Instant::now();
    } else {
        errors = p.codex.take().map(|codex| codex.errors);
        close_claude(&mut guard).await;
    }
    match outcome {
        Ok(false) => {
            on_chunk.send(r#"{"type":"alter_interrupted"}"#.to_string());
            Ok(())
        }
        Ok(true) => Ok(()),
        Err(_) if stop.stopped() => Ok(()),
        Err(msg) => {
            Err(match error_output(errors.filter(|_| !started)).await {
                Some(text) => format!("{msg}\n\nCodex error output:\n{text}"),
                None => msg,
            })
        }
    }?;
    Ok(true)
}

const CODEX_REPLY_PROFILE: &str = "alter_reply";

fn codex_reply_config(servers: &serde_json::Value, skills: &serde_json::Value, dir: &str) -> serde_json::Value {
    let real = |path: &str| std::fs::canonicalize(path).unwrap_or_else(|_| path.into());
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
    let mut files = serde_json::json!({ ":minimal": "read", ":slash_tmp": "deny", ":tmpdir": "deny" });
    if !real(&home).starts_with(real(dir)) {
        files[":workspace_roots"] = serde_json::json!({ ".": "read" });
    }
    let off: serde_json::Map<String, serde_json::Value> = servers.as_object().into_iter().flatten()
        .map(|(name, _)| (name.clone(), serde_json::json!({ "enabled": false })))
        .collect();
    let skills_off: Vec<_> = skills.as_array().into_iter().flatten()
        .flat_map(|found| found["skills"].as_array().into_iter().flatten())
        .map(|skill| serde_json::json!({ "path": skill["path"], "enabled": false }))
        .collect();
    serde_json::json!({
        "default_permissions": CODEX_REPLY_PROFILE,
        format!("permissions.{CODEX_REPLY_PROFILE}"): { "filesystem": files, "network": { "enabled": false } },
        "mcp_servers": off,
        "skills.config": skills_off,
        "features.apps": false,
        "features.plugins": false,
        "features.memories": false,
        "features.shell_tool": !cfg!(windows),
        "features.view_image": !cfg!(windows),
        "shell_environment_policy.inherit": "core",
        "shell_environment_policy.set.GIT_CONFIG_GLOBAL": if cfg!(windows) { "NUL" } else { "/dev/null" },
    })
}

fn codex_home(cmd: &std::process::Command) -> std::path::PathBuf {
    cmd.get_envs().find(|(name, _)| *name == "CODEX_HOME").and_then(|(_, value)| value.map(std::path::PathBuf::from))
        .or_else(|| std::env::var_os("CODEX_HOME").map(Into::into))
        .unwrap_or_else(|| std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".codex"))
}

fn codex_setup_changes(cmd: &std::process::Command, bin: &std::path::Path, dir: &str) -> Vec<Option<std::time::SystemTime>> {
    let home = codex_home(cmd);
    let dir = std::path::Path::new(dir);
    [bin.to_path_buf(), home.join("auth.json"), home.join("config.toml"), home.join("AGENTS.md"), dir.join("AGENTS.md"), dir.join(".codex/config.toml")]
        .iter()
        .map(|path| path.metadata().and_then(|file| file.modified()).ok())
        .collect()
}

fn without_colors(line: &str) -> String {
    let mut text = String::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            text.push(c);
        } else if chars.next() == Some('[') {
            chars.find(|c| ('@'..='~').contains(c));
        }
    }
    text
}

async fn error_output(errors: Option<tokio::task::JoinHandle<String>>) -> Option<String> {
    tokio::time::timeout(std::time::Duration::from_secs(1), errors?).await.ok()?.ok().filter(|text| !text.is_empty())
}

async fn claude_ended(slot: &mut Option<ClaudeProc>, message: &str) -> String {
    let Some(p) = slot.as_mut() else { return message.into() };
    let errors = p.errors.take();
    let mcp: serde_json::Value = serde_json::from_str(&p.mcp).unwrap_or_default();
    let mut secrets = vec![p.api_key.clone()];
    for server in mcp.as_object().into_iter().flat_map(|servers| servers.values()) {
        for values in [&server["env"], &server["headers"]] {
            secrets.extend(values.as_object().into_iter().flat_map(|values| values.values()).filter_map(|value| value.as_str().map(String::from)));
        }
    }
    close_claude(slot).await;
    let Some(text) = error_output(errors).await else { return message.into() };
    let text = secrets.iter().filter(|secret| secret.len() > 5).fold(text, |text, secret| text.replace(secret, "[hidden]"));
    format!("Claude Code could not start.\n\nClaude Code error output:\n{text}")
}

async fn last_errors(stderr: tokio::process::ChildStderr) -> String {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut lines = BufReader::new(stderr).lines();
    let mut last = std::collections::VecDeque::new();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = without_colors(&line);
        if !line.trim().is_empty() {
            last.push_back(line.chars().take(300).collect::<String>());
            if last.len() > 5 {
                last.pop_front();
            }
        }
    }
    Vec::from(last).join("\n")
}


fn codex_model_list(id: u64) -> serde_json::Value {
    serde_json::json!({ "id": id, "method": "model/list", "params": { "limit": 100, "includeHidden": false } })
}

#[tauri::command]
async fn codex_models(alter_profile: Option<profiles::Profile>) -> Result<Vec<serde_json::Value>, String> {
    let bin = local_cli::find("codex").ok_or("Codex isn't installed.")?;
    agent_env::ready(true, alter_profile.unwrap_or_default(), false).await?;
    let mut cmd = agent_cmd(&bin);
    local_cli::apply_cli_profile(&mut cmd, "codex", alter_profile.unwrap_or_default())?;
    let mut child = tokio::process::Command::from(own_group(cmd))
        .args(["app-server"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start Codex ({e})"))?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        let mut stdin = child.stdin.take().ok_or("Codex gave no input stream")?;
        let stdout = child.stdout.take().ok_or("Codex gave no output stream")?;
        let mut lines = read_lines(stdout, Default::default());
        let cancel = ChatCancel::default();
        let stop = LocalTurnCancel::new(&cancel, "models", "list");
        codex_send(
            &mut stdin,
            serde_json::json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "alter", "title": "Alter", "version": env!("CARGO_PKG_VERSION") } } }),
        )
        .await?;
        codex_result(&mut lines, 1, &stop).await?;
        codex_send(&mut stdin, serde_json::json!({ "method": "initialized" })).await?;
        codex_send(
            &mut stdin,
            codex_model_list(2),
        )
        .await?;
        let result = codex_result(&mut lines, 2, &stop).await?;
        Ok(result["data"].as_array().cloned().unwrap_or_default())
    })
    .await
    .unwrap_or_else(|_| Err("Codex model list timed out.".to_string()));
    stop_group(&mut child).await;
    outcome
}

struct ClaudeDelivery {
    uuid: String,
    id: String,
    text: String,
    result_at: Option<std::time::Instant>,
}

fn stop_task(request_id: &str, task_id: &str) -> String {
    let request = serde_json::json!({
        "type": "control_request", "request_id": request_id,
        "request": { "subtype": "stop_task", "task_id": task_id }
    });
    format!("{request}\n")
}

#[derive(Default)]
struct ClaudeTurn {
    commands: HashSet<String>,
    open: HashSet<String>,
    stops: std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>,
    foreground: claude_follow_up::Foreground,
    session_id: Option<String>,
    initial_uuid: Option<String>,
    earlier: usize,
    delivered: HashSet<String>,
    backlog: std::collections::VecDeque<ClaudeFollowUp>,
    pending: Option<ClaudeDelivery>,
    background: HashSet<String>,
    finished: HashSet<String>,
    unnamed: usize,
    result_seen: bool,
    rejected: bool,
    awaiting: HashSet<String>,
}

impl ClaudeTurn {
    fn limit_notice(message: &str) -> bool {
        let text = message.trim();
        if text.contains(['\n', '\r']) {
            return false;
        }
        let text = text.to_ascii_lowercase().replace('’', "'");
        let Some((name, rest)) = text.split_once(" limit") else { return false };
        let Some(reset) = rest.trim_start().strip_prefix(['·', '•', '-']) else { return false };
        let Some((verb, time)) = reset.trim_start().split_once([' ', '\t']) else { return false };
        matches!(name.strip_prefix("you've hit your "), Some("5-hour" | "weekly" | "session" | "usage" | "opus" | "sonnet" | "fable"))
            && matches!(verb, "reset" | "resets") && !time.trim().is_empty()
    }

    fn background_request(&mut self, now: std::time::Instant) -> Option<serde_json::Value> {
        if self.pending.as_ref()?.result_at.is_some() || !self.awaiting.is_empty() {
            return None;
        }
        self.foreground.next(now)
    }

    async fn send_follow_up(&mut self, mut message: ClaudeFollowUp, stdin: &mut (impl tokio::io::AsyncWrite + Unpin)) -> Result<(), String> {
        use tokio::io::AsyncWriteExt;
        if message.stop {
            if ![&self.background, &self.commands, &self.open].iter().any(|tasks| tasks.contains(&message.id)) {
                return Ok(());
            }
            let reply = message.reply.take().unwrap();
            if reply.is_closed() { return Ok(()); }
            let request_id = uuid::Uuid::new_v4().to_string();
            let line = stop_task(&request_id, &message.id);
            let write = async {
                stdin.write_all(line.as_bytes()).await?;
                stdin.flush().await
            };
            if !matches!(tokio::time::timeout(std::time::Duration::from_secs(5), write).await, Ok(Ok(()))) {
                return Err("Claude did not confirm the stop request.".into());
            }
            self.stops.retain(|_, tx| !tx.is_closed());
            self.stops.insert(request_id, reply);
            return Ok(());
        }
        if self.delivered.contains(&message.id) || self.backlog.iter().any(|held| held.id == message.id) {
            if let Some(reply) = message.reply.take() { let _ = reply.send(true); }
            return Ok(());
        }
        if self.busy() {
            if let Some(reply) = message.reply.take() {
                if reply.is_closed() { return Ok(()); }
                let _ = reply.send(true);
            }
            self.backlog.push_back(message);
            return Ok(());
        }
        let uuid = uuid::Uuid::new_v4().to_string();
        let mut line = serde_json::json!({
            "type": "user", "uuid": uuid,
            "message": { "role": "user", "content": [{ "type": "text", "text": message.text }] }
        }).to_string();
        line.push('\n');
        let reply = message.reply.take();
        if reply.as_ref().is_some_and(|reply| reply.is_closed()) {
            return Ok(());
        }
        let write = async {
            stdin.write_all(line.as_bytes()).await?;
            stdin.flush().await
        };
        if !matches!(tokio::time::timeout(std::time::Duration::from_secs(5), write).await, Ok(Ok(()))) {
            return Err(CLAUDE_UNCONFIRMED.to_string());
        }
        self.delivered.insert(message.id.clone());
        self.pending = Some(ClaudeDelivery {
            uuid, id: std::mem::take(&mut message.id), text: std::mem::take(&mut message.text), result_at: None,
        });
        self.result_seen = false;
        if let Some(reply) = reply { let _ = reply.send(true); }
        Ok(())
    }

    fn busy(&self) -> bool {
        self.initial_uuid.is_some() || self.pending.is_some() || !self.awaiting.is_empty()
    }

    fn held(&mut self) -> Option<ClaudeFollowUp> {
        if self.busy() { None } else { self.backlog.pop_front() }
    }

    fn replay(&mut self, line: &str) -> Option<String> {
        let pending = self.pending.as_ref()?;
        let v: serde_json::Value = serde_json::from_str(line).ok()?;
        if v["type"] != "user" || v["isReplay"] != true || v["uuid"] != pending.uuid || !v["parent_tool_use_id"].is_null() {
            return None;
        }
        let event = serde_json::json!({ "type": "alter_follow_up", "followUpId": pending.id, "text": pending.text });
        self.pending = None;
        self.result_seen = false;
        self.rejected = false;
        Some(event.to_string())
    }

    fn can_reuse(&self, interrupted: bool) -> bool {
        self.settled() && !interrupted
    }

    fn settled(&self) -> bool {
        self.pending.is_none() && self.backlog.is_empty() && self.result_seen && self.background.is_empty() && self.unnamed == 0 && self.awaiting.is_empty()
    }

    fn terminal(status: &serde_json::Value) -> bool {
        matches!(status.as_str(), Some("completed" | "failed" | "error" | "killed" | "stopped" | "cancelled" | "canceled"))
    }

    fn finish_task(&mut self, id: &str) {
        self.commands.remove(id);
        self.open.remove(id);
        self.background.remove(id);
        self.finished.insert(id.to_string());
    }

    fn event(&mut self, line: &str) -> bool {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return false };
        self.foreground.observe(&v, std::time::Instant::now());
        let kind = v["type"].as_str().unwrap_or_default();
        let subtype = v["subtype"].as_str().unwrap_or_default();
        let task_id = v["task_id"].as_str();
        if subtype == "task_started" {
            if let Some(id) = task_id {
                self.finished.remove(id);
            }
        }
        if kind == "result" || (kind == "system" && subtype == "init") {
            if let Some(id) = v["session_id"].as_str() {
                self.session_id = Some(id.to_owned());
            }
        }
        match (kind, subtype) {
            ("rate_limit_event", _) => {
                let info = &v["rate_limit_info"];
                self.rejected = info["status"] == "rejected" && info["rateLimitType"] == "five_hour";
                return false;
            }
            ("result", _) => {
                self.awaiting.clear();
                if self.initial_uuid.is_some() && self.earlier > 0 {
                    self.earlier -= 1;
                    self.rejected = false;
                    return false;
                }
                let limit = v["result"].as_str().is_some_and(|message| {
                    Self::limit_notice(message) || (self.rejected && matches!(
                        message.trim().trim_end_matches('.').to_ascii_lowercase().replace('’', "'").as_str(),
                        "you've hit your usage limit" | "you've hit your 5-hour limit" | "you've hit your session limit" | "usage limit reached"
                    ))
                });
                if limit || v["is_error"] == true || subtype.starts_with("error") {
                    self.result_seen = false;
                    return true;
                }
                if self.initial_uuid.is_some() {
                    return false;
                }
                if let Some(pending) = self.pending.as_mut() {
                    pending.result_at.get_or_insert_with(std::time::Instant::now);
                    return false;
                }
                self.result_seen = true;
                let more = !self.finished.is_empty() && v["num_turns"] == 0 && v["result"] == "";
                return self.settled() && !more;
            }
            ("control_response", _) => {
                let response = &v["response"];
                if let Some(reply) = response["request_id"].as_str().and_then(|id| self.stops.remove(id)) {
                    let _ = reply.send(response["subtype"] == "success");
                }
            }
            ("system", "task_started" | "task_progress") if v["task_type"] == "local_bash" => {
                if let Some(id) = task_id.filter(|id| !self.finished.contains(*id)) {
                    self.commands.insert(id.to_string());
                }
            }
            ("system", "task_started" | "task_progress") if v["task_type"] == "local_agent" || v["subagent_type"].is_string() => {
                if let Some(id) = task_id.filter(|id| !self.finished.contains(*id)) {
                    self.background.insert(id.to_string());
                }
            }
            ("system", "task_updated") if Self::terminal(&v["patch"]["status"]) => {
                if let Some(id) = task_id {
                    self.finish_task(id);
                }
            }
            ("system", "background_tasks_changed") => {
                if let Some(tasks) = v["tasks"].as_array() {
                    self.background.clear();
                    self.open.clear();
                    self.unnamed = 0;
                    for task in tasks {
                        let id = task.as_str().or_else(|| task["id"].as_str()).or_else(|| task["task_id"].as_str());
                        if Self::terminal(&task["status"]) {
                            if let Some(id) = id {
                                self.finish_task(id);
                            }
                        } else if let Some(id) = id {
                            if !self.finished.contains(id) {
                                let tasks = if task["task_type"] == "local_bash" { &mut self.open } else { &mut self.background };
                                tasks.insert(id.to_string());
                            }
                        } else {
                            self.unnamed += 1;
                        }
                    }
                }
            }
            ("system", "task_notification") => {
                if let Some(id) = task_id {
                    self.finish_task(id);
                }
            }
            ("control_request", _) if v["request"]["subtype"] == "can_use_tool" => {
                self.result_seen = false;
                if let Some(id) = v["request_id"].as_str() {
                    self.awaiting.insert(id.to_string());
                }
            }
            ("control_cancel_request", _) => {
                if let Some(id) = v["request_id"].as_str() {
                    self.awaiting.remove(id);
                }
            }
            ("assistant" | "user" | "stream_event", _) if v["parent_tool_use_id"].is_null() => {
                if kind == "user" && v["isReplay"] == true && self.initial_uuid.as_ref().is_some_and(|id| v["uuid"] == *id) {
                    self.initial_uuid = None;
                }
                self.result_seen = false;
            }
            _ => {}
        }
        false
    }
}

#[cfg(test)]
mod local_turn_tests {
    use super::*;

    #[test]
    fn paired_reviews_limit_files_and_room_permissions() {
        let ask = reviewer_args("review-ask");
        assert_eq!(ask, ["--permission-mode", "default", "--restricted", "--disable-slash-commands",
            "--strict-mcp-config", "--tools", "Read,Glob,Grep"]);
        assert_eq!(reviewer_args("review-plan"), ask);
        let auto = reviewer_args("review-auto");
        assert!(auto.starts_with(&ask));
        assert_eq!(&auto[ask.len()..], &["--allowedTools", "mcp__alter-bridge__bridge_read,mcp__alter-bridge__bridge_send"]);
        assert!(reviewer_mcp(None).is_err());
        let unbound = serde_json::json!({"alter-bridge": {"args": ["fixture", "claude", "--inbox"]}});
        assert!(reviewer_mcp(Some(&unbound)).is_err());
    }

    #[test]
    fn the_own_browser_stays_off_where_nobody_decides() {
        for perm in ["default", "acceptEdits", "bypassPermissions"] {
            assert!(may_use_chrome(true, perm, "", false));
            assert!(!may_use_chrome(false, perm, "", false));
            assert!(!may_use_chrome(true, perm, "", true));
            assert!(!may_use_chrome(true, perm, "sk-test", false));
        }
        for perm in ["plan", "chat", "review-auto", "review-ask", "review-plan"] {
            assert!(!may_use_chrome(true, perm, "", false));
        }
        let mut mcp = Some(serde_json::json!({ "tabs": {}, "browser": {} }));
        tab_control::leave_out(&mut mcp);
        assert_eq!(mcp, Some(serde_json::json!({ "browser": {} })));
        tab_control::leave_out(&mut None);
    }

    #[test]
    fn scripts_and_uploads_in_the_own_browser_always_ask_outside_full_access() {
        let mcp = serde_json::json!({ "tabs": {} });
        for perm in ["default", "acceptEdits", "plan"] {
            assert_eq!(claude_asks(false, perm, Some(&mcp)), ["mcp__tabs__run_script", "mcp__tabs__upload_file"]);
        }
        assert_eq!(claude_asks(true, "default", None), ["mcp__claude-in-chrome"]);
        assert!(claude_asks(true, "bypassPermissions", Some(&mcp)).is_empty());
    }

    #[test]
    fn model_progress_resets_the_deadline_but_heartbeats_do_not() {
        for line in [": ping", "data: {}", r#"data: {"type":"ping"}"#,
            r#"data: {"choices":[{"delta":{"content":""},"finish_reason":null}]}"#] {
            assert_eq!(chat_event(line), ChatEvent::Idle);
        }
        for line in [r#"data: {"choices":[{"delta":{"content":"hello"}}]}"#,
            r#"data: {"choices":[{"delta":{"reasoning_content":"planning"}}]}"#,
            r#"data: {"choices":[{"delta":{"tool_calls":[{"id":"a"}]}}]}"#] {
            assert_eq!(chat_event(line), ChatEvent::Progress);
        }
    }

    #[test]
    fn terminal_chat_events_do_not_wait_for_the_connection_to_close() {
        assert_eq!(chat_event(r#"data: {"choices":[{"finish_reason":"tool_calls"}]}"#), ChatEvent::Closing);
        assert_eq!(chat_event(r#"data: {"choices":[],"usage":{"total_tokens":9}}"#), ChatEvent::Idle);
        for line in ["data: [DONE]",
            r#"{"choices":[{"message":{"content":"done"}}]}"#,
            r#"data: {"error":{"message":"quota"}}"#] {
            assert_eq!(chat_event(line), ChatEvent::Finished);
        }
    }

    const ACTIVE: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"id":"a"},{"id":"b"}]}"#;
    const FIRST: &str = r#"{"type":"system","subtype":"task_notification","task_id":"a"}"#;
    const SECOND: &str = r#"{"type":"system","subtype":"task_notification","task_id":"b"}"#;
    const RESULT: &str = r#"{"type": "result", "subtype": "success"}"#;

    #[test]
    fn stop_before_start_survives_initialization_and_does_not_cancel_the_next_turn() {
        let state = ChatCancel::default();
        state.request("first");
        assert!(LocalTurnCancel::new(&state, "chat", "first").stopped());
        assert!(!state.is_cancelled("first"));
        let next = LocalTurnCancel::new(&state, "chat", "second");
        state.request("first");
        assert!(!next.stopped());
        state.request("second");
        assert!(next.stopped());
    }

    #[test]
    fn compacted_chats_cannot_reuse_a_warm_claude_session() {
        let mut turn = ClaudeTurn::default();
        assert!(!same_claude_session(None, None));
        assert!(!same_claude_session(Some(""), Some("")));
        assert!(!turn.event(r#"{"type":"system","subtype":"init","session_id":"old"}"#));
        assert!(turn.event(RESULT));
        let running = turn.session_id.as_deref();
        assert!(same_claude_session(Some("old"), running));
        assert!(!same_claude_session(Some("another"), running));
        assert!(!same_claude_session(None, running));
    }

    #[test]
    fn a_turn_that_ends_before_the_prompt_is_picked_up_does_not_finish_the_prompt() {
        let mut turn = ClaudeTurn { initial_uuid: Some("prompt".into()), ..ClaudeTurn::default() };
        assert!(!turn.event(r#"{"type":"user","isReplay":true,"uuid":"notice"}"#));
        assert!(!turn.event(RESULT));
        assert!(!turn.event(r#"{"type":"user","isReplay":true,"uuid":"prompt"}"#));
        assert!(turn.event(RESULT));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_an_agent_stops_commands_in_their_own_session() {
        let mut command = std::process::Command::new("sh");
        command.args(["-c", "perl -MPOSIX -e 'POSIX::setsid(); $| = 1; print qq($$\\n); exec q(sleep), q(61)' & wait"]);
        let mut child = tokio::process::Command::from(own_group(command)).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let mut line = String::new();
        tokio::io::AsyncBufReadExt::read_line(&mut tokio::io::BufReader::new(child.stdout.take().unwrap()), &mut line).await.unwrap();
        let pid: i32 = line.trim().parse().unwrap();
        assert_ne!(unsafe { libc::getpgid(pid) }, child.id().unwrap() as i32);
        stop_group(&mut child).await;
        let mut gone = false;
        for _ in 0..50 {
            gone = unsafe { libc::kill(pid, 0) } != 0;
            if gone { break; }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(gone, "The command outlived its agent");
    }

    #[tokio::test]
    async fn claude_stop_task_requires_live_task_and_matching_ack() {
        for task_type in ["local_bash", "local_agent"] {
            let state = ClaudeState::default();
            let mut inbox = state.inbox("chat", "run".into());
            let mut turn = ClaudeTurn::default();
            let mut stdin = Vec::new();
            let stop = |run: &str| state.dispatch("chat".into(), run.into(), "a".into(), String::new(), true);
            assert_eq!(stop("old").await, Ok(false));
            turn.event(&serde_json::json!({"type":"system","subtype":"task_started","task_type":task_type,"task_id":"a"}).to_string());
            let (result, ()) = tokio::join!(biased; stop("run"), async {
                turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.unwrap();
                let request: serde_json::Value = serde_json::from_slice(&stdin).unwrap();
                assert_eq!(request["request"], serde_json::json!({"subtype":"stop_task","task_id":"a"}));
                turn.event(&serde_json::json!({"type":"control_response","response":{"request_id":request["request_id"],"subtype":"success"}}).to_string());
            });
            assert_eq!(result, Ok(true));
            turn.event(FIRST);
            stdin.clear();
            let (result, ()) = tokio::join!(biased; stop("run"), async {
                turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.unwrap();
            });
            assert_eq!(result, Ok(false));
            assert!(stdin.is_empty());
        }
    }

    #[tokio::test]
    async fn claude_follow_up_waits_for_the_right_replay_before_finishing() {
        let state = ClaudeState::default();
        let mut inbox = state.inbox("chat", "run".into());
        let mut turn = ClaudeTurn::default();
        let mut stdin = Vec::new();
        turn.initial_uuid = Some("first".into());
        assert!(!turn.event(r#"{"type":"user","isReplay":true,"uuid":"other"}"#));
        let (result, ()) = tokio::join!(biased;
            state.follow_up("chat".into(), "run".into(), "msg".into(), "Add tests".into()),
            async { turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.unwrap() }
        );
        assert_eq!(result, Ok(true));
        assert!(stdin.is_empty());
        assert!(turn.held().is_none());
        assert!(!turn.event(RESULT));
        assert!(!turn.event(r#"{"type":"user","isReplay":true,"uuid":"first"}"#));
        let held = turn.held().unwrap();
        turn.send_follow_up(held, &mut stdin).await.unwrap();
        for _ in 0..2 {
            let (result, ()) = tokio::join!(biased;
                state.follow_up("chat".into(), "run".into(), "msg".into(), "Add tests".into()),
                async { turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.unwrap() }
            );
            assert_eq!(result, Ok(true));
        }
        let mut echo: serde_json::Value = serde_json::from_slice(&stdin).unwrap();
        assert_eq!(echo["message"]["content"][0]["text"], "Add tests");
        assert!(!turn.event(RESULT));
        assert!(!turn.settled());
        assert!(turn.replay(&echo.to_string()).is_none());
        assert!(turn.replay(r#"{"type":"user","isReplay":true,"uuid":"old"}"#).is_none());
        echo["isReplay"] = true.into();
        let marker = turn.replay(&echo.to_string()).unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&marker).unwrap(),
            serde_json::json!({"type":"alter_follow_up","followUpId":"msg","text":"Add tests"}));
        assert!(turn.replay(&echo.to_string()).is_none());
        assert!(!turn.settled());
        assert!(turn.event(RESULT));
    }

    #[test]
    fn only_move_foreground_work_for_an_unread_follow_up_after_approval() {
        let mut turn = ClaudeTurn::default();
        turn.event(r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"cmd","name":"Bash"}]}}"#);
        let due = std::time::Instant::now() + std::time::Duration::from_secs(4);
        assert!(turn.background_request(due).is_none());
        turn.pending = Some(ClaudeDelivery {
            uuid: "echo".into(), id: "msg".into(), text: "Add tests".into(), result_at: None,
        });
        turn.event(r#"{"type":"control_request","request_id":"ask","request":{"subtype":"can_use_tool"}}"#);
        assert!(turn.background_request(due).is_none());
        turn.awaiting.clear();
        let request = turn.background_request(due).unwrap();
        assert_eq!(request["request"]["tool_use_id"], "cmd");
        turn.event(&serde_json::json!({"type":"control_response","response":{"request_id":request["request_id"],
            "subtype":"success","response":{"backgrounded":false}}}).to_string());
        assert!(turn.replay(r#"{"type":"user","isReplay":true,"uuid":"echo"}"#).is_some());
        assert!(turn.background_request(due + std::time::Duration::from_secs(3)).is_none());
    }

    #[tokio::test]
    async fn claude_reads_every_message_sent_during_a_task_in_order() {
        let state = ClaudeState::default();
        let mut inbox = state.inbox("chat", "run".into());
        let mut turn = ClaudeTurn::default();
        let mut stdin = Vec::new();
        let mut texts = Vec::new();
        for (id, text) in [("a", "First"), ("b", "Second"), ("c", "Third")] {
            let (result, ()) = tokio::join!(biased;
                state.follow_up("chat".into(), "run".into(), id.into(), text.into()),
                async { turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.unwrap() }
            );
            assert_eq!(result, Ok(true));
        }
        for expected in ["First", "Second", "Third"] {
            let mut echo: serde_json::Value = serde_json::from_slice(&stdin).unwrap();
            stdin.clear();
            assert_eq!(echo["message"]["content"][0]["text"], expected);
            assert!(turn.held().is_none());
            assert!(!turn.event(RESULT));
            echo["isReplay"] = true.into();
            let marker: serde_json::Value = serde_json::from_str(&turn.replay(&echo.to_string()).unwrap()).unwrap();
            texts.push(marker["text"].as_str().unwrap().to_string());
            if let Some(next) = turn.held() {
                turn.send_follow_up(next, &mut stdin).await.unwrap();
            }
        }
        assert_eq!(texts, ["First", "Second", "Third"]);
        assert!(stdin.is_empty());
        assert!(turn.event(RESULT));
    }

    #[tokio::test]
    async fn claude_follow_up_only_queues_unwritten_messages() {
        let state = ClaudeState::default();
        let inbox = state.inbox("chat", "run".into());
        let send = |chat: &str, run: &str| state.follow_up(chat.into(), run.into(), "msg".into(), "test".into());
        assert_eq!(send("other", "run").await, Ok(false));
        assert_eq!(send("chat", "old").await, Ok(false));
        let (result, ()) = tokio::join!(biased; send("chat", "run"), async { drop(inbox) });
        assert_eq!(result, Ok(false));
        assert_eq!(send("chat", "run").await, Ok(false));
        let mut inbox = state.inbox("chat", "run".into());
        let mut turn = ClaudeTurn::default();
        let (mut stdin, peer) = tokio::io::duplex(256);
        drop(peer);
        let (result, ()) = tokio::join!(biased; send("chat", "run"), async {
            assert!(turn.send_follow_up(inbox.rx.try_recv().unwrap(), &mut stdin).await.is_err());
        });
        assert_eq!(result, Err(CLAUDE_UNCONFIRMED.to_string()));
    }

    #[test]
    fn claude_keeps_research_alive_without_a_task_snapshot() {
        let mut turn = ClaudeTurn::default();
        for line in [
            r#"{"type":"system","subtype":"task_started","task_type":"local_agent","task_id":"a"}"#,
            r#"{"type":"system","subtype":"task_started","subagent_type":"Explore","task_id":"b"}"#,
            RESULT, FIRST, RESULT,
        ] {
            assert!(!turn.event(line));
            assert!(!turn.settled());
        }
        assert!(!turn.event(r#"{"type":"system","subtype":"task_updated","task_id":"b","patch":{"status":"completed"}}"#));
        assert!(!turn.event(SECOND));
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_terminal_updates_survive_late_progress_and_snapshots() {
        for status in ["completed", "failed", "error", "killed", "stopped", "cancelled", "canceled"] {
            let mut turn = ClaudeTurn::default();
            assert!(!turn.event(ACTIVE));
            let update = serde_json::json!({"type":"system","subtype":"task_updated","task_id":"a","patch":{"status":status}});
            assert!(!turn.event(&update.to_string()));
            assert!(!turn.event(r#"{"type":"system","subtype":"task_progress","task_type":"local_agent","task_id":"a"}"#));
            assert!(!turn.event(ACTIVE));
            assert!(!turn.event(RESULT));
            assert!(!turn.event(SECOND));
            assert!(turn.settled(), "{status}");
            assert!(!turn.event(ACTIVE));
            assert!(turn.settled());
        }
    }

    #[test]
    fn claude_snapshots_count_only_unfinished_tasks() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"status":"failed"},{"id":"a","status":"completed"},"b"]}"#));
        assert!(!turn.event(RESULT));
        assert!(!turn.event(SECOND));
        assert!(turn.settled());
        const SERVER: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"s","run_id":"r","task_type":"local_bash","description":"Start the dev server"}]}"#;
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(SERVER));
        assert!(turn.event(RESULT));
        assert!(turn.can_reuse(false));
    }

    #[test]
    fn claude_waits_for_a_stopped_agent_that_was_started_again() {
        const NOTICE: &str = r#"{"type":"system","subtype":"task_notification","task_id":"a","status":"stopped"}"#;
        const STARTED: &str = r#"{"type":"system","subtype":"task_started","task_id":"a","task_type":"local_agent"}"#;
        const LIST: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"a","task_type":"local_agent"}]}"#;
        let mut turn = ClaudeTurn::default();
        for line in [NOTICE, LIST, STARTED, RESULT] {
            assert!(!turn.event(line));
        }
        assert!(!turn.settled());
        turn.event(r#"{"type":"system","subtype":"task_notification","task_id":"a","status":"completed"}"#);
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_error_ends_the_turn_even_before_a_replay() {
        let mut turn = ClaudeTurn { initial_uuid: Some("prompt".into()), ..ClaudeTurn::default() };
        assert!(turn.event(r#"{"type":"result","subtype":"error_during_execution"}"#));
        assert!(!turn.can_reuse(false));
        let pending = ClaudeDelivery { uuid: "u".into(), id: "id".into(), text: "next".into(), result_at: None };
        let mut turn = ClaudeTurn { pending: Some(pending), ..ClaudeTurn::default() };
        assert!(!turn.event(ACTIVE));
        assert!(turn.event(r#"{"type":"result","is_error":true,"result":"Usage limit reached"}"#));
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(ACTIVE));
        assert!(!turn.event(r#"{"type":"result","result":"The notice says You've hit your 5-hour limit · resets 3pm"}"#));
        assert!(turn.event(r#"{"type":"result","result":"You've hit your 5-hour limit · resets 3:20pm (Asia/Calcutta)"}"#));
        assert!(!turn.can_reuse(false));
    }

    #[test]
    fn an_error_from_an_earlier_turn_does_not_end_the_new_message() {
        const REPLAY: &str = r#"{"type":"user","uuid":"prompt","isReplay":true}"#;
        for error in [
            r#"{"type":"result","subtype":"success","is_error":true,"result":"API Error: 400"}"#,
            r#"{"type":"result","result":"You've hit your 5-hour limit · resets 3pm"}"#,
        ] {
            let new = || ClaudeTurn { initial_uuid: Some("prompt".into()), earlier: 1, ..ClaudeTurn::default() };
            let mut turn = new();
            assert!(!turn.event(error));
            assert!(!turn.event(REPLAY));
            assert!(turn.event(RESULT));
            for between in [None, Some(REPLAY)] {
                let mut turn = new();
                assert!(!turn.event(error));
                assert!(between.is_none_or(|line| !turn.event(line)));
                assert!(turn.event(error));
            }
            let mut turn = new();
            assert!(!turn.event(REPLAY));
            assert!(turn.event(error));
        }
    }

    #[test]
    fn short_limit_message_needs_a_confirmed_rejection() {
        let mut turn = ClaudeTurn::default();
        let short = r#"{"type":"result","result":"You've hit your usage limit."}"#;
        assert!(!turn.event(ACTIVE));
        assert!(!turn.event(short));
        assert!(!turn.event(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}"#));
        assert!(!turn.event(r#"{"type":"result","result":"Example: You've hit your usage limit."}"#));
        assert!(turn.event(short));
        assert!(!turn.can_reuse(false));
    }

    #[test]
    fn claude_only_ends_background_work_for_standalone_limit_notices() {
        for message in [
            "You've hit your 5-hour limit • resets 3pm",
            "You’ve hit your weekly limit - resets Friday",
            "You've hit your Opus limit · resets 3pm",
            "You've hit your session limit·reset 10am",
        ] {
            let mut turn = ClaudeTurn::default();
            assert!(!turn.event(ACTIVE));
            assert!(!turn.event(&serde_json::json!({"type":"result","result":format!("Example:\n\n{message}")}).to_string()));
            assert!(turn.event(&serde_json::json!({"type":"result","result":message}).to_string()));
            assert!(!turn.can_reuse(false));
        }
        assert!(!ClaudeTurn::limit_notice("You've hit your 5-hour limit • resets "));
    }

    #[test]
    fn claude_waits_for_both_agents_but_accepts_a_single_final_answer() {
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, FIRST, FIRST, RESULT] {
            assert!(!turn.event(line));
        }
        assert!(!turn.settled());
        assert!(!turn.event(SECOND));
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_waits_for_the_answer_after_two_agents_end_together() {
        const EMPTY: &str = r#"{"type":"result","subtype":"success","num_turns":0,"result":""}"#;
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, RESULT, FIRST, SECOND, EMPTY] {
            assert!(!turn.event(line));
        }
        assert!(turn.settled());
        assert!(!turn.event(r#"{"type":"stream_event","event":{"type":"message_start"}}"#));
        assert!(turn.event(RESULT));
        assert!(ClaudeTurn::default().event(EMPTY));
    }

    #[test]
    fn claude_does_not_end_during_a_quiet_followup() {
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, RESULT, FIRST, SECOND] {
            assert!(!turn.event(line));
        }
        assert!(turn.settled());
        assert!(!turn.event(r#"{"type":"stream_event","event":{"type":"message_start"}}"#));
        assert!(!turn.settled());
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_only_counts_top_level_events() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(r#"{"type":"assistant","input":{"type":"result"}}"#));
        assert!(!turn.settled());
        assert!(!turn.event(r#"{"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool"}}"#));
        assert!(!turn.event(r#"{"type":"control_cancel_request","request_id":"b"}"#));
        assert!(turn.awaiting.contains("a"));
        assert!(!turn.event(r#"{"type":"control_cancel_request","request_id":"a"}"#));
        assert!(turn.awaiting.is_empty());
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_result_releases_a_prompt_even_if_cancel_was_lost() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(r#"{"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool"}}"#));
        assert!(turn.event(RESULT));
        assert!(turn.awaiting.is_empty());
    }

    #[test]
    fn claude_interrupted_workers_cannot_answer_the_queued_message() {
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, FIRST, SECOND] {
            assert!(!turn.event(line));
        }
        assert!(turn.event(RESULT));
        assert!(!turn.can_reuse(true));
        assert!(turn.can_reuse(false));
    }

    #[test]
    fn claude_terminal_error_does_not_wait_for_jobs() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(ACTIVE));
        assert!(turn.event(r#"{"type":"result","is_error":true}"#));
    }

    #[test]
    fn codex_progress_is_scoped_to_the_current_turn() {
        let event = serde_json::json!({"params":{"turnId":"new","threadId":"chat"}});
        assert!(super::codex_progress_matches(&event, "chat", Some("new")));
        assert!(!super::codex_progress_matches(&event, "other", Some("new")));
        assert!(!super::codex_progress_matches(&event, "chat", Some("old")));
        assert!(!super::codex_progress_matches(&event, "chat", None));
    }

    #[test]
    fn codex_ignores_other_thread_and_previous_turn_completions() {
        let event = serde_json::json!({"params":{"threadId":"main","turn":{"id":"active"}}});
        assert!(!codex_turn_matches(&event, "child", Some("active")));
        assert!(!codex_turn_matches(&event, "main", Some("previous")));
        assert!(codex_turn_matches(&event, "main", Some("active")));
    }
}

const CLAUDE_CODE_FILES: &[&str] = &[".mcp.json", ".claude/settings.json", ".claude/settings.local.json", ".claude/skills", ".claude/commands", ".claude/agents", ".claude/workflows", ".claude/scheduled_tasks.json"];
const CODEX_FILES: &[&str] = &[".codex"];

fn folder_runs_code(cwd: &std::path::Path, files: &[&str]) -> bool {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let home = home.canonicalize().unwrap_or(home);
    let git = git_folder(cwd);
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    cwd.ancestors().chain(real.ancestors()).chain(git.iter().flat_map(|dir| dir.ancestors())).filter(|dir| dir.canonicalize().map_or(*dir != home, |dir| dir != home)).any(|dir| files.iter().any(|file| dir.join(file).exists()))
}

fn git_folder(cwd: &std::path::Path) -> Option<std::path::PathBuf> {
    let dir = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    dir.ancestors().find_map(|d| {
        let link = std::fs::read_to_string(d.join(".git")).ok()?;
        let git = d.join(link.trim().strip_prefix("gitdir:")?.trim());
        Some(git.canonicalize().unwrap_or(git))
    })
}

fn main_checkout(cwd: &std::path::Path) -> Option<std::path::PathBuf> {
    git_folder(cwd)?.ancestors().find(|a| a.file_name().is_some_and(|n| n == ".git")).and_then(|a| a.parent()).map(|p| p.to_path_buf())
}

fn codex_trust(cwd: &std::path::Path, level: &str) -> String {
    let real = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let main = main_checkout(cwd);
    let mut folders: Vec<String> = cwd.ancestors().chain(real.ancestors()).chain(main.iter().flat_map(|dir| dir.ancestors())).map(panel_limits::plain)
        .flat_map(|dir| if cfg!(windows) { vec![dir.to_lowercase(), dir] } else { vec![dir] }).collect();
    folders.sort();
    folders.dedup();
    let entries: Vec<String> = folders.iter().map(|dir| format!("{}={{trust_level=\"{level}\"}}", serde_json::json!(dir))).collect();
    format!("projects={{{}}}", entries.join(","))
}

fn trust_root(cwd: &std::path::Path, worktrees: &std::path::Path) -> std::path::PathBuf {
    let dir = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    if !dir.starts_with(worktrees.canonicalize().unwrap_or_else(|_| worktrees.to_path_buf())) {
        return dir;
    }
    main_checkout(&dir).unwrap_or(dir)
}

fn folder_listed(list: &[std::path::PathBuf], root: &std::path::Path) -> bool {
    list.iter().any(|folder| root.starts_with(folder))
}

fn trusted_folders(file: &std::path::Path) -> Vec<std::path::PathBuf> {
    std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

static DECLINED: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());

#[tauri::command]
async fn trust_folder(app: tauri::AppHandle, cwd: String) -> bool {
    let root = trust_root(std::path::Path::new(&cwd), &data_dir().join("worktrees"));
    DECLINED.lock().unwrap().retain(|folder| !root.starts_with(folder));
    folder_trusted(app, cwd, &[CLAUDE_CODE_FILES, CODEX_FILES].concat()).await
}

fn trusted_now(cwd: &str) -> bool {
    let root = trust_root(std::path::Path::new(cwd), &data_dir().join("worktrees"));
    folder_listed(&trusted_folders(&data_dir().join("trusted-folders.json")), &root)
}

#[cfg(not(test))]
async fn ask_to_trust<R: tauri::Runtime>(app: tauri::AppHandle<R>, root: &std::path::Path) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let dialog = app.dialog()
        .message(format!(
            "{} has its own settings, skills, commands or agents for Claude Code or Codex. They can run commands on this computer.\n\nTrust this folder to use them? Without trust, chats here use only your own settings and leave out this folder's instructions, such as CLAUDE.md or AGENTS.md.",
            root.display()
        ))
        .title("Trust this folder?")
        .buttons(MessageDialogButtons::OkCancelCustom("Trust folder".into(), "Not now".into()));
    tokio::task::spawn_blocking(move || dialog.blocking_show()).await.unwrap_or(false)
}

#[cfg(test)]
async fn ask_to_trust<R: tauri::Runtime>(_: tauri::AppHandle<R>, _: &std::path::Path) -> bool {
    false
}

fn trust_settled(cwd: &str, files: &[&str]) -> bool {
    !folder_runs_code(std::path::Path::new(cwd), files) || trusted_now(cwd)
}

async fn folder_allowed<R: tauri::Runtime>(app: tauri::AppHandle<R>, cwd: String, files: &[&str], unattended: bool) -> bool {
    if unattended {
        return trust_settled(&cwd, files);
    }
    folder_trusted(app, cwd, files).await
}

async fn trust_answer<R: tauri::Runtime>(app: &tauri::AppHandle<R>, cwd: &str, files: &'static [&'static str], unattended: bool, stop: &LocalTurnCancel<'_>) -> Option<bool> {
    let mut trust = tokio::spawn(folder_allowed(app.clone(), cwd.to_string(), files, unattended));
    loop {
        tokio::select! {
            answer = &mut trust => return Some(answer.unwrap_or(false)),
            _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                if stop.stopped() {
                    return None;
                }
            }
        }
    }
}

async fn folder_trusted<R: tauri::Runtime>(app: tauri::AppHandle<R>, cwd: String, files: &[&str]) -> bool {
    static ASKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let cwd = std::path::Path::new(&cwd);
    if !folder_runs_code(cwd, files) {
        return true;
    }
    let root = trust_root(cwd, &data_dir().join("worktrees"));
    let file = data_dir().join("trusted-folders.json");
    let answered = || {
        if folder_listed(&trusted_folders(&file), &root) {
            return Some(true);
        }
        folder_listed(&DECLINED.lock().unwrap(), &root).then_some(false)
    };
    if let Some(answer) = answered() {
        return answer;
    }
    let _asking = ASKING.lock().await;
    if let Some(answer) = answered() {
        return answer;
    }
    if !ask_to_trust(app, &root).await {
        DECLINED.lock().unwrap().push(root);
        return false;
    }
    let mut trusted = trusted_folders(&file);
    trusted.push(root);
    let saved = serde_json::to_vec(&trusted).map_err(|e| e.to_string())
        .and_then(|bytes| storage_dir(data_dir()).and_then(|_| replace_storage_file(&file, &bytes)));
    if let Err(e) = saved {
        eprintln!("[alter] could not save trusted folders: {e}");
    }
    true
}

#[test]
fn project_settings_need_trust_once_per_folder() {
    let base = tempfile::tempdir().unwrap();
    let base = base.path().canonicalize().unwrap();
    let (repo, worktrees) = (base.join("repo"), base.join("worktrees"));
    let tree = worktrees.join("task");
    std::fs::create_dir_all(repo.join("src")).unwrap();
    std::fs::create_dir_all(&tree).unwrap();
    assert!(!folder_runs_code(&repo.join("src"), CLAUDE_CODE_FILES));
    assert!(trust_settled(repo.to_str().unwrap(), CLAUDE_CODE_FILES));
    for folder in [".claude/skills", ".claude/commands", ".claude/agents"] {
        std::fs::create_dir_all(repo.join(folder)).unwrap();
        assert!(folder_runs_code(&repo.join("src"), CLAUDE_CODE_FILES));
        std::fs::remove_dir(repo.join(folder)).unwrap();
    }
    #[cfg(unix)]
    {
        std::fs::create_dir_all(repo.join("packages/app")).unwrap();
        std::fs::create_dir_all(repo.join("packages/.claude/skills")).unwrap();
        std::os::unix::fs::symlink("packages/app", repo.join("app")).unwrap();
        assert!(folder_runs_code(&repo.join("app"), CLAUDE_CODE_FILES));
        let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
        std::os::unix::fs::symlink(&home, base.join("home")).unwrap();
        assert_eq!(folder_runs_code(&base.join("home"), CLAUDE_CODE_FILES), folder_runs_code(&home, CLAUDE_CODE_FILES));
    }
    std::fs::create_dir_all(repo.join(".codex")).unwrap();
    assert!(!folder_runs_code(&repo.join("src"), CLAUDE_CODE_FILES));
    assert!(folder_runs_code(&repo.join("src"), CODEX_FILES));
    std::fs::write(repo.join(".mcp.json"), "{}").unwrap();
    assert!(folder_runs_code(&repo.join("src"), CLAUDE_CODE_FILES));
    assert!(!trust_settled(repo.to_str().unwrap(), CLAUDE_CODE_FILES));
    assert_eq!(trust_root(&repo.join("src"), &worktrees), repo.join("src"));
    std::fs::write(tree.join(".git"), format!("gitdir: {}\n", repo.join(".git/worktrees/task").display())).unwrap();
    assert_eq!(trust_root(&tree, &worktrees), repo);
    assert!(folder_runs_code(&tree, CLAUDE_CODE_FILES));
    std::fs::create_dir_all(repo.join(".git/worktrees/task")).unwrap();
    std::fs::write(tree.join(".git"), "gitdir: ../../repo/.git/worktrees/task\n").unwrap();
    assert_eq!(trust_root(&tree, &worktrees), repo);
    let (bare, tree) = (base.join("bare"), base.join("tree"));
    std::fs::create_dir_all(bare.join("worktrees/tree")).unwrap();
    std::fs::create_dir_all(&tree).unwrap();
    std::fs::write(tree.join(".git"), "gitdir: ../bare/worktrees/tree\n").unwrap();
    assert!(!folder_runs_code(&tree, CLAUDE_CODE_FILES));
    std::fs::create_dir_all(bare.join(".claude/skills")).unwrap();
    assert!(folder_runs_code(&tree, CLAUDE_CODE_FILES));
    assert!(folder_listed(&[repo.clone()], &repo.join("src")));
    assert!(!folder_listed(&[repo.join("src")], &repo));
}

fn claude_asks(chrome: bool, perm: &str, mcp: Option<&serde_json::Value>) -> Vec<String> {
    if perm == "bypassPermissions" {
        return Vec::new();
    }
    let tabs = mcp.is_some_and(|m| m.get("tabs").is_some());
    let mut ask: Vec<String> = chrome.then(|| "mcp__claude-in-chrome".into()).into_iter().collect();
    ask.extend(tab_control::NEEDS_YES.iter().filter(|_| tabs).map(|name| format!("mcp__tabs__{name}")));
    ask
}

fn may_use_chrome(wanted: bool, perm: &str, api_key: &str, unattended: bool) -> bool {
    wanted && !unattended && api_key.is_empty() && matches!(perm, "default" | "acceptEdits" | "bypassPermissions")
}

fn reviewer_args(mode: &str) -> Vec<&'static str> {
    let mut args = vec![
        "--permission-mode", "default", "--restricted", "--disable-slash-commands",
        "--strict-mcp-config", "--tools", "Read,Glob,Grep",
    ];
    if mode == "review-auto" {
        args.extend(["--allowedTools", "mcp__alter-bridge__bridge_read,mcp__alter-bridge__bridge_send"]);
    }
    args
}

fn reviewer_mcp(servers: Option<&serde_json::Value>) -> Result<serde_json::Value, String> {
    let room = servers.and_then(|v| v["alter-bridge"]["args"][2].as_str())
        .filter(|s| (3..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
        .ok_or("A paired review requires a valid bridge room.")?;
    let connector = bridge_connector()?;
    Ok(serde_json::json!({
        "alter-bridge": { "command": connector["command"], "args": [connector["script"], "claude", room] }
    }))
}

#[tauri::command]
async fn claude_code<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    run_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    speed: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    api_key: Option<String>,
    alter_profile: Option<profiles::Profile>,
    unattended: Option<bool>,
    away: Option<bool>,
    fork: Option<bool>,
    rewind: Option<rewind::Rewind>,
    background: Option<String>,
    own_browser: Option<bool>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<bool, String> {
    let run = app.state::<local_runs::Registry>().start(&conv_id, &run_id, "claude", alter_profile.unwrap_or_default(), on_chunk)?;
    let on_chunk = run.clone();
    run.execute(run_claude(app, prompt, cwd, conv_id, run_id, session_id, model, effort, speed, permission_mode, images, identity, mcp, api_key, alter_profile.unwrap_or_default(), unattended.unwrap_or(false), away.unwrap_or(false), fork.unwrap_or(false), rewind, background, own_browser.unwrap_or(false), on_chunk)).await
}

const CLAUDE_THINKING: &str = r#"{"type":"control_request","request_id":"alter-thinking","request":{"subtype":"set_max_thinking_tokens","max_thinking_tokens":null,"thinking_display":"summarized"}}"#;

async fn run_claude<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    run_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    speed: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    api_key: Option<String>,
    alter_profile: profiles::Profile,
    unattended: bool,
    away: bool,
    fork: bool,
    rewind: Option<rewind::Rewind>,
    background: Option<String>,
    own_browser: bool,
    on_chunk: std::sync::Arc<local_runs::Run>,
) -> Result<bool, String> {
    let _awake = awake::chat_job(&conv_id);
    let cancel = app.state::<ChatCancel>();
    let procs = app.state::<ClaudeState>();
    let replies = app.state::<AskReplies>();
    use tokio::io::AsyncWriteExt;
    use tokio::process::Command;
    let stop = LocalTurnCancel::new(&cancel, &conv_id, &run_id);
    if stop.stopped() {
        return Ok(true);
    }
    while cli_updates::updating("claude") {
        if stop.stopped() {
            return Ok(true);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    replies.take(&conv_id);

    let model = model.unwrap_or_default();
    let cwd = cwd.unwrap_or_default();
    let limits = if panel_chat::limited(&conv_id, &cwd) {
        Some(panel_limits::Claude::new(&conv_id, alter_profile.own().then(|| alter_profile.folder("claude")))?)
    } else {
        None
    };
    let cwd = limits.as_ref().map_or(cwd, |limits| limits.folder.display().to_string());
    require_folder(&cwd)?;
    let effort = effort.unwrap_or_default();
    let fast = speed.as_deref() == Some("fast");
    let perm = match permission_mode.as_deref() {
        Some(m @ ("default" | "acceptEdits" | "bypassPermissions" | "plan" | "chat" |
            "review-auto" | "review-ask" | "review-plan")) => m.to_string(),
        None => "bypassPermissions".to_string(),
        Some(_) => return Err("Unknown Claude permission mode.".into()),
    };
    let mut mcp = match perm.as_str() {
        "chat" | "review-plan" => None,
        "review-auto" | "review-ask" => Some(reviewer_mcp(mcp.as_ref())?),
        _ => mcp,
    };
    prepare_browser(&mut mcp, &stop, &on_chunk).await;
    if stop.stopped() {
        return Ok(true);
    }
    if unattended {
        tab_control::leave_out(&mut mcp);
    }
    tab_control::start_turn(&mut mcp, &conv_id, &run_id, &cwd, perm == "bypassPermissions");
    let mcp_key = mcp.as_ref().map(|m| m.to_string()).unwrap_or_default();
    let api_key = api_key.map(|k| k.trim().to_string()).unwrap_or_default();
    let api_key = credentials::resolve(api_key, credentials::CLAUDE).await?;
    agent_env::ready(false, alter_profile, !api_key.is_empty()).await?;
    let setup_key = skills_off::key() + &plugin_page::key() + &agent_env::key(false, alter_profile, !api_key.is_empty()) + identity.as_deref().unwrap_or_default() + &limits.as_ref().map(|limits| limits.key()).unwrap_or_default();
    let (mut prompt, mut session_id, mut back_to) = (prompt, session_id, None);
    if let Some(back) = rewind {
        let mut command = agent_cmd(crate::local_cli::claude_bin());
        local_cli::apply_profile(&mut command, alter_profile, &api_key)?;
        if rewind::claude_can(command, session_id.as_deref(), &back.at).await {
            back_to = Some(back.at);
        } else {
            prompt = back.prompt;
            session_id = None;
        }
    }
    let chrome = limits.is_none() && may_use_chrome(own_browser, &perm, &api_key, unattended);
    let slot = procs.slot(&conv_id).await;
    let mut guard = slot.lock().await;
    let signins = procs.signins(false, alter_profile);
    let made = std::fs::metadata(&cwd).and_then(|folder| folder.created()).ok();

    // Reuse this conversation's warm process only if model, folder, effort and permission
    // mode all match and it hasn't died — otherwise spawn a fresh one.
    let reuse = match guard.as_mut() {
        Some(p) => {
            let alive = matches!(p.child.try_wait(), Ok(None));
            !fork && back_to.is_none() && alive && (prompt != "/compact" || !p.woke()) && same_claude_session(session_id.as_deref(), p.session_id.as_deref())
                && p.model == model && p.cwd == cwd && p.made == made && p.effort == effort && p.fast == fast && p.perm == perm && p.chrome == chrome && p.mcp == mcp_key && p.setup == setup_key && p.api_key == api_key && p.alter_profile == alter_profile
                && p.signins == signins
                && !(p.untrusted && trusted_now(&cwd))
                && (p.untrusted || limits.is_some() || perm.starts_with("review-") || cwd.is_empty() || trust_settled(&cwd, CLAUDE_CODE_FILES))
        }
        None => false,
    };

    let mut own_default = false;
    if !reuse {
        close_claude(&mut guard).await;
        on_chunk.send(r#"{"type":"alter_new_process"}"#.to_string());
        procs.evict_idle(&conv_id).await;
        let mut command = agent_cmd(crate::local_cli::claude_bin());
        local_cli::apply_profile(&mut command, alter_profile, &api_key)?;
        let env_model = command.get_envs().find(|(name, _)| *name == "ANTHROPIC_MODEL")
            .map_or_else(|| std::env::var_os("ANTHROPIC_MODEL"), |(_, value)| value.map(Into::into));
        own_default = matches!(model.as_str(), "" | "claude-code") && session_id.as_ref().is_some_and(|id| !id.is_empty())
            && env_model.is_none_or(|model| model.is_empty());
        let mut cmd = Command::from(own_group(command));
        cmd.arg("-p")
            .arg("--input-format").arg("stream-json")
            .arg("--output-format").arg("stream-json")
            .arg("--verbose")
            .arg("--replay-user-messages")
            .arg("--include-partial-messages") // stream tokens as they arrive
            .arg("--permission-prompt-tool").arg("stdio");
        if perm == "chat" {
            cmd.args(["--permission-mode", "default", "--tools", "", "--strict-mcp-config"]);
        } else if perm.starts_with("review-") {
            cmd.args(reviewer_args(&perm));
        } else {
            cmd.arg("--permission-mode").arg(&perm);
            if limits.is_none() {
                cmd.arg("--allowedTools").arg(format!("Read(/{}/**)", bridge::rule_path(&bridge::alter_skills_dir())));
            }
        }
        cmd.arg(if chrome { "--chrome" } else { "--no-chrome" });
        let mut untrusted = false;
        let mut config = None;
        if let Some(limits) = limits.as_ref().filter(|_| !perm.starts_with("review-")) {
            cmd.args(limits.args(&perm));
        } else if !perm.starts_with("review-") && !cwd.is_empty() {
            let Some(trusted) = trust_answer(&app, &cwd, CLAUDE_CODE_FILES, unattended || away, &stop).await else { return Ok(true) };
            if !trusted {
                untrusted = true;
                cmd.args(["--setting-sources", "user"]);
            }
        }
        if let Some(id) = identity.as_deref().filter(|i| !i.is_empty()) {
            cmd.arg("--append-system-prompt").arg(id);
        }
        if perm.starts_with("review-") {
            if let Some(servers) = &mcp {
                cmd.arg("--mcp-config").arg(serde_json::json!({ "mcpServers": servers }).to_string());
            }
        } else {
            config = agent_browser::private_claude_config(&mcp);
            if let Some(path) = &config {
                cmd.arg("--mcp-config").arg(path);
            }
        }
        cmd.env("CLAUDE_CODE_FORWARD_SUBAGENT_TEXT", "1");
        if !api_key.is_empty() {
            cmd.env("ANTHROPIC_API_KEY", &api_key);
        }
        if !model.is_empty() && model != "claude-code" {
            cmd.arg("--model").arg(&model);
        }
        if matches!(effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
            cmd.arg("--effort").arg(&effort);
        }
        let asks = claude_asks(chrome, &perm, mcp.as_ref());
        let asks = if limits.is_some() { panel_limits::Claude::asks(&perm, asks) } else { asks };
        if let Some(settings) = skills_off::claude_settings(fast, &asks, limits.as_ref()) {
            cmd.arg("--settings").arg(settings);
        }
        // Resume prior context when respawning (model switch / returning to a chat).
        if let Some(sid) = session_id.as_ref().filter(|s| !s.is_empty()) {
            cmd.args(resume_args(sid));
            if let Some(at) = &back_to {
                cmd.args(["--resume-session-at", at]);
            }
            if (fork || back_to.is_some()) && !sid.starts_with(COPY_SESSION) {
                cmd.arg("--fork-session");
            }
        }
        if !cwd.is_empty() {
            cmd.current_dir(&cwd);
        }
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound && (cwd.is_empty() || std::path::Path::new(&cwd).is_dir()) {
                return "Claude Code isn't installed. Settings, Connections, Claude Code has an Install button.".to_string();
            }
            format!("Couldn't start Claude Code ({e})")
        })?;
        if let Some(pid) = child.id() {
            children::track(pid);
        }
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let (seen, output) = tokio::sync::watch::channel(());
        let rx = read_lines(stdout, seen);
        watch_claude(app.clone(), slot.clone(), child.id(), output);
        *guard = Some(ClaudeProc {
            pid: child.id(),
            _previews: previews::Root::new(&conv_id, child.id(), &cwd),
            _config: config,
            session_id: session_id.clone().filter(|_| !fork && back_to.is_none()),
            model: model.clone(),
            cwd: cwd.clone(),
            made,
            effort: effort.clone(),
            fast,
            chrome,
            perm: perm.clone(),
            mcp: mcp_key.clone(),
            setup: setup_key.clone(),
            api_key: api_key.clone(),
            alter_profile,
            untrusted,
            signins,
            last_used: std::time::Instant::now(),
            child,
            stdin,
            rx,
            held: Default::default(),
            open: Default::default(),
            errors: Some(tokio::spawn(last_errors(stderr))),
            told: false,
            codex: None,
        });
    }

    if guard.as_ref().is_some_and(|p| p.untrusted) {
        on_chunk.send(serde_json::json!({ "type": "alter_untrusted" }).to_string());
    }

    let initial_uuid = uuid::Uuid::new_v4().to_string();
    let earlier;
    {
        let p = guard.as_mut().unwrap();
        let mut content: Vec<_> = background.iter().filter(|text| !text.is_empty()).chain([&prompt])
            .map(|text| serde_json::json!({ "type": "text", "text": text })).collect();
        for img in images.unwrap_or_default() {
            content.push(serde_json::json!({
                "type": "image",
                "source": { "type": "base64", "media_type": img.media_type, "data": img.data }
            }));
        }
        let mut msg = serde_json::json!({
            "type": "user",
            "uuid": initial_uuid,
            "message": { "role": "user", "content": content }
        })
        .to_string();
        msg.push('\n');
        earlier = p.unread_turns();
        let mut opening = if reuse || perm.starts_with("review-") { String::new() } else { format!("{}\n{CLAUDE_THINKING}\n", task_state::claude_hooks()) };
        if own_default {
            let ask = serde_json::json!({ "type": "control_request", "request_id": CLAUDE_SETTINGS, "request": { "subtype": "get_settings" } });
            opening.push_str(&format!("{ask}\n"));
            let _ = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                let _ = p.stdin.write_all(opening.as_bytes()).await;
                let _ = p.stdin.flush().await;
            }).await;
            opening = claude_default(&p.answer(CLAUDE_SETTINGS, 20, || stop.stopped()).await["response"]).map(|line| format!("{line}\n")).unwrap_or_default();
        }
        msg.insert_str(0, &opening);
        if stop.stopped() {
            close_claude(&mut guard).await;
            return Ok(true);
        }
        let sent = {
            let write = async {
                p.stdin.write_all(msg.as_bytes()).await?;
                p.stdin.flush().await
            };
            tokio::pin!(write);
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(60);
            loop {
                tokio::select! {
                    result = &mut write => break Some(result.is_ok()),
                    _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                        if stop.stopped() {
                            break None;
                        }
                        if tokio::time::Instant::now() > deadline {
                            break Some(false);
                        }
                    }
                }
            }
        };
        if sent.is_none() {
            close_claude(&mut guard).await;
            return Ok(true);
        }
        if sent != Some(true) && p.held.is_empty() {
            return Err(claude_ended(&mut guard, "Claude Code process closed — try again.").await);
        }
    }

    let turn = ClaudeTurn { initial_uuid: (prompt != "/compact").then_some(initial_uuid), earlier, ..ClaudeTurn::default() };
    claude_turn(&app, &mut guard, turn, &conv_id, &run_id, &stop, &on_chunk).await
}

// Forward events as they arrive, until this turn's `result` event.
async fn claude_turn<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    guard: &mut Option<ClaudeProc>,
    mut turn: ClaudeTurn,
    conv_id: &str,
    run_id: &str,
    stop: &LocalTurnCancel<'_>,
    on_chunk: &local_runs::Run,
) -> Result<bool, String> {
    use tokio::io::AsyncWriteExt;
    let procs = app.state::<ClaudeState>();
    let replies = app.state::<AskReplies>();
    let states = app.state::<task_state::TaskStates>();
    if let Some(p) = guard.as_mut() {
        p.told = false;
        turn.open = p.open.clone();
    }
    let planned = guard.as_ref().is_some_and(|p| p.perm == "plan");
    let mut accepts_edits = false;
    const INTERRUPT_GRACE_SECS: u64 = 8;
    let mut last_output = std::time::Instant::now();
    let mut interrupted_at: Option<std::time::Instant> = None;
    let mut inbox = procs.inbox(conv_id, run_id.to_string());
    loop {
        if stop.stopped() {
            close_claude(guard).await;
            break;
        }
        if interrupted_at.is_none() && on_chunk.interrupt_requested() {
            let p = guard.as_mut().unwrap();
            let req = format!(
                "{{\"type\":\"control_request\",\"request_id\":\"alter-{}\",\"request\":{{\"subtype\":\"interrupt\"}}}}\n",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            );
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                let _ = p.stdin.write_all(req.as_bytes()).await;
                let _ = p.stdin.flush().await;
            }).await;
            interrupted_at = Some(std::time::Instant::now());
            turn.initial_uuid = None;
            turn.pending = None;
            turn.backlog.clear();
            inbox.rx.close();
            on_chunk.send("{\"type\":\"alter_interrupted\"}".to_string());
        }
        // If the CLI doesn't honour the interrupt in time, fall back to killing it;
        // the session is still resumable on the next turn.
        if interrupted_at.is_some_and(|t| t.elapsed().as_secs() >= INTERRUPT_GRACE_SECS) {
            close_claude(guard).await;
            break;
        }
        let p = guard.as_mut().unwrap();
        if turn.pending.as_ref().and_then(|pending| pending.result_at).is_some_and(|at| at.elapsed().as_secs() >= 20) {
            close_claude(guard).await;
            return Err(CLAUDE_UNCONFIRMED.to_string());
        }
        if let Some(message) = inbox.rx.try_recv().ok().or_else(|| turn.held()) {
            if interrupted_at.is_none() {
                if let Err(error) = turn.send_follow_up(message, &mut p.stdin).await {
                    close_claude(guard).await;
                    return Err(error);
                }
            }
        }
        if let Some(request) = turn.background_request(std::time::Instant::now()) {
            let line = format!("{request}\n");
            let write = async {
                p.stdin.write_all(line.as_bytes()).await?;
                p.stdin.flush().await
            };
            if !matches!(tokio::time::timeout(std::time::Duration::from_secs(5), write).await, Ok(Ok(()))) {
                close_claude(guard).await;
                return Err(CLAUDE_UNCONFIRMED.to_string());
            }
        }
        for mut reply in replies.take(conv_id) {
            reply.push('\n');
            let write = async {
                p.stdin.write_all(reply.as_bytes()).await?;
                p.stdin.flush().await
            };
            if !matches!(tokio::time::timeout(std::time::Duration::from_secs(5), write).await, Ok(Ok(()))) {
                close_claude(guard).await;
                return Err("Claude Code closed before receiving your answer. Please retry.".into());
            }
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&reply) {
                if let Some(id) = v["response"]["request_id"].as_str() {
                    turn.awaiting.remove(id);
                }
            }
            last_output = std::time::Instant::now();
        }
        match tokio::time::timeout(std::time::Duration::from_millis(100), p.next_line()).await {
            Ok(Some(line)) => {
                if line.contains("alter-status") && serde_json::from_str::<serde_json::Value>(&line)
                    .is_ok_and(|v| v["type"] == "control_response" && v["response"]["request_id"] == "alter-status") {
                    on_chunk.probe_reply();
                    continue;
                }
                last_output = std::time::Instant::now();
                p.errors = None;
                if let Some(event) = task_state::claude_hook(&line) {
                    if let Some(answer) = states.claude_answer(conv_id, &event, interrupted_at.is_some() || stop.stopped()) {
                        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                            let _ = p.stdin.write_all(format!("{answer}\n").as_bytes()).await;
                            let _ = p.stdin.flush().await;
                        }).await;
                    }
                    continue;
                }
                if let Some(marker) = turn.replay(&line) {
                    tab_control::message_read(conv_id, &marker);
                    on_chunk.send(marker);
                    continue;
                }
                let done = turn.event(&line);
                if let Some(model) = claude_moved_to(&line) {
                    p.model = model;
                }
                if let Some(mode) = claude_mode(&line).filter(|_| planned) {
                    accepts_edits = mode == "acceptEdits";
                    p.perm = if mode == "plan" { mode } else { "default".into() };
                }
                if !line.trim().is_empty() {
                    on_chunk.send(line);
                }
                if done {
                    p.last_used = std::time::Instant::now();
                    break;
                }
            }
            Ok(None) => {
                return Err(claude_ended(
                    guard,
                    "Claude Code stopped unexpectedly. Try again. If it keeps stopping, look at this connection in Settings, Connections.",
                ).await);
            }
            Err(_) => {
                if last_output.elapsed().as_secs() >= 2 && matches!(p.child.try_wait(), Ok(Some(_))) && p.rx.is_empty() {
                    return Err(claude_ended(guard, "Claude Code exited before finishing. Check the saved steps before resuming.").await);
                }
                if !turn.awaiting.is_empty() {
                    continue;
                }
                if interrupted_at.is_none() && !turn.settled() && on_chunk.probe_due() {
                    let request = b"{\"type\":\"control_request\",\"request_id\":\"alter-status\",\"request\":{\"subtype\":\"mcp_status\"}}\n";
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), p.stdin.write_all(request)).await;
                }
                let idle = last_output.elapsed().as_secs();
                if turn.settled() && idle >= 20 {
                    p.last_used = std::time::Instant::now();
                    break;
                }
                continue;
            }
        }
    }
    if !turn.can_reuse(interrupted_at.is_some()) {
        close_claude(guard).await;
    } else if let (Some(p), Some(id)) = (guard.as_mut(), turn.session_id) {
        p.session_id = Some(id);
        p.open = turn.open;
        if accepts_edits {
            let request = b"{\"type\":\"control_request\",\"request_id\":\"alter-mode\",\"request\":{\"subtype\":\"set_permission_mode\",\"mode\":\"default\"}}\n";
            let sent = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                p.stdin.write_all(request).await?;
                p.stdin.flush().await
            }).await;
            if !matches!(sent, Ok(Ok(()))) {
                close_claude(guard).await;
            }
        }
    }
    Ok(true)
}

fn validate_chat_test(text: &str) -> Result<(), String> {
    let response: serde_json::Value = serde_json::from_str(text)
        .map_err(|_| "The server did not return a chat response. Check the API base URL.".to_owned())?;
    if !response["error"].is_null() {
        return Err("The server rejected the chat request. Check the model and account access.".into());
    }
    let content = &response["choices"][0]["message"]["content"];
    let readable = |value: &serde_json::Value| value.as_str().is_some_and(|s| !s.trim().is_empty());
    if readable(content) || content.as_array().is_some_and(|parts| parts.iter().any(|part| readable(&part["text"]))) {
        return Ok(());
    }
    Err("The server responded without a readable reply. Check the model or try another one.".into())
}

#[test]
fn connection_test_requires_a_chat_reply() {
    for body in ["", "<html>OK</html>", "{}", r#"{"error":"invalid","choices":[]}"#,
        r#"{"choices":[{"message":{"content":" "}}]}"#] {
        assert!(validate_chat_test(body).is_err());
    }
    for body in [r#"{"choices":[{"message":{"content":"pong"}}]}"#,
        r#"{"choices":[{"message":{"content":[{"type":"text","text":"pong"}]}}]}"#] {
        assert!(validate_chat_test(body).is_ok());
    }
}

#[tauri::command]
async fn test_connection(url: String, api_key: String, model: String) -> Result<serde_json::Value, String> {
    let (client, api_key) = credentials::provider(api_key, &url).await?;
    let failed = |late: &'static str| move |e: reqwest::Error| if e.is_timeout() && !e.is_connect() {
        format!("The server did not answer within {late}. Wait a moment, then try again.")
    } else {
        e.to_string()
    };
    let base = if url == credentials::CLAUDE { "https://api.anthropic.com/v1" } else { url.trim_end_matches('/') };

    // If a model is set, actually try a tiny chat completion — this catches
    // models that list fine but 404 / are unavailable on real requests.
    if !model.trim().is_empty() {
        let body = serde_json::json!({
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": false
        });
        let resp = with_api_key(client.post(format!("{}/chat/completions", base)), &api_key)
            .timeout(std::time::Duration::from_secs(25))
            .json(&body)
            .send()
            .await
            .map_err(failed("25 seconds. It may still be loading the model"))?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("HTTP {} — {}", status.as_u16(), error_body(&text, &api_key, 400)));
        }
        validate_chat_test(&text)?;
        return Ok(format!("Connected — \"{}\" responded.", model).into());
    }

    // No model set: just verify the endpoint lists models.
    let models_url = format!("{}/models", base);
    let request = client.get(&models_url);
    let resp = if url == credentials::CLAUDE {
        request.header("x-api-key", &api_key).header("anthropic-version", "2023-06-01")
    } else {
        with_api_key(request, &api_key)
    }
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(failed("15 seconds"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("HTTP {} — {}", status.as_u16(), error_body(&text, &api_key, 300)));
    }
    if text.trim_start().starts_with('<') {
        return Err("This address answered with a web page, not with an API. Check the Base URL in Settings, for example whether /v1 is missing at the end, and any sign-in page of your network.".into());
    }
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::json!({}));
    let models: Vec<String> = json["data"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect())
        .unwrap_or_default();
    Ok(models.into())
}

fn with_api_key(request: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
    if key.trim().is_empty() {
        request
    } else {
        request.bearer_auth(key)
    }
}

fn http_client() -> Result<reqwest::Client, String> {
    http_builder().build().map_err(|e| e.to_string())
}

fn http_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")
}

fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn slice_between<'a>(s: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = s.find(start)? + start.len();
    let rest = &s[i..];
    let j = rest.find(end)?;
    Some(&rest[..j])
}

fn local_address(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified(),
        std::net::IpAddr::V6(ip) => {
            ip.is_loopback() || ip.is_unspecified() || ip.segments()[0] & 0xfe00 == 0xfc00 || ip.segments()[0] & 0xffc0 == 0xfe80
                || ip.to_ipv4_mapped().is_some_and(|ip| local_address(ip.into()))
        }
    }
}

async fn local_host(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    match host.parse() {
        Ok(ip) => local_address(ip),
        Err(_) => tokio::net::lookup_host((host, 0)).await.is_ok_and(|mut found| found.any(|address| local_address(address.ip()))),
    }
}

#[test]
fn only_public_addresses_count_as_remote() {
    for local in ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"] {
        assert!(local_address(local.parse().unwrap()), "{local}");
    }
    for remote in ["93.184.216.34", "2606:2800:220:1::1"] {
        assert!(!local_address(remote.parse().unwrap()), "{remote}");
    }
}

#[tokio::test]
async fn fetched_pages_report_the_address_they_ended_on() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    tokio::spawn(async move {
        for reply in ["HTTP/1.1 302 Found\r\nLocation: /done\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello"] {
            let (mut stream, _) = server.accept().await.unwrap();
            let _ = stream.read(&mut [0; 2048]).await;
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    let page = fetch_url(format!("http://127.0.0.1:{port}/start")).await.unwrap();
    assert!(page.starts_with(&format!("HTTP 200 — http://127.0.0.1:{port}/done")), "{page}");
    assert!(page.ends_with("hello"));
}

#[tauri::command]
async fn fetch_url(url: String) -> Result<String, String> {
    let client = http_builder().redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())?;
    let mut target = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    let page = async {
        let local = local_host(&target).await;
        for _ in 0..=10 {
            let resp = client.get(target.clone()).send().await.map_err(|e| e.to_string())?;
            let next = resp.status().is_redirection().then(|| resp.headers().get(reqwest::header::LOCATION)).flatten()
                .and_then(|to| std::str::from_utf8(to.as_bytes()).ok()).and_then(|to| target.join(to).ok());
            let Some(next) = next else {
                let mut resp = resp;
                let status = resp.status();
                let kind = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|kind| kind.to_str().ok()).map(str::to_ascii_lowercase);
                let mut body = Vec::new();
                while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                    body.extend_from_slice(&chunk);
                    if body.len() > 2_000_000 {
                        break;
                    }
                }
                if is_binary(&body) {
                    return Err(format!("{target} is not a text page."));
                }
                let body = String::from_utf8_lossy(&body).into_owned();
                let is_html = kind.map_or(body.trim_start().starts_with('<'), |kind| kind.contains("html"));
                return Ok((status, if is_html { html_to_text(&body, target.as_str()) } else { body }));
            };
            if !local && local_host(&next).await {
                return Err(format!("{target} redirects to {next}, an address on this computer or its local network, so it was not opened."));
            }
            target = next;
        }
        Err("Too many redirects.".to_string())
    };
    let (status, text) = tokio::time::timeout(std::time::Duration::from_secs(20), page).await
        .map_err(|_| "The page took longer than 20 seconds.".to_string())??;
    Ok(format!("HTTP {} — {}\n\n{}", status.as_u16(), target, first_page(text)))
}

fn ddg_real_url(href: &str) -> String {
    let cleaned = href.replace("&amp;", "&");
    if let Some(start) = cleaned.find("uddg=") {
        let rest = &cleaned[start + 5..];
        let enc = rest.split('&').next().unwrap_or(rest);
        return urlencoding::decode(enc).map(|s| s.into_owned()).unwrap_or_else(|_| enc.to_string());
    }
    if cleaned.starts_with("//") {
        format!("https:{}", cleaned)
    } else {
        cleaned
    }
}

#[tauri::command]
async fn web_search(query: String) -> Result<String, String> {
    let client = http_client()?;
    let resp = client
        .get("https://html.duckduckgo.com/html/")
        .query(&[("q", &query)])
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() || status == reqwest::StatusCode::ACCEPTED {
        return Err(format!("Search is unavailable right now (HTTP {}).", status.as_u16()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    if !html.contains("class=\"result__a\"") && !html.contains("no-results") && !html.contains("No results") {
        return Err("Search is unavailable right now.".into());
    }

    let mut results = Vec::new();
    let mut idx = 0;
    while let Some(pos) = html[idx..].find("class=\"result__a\"") {
        let base = idx + pos;
        idx = base + 17;
        let block = &html[base..html.floor_char_boundary((base + 3000).min(html.len()))];
        let href = slice_between(block, "href=\"", "\"").unwrap_or("");
        let url = ddg_real_url(href);
        if url.is_empty() || url.contains("duckduckgo.com") {
            continue;
        }
        let title = slice_between(block, ">", "</a>")
            .map(|t| html_to_text(t, ""))
            .unwrap_or_default();
        let snippet = slice_between(&html[base..], "class=\"result__snippet\"", "</a>")
            .and_then(|s| s.find('>').map(|p| &s[p + 1..]))
            .map(|t| html_to_text(t, ""))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let mut entry = format!("{}\n{}", title, url);
        if !snippet.is_empty() {
            entry.push_str(&format!("\n{}", snippet.chars().take(300).collect::<String>()));
        }
        results.push(entry);
        if results.len() >= 6 {
            break;
        }
    }

    if results.is_empty() {
        Ok(format!("No results for \"{}\".", query))
    } else {
        Ok(results.join("\n\n"))
    }
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Claude Code's own skills and commands (global + attached folder), so the app's
// slash menu can offer them; the CLI resolves them itself when the text is sent.
#[derive(serde::Serialize)]
pub(crate) struct SkillEntry {
    name: String,
    description: String,
    project: bool,
    file: String,
}

fn read_frontmatter(path: &std::path::Path) -> (Option<String>, String) {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut name = None;
    let mut desc = String::new();
    if text.starts_with("---") {
        let mut lines = text.lines().skip(1).peekable();
        while let Some(line) = lines.next() {
            if line.trim() == "---" {
                break;
            }
            if let Some(v) = line.strip_prefix("name:") {
                name = Some(v.trim().trim_matches(['"', '\'']).to_string()).filter(|n| !n.is_empty());
            } else if let Some(v) = line.strip_prefix("description:") {
                let mut parts = vec![v.trim()];
                if matches!(parts[0], ">" | ">-" | ">+" | "|" | "|-" | "|+") {
                    parts.clear();
                }
                while let Some(more) = lines.next_if(|l| l.starts_with([' ', '\t'])) {
                    parts.push(more.trim());
                }
                let whole = parts.join(" ").trim().to_string();
                let quoted = ['"', '\''].iter().find_map(|q| whole.strip_prefix(*q)?.strip_suffix(*q));
                desc = quoted.unwrap_or(&whole).to_string();
            }
        }
    }
    (name, desc)
}

fn claude_skill_files(root: &std::path::Path) -> Vec<(String, String, std::path::PathBuf)> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root.join("skills")) {
        for e in rd.flatten() {
            let p = e.path().join("SKILL.md");
            if !p.is_file() {
                continue;
            }
            let (name, description) = read_frontmatter(&p);
            out.push((name.unwrap_or_else(|| e.file_name().to_string_lossy().to_string()), description, p));
        }
    }
    if let Ok(rd) = std::fs::read_dir(root.join("commands")) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map_or(true, |x| x != "md") {
                continue;
            }
            let (_, description) = read_frontmatter(&p);
            let name = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            if !name.is_empty() {
                out.push((name, description, p));
            }
        }
    }
    out
}

#[tauri::command]
fn read_claude_skill(name: String) -> Result<String, String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    read_skill(&std::path::Path::new(&home).join(".claude"), &name)
}

fn read_skill(root: &std::path::Path, name: &str) -> Result<String, String> {
    let (_, _, file) = claude_skill_files(root).into_iter().find(|(listed, _, _)| listed == name).ok_or_else(|| format!("no skill named {name}"))?;
    let raw = std::fs::read_to_string(&file).map_err(|_| format!("no skill named {name}"))?;
    let body = raw
        .strip_prefix("---\n")
        .and_then(|r| r.find("\n---").map(|i| r[i + 4..].trim_start().to_string()))
        .unwrap_or(raw);
    Ok(format!("This skill's folder: {}\n\n{}", file.parent().unwrap_or(root).display(), body))
}

#[test]
fn listed_skills_and_commands_load_by_their_listed_name() {
    let base = tempfile::tempdir().unwrap();
    let skill = base.path().join("skills/folder-name");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::create_dir_all(base.path().join("commands")).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: \"shown-name\"\ndescription: >-\n  Reviews a change\n  before it ships\n---\nskill body").unwrap();
    std::fs::write(base.path().join("commands/ship.md"), "---\ndescription: 'Ship: when ready'\n---\ncommand body").unwrap();
    let listed: Vec<(String, String)> = claude_skill_files(base.path()).into_iter().map(|(name, description, _)| (name, description)).collect();
    assert_eq!(listed, [("shown-name".into(), "Reviews a change before it ships".into()), ("ship".into(), "Ship: when ready".into())]);
    assert!(read_skill(base.path(), "shown-name").unwrap().ends_with("skill body"));
    assert!(read_skill(base.path(), "ship").unwrap().ends_with("command body"));
    assert!(read_skill(base.path(), "folder-name").is_err());
    assert!(read_skill(base.path(), "../commands/ship").is_err());
}

#[tauri::command]
fn list_claude_skills(cwd: Option<String>) -> Vec<SkillEntry> {
    let mut roots: Vec<(std::path::PathBuf, bool)> = Vec::new();
    if let Ok(h) = std::env::var("HOME") {
        roots.push((std::path::PathBuf::from(h).join(".claude"), false));
    }
    if let Some(c) = cwd.filter(|c| !c.is_empty()) {
        roots.push((std::path::PathBuf::from(c).join(".claude"), true));
    }
    let mut out: Vec<SkillEntry> = Vec::new();
    for (root, project) in roots {
        for (name, description, file) in claude_skill_files(&root) {
            if !out.iter().any(|s| s.name == name) {
                out.push(SkillEntry { name, description, project, file: file.display().to_string() });
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

// Attached images live on disk (localStorage can't hold them), keyed by attachment id.
fn attachment_path(app: &tauri::AppHandle, id: &str) -> Result<std::path::PathBuf, String> {
    if !storage_id(id) {
        return Err("bad attachment id".into());
    }
    let dir = storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("attachments"))?;
    storage_file(dir.join(id))
}

#[tauri::command(async)]
fn save_attachment(app: tauri::AppHandle, id: String, data_url: String) -> Result<(), String> {
    replace_storage_file(&attachment_path(&app, &id)?, data_url.as_bytes())
}

#[tauri::command]
fn load_attachment(app: tauri::AppHandle, id: String) -> Result<String, String> {
    std::fs::read_to_string(attachment_path(&app, &id)?).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_attachments(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    for id in ids {
        if let Ok(p) = attachment_path(&app, &id) {
            let _ = std::fs::remove_file(p);
        }
        attached_files::delete(&app, &id);
    }
    Ok(())
}

#[tauri::command]
fn save_routine_state(app: tauri::AppHandle, state: String) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    replace_storage_file(&dir.join("state.json"), state.as_bytes())
}

static DUE_ROUTINES: Mutex<()> = Mutex::new(());

#[tauri::command]
fn take_due_routines(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _lock = DUE_ROUTINES.lock().unwrap_or_else(|e| e.into_inner());
    let path = storage_file(dir.join("due.json"))?;
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok("[]".into()),
        Err(e) => return Err(e.to_string()),
    };
    if content != "[]" {
        replace_storage_file(&path, b"[]")?;
    }
    Ok(content)
}

fn routine_allowed(state: &serde_json::Value, visible: bool) -> bool {
    visible || state["backgroundRoutines"].as_bool() == Some(true)
}

type RoutineChecks = std::collections::HashMap<String, (serde_json::Value, u64)>;

fn routine_runs(path: &std::path::Path) -> Option<std::collections::HashMap<String, u64>> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Default::default()),
        Err(_) => None,
    }
}

#[tauri::command]
fn unreadable_routine_runs(app: tauri::AppHandle) -> Option<String> {
    let path = app.path().app_data_dir().ok()?.join("runs.json");
    let readable = storage_file(path.clone()).ok().and_then(|path| routine_runs(&path)).is_some();
    (!readable).then(|| path.to_string_lossy().into_owned())
}

fn corrected_run(id: &str) -> String {
    format!("{id} corrected")
}

fn claim_routine(
    path: &std::path::Path,
    runs: &mut std::collections::HashMap<String, u64>,
    id: &str,
    start: u64,
) -> Result<(), String> {
    runs.remove(&corrected_run(id));
    runs.insert(id.to_owned(), start);
    replace_storage_file(path, &serde_json::to_vec(runs).map_err(|e| e.to_string())?)
}

fn last_routine_run(
    path: &std::path::Path,
    runs: &mut std::collections::HashMap<String, u64>,
    id: &str,
    set: u64,
    now: u64,
) -> Result<u64, String> {
    let ahead = |at: u64| at > now + 3_600_000;
    let mut last = runs.get(id).copied().unwrap_or(set);
    if ahead(last) {
        let corrected = corrected_run(id);
        if runs.get(&corrected).copied().map_or(true, ahead) {
            claim_routine(path, runs, &corrected, now)?;
        }
        last = runs[&corrected];
    }
    Ok(last.max(if ahead(set) { 0 } else { set }))
}

fn run_due_routines(app: &tauri::AppHandle, dir: &std::path::Path, checks: &mut RoutineChecks) {
    let mut previous = std::mem::take(checks);
    let Ok(state_path) = storage_file(dir.join("state.json")) else { return };
    let Ok(runs_path) = storage_file(dir.join("runs.json")) else { return };
    let state_raw = match std::fs::read_to_string(&state_path) {
        Ok(s) => s,
        Err(_) => return,
    };
    let state: serde_json::Value = match serde_json::from_str(&state_raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let allowed = || {
        !cfg!(windows) || routine_allowed(&state, app.get_webview_window("main")
            .and_then(|w| w.is_visible().ok()).unwrap_or(false))
    };
    if !allowed() {
        return;
    }
    let Some(mut runs) = routine_runs(&runs_path) else { return };
    let now = now_millis();

    let routines = match state["routines"].as_array() {
        Some(r) => r.clone(),
        None => return,
    };
    for r in routines {
        if !r["enabled"].as_bool().unwrap_or(false) {
            continue;
        }
        let id = r["id"].as_str().unwrap_or("");

        let set = r["since"].as_u64().unwrap_or(0);
        let Ok(last) = last_routine_run(&runs_path, &mut runs, id, set, now) else { continue };
        let since = previous.get(id).filter(|(schedule, _)| schedule == &r["schedule"]).map(|(_, at)| *at);
        if !routine_due(&r["schedule"], r["everyMinutes"].as_u64().unwrap_or(60), last, now, since) {
            checks.insert(id.to_string(), (r["schedule"].clone(), now));
            continue;
        }

        if !allowed() {
            return;
        }
        if std::fs::read_to_string(&state_path).ok().as_ref() != Some(&state_raw)
            || claim_routine(&runs_path, &mut runs, id, now).is_err()
        {
            previous.extend(checks.drain());
            *checks = previous;
            return;
        }
        checks.insert(id.to_string(), (r["schedule"].clone(), now));
        let _lock = DUE_ROUTINES.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(due_path) = storage_file(dir.join("due.json")) else { return };
        let mut due: Vec<String> = std::fs::read(&due_path).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default();
        if !due.iter().any(|x| x == id) {
            due.push(id.to_string());
        }
        let _ = replace_storage_file(&due_path, serde_json::json!(due).to_string().as_bytes());
    }
}

fn routine_target(
    time: chrono::NaiveDateTime,
    resolve: impl Fn(&chrono::NaiveDateTime) -> Option<u64>,
) -> Option<u64> {
    let mut minute = time;
    while minute.date() == time.date() {
        if let Some(at) = resolve(&minute) {
            return Some(at);
        }
        minute = minute.checked_add_signed(chrono::Duration::minutes(1))?;
    }
    None
}

fn routine_due(sched: &serde_json::Value, every_minutes: u64, last: u64, now: u64, since: Option<u64>) -> bool {
    use chrono::{Datelike, Local, TimeZone};
    let kind = sched.get("kind").and_then(|k| k.as_str()).unwrap_or("");
    if kind == "daily" || kind == "weekly" {
        let Some((h, m)) = sched["time"].as_str().and_then(|time| time.split_once(':')) else { return false };
        let (Ok(hh), Ok(mm)) = (h.parse::<u32>(), m.parse::<u32>()) else { return false };
        let now_dt = match Local.timestamp_millis_opt(now as i64).single() {
            Some(d) => d,
            None => return false,
        };
        let today = now_dt.date_naive();
        let mut date = today;
        for _ in 0..=7 {
            let Some(naive) = date.and_hms_opt(hh, mm, 0) else { return false };
            if let Some(target) = routine_target(naive, |minute| {
                Local.from_local_datetime(minute).earliest().map(|dt| dt.timestamp_millis() as u64)
            }) {
                if target <= last || (date != today && target <= since.unwrap_or(now)) {
                    return false;
                }
                let weekday = date.weekday().num_days_from_sunday() as u64;
                if target <= now && (kind == "daily" || sched["days"].as_array()
                    .is_some_and(|days| days.iter().any(|day| day.as_u64() == Some(weekday)))) {
                    return true;
                }
            }
            let Some(yesterday) = date.pred_opt() else { break };
            date = yesterday;
        }
        false
    } else {
        let every = if kind == "interval" {
            sched.get("everyMinutes").and_then(|e| e.as_u64()).unwrap_or(every_minutes)
        } else {
            every_minutes
        }
        .max(1);
        now.saturating_sub(last) >= every.saturating_mul(60_000)
    }
}

#[test]
fn routine_claim_survives_restart_before_provider_result() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runs.json");
    let mut runs = routine_runs(&path).unwrap();
    claim_routine(&path, &mut runs, "first", 100_000).unwrap();
    claim_routine(&path, &mut runs, "second", 120_000).unwrap();
    let saved = routine_runs(&path).unwrap();
    assert_eq!(saved["second"], 120_000);
    let schedule = serde_json::json!({"kind": "interval", "everyMinutes": 1});
    assert!(!routine_due(&schedule, 60, saved["first"], 159_999, None));
    assert!(routine_due(&schedule, 60, saved["first"], 160_000, None));
    let now = 200_000;
    let wrong = now + 30 * 86_400_000;
    runs.insert("wrong clock".into(), wrong);
    assert_eq!(last_routine_run(&path, &mut runs, "wrong clock", 0, now), Ok(now));
    assert_eq!(last_routine_run(&path, &mut routine_runs(&path).unwrap(), "wrong clock", wrong, now + 60_000), Ok(now));
    claim_routine(&path, &mut runs, "wrong clock", now + 60_000).unwrap();
    assert_eq!(last_routine_run(&path, &mut routine_runs(&path).unwrap(), "wrong clock", wrong, now + 60_000), Ok(now + 60_000));
    assert_eq!(last_routine_run(&path, &mut runs, "new", wrong, now), Ok(now));
    assert_eq!(last_routine_run(&path, &mut runs, "second", now + 5_000, now), Ok(now + 5_000));
    let behind = now - 100_000;
    claim_routine(&path, &mut runs, "clock behind", behind + 3_700_000).unwrap();
    assert_eq!(last_routine_run(&path, &mut runs, "clock behind", 0, behind), Ok(behind));
    assert_eq!(last_routine_run(&path, &mut runs, "clock behind", 0, behind + 60_000), Ok(behind));
    assert_eq!(last_routine_run(&path, &mut runs, "clock behind", 0, behind + 3_800_000), Ok(behind + 3_700_000));
    std::fs::write(&path, b"{").unwrap();
    assert!(routine_runs(&path).is_none());
    assert!(claim_routine(dir.path(), &mut runs, "third", 150_000).is_err());
}

#[test]
fn routine_spring_gap_uses_first_real_minute_of_same_day() {
    use chrono::{NaiveDate, Timelike};
    let date = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
    let at = |hour, minute| date.and_hms_opt(hour, minute, 0).unwrap();
    let gap = |time: &chrono::NaiveDateTime| {
        (time.hour() != 2).then(|| time.time().num_seconds_from_midnight() as u64)
    };
    assert_eq!(routine_target(at(1, 59), gap), Some(7140));
    assert_eq!(routine_target(at(2, 30), gap), Some(10800));
    assert_eq!(routine_target(at(23, 58), |_| None), None);
}

#[test]
fn routine_background_requires_consent_when_hidden() {
    use serde_json::json;
    assert!(routine_allowed(&json!({}), true));
    assert!(!routine_allowed(&json!({}), false));
    assert!(routine_allowed(&json!({"backgroundRoutines": true}), false));
    assert!(!routine_allowed(&json!({"backgroundRoutines": false}), false));
}

#[test]
fn routine_wake_coalesces_missed_runs_and_skips_repeats() {
    use chrono::{Local, TimeZone};
    use serde_json::json;
    let at = |day, hour| Local.with_ymd_and_hms(2026, 1, day, hour, 0, 0).single().unwrap().timestamp_millis() as u64;
    let sleep = at(5, 8);
    let wake = at(7, 7);
    for sched in [
        json!({"kind": "daily", "time": "09:00"}),
        json!({"kind": "weekly", "time": "09:00", "days": [1]}),
        json!({"kind": "interval", "everyMinutes": 30}),
    ] {
        assert!(routine_due(&sched, 60, sleep, wake, Some(sleep)));
        assert!(!routine_due(&sched, 60, wake, wake + 60_000, Some(wake)));
        if sched["kind"] != "interval" {
            assert!(!routine_due(&sched, 60, 0, wake, None));
            assert!(routine_due(&sched, 60, 0, at(5, 10), None));
        }
    }
}

fn walk(dir: &std::path::Path, prefix: &str, depth: usize, out: &mut Vec<String>) {
    if depth == 0 || out.len() > 2000 {
        return;
    }
    let mut entries: Vec<_> = match std::fs::read_dir(dir) {
        Ok(e) => e.filter_map(|x| x.ok()).collect(),
        Err(_) => return,
    };
    entries.sort_by_key(|e| e.file_name());
    let mut files = 0;
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        if out.len() >= 2000 {
            break;
        }
        let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
        files += usize::from(!is_dir);
        if !is_dir && files > 100 {
            continue;
        }
        out.push(format!("{}{}{}", prefix, name, if is_dir { "/" } else { "" }));
        if is_dir {
            walk(&e.path(), &format!("{}  ", prefix), depth - 1, out);
        }
    }
    if files > 100 {
        out.push(format!("{prefix}[{} more files]", files - 100));
    }
}

#[derive(Default)]
struct CommandText {
    head: Vec<u8>,
    tail: Vec<u8>,
    total: usize,
}

impl CommandText {
    fn push(&mut self, data: &[u8]) {
        self.total += data.len();
        let (head, tail) = data.split_at(data.len().min(48_000 - self.head.len()));
        self.head.extend_from_slice(head);
        self.tail.extend_from_slice(tail);
        if self.tail.len() > 96_000 {
            self.tail.drain(..self.tail.len() - 72_000);
        }
    }

    fn text(&self, limit: usize) -> (String, bool) {
        let bytes = [self.head.as_slice(), &self.tail].concat();
        let output = String::from_utf8_lossy(&bytes);
        let text = output.trim_end();
        let count = text.chars().count();
        if count <= limit && bytes.len() == self.total {
            return (text.to_string(), false);
        }
        let start: String = text.chars().take(limit * 2 / 5).collect();
        let end: String = text.chars().skip(count.saturating_sub(limit * 3 / 5).max(limit * 2 / 5)).collect();
        (format!("{start}\n[middle of the output cut]\n{end}"), true)
    }
}

const FULL_OUTPUT: usize = 20_000_000;

fn command_outputs() -> std::path::PathBuf {
    data_dir().join("command-output")
}

fn remove_old_outputs(dir: &std::path::Path, days: u64) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let age = entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|at| at.elapsed().ok());
        if age.is_some_and(|age| age.as_secs() >= days * 86_400) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

async fn collect_command(
    mut child: tokio::process::Child,
    limit: std::time::Duration,
    outputs: &std::path::Path,
    cancelled: impl Fn() -> bool,
    progress: impl Fn(usize),
) -> Result<String, String> {
    use std::io::Write;
    use tokio::io::AsyncReadExt;
    let mut out = child.stdout.take().ok_or("No command stdout")?;
    let mut err = child.stderr.take().ok_or("No command stderr")?;
    let mut stdout = CommandText::default();
    let mut stderr = CommandText::default();
    let mut full = std::fs::create_dir_all(outputs).and_then(|_| tempfile::Builder::new().prefix("output-").suffix(".log").tempfile_in(outputs)).ok();
    let mut keep = |data: &[u8], before: usize| {
        if let Some(file) = full.as_mut().filter(|_| before < FULL_OUTPUT) {
            let _ = file.write_all(&data[..data.len().min(FULL_OUTPUT - before)]);
        }
    };
    let (mut a, mut b) = ([0; 8192], [0; 8192]);
    let (mut out_open, mut err_open) = (true, true);
    let started = tokio::time::Instant::now();
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(150));
    let mut reported = started;
    let mut last_bytes = 0;
    let mut finished = None;
    let mut head = String::new();
    loop {
        tokio::select! {
            count = out.read(&mut a), if out_open => {
                let n = match count {
                    Ok(n) => n,
                    Err(e) => {
                        stop_group(&mut child).await;
                        return Err(e.to_string());
                    }
                };
                out_open = n != 0;
                keep(&a[..n], stdout.total + stderr.total);
                stdout.push(&a[..n]);
            }
            count = err.read(&mut b), if err_open => {
                let n = match count {
                    Ok(n) => n,
                    Err(e) => {
                        stop_group(&mut child).await;
                        return Err(e.to_string());
                    }
                };
                err_open = n != 0;
                keep(&b[..n], stdout.total + stderr.total);
                stderr.push(&b[..n]);
            }
            status = child.wait(), if finished.is_none() => {
                let status = match status {
                    Ok(status) => status,
                    Err(e) => {
                        stop_group(&mut child).await;
                        return Err(e.to_string());
                    }
                };
                head = format!("exit code {}", status.code().unwrap_or(-1));
                finished = Some(tokio::time::Instant::now());
            }
            _ = tick.tick() => {
                if let Some(at) = finished {
                    if at.elapsed().as_secs() >= 1 {
                        break;
                    }
                    continue;
                }
                let stop = cancelled();
                if stop || started.elapsed() >= limit {
                    stop_group(&mut child).await;
                    head = if stop { "stopped by user".into() } else { format!("timed out after {} seconds", limit.as_secs()) };
                    break;
                }
                let bytes = stdout.total + stderr.total;
                if bytes != last_bytes && reported.elapsed().as_secs() >= 2 {
                    progress(bytes);
                    last_bytes = bytes;
                    reported = tokio::time::Instant::now();
                }
            }
        }
        if finished.is_some() && !out_open && !err_open {
            break;
        }
    }
    let (err, err_cut) = stderr.text(PAGE - stdout.total.min(PAGE / 2));
    let (out, out_cut) = stdout.text(PAGE - err.chars().count().min(PAGE / 2));
    if out_cut || err_cut {
        if let Some((_, path)) = full.and_then(|file| file.keep().ok()) {
            let part = if stdout.total + stderr.total > FULL_OUTPUT { "first 20 MB of the" } else { "full" };
            head += &format!("\n[The output is cut below. Use read_file for the {part} output: {}]", path.display());
        }
    }
    Ok(format!("{head}\n{out}{}", if err.is_empty() { String::new() } else { format!("\n[stderr]\n{err}") }))
}

#[tauri::command]
async fn run_command(
    state: tauri::State<'_, ChatCancel>,
    command: String,
    cwd: Option<String>,
    command_id: Option<String>,
    conv_id: Option<String>,
    timeout_seconds: Option<u64>,
    on_progress: tauri::ipc::Channel<usize>,
) -> Result<String, String> {
    require_folder(cwd.as_deref().unwrap_or_default())?;
    plugin_page::ready().await;
    let _awake = awake::job();
    #[cfg(target_os = "macos")]
    let mut cmd = own_group(agent_cmd("/bin/zsh"));
    #[cfg(target_os = "linux")]
    let mut cmd = own_group(agent_cmd("/bin/bash"));
    #[cfg(unix)]
    cmd.arg("-lc").arg(&command);
    #[cfg(windows)]
    let mut cmd = own_group(agent_cmd("powershell"));
    #[cfg(windows)]
    cmd.args(["-NoProfile", "-Command", &command]);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    if let Some(d) = cwd.as_ref().filter(|d| !d.is_empty()) {
        cmd.current_dir(d);
    }
    let watch = command.split_whitespace().any(|part| part == "--watch")
        || command.contains("gh run watch ");
    let seconds = timeout_seconds.unwrap_or(if watch { 3600 } else { 300 }).clamp(1, 3600);
    let child = tokio::process::Command::from(cmd).kill_on_drop(true).spawn().map_err(|e| e.to_string())?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    let _previews = previews::Root::new(conv_id.as_deref().unwrap_or_default(), child.id(), cwd.as_deref().unwrap_or_default());
    let result = collect_command(child, std::time::Duration::from_secs(seconds), &command_outputs(),
        || command_id.as_ref().is_some_and(|id| state.is_cancelled(id)),
        |bytes| {
            let _ = on_progress.send(bytes);
        },
    ).await;
    if let Some(id) = command_id {
        state.clear(&id);
    }
    result
}

#[cfg(all(test, unix))]
mod command_tests {
    use super::*;
    use std::time::Duration;
    fn shell(script: &str) -> tokio::process::Child {
        let mut cmd = own_group(std::process::Command::new("/bin/sh"));
        cmd.args(["-c", script]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        tokio::process::Command::from(cmd).kill_on_drop(true).spawn().unwrap()
    }

    #[tokio::test]
    async fn closing_a_chat_stops_helpers_holding_its_output_open() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let mut cmd = own_group(std::process::Command::new("/bin/sh"));
        cmd.args(["-c", "sleep 5 & echo ready; wait"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped());
        let mut child = tokio::process::Command::from(cmd).kill_on_drop(true).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("ready"));
        let state = ClaudeState::default();
        let slot = state.slot("helper").await;
        *slot.lock().await = Some(ClaudeProc {
            _previews: previews::Root::new("helper", None, ""),
            _config: None,
            session_id: None,
            pid: child.id(),
            stdin: child.stdin.take().unwrap(),
            child,
            rx: tokio::sync::mpsc::unbounded_channel().1,
            last_used: std::time::Instant::now(),
            model: String::new(),
            cwd: String::new(),
            made: None,
            effort: String::new(),
            fast: false,
            chrome: false,
            perm: String::new(),
            mcp: String::new(),
            setup: String::new(),
            api_key: String::new(),
            alter_profile: Default::default(),
            untrusted: false,
            signins: 0,
            held: Default::default(),
            open: Default::default(),
            errors: None,
            told: false,
            codex: None,
        });
        state.close("helper").await;
        let eof = tokio::time::timeout(Duration::from_secs(2), lines.next_line()).await;
        assert!(eof.unwrap().unwrap().is_none());
    }

    #[tokio::test]
    async fn closing_a_chat_stops_helpers_left_by_a_cli_that_already_exited() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let mut cmd = own_group(std::process::Command::new("/bin/sh"));
        cmd.args(["-c", "sleep 5 & echo ready"]).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped());
        let mut child = tokio::process::Command::from(cmd).kill_on_drop(true).spawn().unwrap();
        let pid = child.id();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("ready"));
        let stdin = child.stdin.take().unwrap();
        child.wait().await.unwrap();
        assert!(child.id().is_none());
        let mut slot = Some(ClaudeProc {
            _previews: previews::Root::new("left", None, ""),
            _config: None,
            session_id: None,
            pid,
            stdin,
            child,
            rx: tokio::sync::mpsc::unbounded_channel().1,
            last_used: std::time::Instant::now(),
            model: String::new(),
            cwd: String::new(),
            made: None,
            effort: String::new(),
            fast: false,
            chrome: false,
            perm: String::new(),
            mcp: String::new(),
            setup: String::new(),
            api_key: String::new(),
            alter_profile: Default::default(),
            untrusted: false,
            signins: 0,
            held: Default::default(),
            open: Default::default(),
            errors: None,
            told: false,
            codex: None,
        });
        close_claude(&mut slot).await;
        let eof = tokio::time::timeout(Duration::from_secs(2), lines.next_line()).await;
        assert!(eof.unwrap().unwrap().is_none());
    }

    #[tokio::test]
    async fn cancels_and_reaps_an_active_command() {
        let result = collect_command(shell("sleep 10"), Duration::from_secs(30), "/tmp".as_ref(), || true, |_| {}).await.unwrap();
        assert!(result.starts_with("stopped by user"));
    }

    #[tokio::test]
    async fn returns_when_a_descendant_holds_a_pipe() {
        let run = collect_command(shell("sleep 3 & echo ready; echo error >&2"), Duration::from_secs(30), "/tmp".as_ref(), || false, |_| {});
        let result = tokio::time::timeout(Duration::from_secs(2), run).await.unwrap().unwrap();
        assert_eq!(result, "exit code 0\nready\n[stderr]\nerror");
    }

    #[tokio::test]
    async fn a_timeout_stops_the_whole_group() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let child = shell(&format!("sleep 300 & echo $! > '{}'; wait", file.display()));
        assert!(output_within(child, 1).await.is_none());
        let pid: i32 = std::fs::read_to_string(file).unwrap().trim().parse().unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
    }

    #[test]
    fn a_blocking_command_is_stopped_at_its_time_limit() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let script = format!("sleep 300 & echo $! > '{}'; wait", file.display());
        let out = run_within(std::process::Command::new("/bin/sh").args(["-c", &script]), 1).unwrap();
        assert!(!out.status.success());
        let pid: i32 = std::fs::read_to_string(file).unwrap().trim().parse().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
    }

    fn holder(file: &std::path::Path) -> String {
        format!("perl -MPOSIX -e 'POSIX::setsid(); exec q(sleep), q(8)' & echo $! > '{}'; echo ready", file.display())
    }

    fn stop_holder(file: &std::path::Path) {
        let pid: i32 = std::fs::read_to_string(file).unwrap().trim().parse().unwrap();
        unsafe { libc::kill(pid, libc::SIGKILL); }
    }

    #[test]
    fn a_blocking_command_returns_when_another_session_holds_its_output() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let started = std::time::Instant::now();
        let out = run_within(std::process::Command::new("/bin/sh").args(["-c", &holder(&file)]), 30).unwrap();
        let took = started.elapsed();
        stop_holder(&file);
        assert!(took < Duration::from_secs(4), "{took:?}");
        assert_eq!(out.stdout, b"ready\n");
    }

    #[tokio::test]
    async fn a_command_returns_when_another_session_holds_its_output() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("pid");
        let started = std::time::Instant::now();
        let out = output_within(shell(&holder(&file)), 30).await.unwrap().unwrap();
        let took = started.elapsed();
        stop_holder(&file);
        assert!(took < Duration::from_secs(4), "{took:?}");
        assert_eq!(out.stdout, b"ready\n");
    }

    #[test]
    fn bounds_large_command_output() {
        let mut output = CommandText::default();
        output.push("started ✓".as_bytes());
        for _ in 0..200 {
            output.push(&[b'x'; 8192]);
        }
        output.push("finished ✓".as_bytes());
        assert!(output.head.len() + output.tail.len() <= 144_000);
        let (text, cut) = output.text(PAGE);
        assert!(cut && text.starts_with("started ✓") && text.ends_with("finished ✓"));
        assert!(text.chars().count() < PAGE + 100);
    }

    #[tokio::test]
    async fn long_output_is_kept_in_a_file_that_can_be_paged() {
        let dir = tempfile::tempdir().unwrap();
        let run = |script| collect_command(shell(script), Duration::from_secs(30), dir.path(), || false, |_| {});
        assert_eq!(run("echo short").await.unwrap(), "exit code 0\nshort");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);

        let result = run("seq 1 20000").await.unwrap();
        assert!(result.ends_with("\n19999\n20000") && result.chars().count() < 29_000);
        let path = result.split_once("full output: ").unwrap().1.split_once(']').unwrap().0;
        assert_eq!(std::fs::read_to_string(path).unwrap().lines().count(), 20_000);
        assert!(read_file(path.into(), Some(1), None).unwrap().starts_with("1\n2\n3\n"));

        remove_old_outputs(dir.path(), 7);
        assert!(std::path::Path::new(path).exists());
        remove_old_outputs(dir.path(), 0);
        assert!(!std::path::Path::new(path).exists());
    }
}

#[tauri::command]
fn which_command(name: String) -> Result<String, String> {
    if name.is_empty() || name.contains('/') || name.contains(char::is_whitespace) {
        return Err("Pass a plain command name (no slashes or spaces).".into());
    }
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()));
    }
    for common in [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        dirs.push(std::path::PathBuf::from(common));
    }
    if let Ok(home) = std::env::var("HOME") {
        for extra in [".local/bin", "bin", ".cargo/bin", ".pyenv/shims", ".volta/bin", "go/bin"] {
            dirs.push(std::path::Path::new(&home).join(extra));
        }
    }
    let mut seen = std::collections::HashSet::new();
    for dir in dirs {
        if !seen.insert(dir.clone()) {
            continue;
        }
        if let Some(candidate) = local_cli::exe_names(&name).into_iter().map(|n| dir.join(n)).find(|c| c.is_file()) {
            return Ok(format!("{} is installed at {}", name, candidate.display()));
        }
    }
    Ok(format!(
        "{} was not found on PATH or common bin directories. (Note: tools inside an unactivated virtualenv or a shell alias won't be detected this way.)",
        name
    ))
}

#[tauri::command(async)]
fn list_tree(path: String, depth: Option<usize>) -> Result<String, String> {
    let root = std::path::Path::new(&path);
    if !root.is_dir() {
        return Err(format!("{} is not a directory", path));
    }
    let mut out = Vec::new();
    walk(root, "", depth.unwrap_or(3).min(64), &mut out);
    if out.len() >= 2000 {
        out.push("[more entries not shown, list a subfolder]".into());
    }
    Ok(out.join("\n"))
}

fn too_large_to_search(path: &std::path::Path) -> bool {
    path.metadata().is_ok_and(|meta| meta.len() > 2_000_000)
}

fn search_file(path: &std::path::Path, needle: &str, hits: &mut Vec<String>) -> std::io::Result<()> {
    let content = std::fs::read_to_string(path)?;
    for (i, line) in content.lines().enumerate() {
        if line.to_lowercase().contains(needle) {
            let excerpt: String = line.trim().chars().take(1000).collect();
            hits.push(format!("{}:{}: {}", path.display(), i + 1, excerpt));
            if hits.len() >= 200 {
                break;
            }
        }
    }
    Ok(())
}

fn git_search(root: &std::path::Path, query: &str, deadline: std::time::Instant) -> Option<(Vec<String>, &'static str)> {
    use std::io::BufRead;
    let linked = if root.is_file() && root.is_symlink() { Some(root.canonicalize().ok()?) } else { None };
    let target = linked.as_deref().unwrap_or(root);
    let (dir, name) = if target.is_file() { (target.parent()?, Some(target.file_name()?.to_str()?)) } else { (target, None) };
    if !dir.ancestors().any(|folder| folder.join(".git").exists()) {
        return None;
    }
    let scope = name.map_or(".".into(), |name| format!(":(literal){name}"));
    let git = || {
        let mut cmd = own_group(std::process::Command::new("git"));
        cmd.arg("-C").arg(dir).args(["-c", "core.fsmonitor=false"]).env("LC_ALL", if cfg!(target_os = "macos") { "en_US.UTF-8" } else { "C.UTF-8" });
        cmd
    };
    if run_within(git().args(["check-ignore", "-q", "--", name.unwrap_or(".")]), 5).ok()?.status.code() != Some(1) {
        return None;
    }
    let mut plain_note = "\n[not a valid pattern, searched as plain text]";
    for syntax in ["-P", "-E", "-F"] {
        if syntax == "-E" && plain_note == NO_PATTERN_MATCH {
            continue;
        }
        let mut child = git()
            .args(["grep", "-n", "-z", "-I", "-i", syntax, "--untracked", "--no-color", "--no-column", "--no-full-name", "-e", query, "--"])
            .args([&scope, ":(exclude,glob)**/node_modules/**"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()?;
        let (pid, output) = (child.id(), child.stdout.take()?);
        let (done, timer) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let wait = deadline.saturating_duration_since(std::time::Instant::now());
            if timer.recv_timeout(wait) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                kill_tree(pid);
            }
        });
        let mut hits = Vec::new();
        for line in std::io::BufReader::new(output).split(b'\n').map_while(Result::ok) {
            let line = String::from_utf8_lossy(&line);
            let mut parts = line.splitn(3, '\0');
            let (Some(file), Some(number), Some(text)) = (parts.next(), parts.next(), parts.next()) else { continue };
            let path = if name.is_some() { root.to_path_buf() } else { root.join(file) };
            hits.push(format!("{}:{number}: {}", path.display(), text.trim().chars().take(1000).collect::<String>()));
            if hits.len() >= 200 {
                let _ = child.kill();
                break;
            }
        }
        let status = child.wait().ok()?;
        drop(done);
        let note = match syntax {
            _ if std::time::Instant::now() > deadline => SEARCH_STOPPED,
            "-F" if !hits.is_empty() => plain_note,
            _ => "",
        };
        if hits.is_empty() && note.is_empty() && syntax != "-F" {
            if status.code() == Some(1) {
                plain_note = NO_PATTERN_MATCH;
            }
            continue;
        }
        return Some((hits, note));
    }
    None
}

const NO_PATTERN_MATCH: &str = "\n[no match as a pattern, searched as plain text]";
const MORE_MATCHES: &str = "\n[more matches not shown, narrow the query]";
const SEARCH_STOPPED: &str = "\n[search stopped after 10 seconds, narrow the path or the query]";

#[tauri::command(async)]
fn search_files(path: String, query: String) -> Result<String, String> {
    let root = std::path::Path::new(&path);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let found = git_search(root, &query, deadline);
    let in_git = found.is_some();
    if let Some((hits, note)) = found.filter(|(hits, _)| !hits.is_empty() || root.is_file()) {
        let note = if hits.len() >= 200 { MORE_MATCHES } else { note };
        return Ok(if hits.is_empty() { format!("No matches for \"{query}\".{note}") } else { hits.join("\n") + note });
    }
    let mut hits = Vec::new();
    let mut note = String::new();
    let (mut too_large, mut hidden) = (0, false);
    let needle = query.to_lowercase();
    let mut stack = Vec::new();
    if std::fs::metadata(root).map_err(|e| format!("Cannot search {path}: {e}"))?.is_file() {
        if too_large_to_search(root) {
            return Err(format!("Cannot search {path}: the file is over 2 MB."));
        }
        search_file(root, &needle, &mut hits).map_err(|e| format!("Cannot search {path}: {e}"))?;
    } else {
        std::fs::read_dir(root).map_err(|e| format!("Cannot search {path}: {e}"))?;
        stack.push(root.to_path_buf());
    }
    'search: while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.filter_map(|x| x.ok()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                hidden |= name.starts_with('.') && name != ".DS_Store";
                continue;
            }
            if std::time::Instant::now() > deadline {
                note = SEARCH_STOPPED.into();
                break 'search;
            }
            let Ok(kind) = entry.file_type() else { continue };
            let p = entry.path();
            if kind.is_dir() {
                stack.push(p);
            } else if kind.is_file() {
                if too_large_to_search(&p) {
                    too_large += 1;
                    continue;
                }
                let _ = search_file(&p, &needle, &mut hits);
                if hits.len() >= 200 {
                    break 'search;
                }
            }
        }
    }
    if hits.len() >= 200 {
        note = MORE_MATCHES.into();
    }
    if in_git && !hits.is_empty() {
        note.insert_str(0, "\n[no match in the project's own files, these are plain text matches in ignored files or nested repositories]");
    } else if !in_git && hits.is_empty() && query.contains(['|', '\\', '*', '[', '^', '$', '+']) {
        note += "\n[outside a Git project the query is plain text, not a pattern]";
    }
    if hidden && !in_git {
        note += "\n[hidden files not searched]";
    }
    if too_large > 0 && !in_git {
        note += &format!("\n[files over 2 MB not searched: {too_large}]");
    }
    if hits.is_empty() {
        Ok(format!("No matches for \"{}\".{}", query, note))
    } else {
        Ok(hits.join("\n") + &note)
    }
}

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
// Ship Alter's skills with the app: install them into ~/.claude/skills on first
// run so the headless `claude` the bridge drives (and any Claude Code session on
// this machine) can use them. Idempotent — never clobbers a user-edited copy.
// Install or refresh the bundled support skill in ~/.claude/skills. Each file is
// rewritten only when the bundled copy differs, so a user's own edits to other
// files survive and a newer app build ships newer prompts/scripts.
pub fn install_bundled_skills() {
    let home = match std::env::var("HOME") {
        Ok(h) => h,
        Err(_) => return,
    };
    let root = std::path::Path::new(&home).join(".claude/skills");
    let managed: &[(&str, &str, &str, bool)] = &[
        ("plain-writing", "SKILL.md", include_str!("../../skills/plain-writing/SKILL.md"), false),
        ("alter-plugin", "SKILL.md", include_str!("../../skills/alter-plugin/SKILL.md"), false),
    ];
    let starter: &[(&str, &str, &str, bool)] = &[
        ("fix-issue", "SKILL.md", include_str!("../../skills/fix-issue/SKILL.md"), false),
        ("pr-description", "SKILL.md", include_str!("../../skills/pr-description/SKILL.md"), false),
        ("demo-video", "SKILL.md", include_str!("../../skills/demo-video/SKILL.md"), false),
        ("demo-video", "README.md", include_str!("../../skills/demo-video/README.md"), false),
        ("demo-video", "capture_template.py", include_str!("../../skills/demo-video/capture_template.py"), false),
        ("demo-video", "compositor.py", include_str!("../../skills/demo-video/compositor.py"), false),
    ];
    let repo = (cfg!(debug_assertions) || !updater::use_releases()).then(|| bridge::repo_root().join("skills"));
    let write = |skill: &str, rel: &str, body: &str, exec: bool| {
        let path = root.join(skill).join(rel);
        let disk = repo.as_ref().and_then(|repo| std::fs::read_to_string(repo.join(skill).join(rel)).ok());
        let body = disk.as_deref().unwrap_or(body);
        if std::fs::read_to_string(&path).map(|cur| cur == body).unwrap_or(false) {
            return;
        }
        if let Some(parent) = path.parent() {
            if std::fs::create_dir_all(parent).is_err() {
                return;
            }
        }
        if std::fs::write(&path, body).is_err() {
            return;
        }
        #[cfg(unix)]
        if exec {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&path) {
                let mut perm = meta.permissions();
                perm.set_mode(0o755);
                let _ = std::fs::set_permissions(&path, perm);
            }
        }
    };
    for (skill, rel, body, exec) in managed {
        write(skill, rel, body, *exec);
    }
    let mut fresh: Vec<&str> = Vec::new();
    for (skill, _, _, _) in starter {
        if !fresh.contains(skill) && !root.join(skill).join("SKILL.md").exists() {
            fresh.push(skill);
        }
    }
    for (skill, rel, body, exec) in starter {
        if fresh.contains(skill) {
            write(skill, rel, body, *exec);
        }
    }
}

#[tauri::command]
fn bridge_connector() -> Result<serde_json::Value, String> {
    let command = local_cli::find("node").ok_or("Install Node.js 18 or newer to use the agent bridge.")?;
    let dir = data_dir().join("alter-bridge").join("1.8.10");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let files: &[(&str, &[u8])] = &[
        ("notify.mjs", include_bytes!("../../node_modules/alter-bridge/notify.mjs")),
        ("inbox.mjs", include_bytes!("../../node_modules/alter-bridge/inbox.mjs")),
        ("bridge.mjs", include_bytes!("../../node_modules/alter-bridge/bridge.mjs")),
    ];
    for &(name, body) in files {
        let path = dir.join(name);
        if std::fs::read(&path).ok().as_deref() == Some(body) {
            continue;
        }
        let file = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        std::fs::write(file.path(), body).map_err(|e| e.to_string())?;
        file.persist(path).map_err(|e| e.to_string())?;
    }
    let script = dir.join("bridge.mjs");
    Ok(serde_json::json!({"command":command,"script":script}))
}

pub fn run() {
    #[cfg(windows)]
    if std::env::var_os("HOME").is_none() {
        if let Some(p) = std::env::var_os("USERPROFILE") {
            std::env::set_var("HOME", p);
        }
    }
    local_cli::fix_path();
    install_bundled_skills();
    tauri::Builder::default()
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .manage(browser::BrowserState::default())
        .manage(local_runs::Registry::open(data_dir().join("local-runs")))
        .manage(ChatCancel::default())
        .manage(codex_follow_up::Routes::default())
        .manage(ClaudeState::default())
        .manage(app_signin::AppSignins::default())
        .manage(AskReplies::default())
        .manage(task_state::TaskStates::default())
        .manage(browser_pane::PaneState::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(html_preview::guard())
        .register_uri_scheme_protocol(html_preview::SCHEME, |_, request| html_preview::serve(&request))
        .invoke_handler(tauri::generate_handler![
            html_preview::preview_html,
            bridge_connector,
            agent_inbox::bridge_unread,
            peers::peers_list,
            peers::peer_send,
            peer_inbox::take_peer_messages,
            read_file,
            write_file,
            edit_file,
            notices::notify,
            notices::notice_chat,
            local_runs::local_runs,
            local_runs::acknowledge_local_run,
            local_runs::reattach_local_run,
            codex_chat,
            codex_models,
            codex_interrupt,
            codex_follow_up::codex_follow_up,
            codex_follow_up::message_worker,
            codex_follow_up::stop_worker,
            local_cli::cli_status,
            cli_updates::cli_version,
            cli_updates::cli_update,
            local_cli::cli_login,
            local_cli::cli_login_cancel,
            local_cli::cli_login_terminal,
            local_cli::cli_install_terminal,
            local_cli::cli_set_path,
            local_cli::codex_check,
            save_attachment,
            load_attachment,
            attached_files::save_attached_file,
            list_claude_skills,
            agent_env::set_agent_env,
            agent_env::claude_reachable,
            usage_history::usage_history,
            usage_history::usage_history_stop,
            skills_off::set_skills_off,
            skills_off::installed_skills,
            trust_folder,
            read_claude_skill,
            delete_attachments,
            list_dir,
            folder_opens,
            reads_inside,
            folder_gone,
            edit_targets,
            list_tree,
            search_files,
            mentions::mention_files,
            which_command,
            run_command,
            fetch_url,
            web_search,
            save_routine_state,
            take_due_routines,
            unreadable_routine_runs,
            stream_chat,
            cancel_chat,
            test_connection,
            claude_code,
            claude_follow_up,
            claude_woken,
            claude_commands,
            claude_wake,
            claude_stop_task,
            claude_close,
            claude_interrupt,
            agent_reply,
            task_state::set_task_state,
            import_frappe_credentials,
            open_external,
            account_info::account_limits,
            rewind::claude_goal,
            account_info::claude_models,
            app_signin::codex_config_servers,
            app_signin::app_signin_states,
            app_signin::app_signin_start,
            app_signin::app_signin_cancel,
            app_signin::app_signin_out,
            credentials::store_api_key,
            credentials::delete_api_key,
            credentials::store_connector_values,
            dictation_start,
            dictation::dictation_languages,
            dictation::transcribe_dictation,
            dictation_feed,
            dictation_stop,
            open_privacy_settings,
            quick_complete,
            claude_title,
            keep_awake,
            updater::update_now,
            updater::signed::force_update,
            updater::set_auto_update,
            updater::update_status,
            chat_store::chat_index,
            chat_store::load_chats,
            chat_store::load_conversations,
            chat_store::save_conversations,
            session_import::import_sessions,
            session_import::import_session,
            complete_once,
            previews::chat_previews,
            previews::stop_preview,
            git_pr,
            checkpoint::checkpoint_start,
            checkpoint::checkpoint_finish,
            checkpoint::checkpoint_review,
            checkpoint::checkpoint_restore,
            checkpoint::checkpoint_list,
            checkpoint::checkpoint_plan,
            checkpoint::checkpoint_rewind,
            checkpoint::checkpoint_forget,
            worktree::new_worktree,
            worktree::worktree_starts,
            worktree_cleanup::worktree_list,
            worktree_cleanup::worktree_state,
            worktree_cleanup::worktree_size,
            worktree_cleanup::worktree_remove,
            worktree::worktree_branch,
            pr_meta,
            link_preview,
            pr_auto_merge,
            pr_merge_plan,
            bridge::bridge_info,
            bridge::project_rules,
            bridge::bridge_set_skills,
            bridge::plugin_values_set,
            browser::browser_open,
            browser::browser_read,
            browser::browser_click,
            browser::browser_type,
            agent_browser::agent_browser_open,
            agent_browser::agent_browser_close,
            claude_mcp_servers,
            app_update,
            app_version_info,
            agent_browser::media_allow,
            agent_browser::media_reveal,
            agent_browser::media_size,
            agent_browser::media_clear,
            link_place::link_places,
            open_in::installed_editors,
            open_in::open_in,
            repos::project_repos,
            new_repo::clone_repo,
            new_repo::stop_clone,
            new_repo::create_repo,
            link_draft::take_link_draft,
            project_terminal::terminal_start,
            project_terminal::terminal_io,
            project_terminal::terminal_busy,
            project_terminal::terminal_chat,
            project_terminal::terminal_close,
            browser_pane::pane_snapshot,
            browser_pane::pane_find,
            browser_pane::pane_new_tab,
            browser_pane::pane_close_tab,
            browser_pane::pane_icon,
            plugins::plugin_install,
            plugins::plugin_remove,
            plugins::plugin_list,
            plugins::plugin_create,
            browser_pane::pane_stream,
            browser_pane::pane_stream_stop,
            browser_pane::pane_answer,
            browser_pane::pane_mouse,
            browser_pane::pane_choose,
            browser_pane::pane_files,
            browser_pane::pane_cursor,
            browser_pane::pane_pick,
            browser_pane::pane_selection,
            browser_pane::pane_type,
            browser_pane::pane_key,
            browser_pane::pane_scroll,
            browser_pane::pane_navigate,
            agent_browser::agent_browser_status,
            tab_control::tab_control_mcp,
            tab_control::tab_control_status,
            tab_control::tab_control_enabled,
            tab_control::user_browser,
            tab_control::tab_site,
            tab_control::tab_yes,
            tab_control::tab_refusal,
            tab_control::tab_lacks,
            panel_chat::panel_known,
            panel_chat::panel_take,
            panel_chat::panel_done,
            panel_chat::panel_publish,
            panel_chat::panel_asks,
            panel_chat::panel_folder,
            panel_chat::panel_path,
            panel_limits::panel_codex,
            remote::remote_state,
            remote::remote_switch,
            remote::remote_add,
            remote::remote_confirm,
            remote::remote_cancel,
            remote::remote_remove,
            remote::remote_keep_awake,
            remote::remote_relays,
            remote::remote_start_over,
            remote::phone_notice,
            remote::phone_asks,
            tab_control::chat_files,
            extension::extension_browsers,
            extension::extension_set_up,
            extension::extension_show_folder,
            extension::extension_pair_again,
            extension::extension_pair_pending,
            extension::extension_pair_answer,
            agent_browser::agent_browser_mcp
        ])
        .setup(|app| {
            children::sweep();
            local_cli::refresh_path();
            notices::listen(app.handle());
            let _ = std::fs::remove_dir_all(browser::own_profile());
            let _ = std::fs::remove_dir_all(agent_browser::config_dir());
            remove_old_outputs(&command_outputs(), 7);
            plugins::tidy();
            #[cfg(unix)]
            if let Ok(exe) = std::env::current_exe() {
                let _ = own_group(std::process::Command::new(exe))
                    .arg(REAP_FLAG)
                    .arg(std::process::id().to_string())
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn();
            }
            #[cfg(unix)]
            tauri::async_runtime::spawn(async {
                use tokio::signal::unix::{signal, SignalKind};
                let (Ok(mut int), Ok(mut term), Ok(mut hup)) =
                    (signal(SignalKind::interrupt()), signal(SignalKind::terminate()), signal(SignalKind::hangup()))
                else {
                    return;
                };
                tokio::select! {
                    _ = int.recv() => {}
                    _ = term.recv() => {}
                    _ = hup.recv() => {}
                }
                project_terminal::stop();
                peers::stop();
                children::kill_all();
                std::process::exit(0);
            });
            if let Some(w) = app.get_webview_window("main") {
                window_place::restore(&w);
            }
            if !updater::signed::background_restart() && !std::env::args().any(|a| a == "--background") {
                window::opened();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                }
            }
            #[cfg(target_os = "macos")]
            window::hide_after_full_screen(app.handle());
            #[cfg(not(target_os = "macos"))]
            let relaunched = app.handle().clone();
            #[cfg(not(target_os = "macos"))]
            tauri::async_runtime::spawn(async move {
                let request = data_dir().join(SHOW_REQUEST);
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    if std::fs::remove_file(&request).is_ok() {
                        window::show(&relaunched);
                    }
                }
            });
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                let scheduler = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut checks = RoutineChecks::new();
                    loop {
                        run_due_routines(&scheduler, &dir, &mut checks);
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    }
                });
            }
            let ticker = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                    awake::refresh();
                    ticker.state::<ClaudeState>().close_stale().await;
                    let _ = ticker.emit("alter://tick", ());
                }
            });
            let started = app.handle().clone();
            std::thread::spawn(move || extension::refresh(&started));
            bridge::start(app.handle().clone());
            remote::start(app.handle().clone());
            #[cfg(feature = "remote-test")]
            {
                remote::test_hands(app.handle().clone());
                app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
                return Ok(());
            }
            #[cfg(not(feature = "remote-test"))]
            peers::start(app.handle().clone());
            updater::start(app.handle().clone());
            agent_browser::start_reaper(app.handle().clone());
            std::thread::spawn(|| agent_browser::delete_old_records(&data_dir().join("media")));

            let menu = tray_menu(app.handle(), remote::on())?;
            TrayIconBuilder::with_id("alter")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Alter — running in background")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => window::show(app),
                    "quit" => app.exit(0),
                    "remote-off" => {
                        std::thread::spawn(remote::turn_off);
                    }
                    _ => {}
                })
                .build(app)?;

            // Global hotkey (⌘⇧Space) toggles Alter from anywhere.
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
            let toggle = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::Space);
            let registered = app.global_shortcut().on_shortcut(toggle, |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(w) = app.get_webview_window("main") {
                        let up = !window::closed() && w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false);
                        if up {
                            window::hide(app);
                        } else {
                            window::show(app);
                        }
                    }
                }
            });
            #[cfg(target_os = "macos")]
            let () = registered?;
            #[cfg(not(target_os = "macos"))]
            let _ = registered;
            Ok(())
        })
        .on_window_event(|w, event| {
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Focused(false)) {
                if let Some(main) = w.app_handle().get_webview_window(w.label()) {
                    window_place::save(&main);
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                window::hide(w.app_handle());
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Warm chat processes die with the app through kill_on_drop, but bridge
            // agents are spawned into their own process group, so they outlive it
            // unless we take them down here.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                window::show(app);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { ref urls } = event {
                link_draft::opened(app, urls);
            }
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if let Some(w) = app.get_webview_window("main") {
                    window_place::save(&w);
                }
                if updater::signed::before_exit(app) {
                    api.prevent_exit();
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                shutdown();
                updater::install_on_exit();
            }
        });
}

fn tray_menu(app: &tauri::AppHandle, remote: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", "Show Alter", true, None::<&str>)?;
    let off = MenuItem::with_id(app, "remote-off", "Turn off remote control", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    if remote {
        menu.insert(&off, 1)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
fn update_tray(app: &tauri::AppHandle, remote: bool) {
    let Some(tray) = app.tray_by_id("alter") else { return };
    if let Ok(menu) = tray_menu(app, remote) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn shutdown() {
    project_terminal::stop();
    peers::stop();
    // Browser processes are tracked too. Never wait for a CDP reply on the UI thread.
    children::kill_all();
}
