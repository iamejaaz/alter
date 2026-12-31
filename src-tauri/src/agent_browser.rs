use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

use crate::browser_link::Link;

const PLAYWRIGHT_MCP: &str = "@playwright/mcp@0.0.83";
const IDLE_SECS: u64 = 120;
const USER_IDLE_SECS: u64 = 1800;
type Starter = Box<dyn Fn() -> Result<(), String> + Send + Sync>;
static STARTER: std::sync::OnceLock<Starter> = std::sync::OnceLock::new();
const NO_BROWSER: &str = "No Chromium based browser found (Brave, Chrome, Edge, Chromium, Vivaldi, Opera or Arc). Safari and Firefox can't be driven. Install one of those to use the agent browser.";
static LAST_USE: AtomicU64 = AtomicU64::new(0);
static USER_USE: AtomicU64 = AtomicU64::new(0);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default()
}

#[cfg(target_os = "macos")]
const CHROMIUM: [(&str, &str); 7] = [
    ("com.brave.browser", "Brave Browser.app"),
    ("com.google.chrome", "Google Chrome.app"),
    ("com.microsoft.edgemac", "Microsoft Edge.app"),
    ("org.chromium.chromium", "Chromium.app"),
    ("com.vivaldi.vivaldi", "Vivaldi.app"),
    ("com.operasoftware.opera", "Opera.app"),
    ("company.thebrowser.browser", "Arc.app"),
];

#[cfg(target_os = "macos")]
pub fn default_browser_id() -> Option<String> {
    let out = std::process::Command::new("defaults")
        .args(["read", "com.apple.LaunchServices/com.apple.launchservices.secure", "LSHandlers"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut role: Option<String> = None;
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('{') || l.starts_with('}') {
            role = None;
        }
        if let Some(v) = l.strip_prefix("LSHandlerRoleAll = ") {
            role = Some(v.trim_end_matches(';').trim_matches('"').to_lowercase());
        }
        if l.starts_with("LSHandlerURLScheme = https") {
            return role;
        }
    }
    None
}

#[cfg(target_os = "macos")]
pub fn app_path(name: &str) -> Option<PathBuf> {
    [PathBuf::from("/Applications").join(name), home().join("Applications").join(name)].into_iter().find(|p| p.is_dir())
}

#[cfg(target_os = "macos")]
const PW_CACHE: &str = "Library/Caches/ms-playwright";
#[cfg(target_os = "linux")]
const PW_CACHE: &str = ".cache/ms-playwright";
#[cfg(windows)]
const PW_CACHE: &str = "AppData/Local/ms-playwright";

#[cfg(unix)]
const NPX: &str = "npx";
#[cfg(windows)]
const NPX: &str = "npx.cmd";

fn node_path(bin: &std::path::Path) -> String {
    #[cfg(unix)]
    return format!("{}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", bin.display());
    #[cfg(windows)]
    return std::env::join_paths(std::iter::once(bin.to_path_buf()).chain(std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default()))
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
}

fn playwright_chromium() -> Option<PathBuf> {
    let root = home().join(PW_CACHE);
    let mut dirs: Vec<(u32, PathBuf)> = std::fs::read_dir(&root)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let n = name.strip_prefix("chromium-")?.parse::<u32>().ok()?;
            e.path().join("INSTALLATION_COMPLETE").is_file().then(|| (n, e.path()))
        })
        .collect();
    dirs.sort();
    let (_, dir) = dirs.pop()?;
    #[cfg(target_os = "macos")]
    return std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("chrome-mac"))
        .find_map(|e| {
            std::fs::read_dir(e.path()).ok()?.flatten().map(|a| a.path()).find(|p| p.extension().map(|x| x == "app").unwrap_or(false))
        });
    #[cfg(not(target_os = "macos"))]
    return std::fs::read_dir(&dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("chrome-"))
        .map(|e| e.path().join(if cfg!(windows) { "chrome.exe" } else { "chrome" }))
        .find(|p| p.is_file());
}

static INSTALLING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn install_chromium() {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(bin) = node_bin() else {
        INSTALLING.store(false, Ordering::SeqCst);
        return;
    };
    let path = node_path(&bin);
    std::thread::spawn(move || {
        let _ = crate::run_within(std::process::Command::new(bin.join(NPX)).args(["-y", "playwright", "install", "chromium"]).env("PATH", path), 1800);
        INSTALLING.store(false, Ordering::SeqCst);
    });
}

