use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub mod signed;

#[tauri::command]
pub fn set_auto_update(enabled: bool) -> Result<(), String> {
    signed::set(enabled)
}

pub static BUSY: AtomicBool = AtomicBool::new(false);
static READY: Mutex<Option<(String, PathBuf)>> = Mutex::new(None);
static CHECK: Mutex<()> = Mutex::new(());
static SWAPPING: AtomicBool = AtomicBool::new(false);
static WANTED: AtomicBool = AtomicBool::new(false);

const WAITING: &str = "The new version is ready. Alter restarts into it as soon as no chat or terminal program is running and no phone is connected.";
const REPO: &str = "https://github.com/iamejaaz/alter.git";

pub fn use_releases() -> bool {
    !cfg!(target_os = "macos") || !crate::bridge::repo_root().join(".git").exists()
}

fn installed_app() -> Option<PathBuf> {
    if cfg!(not(target_os = "macos")) {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(|p| p.to_path_buf())
}

fn git(root: &std::path::Path, args: &[&str]) -> Option<String> {
    let o = crate::run_within(std::process::Command::new("git").arg("-C").arg(root).args(args), 120).ok()?;
    o.status.success().then(|| String::from_utf8_lossy(&o.stdout).trim().to_string())
}

fn installed_path() -> Option<PathBuf> {
    Some(crate::data_dir().join("installed-commit"))
}

fn installed_commit() -> String {
    installed_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| env!("ALTER_BUILD_COMMIT").to_string())
}

fn log_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("update.log"))
}

static LAST: Mutex<(&'static str, String)> = Mutex::new(("idle", String::new()));
static AVAILABLE: Mutex<String> = Mutex::new(String::new());

fn available() -> String {
    AVAILABLE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set_available(version: &str) {
    *AVAILABLE.lock().unwrap_or_else(|e| e.into_inner()) = version.to_string();
}

fn status(app: &AppHandle, phase: &'static str, text: &str) {
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = (phase, text.to_string());
    let _ = app.emit("alter://update", serde_json::json!({ "text": text, "phase": phase, "version": available() }));
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> serde_json::Value {
    let (phase, text) = LAST.lock().unwrap_or_else(|e| e.into_inner()).clone();
    serde_json::json!({ "phase": phase, "text": text, "version": available(), "busy": restart_blocked(&app), "phone": !busy(&app) && !crate::project_terminal::any_busy() && crate::remote::linked() })
}

pub fn busy(app: &AppHandle) -> bool {
    BUSY.load(Ordering::SeqCst)
        || crate::cli_updates::updating("claude")
        || crate::cli_updates::updating("codex")
        || app.try_state::<crate::local_runs::Registry>().is_some_and(|runs| runs.running())
        || app.try_state::<crate::ClaudeState>().is_some_and(|chats| chats.waking())
}

fn restart_blocked(app: &AppHandle) -> bool {
    busy(app) || crate::project_terminal::any_busy() || crate::remote::linked()
}

fn stage_update(built: &std::path::Path) -> std::io::Result<PathBuf> {
    let pending = built.with_file_name("Alter.pending.noindex");
    if pending.exists() {
        std::fs::remove_dir_all(&pending)?;
    }
    let _ = crate::run_within(
        std::process::Command::new("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister").arg("-u").arg(built),
        120,
    );
    std::fs::rename(built, &pending)?;
    Ok(pending)
}

fn check(app: &AppHandle) {
    let _check = CHECK.lock().unwrap_or_else(|e| e.into_inner());
    if READY.lock().unwrap_or_else(|e| e.into_inner()).is_some() || SWAPPING.load(Ordering::SeqCst) {
        return;
    }
    let root = crate::bridge::repo_root();
    let built = root.join("src-tauri/target/release/bundle/macos/Alter.app");
    let Some(dest) = installed_app() else { return };
    if built.is_dir() && dest.canonicalize().ok() == built.canonicalize().ok() {
        WANTED.store(false, Ordering::SeqCst);
        status(app, "idle", "Open the installed copy of Alter in Applications to update.");
        return;
    }
    if !root.join(".git").exists() {
        return;
    }
    if git(&root, &["fetch", "--quiet", REPO, "master"]).is_none() {
        return;
    }
    let Some(remote) = git(&root, &["rev-parse", "FETCH_HEAD"]) else { return };
    let installed = installed_commit();
    if remote == installed {
        if built.is_dir() && crate::run_within(std::process::Command::new("/usr/bin/diff").arg("-qr").arg(dest).arg(&built), 120)
            .is_ok_and(|out| out.status.success())
        {
            let _ = stage_update(&built);
        }
        if WANTED.swap(false, Ordering::SeqCst) {
            status(app, "idle", &format!("Alter is up to date ({}).", &remote[..7.min(remote.len())]));
        }
        return;
    }
    if let Some(files) = git(&root, &["diff", "--name-only", &installed, &remote]) {
        if !files.is_empty() && files.lines().all(|f| f.starts_with("skills/")) {
            if crate::bridge::self_update()["ok"].as_bool() == Some(true) {
                crate::install_bundled_skills();
                if let Some(p) = installed_path() {
                    let _ = std::fs::write(p, &remote);
                }
                if WANTED.swap(false, Ordering::SeqCst) {
                    status(app, "idle", "Skills updated. Nothing else changed, so Alter didn't need to restart.");
                }
            }
            return;
        }
    }
    let up = crate::bridge::self_update();
    if up["ok"].as_bool() != Some(true) {
        WANTED.store(false, Ordering::SeqCst);
        status(app, "idle", &format!("Update skipped: {}", up["error"].as_str().unwrap_or("the local copy can't be fast forwarded")));
        return;
    }
    let Some(head) = git(&root, &["rev-parse", "HEAD"]) else { return };
    status(app, "building", "Building the new version of Alter in the background…");
    let log = log_path(app).and_then(|p| std::fs::File::create(p).ok());
    let mut cmd = crate::own_group(std::process::Command::new("/bin/zsh"));
    cmd.arg("-lc")
        .arg("npm install --no-audit --no-fund --silent && npm run tauri build -- --bundles app")
        .current_dir(&root)
        .stdin(std::process::Stdio::null());
    if let Some(f) = log {
        if let Ok(f2) = f.try_clone() {
            cmd.stdout(f).stderr(f2);
        }
    }
    let ok = cmd.spawn().and_then(|child| crate::wait_within(child, 3600)).is_ok_and(|out| out.status.success());
    if ok && built.join("Contents/MacOS/alter").is_file() {
        let Ok(pending) = stage_update(&built) else {
            WANTED.store(false, Ordering::SeqCst);
            status(app, "idle", "Couldn’t stage the update. Check the build folder permissions and try again.");
            return;
        };
        *READY.lock().unwrap_or_else(|e| e.into_inner()) = Some((head, pending));
        if WANTED.load(Ordering::SeqCst) {
            status(app, "ready", WAITING);
        } else {
            status(app, "idle", "A new version of Alter is ready. It installs when you quit Alter or close its window. Settings, Update installs it now.");
        }
    } else {
        WANTED.store(false, Ordering::SeqCst);
        status(app, "idle", "Building the update failed. Details are in update.log in Alter's data folder.");
    }
}

pub fn install_on_exit() {
    let ready = READY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some((head, path)) = ready {
        write_swap(&path, &head, "quit");
    }
}

fn swap(app: &AppHandle, new_app: &std::path::Path, head: &str) {
    let mode = if crate::window::closed() { "background" } else { "window" };
    if write_swap(new_app, head, mode) {
        app.exit(0);
    } else if !SWAPPING.load(Ordering::SeqCst) {
        WANTED.store(false, Ordering::SeqCst);
        status(app, "idle", "Couldn’t start the update. Try again when the app folder is writable.");
    }
}

fn force(app: &AppHandle) -> bool {
    let ready = READY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some((head, path)) = ready.filter(|_| WANTED.load(Ordering::SeqCst)) else { return false };
    status(app, "installing", "Restarting into the new version…");
    swap(app, &path, &head);
    true
}

fn write_swap(new_app: &std::path::Path, head: &str, mode: &str) -> bool {
    let Some(dest) = installed_app() else { return false };
    if SWAPPING.swap(true, Ordering::SeqCst) {
        return false;
    }
    let ok = std::process::Command::new("/bin/sh")
        .args(["-c", include_str!("../../scripts/swap-update.sh"), "alter-update"])
        .arg(std::process::id().to_string())
        .arg(dest)
        .arg(new_app)
        .arg(head)
        .arg(crate::data_dir().join("installed-commit"))
        .arg(mode)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok();
    if !ok {
        SWAPPING.store(false, Ordering::SeqCst);
    }
    ok
}

pub fn start(app: AppHandle) {
    if signed::supported() {
        return signed::start(app);
    }
    if use_releases() || installed_app().is_none() || env!("ALTER_BUILD_COMMIT").is_empty() {
        return;
    }
    let a = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            check(&a);
            std::thread::sleep(Duration::from_secs(600));
        }
    });
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(20));
        let ready = READY.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some((head, path)) = ready {
            if !restart_blocked(&app) && ((crate::window::closed() && !crate::remote::on()) || WANTED.load(Ordering::SeqCst)) {
                swap(&app, &path, &head);
            }
        }
    });
}

