use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

pub const CDP_PORT: u16 = 9333;
const PLAYWRIGHT_MCP: &str = "@playwright/mcp@0.0.83";
const IDLE_SECS: u64 = 120;
static LAST_USE: AtomicU64 = AtomicU64::new(0);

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
fn default_browser_id() -> Option<String> {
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
fn app_path(name: &str) -> Option<PathBuf> {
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

pub fn media_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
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

pub fn cdp_get(path: &str) -> Option<String> {
    cdp_request("GET", path)
}

fn cdp_request(method: &str, path: &str) -> Option<String> {
    let mut s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], CDP_PORT).into(), Duration::from_millis(400)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{CDP_PORT}\r\nConnection: close\r\n\r\n").ok()?;
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = s.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..end]).to_lowercase();
            let len = head
                .lines()
                .find_map(|l| l.strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)));
            if let Some(len) = len {
                if buf.len() >= end + 4 + len {
                    return Some(String::from_utf8_lossy(&buf[end + 4..end + 4 + len]).to_string());
                }
            }
        }
    }
    let text = String::from_utf8_lossy(&buf).to_string();
    text.split_once("\r\n\r\n").map(|(_, b)| b.to_string())
}

struct Owned {
    pid: u32,
    path: String,
    headless: bool,
}

static OWNED: std::sync::Mutex<Option<Owned>> = std::sync::Mutex::new(None);

fn owned() -> std::sync::MutexGuard<'static, Option<Owned>> {
    OWNED.lock().unwrap_or_else(|err| err.into_inner())
}

fn version_path() -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(&cdp_get("/json/version")?).ok()?;
    let ws = v["webSocketDebuggerUrl"].as_str()?;
    ws.find("/devtools/browser/").map(|at| ws[at..].to_string())
}

#[cfg(target_os = "macos")]
fn listens(pid: u32) -> bool {
    let pid = pid.to_string();
    crate::run_within(std::process::Command::new("/usr/sbin/lsof").args(["-nP", &format!("-iTCP:{CDP_PORT}"), "-sTCP:LISTEN", "-a", "-p", &pid, "-t"]), 10)
        .is_ok_and(|out| String::from_utf8_lossy(&out.stdout).lines().any(|line| line.trim() == pid))
}

#[cfg(any(target_os = "linux", test))]
fn listener_users(table: &str, port: u16) -> Vec<u32> {
    let local = format!("0100007F:{port:04X}");
    table
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .filter(|f| f.get(1) == Some(&local.as_str()) && f.get(3) == Some(&"0A"))
        .filter_map(|f| f.get(7)?.parse().ok())
        .collect()
}

#[cfg(target_os = "linux")]
fn listens(_pid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(me) = std::fs::metadata("/proc/self").map(|m| m.uid()) else { return false };
    let users = std::fs::read_to_string("/proc/net/tcp").map(|table| listener_users(&table, CDP_PORT)).unwrap_or_default();
    !users.is_empty() && users.iter().all(|user| *user == me)
}

#[cfg(windows)]
fn listens(pid: u32) -> bool {
    let (local, pid) = (format!("127.0.0.1:{CDP_PORT}"), pid.to_string());
    crate::run_within(std::process::Command::new("netstat").args(["-ano", "-p", "TCP"]), 10).is_ok_and(|out| {
        String::from_utf8_lossy(&out.stdout).lines().map(|line| line.split_whitespace().collect::<Vec<_>>()).any(|f| {
            f.get(1) == Some(&local.as_str()) && f.get(2) == Some(&"0.0.0.0:0") && f.last() == Some(&pid.as_str())
        })
    })
}

pub fn ws_url() -> Option<String> {
    let path = owned().as_ref().map(|o| o.path.clone())?;
    (version_path()? == path).then(|| format!("ws://127.0.0.1:{CDP_PORT}{path}"))
}

pub fn is_up() -> bool {
    ws_url().is_some()
}

fn headless() -> bool {
    owned().as_ref().is_some_and(|o| o.headless)
}

fn port_open() -> bool {
    std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], CDP_PORT).into(), Duration::from_millis(400)).is_ok()
}