fn chrome_app() -> Option<PathBuf> {
    if let Some(p) = playwright_chromium() {
        return Some(p);
    }
    install_chromium();
    system_chrome()
}

#[cfg(target_os = "macos")]
fn system_chrome() -> Option<PathBuf> {
    let preferred = default_browser_id().and_then(|id| CHROMIUM.iter().find(|(b, _)| *b == id).map(|(_, n)| *n));
    preferred.and_then(app_path).or_else(|| CHROMIUM.iter().find_map(|(_, n)| app_path(n)))
}

#[cfg(not(target_os = "macos"))]
fn system_chrome() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let roots: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
        let found = ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe", "BraveSoftware/Brave-Browser/Application/brave.exe", "Chromium/Application/chrome.exe", "Vivaldi/Application/vivaldi.exe"]
            .iter()
            .find_map(|app| roots.iter().map(|root| root.join(app)).find(|p| p.is_file()));
        if found.is_some() {
            return found;
        }
    }
    ["google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge", "chrome", "msedge"].iter().find_map(|n| crate::local_cli::find(n))
}

pub fn browser_name() -> Option<String> {
    if playwright_chromium().is_some() {
        return Some("Chromium".into());
    }
    chrome_app().and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
}

pub fn profile_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser-profile");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn media_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("media");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn delete_old(dir: &std::path::Path, age: Duration, matches: impl Fn(&str) -> bool) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let old = entry.metadata().is_ok_and(|m| m.is_file() && m.modified().is_ok_and(|at| at.elapsed().is_ok_and(|past| past >= age)));
        if old && entry.file_name().to_str().is_some_and(&matches) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn page_record(name: &str) -> bool {
    name.strip_prefix("page-").and_then(|n| n.strip_suffix("Z.yml"))
        .or_else(|| name.strip_prefix("console-").and_then(|n| n.strip_suffix("Z.log")))
        .is_some_and(|stamp| stamp.contains('T') && stamp.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | 'T')))
}

pub fn delete_old_records(dir: &std::path::Path) {
    delete_old(dir, Duration::from_secs(7 * 24 * 3600), page_record);
}

#[test]
fn only_old_page_records_are_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let old = SystemTime::now() - Duration::from_secs(8 * 24 * 3600);
    let add = |name: &str, at: SystemTime| std::fs::File::create(dir.path().join(name)).unwrap().set_modified(at).unwrap();
    for name in ["page-2026-01-02T03-04-05-678Z.yml", "console-2026-01-02T03-04-05-678Z.log", "page-2026-01-02T03-04-05-678Z.png", "page-notes.yml", "report.pdf"] {
        add(name, old);
    }
    add("page-2026-01-09T03-04-05-678Z.yml", SystemTime::now());
    delete_old_records(dir.path());
    let mut left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
    left.sort();
    assert_eq!(left, ["page-2026-01-02T03-04-05-678Z.png", "page-2026-01-09T03-04-05-678Z.yml", "page-notes.yml", "report.pdf"]);
}

fn folder_size(dir: &std::path::Path) -> u64 {
    std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| Some((e.path(), e.metadata().ok()?)))
        .map(|(path, meta)| if meta.is_dir() { folder_size(&path) } else { meta.len() })
        .sum()
}

fn clear_folder(dir: &std::path::Path) -> std::io::Result<()> {
    let mut result = Ok(());
    for entry in std::fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        let deleted = if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            clear_folder(&path).and_then(|_| std::fs::remove_dir(&path))
        } else {
            std::fs::remove_file(&path)
        };
        result = result.and(deleted);
    }
    result
}

#[tauri::command(async)]
pub fn media_size(app: tauri::AppHandle) -> Result<u64, String> {
    Ok(folder_size(&media_dir(&app)?))
}

#[tauri::command(async)]
pub fn media_clear(app: tauri::AppHandle) -> Result<(), String> {
    clear_folder(&media_dir(&app)?).map_err(|e| format!("Some files could not be deleted: {e}"))
}

#[test]
fn clearing_saved_files_keeps_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("a.png"), b"abc").unwrap();
    std::fs::write(dir.path().join("sub/b.pdf"), b"de").unwrap();
    assert_eq!(folder_size(dir.path()), 5);
    clear_folder(dir.path()).unwrap();
    assert!(dir.path().is_dir());
    assert_eq!(folder_size(dir.path()), 0);
}