#[tauri::command]
pub fn update_now(app: AppHandle) -> String {
    if signed::supported() {
        return signed::request();
    }
    if use_releases() {
        return "Download the latest installer from GitHub Releases.".into();
    }
    if installed_app().is_none() {
        return "Auto update works in the installed app, not in npm run dev.".into();
    }
    let ready = READY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    WANTED.store(true, Ordering::SeqCst);
    if let Some((head, path)) = ready {
        if restart_blocked(&app) {
            status(&app, "ready", WAITING);
            return WAITING.into();
        }
        status(&app, "installing", "Restarting into the new version…");
        swap(&app, &path, &head);
        return "Restarting into the new version.".into();
    }
    if LAST.lock().unwrap_or_else(|e| e.into_inner()).0 == "building" {
        status(&app, "building", "Building the new version of Alter. It installs when no chat or terminal program is running and no phone is connected.");
        return "Building the new version of Alter.".into();
    }
    status(&app, "checking", "Checking for a new version…");
    let a = app.clone();
    std::thread::spawn(move || {
        check(&a);
        if LAST.lock().unwrap_or_else(|e| e.into_inner()).0 == "checking" {
            WANTED.store(false, Ordering::SeqCst);
            status(&a, "idle", "Couldn't check for a new version. Check your connection and try again.");
        }
    });
    "Checking for a new version.".into()
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn stages_successive_updates_outside_spotlight() {
    let dir = tempfile::tempdir().unwrap();
    let built = dir.path().join("Alter.app");
    for version in ["first", "second"] {
        std::fs::create_dir(&built).unwrap();
        std::fs::write(built.join("version"), version).unwrap();
        let pending = stage_update(&built).unwrap();
        assert!(!built.exists());
        assert_eq!(pending.extension().unwrap(), "noindex");
        assert_eq!(std::fs::read_to_string(pending.join("version")).unwrap(), version);
    }
}