fn stop_running() {
    owned().take();
    #[cfg(unix)]
    let stopped = std::process::Command::new("pkill").args(["-f", "--", &format!("browser-profile --remote-debugging-port={CDP_PORT}")]).status();
    #[cfg(windows)]
    let stopped = crate::own_group(std::process::Command::new("powershell"))
        .args(["-NoProfile", "-Command", &format!("$found = @(Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -like '*browser-profile*--remote-debugging-port={CDP_PORT}*' }}); $found | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force }}; if (!$found) {{ exit 1 }}")])
        .status();
    if !stopped.is_ok_and(|status| status.success()) {
        return;
    }
    for _ in 0..40 {
        if !port_open() {
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn pages() -> Option<Vec<serde_json::Value>> {
    let list: Vec<serde_json::Value> = serde_json::from_str(&cdp_get("/json/list")?).ok()?;
    Some(list.into_iter().filter(|t| t["type"] == "page").collect())
}

fn close_spare_blanks() {
    let Some(pages) = pages() else { return };
    let blanks: Vec<&str> = pages.iter().filter(|t| t["url"] == "about:blank").filter_map(|t| t["id"].as_str()).collect();
    let keep = if blanks.len() == pages.len() { 1 } else { 0 };
    for id in blanks.iter().skip(keep) {
        let _ = cdp_get(&format!("/json/close/{id}"));
    }
}

pub fn stop_headless() {
    if is_up() && headless() {
        stop_running();
    }
}

#[tauri::command]
pub fn agent_browser_close(app: tauri::AppHandle) {
    if !crate::updater::busy(&app) {
        stop_headless();
    }
}

pub fn start_reaper(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        crate::browser::close_idle(&app.state::<crate::browser::BrowserState>());
        if now().saturating_sub(LAST_USE.load(Ordering::SeqCst)) >= IDLE_SECS && !crate::updater::busy(&app) {
            stop_headless();
        }
    });
}

pub fn touch() {
    LAST_USE.store(now(), Ordering::SeqCst);
}

pub fn ensure<R: tauri::Runtime>(app: &tauri::AppHandle<R>, front: bool) -> Result<(), String> {
    static START: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = START.lock().unwrap_or_else(|err| err.into_inner());
    touch();
    if is_up() {
        if !front {
            close_spare_blanks();
            return Ok(());
        }
        if !headless() {
            if let Some(list) = cdp_get("/json/list").and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok()) {
                if let Some(id) = list.as_array().and_then(|a| a.iter().find(|t| t["type"] == "page")).and_then(|t| t["id"].as_str()) {
                    let _ = cdp_get(&format!("/json/activate/{id}"));
                }
            }
            #[cfg(target_os = "macos")]
            if let Some(a) = chrome_app() {
                let _ = std::process::Command::new("open").arg(&a).spawn();
            }
            return Ok(());
        }
    }
    let busy = format!("The agent browser started but did not open its control port {CDP_PORT}. Another program may be using that port.");
    if port_open() {
        stop_running();
        if port_open() {
            return Err(busy);
        }
    }
    let chrome = chrome_app().ok_or("No Chromium based browser found (Brave, Chrome, Edge, Chromium, Vivaldi, Opera or Arc). Safari and Firefox can't be driven. Install one of those to use the agent browser.")?;
    let profile = profile_dir(app)?;
    #[cfg(target_os = "macos")]
    let exe = chrome.join("Contents/MacOS").join(chrome.file_stem().unwrap_or_default());
    #[cfg(not(target_os = "macos"))]
    let exe = chrome.clone();
    let mut launched = launch(&exe, &profile, front, true)?;
    if cfg!(target_os = "linux") && launched == Launch::Exited {
        launched = launch(&exe, &profile, front, false)?;
    }
    if launched == Launch::Ready { Ok(()) } else { Err(busy) }
}

#[derive(PartialEq)]
enum Launch {
    Ready,
    Exited,
    NoPort,
}