struct Owned {
    pid: u32,
    headless: bool,
    profile: PathBuf,
    link: Arc<Link>,
}

static OWNED: std::sync::Mutex<Option<Owned>> = std::sync::Mutex::new(None);

fn owned() -> std::sync::MutexGuard<'static, Option<Owned>> {
    OWNED.lock().unwrap_or_else(|err| err.into_inner())
}

pub fn link() -> Option<Arc<Link>> {
    owned().as_ref().map(|o| o.link.clone())
}

fn answers(link: &Link, wait: Duration) -> bool {
    link.call("Browser.getVersion", serde_json::json!({}), wait).is_ok()
}

pub fn ws_url() -> Option<String> {
    let link = link()?;
    answers(&link, Duration::from_secs(3)).then(|| crate::browser_link::browser_url(&link))?
}

pub fn is_up() -> bool {
    ws_url().is_some()
}

pub(crate) fn headless() -> bool {
    owned().as_ref().is_some_and(|o| o.headless)
}

pub(crate) fn visible() -> bool {
    owned().as_ref().is_some_and(|o| !o.headless)
}

#[cfg(unix)]
fn signal_running(profile: &std::path::Path, signal: &str) -> bool {
    let folder: String = profile.display().to_string().chars().flat_map(|c| (!c.is_alphanumeric() && c.is_ascii()).then_some('\\').into_iter().chain([c])).collect();
    let pattern = format!("--user-data-dir={folder} --remote-debugging-p(ipe|ort=9333)");
    std::process::Command::new("pkill").args([signal, "-f", "--", &pattern]).status().is_ok_and(|status| status.success())
}

#[cfg(windows)]
fn signal_running(profile: &std::path::Path, _signal: &str) -> bool {
    let folder = profile.display().to_string().replace('\'', "''");
    crate::own_group(std::process::Command::new("powershell"))
        .args(["-NoProfile", "-Command", &format!("$found = @(Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('{folder}') -and $_.CommandLine -like '*--remote-debugging-p*' }}); $found | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force }}; if (!$found) {{ exit 1 }}")])
        .status()
        .is_ok_and(|status| status.success())
}

fn stop_running(profile: &std::path::Path) -> bool {
    owned().take();
    let lock = profile.join(if cfg!(windows) { "lockfile" } else { "SingletonLock" });
    if lock.symlink_metadata().is_err() || !signal_running(profile, "-TERM") {
        return true;
    }
    for _ in 0..40 {
        std::thread::sleep(Duration::from_millis(150));
        if !signal_running(profile, "-0") {
            return true;
        }
    }
    false
}

pub fn pages() -> Option<Vec<serde_json::Value>> {
    link()?.pages()
}

fn target_call(method: &str, id: &str) {
    if let Some(link) = link() {
        let _ = link.call(method, serde_json::json!({ "targetId": id }), Duration::from_secs(3));
    }
}

fn open_blank(link: &Link) -> Result<(), String> {
    link.call("Target.createTarget", serde_json::json!({ "url": "about:blank" }), Duration::from_secs(10)).map(|_| ())
}

fn close_spare_blanks() {
    let Some(pages) = pages() else { return };
    let blanks: Vec<&str> = pages.iter().filter(|t| t["url"] == "about:blank").filter_map(|t| t["id"].as_str()).collect();
    let keep = if blanks.len() == pages.len() { 1 } else { 0 };
    for id in blanks.iter().skip(keep) {
        target_call("Target.closeTarget", id);
    }
}

pub fn stop_headless() {
    let profile = owned().as_ref().filter(|o| o.headless).map(|o| o.profile.clone());
    if let Some(profile) = profile {
        stop_running(&profile);
    }
}

static START: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn start_lock() -> std::sync::MutexGuard<'static, ()> {
    START.lock().unwrap_or_else(|err| err.into_inner())
}

#[tauri::command(async)]
pub fn agent_browser_close(app: tauri::AppHandle) {
    let _lock = start_lock();
    USER_USE.store(0, Ordering::SeqCst);
    if !crate::updater::busy(&app) {
        stop_headless();
    }
}

pub fn start_reaper(app: tauri::AppHandle) {
    let starting = app.clone();
    let _ = STARTER.set(Box::new(move || ensure(&starting, false)));
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        crate::browser::close_idle(&app.state::<crate::browser::BrowserState>());
        if idle(now(), LAST_USE.load(Ordering::SeqCst), USER_USE.load(Ordering::SeqCst)) && !crate::updater::busy(&app) {
            stop_headless();
        }
    });
}

#[cfg(target_os = "macos")]
fn raise(pid: u32) {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    const ALL_WINDOWS_OVER_OTHER_APPS: usize = 3;
    objc2::rc::autoreleasepool(|_| unsafe {
        let app: *mut AnyObject = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid as i32];
        if !app.is_null() {
            let _: Bool = msg_send![app, activateWithOptions: ALL_WINDOWS_OVER_OTHER_APPS];
        }
    });
}

fn idle(now: u64, used: u64, by_user: u64) -> bool {
    now.saturating_sub(used) >= IDLE_SECS && now.saturating_sub(by_user) >= USER_IDLE_SECS
}

pub fn user_acts() {
    USER_USE.store(now(), Ordering::SeqCst);
}

pub fn touch() {
    LAST_USE.store(now(), Ordering::SeqCst);
}

pub fn started() -> Result<Arc<Link>, String> {
    STARTER.get().ok_or("Alter is still starting. Try again.")?()?;
    link().ok_or_else(|| "The agent browser closed. Try again.".into())
}

pub fn ensure<R: tauri::Runtime>(app: &tauri::AppHandle<R>, front: bool) -> Result<(), String> {
    let _lock = start_lock();
    touch();
    if is_up() {
        if !front {
            close_spare_blanks();
            return Ok(());
        }
        if !headless() {
            if let Some(link) = link() {
                match link.last_shown() {
                    Some(id) => target_call("Target.activateTarget", &id),
                    None => open_blank(&link)?,
                }
            }
            #[cfg(target_os = "macos")]
            if let Some(pid) = owned().as_ref().map(|o| o.pid) {
                raise(pid);
            }
            return Ok(());
        }
    }
    let profile = profile_dir(app)?;
    if !stop_running(&profile) {
        return Err("An earlier agent browser is still open and did not close. Close its window and try again.".into());
    }
    let chrome = chrome_app().ok_or(NO_BROWSER)?;
    #[cfg(target_os = "macos")]
    let exe = chrome.join("Contents/MacOS").join(chrome.file_stem().unwrap_or_default());
    #[cfg(not(target_os = "macos"))]
    let exe = chrome.clone();
    start(&exe, &profile, front)
}

fn start(exe: &std::path::Path, profile: &std::path::Path, front: bool) -> Result<(), String> {
    let mut launched = launch(exe, profile, front, true)?;
    if cfg!(target_os = "linux") && launched == Launch::Exited {
        launched = launch(exe, profile, front, false)?;
    }
    if launched == Launch::Ready { Ok(()) } else { Err("The agent browser started but did not answer. Try again.".into()) }
}

#[derive(PartialEq)]
enum Launch {
    Ready,
    Exited,
    NoAnswer,
}

fn launch(exe: &std::path::Path, profile: &std::path::Path, front: bool, sandbox: bool) -> Result<Launch, String> {
    // Keep the PID for visible browsers too. LaunchServices' open command
    // returns the launcher's PID, leaving no owned process to stop at quit.
    let mut command = crate::own_group(std::process::Command::new(exe));
    command.arg(format!("--user-data-dir={}", profile.display()));
    let start = |e: std::io::Error| format!("Couldn't start the agent browser ({e})");
    let (input, output, theirs) = crate::browser_link::connect(&mut command).map_err(start)?;
    command.args(["--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--disable-blink-features=AutomationControlled"]);
    if !sandbox {
        command.arg("--no-sandbox");
    }
    if front {
        command.arg("--no-startup-window");
    } else {
        command.args(["--headless=new", "--window-size=1280,900", "--force-device-scale-factor=2", "about:blank"]);
    }
    let mut child = command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(start)?;
    drop(theirs);
    let link = Link::new(input, output);
    let pid = child.id();
    crate::children::track(pid);
    let (left, gone) = std::sync::mpsc::channel();
    let ended = link.clone();
    std::thread::spawn(move || {
        let _ = child.wait();
        let _ = left.send(());
        ended.close();
        let mut owned = owned();
        if owned.as_ref().is_some_and(|o| o.pid == pid) {
            owned.take();
        }
    });
    let ready = answers(&link, Duration::from_secs(30))
        && link.call("Target.setDiscoverTargets", serde_json::json!({ "discover": true }), Duration::from_secs(3)).is_ok()
        && (!front || open_blank(&link).is_ok());
    if ready {
        *owned() = Some(Owned { pid, headless: !front, profile: profile.into(), link });
        return Ok(Launch::Ready);
    }
    let failed = if gone.recv_timeout(Duration::from_secs(2)).is_ok() { Launch::Exited } else { Launch::NoAnswer };
    crate::children::stop(pid);
    Ok(failed)
}