fn launch(exe: &std::path::Path, profile: &std::path::Path, front: bool, sandbox: bool) -> Result<Launch, String> {
    // Keep the PID for visible browsers too. LaunchServices' open command
    // returns the launcher's PID, leaving no owned process to stop at quit.
    let mut command = crate::own_group(std::process::Command::new(exe));
    command.arg(format!("--user-data-dir={}", profile.display())).arg(format!("--remote-debugging-port={CDP_PORT}")).args(["--no-first-run", "--no-default-browser-check", "--use-mock-keychain"]);
    if !sandbox {
        command.arg("--no-sandbox");
    }
    if !front {
        command.args(["--headless=new", "--window-size=1280,900", "--force-device-scale-factor=2"]);
    }
    let mut child = command
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("Couldn't start the agent browser ({e})"))?;
    let pid = child.id();
    crate::children::track(pid);
    let gone = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let left = gone.clone();
    std::thread::spawn(move || {
        let _ = child.wait();
        left.store(true, Ordering::SeqCst);
        let mut owned = owned();
        if owned.as_ref().is_some_and(|o| o.pid == pid) {
            owned.take();
        }
    });
    let mut failed = Launch::NoPort;
    for _ in 0..40 {
        if let Some(path) = version_path() {
            if listens(pid) {
                *owned() = Some(Owned { pid, path, headless: !front });
                return Ok(Launch::Ready);
            }
            break;
        }
        if gone.load(Ordering::SeqCst) {
            failed = Launch::Exited;
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    crate::children::stop(pid);
    Ok(failed)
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
    let path = node_path(&bin);
    Ok(serde_json::json!({
        "command": bin.join(NPX).display().to_string(),
        "args": ["--prefix", connector_dir(app)?.display().to_string(), "-y", PLAYWRIGHT_MCP, "--cdp-endpoint", format!("http://127.0.0.1:{CDP_PORT}"), "--output-dir", media_dir(app)?.display().to_string()],
        "env": { "PATH": path },
    }))
}

#[tauri::command]
pub async fn agent_browser_open(app: tauri::AppHandle, embedded: Option<bool>) -> Result<(), String> {
    let embedded = embedded.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        ensure(&app, !embedded)?;
        if embedded && pages().is_some_and(|open| open.is_empty()) {
            let _ = cdp_request("PUT", "/json/new?about:blank");
        }
        Ok(())
    })
        .await.map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn agent_browser_status() -> serde_json::Value {
    serde_json::json!({ "running": is_up(), "browser": browser_name() })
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

pub async fn prepare<R: tauri::Runtime>(app: &tauri::AppHandle<R>, mcp: &mut Option<serde_json::Value>) -> Result<(), String> {
    if !needs_browser(mcp) {
        return Ok(());
    }
    let app = app.clone();
    let started = tauri::async_runtime::spawn_blocking(move || ensure(&app, false)).await.map_err(|err| err.to_string()).and_then(|r| r);
    if started.is_err() {
        if let Some(servers) = mcp.as_mut().and_then(|m| m.as_object_mut()) {
            servers.remove("browser");
        }
    }
    started
}

pub fn config_dir() -> PathBuf {
    crate::data_dir().join("mcp")
}

pub fn claude_config(mcp: &Option<serde_json::Value>) -> Option<PathBuf> {
    let servers = mcp.as_ref().filter(|m| m.as_object().map(|o| !o.is_empty()).unwrap_or(false))?;
    let body = serde_json::json!({ "mcpServers": servers }).to_string();
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    body.hash(&mut h);
    let dir = config_dir();
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("alter-mcp-{:x}.json", h.finish()));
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

fn codex_key(name: &str) -> String {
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

fn local_media_path(raw: &str, base: Option<&str>, media: Option<PathBuf>) -> Option<PathBuf> {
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

#[cfg(test)]
mod media_tests {
    use super::*;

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
    fn control_port_listeners_are_read_with_their_user() {
        let table = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:2475 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41\n   1: 00000000:2475 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 42\n   2: 0100007F:2475 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1002        0 43\n";
        assert_eq!(listener_users(table, 9333), vec![1000]);
        assert!(listener_users(table, 9334).is_empty());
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
        assert!(local_media_path(shot.to_str().unwrap(), None, Some(media)).is_some());
        assert!(local_media_path("../outside.png", base, None).is_none());
        assert!(local_media_path(outside.to_str().unwrap(), base, None).is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside, folder.join("link.png")).unwrap();
            assert!(local_media_path("link.png", base, None).is_none());
        }
    }
}

#[tauri::command]
pub fn media_allow(app: tauri::AppHandle, path: String, base: Option<String>) -> Option<serde_json::Value> {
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
}

#[tauri::command]
pub fn media_reveal(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg("-R").arg(&path).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(std::path::Path::new(&path).parent().unwrap_or(std::path::Path::new("/"))).spawn().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(format!("/select,{path}")).spawn().map_err(|e| e.to_string())?;
    Ok(())
}