#[test]
#[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
fn agent_browser_start() {
    let chrome = PathBuf::from(std::env::var_os("ALTER_TEST_CHROME").expect("set ALTER_TEST_CHROME to the browser's executable"));
    let profile = tempfile::tempdir().unwrap();
    let ready = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (allowed, folder) = (ready.clone(), profile.path().to_path_buf());
    let _ = STARTER.set(Box::new(move || if is_up() { Ok(()) } else if allowed.load(Ordering::SeqCst) { start(&chrome, &folder, false) } else { Err("No browser here.".into()) }));

    let [(_, address), (_, header)] = crate::browser_link::connector_env().unwrap();
    let signed = || {
        let mut stream = std::net::TcpStream::connect(address.trim_start_matches("ws://")).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        let ask = format!("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n{header}\r\n\r\n");
        std::io::Write::write_all(&mut stream, ask.as_bytes()).unwrap();
        let mut answer = [0; 600];
        let read = std::io::Read::read(&mut stream, &mut answer).unwrap();
        (String::from_utf8_lossy(&answer[..read]).into_owned(), stream)
    };
    let failed = signed().0;
    assert!(failed.contains("503") && failed.contains("No browser here."), "{failed}");
    ready.store(true, Ordering::SeqCst);
    let connect = |url: &str| {
        let stream = std::net::TcpStream::connect(address.trim_start_matches("ws://")).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        tungstenite::client(url, stream).map(|(socket, _)| socket)
    };
    let refused = connect(&address).unwrap_err().to_string();
    assert!(refused.contains("403"), "{refused}");
    assert!(link().is_none());

    let (answer, _connector) = signed();
    assert!(answer.contains("101"), "{answer}");
    let link = link().unwrap();
    let pid = owned().as_ref().unwrap().pid;

    let page = serde_json::json!({ "url": "data:text/html,<title>Alter test page</title>" });
    let opened = link.call("Target.createTarget", page, Duration::from_secs(10)).unwrap();
    let mut socket = connect(&crate::browser_link::page_url(opened["targetId"].as_str().unwrap()).unwrap()).unwrap();
    let title = (0..50).find_map(|id| {
        std::thread::sleep(Duration::from_millis(100));
        let ask = serde_json::json!({ "id": id, "method": "Runtime.evaluate", "params": { "expression": "document.title" } });
        socket.send(tungstenite::Message::text(ask.to_string())).unwrap();
        let answer: serde_json::Value = serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
        answer["result"]["result"]["value"].as_str().filter(|title| !title.is_empty()).map(String::from)
    });
    assert_eq!(title.as_deref(), Some("Alter test page"));

    let running = || {
        let list = if cfg!(windows) {
            std::process::Command::new("tasklist").args(["/NH", "/FO", "CSV", "/FI", &format!("PID eq {pid}")]).output()
        } else {
            std::process::Command::new("ps").args(["-o", "pid=", "-p", &pid.to_string()]).output()
        };
        String::from_utf8_lossy(&list.unwrap().stdout).contains(&pid.to_string())
    };
    assert!(running());
    assert!(stop_running(profile.path()));
    assert!((0..50).any(|_| {
        std::thread::sleep(Duration::from_millis(100));
        !running()
    }));
}

fn node_bin() -> Option<PathBuf> {
    if let Some(p) = crate::local_cli::find("npx") {
        return p.parent().map(|d| d.to_path_buf());
    }
    let nvm = home().join(".nvm/versions/node");
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(&nvm).ok()?.flatten().map(|e| e.path().join("bin")).filter(|d| d.join("npx").is_file()).collect();
    dirs.sort();
    dirs.pop()
}

fn connector_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser-connector");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn mcp_entry(app: &tauri::AppHandle) -> Result<serde_json::Value, String> {
    let bin = node_bin().ok_or("Node is not installed, so the browser connector can't start. Install Node 18 or newer.")?;
    let mut env = serde_json::json!({ "PATH": node_path(&bin) });
    for (name, value) in crate::browser_link::connector_env()? {
        env[name] = value.into();
    }
    Ok(serde_json::json!({
        "command": bin.join(NPX).display().to_string(),
        "args": ["--prefix", connector_dir(app)?.display().to_string(), "-y", PLAYWRIGHT_MCP, "--output-dir", media_dir(app)?.display().to_string()],
        "env": env,
    }))
}

#[tauri::command]
pub async fn agent_browser_open(app: tauri::AppHandle, embedded: Option<bool>) -> Result<(), String> {
    let embedded = embedded.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        ensure(&app, !embedded)?;
        if let Some(link) = link().filter(|link| embedded && link.pages().is_some_and(|open| open.is_empty())) {
            open_blank(&link)?;
        }
        Ok(())
    })
        .await.map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn agent_browser_status() -> serde_json::Value {
    serde_json::json!({ "running": is_up(), "browser": browser_name(), "node": node_bin().is_some() })
}

#[tauri::command]
pub fn agent_browser_mcp(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let entry = mcp_entry(&app)?;
    let npx = entry["command"].as_str().unwrap_or("npx").to_string();
    let path = entry["env"]["PATH"].as_str().unwrap_or("").to_string();
    let prefix = connector_dir(&app)?;
    std::thread::spawn(move || {
        let _ = crate::run_within(std::process::Command::new(npx).arg("--prefix").arg(&prefix).args(["-y", PLAYWRIGHT_MCP, "--version"]).current_dir(&prefix).env("PATH", path), 600);
    });
    Ok(entry)
}

fn needs_browser(mcp: &Option<serde_json::Value>) -> bool {
    mcp.as_ref().map(|m| m.get("browser").is_some()).unwrap_or(false)
}

pub async fn prepare(mcp: &mut Option<serde_json::Value>) -> Result<(), String> {
    if !needs_browser(mcp) {
        return Ok(());
    }
    touch();
    if tauri::async_runtime::spawn_blocking(|| playwright_chromium().or_else(system_chrome).or_else(chrome_app)).await.map_err(|err| err.to_string())?.is_some() {
        return Ok(());
    }
    if let Some(servers) = mcp.as_mut().and_then(|m| m.as_object_mut()) {
        servers.remove("browser");
    }
    Err(NO_BROWSER.into())
}

pub fn config_dir() -> PathBuf {
    crate::data_dir().join("mcp")
}

pub struct PrivateConfig(PathBuf);

impl Drop for PrivateConfig {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl AsRef<std::ffi::OsStr> for PrivateConfig {
    fn as_ref(&self) -> &std::ffi::OsStr {
        self.0.as_ref()
    }
}

pub fn private_claude_config(mcp: &Option<serde_json::Value>) -> Option<PrivateConfig> {
    write_config(mcp, |_| uuid::Uuid::new_v4().simple().to_string()).map(PrivateConfig)
}

pub fn claude_config(mcp: &Option<serde_json::Value>) -> Option<PathBuf> {
    write_config(mcp, |body| {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        body.hash(&mut h);
        format!("{:x}", h.finish())
    })
}

fn write_config(mcp: &Option<serde_json::Value>, id: impl FnOnce(&str) -> String) -> Option<PathBuf> {
    let servers = mcp.as_ref().filter(|m| m.as_object().map(|o| !o.is_empty()).unwrap_or(false))?;
    let body = serde_json::json!({ "mcpServers": servers }).to_string();
    let dir = config_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("alter-mcp-{}.json", id(&body)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).ok()?;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    use std::io::Write;
    options.open(&path).and_then(|mut f| f.write_all(body.as_bytes())).ok()?;
    Some(path)
}

fn toml_str(s: &str) -> String {
    serde_json::Value::String(s.to_string()).to_string()
}

pub const BRIDGE_TOKEN_ENV: &str = "ALTER_BRIDGE_TOKEN";

pub(crate) fn codex_key(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect()
}

fn is_bridge(url: &str) -> bool {
    url.starts_with(&format!("http://127.0.0.1:{}/", crate::bridge::BRIDGE_PORT))
}

pub fn codex_config(mcp: &Option<serde_json::Value>) -> serde_json::Value {
    let servers = mcp.as_ref().and_then(|m| m.as_object()).into_iter().flatten();
    servers
        .filter_map(|(name, s)| {
            let (from, to) = match s["url"].as_str() {
                Some(url) if is_bridge(url) => return None,
                Some(_) => ("headers", "http_headers"),
                None => ("env", "env"),
            };
            s[from].as_object().filter(|values| !values.is_empty())?;
            Some((format!("mcp_servers.{}.{to}", codex_key(name)), s[from].clone()))
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}

pub fn codex_overrides(mcp: &Option<serde_json::Value>) -> Vec<String> {
    let mut out = Vec::new();
    let Some(map) = mcp.as_ref().and_then(|m| m.as_object()) else { return out };
    for (name, s) in map {
        let key = codex_key(name);
        if let Some(url) = s["url"].as_str() {
            out.push(format!("mcp_servers.{key}.url={}", toml_str(url)));
            if is_bridge(url) {
                out.push(format!("mcp_servers.{key}.bearer_token_env_var={}", toml_str(BRIDGE_TOKEN_ENV)));
            }
            continue;
        }
        let Some(command) = s["command"].as_str() else { continue };
        out.push(format!("mcp_servers.{key}.command={}", toml_str(command)));
        let args: Vec<String> = s["args"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).map(toml_str).collect()).unwrap_or_default();
        out.push(format!("mcp_servers.{key}.args=[{}]", args.join(",")));
    }
    out
}

const IMAGE_EXT: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "svg"];
const VIDEO_EXT: [&str; 4] = ["mp4", "mov", "webm", "m4v"];

fn computer(path: &std::path::Path) -> Option<String> {
    use std::path::{Component, Prefix};
    let Some(Component::Prefix(prefix)) = path.components().next() else { return None };
    match prefix.kind() {
        Prefix::Disk(_) | Prefix::VerbatimDisk(_) => None,
        Prefix::UNC(host, _) | Prefix::VerbatimUNC(host, _) => Some(host.to_string_lossy().to_lowercase()),
        _ => Some(prefix.as_os_str().to_string_lossy().into_owned()),
    }
}

pub fn on_other_computer(path: &std::path::Path, folder: &std::path::Path) -> bool {
    computer(path).is_some_and(|name| Some(name) != computer(folder))
}

fn local_media_path(raw: &str, base: Option<&str>, media: Option<PathBuf>) -> Option<PathBuf> {
    if on_other_computer(raw.strip_prefix("~/").unwrap_or(raw).as_ref(), base.unwrap_or_default().as_ref()) {
        return None;
    }
    let base = base.filter(|b| !b.is_empty()).and_then(|b| PathBuf::from(b).canonicalize().ok());
    let path = if let Some(rest) = raw.strip_prefix("~/") {
        home().join(rest)
    } else if std::path::Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        base.as_ref()?.join(raw)
    };
    let path = path.canonicalize().ok()?;
    let media = media.and_then(|m| m.canonicalize().ok());
    let allowed = [base, media].into_iter().flatten().any(|root| path.starts_with(root));
    (allowed && path.is_file()).then_some(path)
}

pub fn keep_codex_picture(event: &serde_json::Value, folder: &str, media: PathBuf) -> Option<String> {
    let item = &event["params"]["item"];
    let data = item["result"].as_str().filter(|data| !data.is_empty() && item["type"] == "imageGeneration")?;
    let saved = item["savedPath"].as_str().unwrap_or_default();
    let mut event = event.clone();
    if local_media_path(saved, Some(folder), Some(media.clone())).is_none() {
        let ext = std::path::Path::new(saved).extension().and_then(|ext| ext.to_str()).filter(|ext| IMAGE_EXT.contains(ext)).unwrap_or("png");
        let path = media.join(format!("codex-{}.{ext}", uuid::Uuid::new_v4()));
        let bytes = crate::bridge::base64_decode(data.rsplit(',').next()?).filter(|bytes| !bytes.is_empty());
        if bytes.is_some_and(|bytes| std::fs::write(&path, bytes).is_ok()) {
            event["params"]["item"]["savedPath"] = path.display().to_string().into();
        }
    }
    event["params"]["item"]["result"] = "".into();
    Some(event.to_string())
}

#[cfg(test)]
mod media_tests {
    use super::*;

    #[test]
    fn a_page_the_user_worked_on_stays_open_longer() {
        assert!(idle(10_000, 9_880, 0));
        assert!(!idle(10_000, 9_881, 0));
        assert!(!idle(10_000, 9_000, 9_000));
        assert!(idle(10_000, 9_000, 8_200));
    }

    #[test]
    fn codex_gets_each_connector_its_own_headers_outside_the_command_line() {
        let server = |token: &str| serde_json::json!({ "url": "https://example.com/mcp", "headers": { "Authorization": token } });
        let mcp = Some(serde_json::json!({ "my-docs": server("placeholder one"), "my_docs": server("placeholder two") }));
        assert!(!codex_overrides(&mcp).join("\n").contains("placeholder"));
        assert_eq!(codex_config(&mcp), serde_json::json!({
            "mcp_servers.my-docs.http_headers": { "Authorization": "placeholder one" },
            "mcp_servers.my_docs.http_headers": { "Authorization": "placeholder two" },
        }));
    }

    #[test]
    fn codex_gets_connector_environment_outside_the_command_line() {
        let mcp = Some(serde_json::json!({ "my docs": { "command": "docs", "args": ["serve"], "env": { "DOCS_KEY": "placeholder" } }, "plain": { "command": "plain" } }));
        assert!(!codex_overrides(&mcp).join("\n").contains("placeholder"));
        assert_eq!(codex_config(&mcp), serde_json::json!({ "mcp_servers.my_docs.env": { "DOCS_KEY": "placeholder" } }));
    }

    #[test]
    fn local_previews_stay_in_the_chat_or_media_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("chat");
        let media = tmp.path().join("media");
        std::fs::create_dir(&folder).unwrap();
        std::fs::create_dir(&media).unwrap();
        let base = folder.to_str();
        let outside = tmp.path().join("outside.png");
        let shot = media.join("shot.png");
        for path in [folder.join("inside.png"), outside.clone(), shot.clone()] {
            std::fs::write(path, b"fixture").unwrap();
        }
        assert!(local_media_path("./inside.png", base, None).is_some());
        assert!(local_media_path(shot.to_str().unwrap(), None, Some(media.clone())).is_some());
        assert!(local_media_path("../outside.png", base, None).is_none());
        #[cfg(windows)]
        {
            for path in [r"\\host\share\a.png", "//host/share/a.png", r"/\host/share/a.png", r"\\?\UNC\host\share\a.png"] {
                assert!(on_other_computer(path.as_ref(), r"C:\chat".as_ref()) && !on_other_computer(path.as_ref(), r"\\HOST\chat".as_ref()));
            }
            assert!(!on_other_computer(r"C:\a.png".as_ref(), r"C:\chat".as_ref()));
        }
        assert!(local_media_path(outside.to_str().unwrap(), base, None).is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside, folder.join("link.png")).unwrap();
            assert!(local_media_path("link.png", base, None).is_none());
        }
        let picture = |saved: &std::path::Path| {
            let event = serde_json::json!({ "params": { "item": { "type": "imageGeneration", "savedPath": saved, "result": "aGk=" } } });
            let kept: serde_json::Value = serde_json::from_str(&keep_codex_picture(&event, base.unwrap(), media.clone()).unwrap()).unwrap();
            assert_eq!(kept["params"]["item"]["result"], "");
            PathBuf::from(kept["params"]["item"]["savedPath"].as_str().unwrap())
        };
        assert_eq!(picture(&folder.join("inside.png")), folder.join("inside.png"));
        let copy = picture(&tmp.path().join("outside.png"));
        assert!(copy.starts_with(&media));
        assert_eq!(std::fs::read(copy).unwrap(), b"hi");
    }
}

#[tauri::command]
pub async fn media_allow(app: tauri::AppHandle, path: String, base: Option<String>) -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = local_media_path(path.trim(), base.as_deref(), media_dir(&app).ok())?;
        let ext = p.extension()?.to_string_lossy().to_lowercase();
        let kind = if IMAGE_EXT.contains(&ext.as_str()) {
            "image"
        } else if VIDEO_EXT.contains(&ext.as_str()) {
            "video"
        } else {
            return None;
        };
        app.asset_protocol_scope().allow_file(&p).ok()?;
        Some(serde_json::json!({ "kind": kind, "path": p.display().to_string() }))
    }).await.ok().flatten()
}

#[tauri::command]
pub fn media_reveal(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg("-R").arg(&path).spawn().map(crate::reap).map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(std::path::Path::new(&path).parent().unwrap_or(std::path::Path::new("/"))).spawn().map(crate::reap).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    std::os::windows::process::CommandExt::raw_arg(&mut std::process::Command::new("explorer"), format!("/select,\"{}\"", path.replace('/', "\\"))).spawn().map(crate::reap).map_err(|e| e.to_string())?;
    Ok(())
}
