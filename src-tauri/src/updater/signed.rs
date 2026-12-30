use super::{busy, status, AppHandle, AtomicBool, Duration, Mutex, Ordering};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::Notify;

static WAKE: Notify = Notify::const_new();
static ENABLED: AtomicBool = AtomicBool::new(true);
static MANUAL: AtomicBool = AtomicBool::new(false);
static STAGED: Mutex<Option<(Update, Vec<u8>)>> = Mutex::new(None);
static INSTALLING: AtomicBool = AtomicBool::new(false);

pub fn deb_package() -> bool {
    matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Deb)
    )
}

pub fn supported() -> bool {
    if cfg!(debug_assertions) || !super::use_releases() {
        return false;
    }
    if cfg!(target_os = "macos") {
        return super::installed_app().is_some();
    }
    cfg!(windows)
        || (cfg!(target_os = "linux")
            && !deb_package()
            && std::env::var_os("APPIMAGE").is_some_and(|p| !p.is_empty()))
}

fn preference() -> std::path::PathBuf {
    crate::data_dir().join("automatic-updates")
}

fn load(path: &std::path::Path) -> bool {
    match std::fs::read(path) {
        Ok(bytes) => bytes == b"on",
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

pub fn set(enabled: bool) -> Result<(), String> {
    let mut staged = STAGED.lock().unwrap_or_else(|e| e.into_inner());
    if !supported() || INSTALLING.load(Ordering::SeqCst) {
        return Err("Update settings are unavailable right now.".into());
    }
    crate::replace_storage_file(&preference(), if enabled { b"on" } else { b"off" })?;
    ENABLED.store(enabled, Ordering::SeqCst);
    if !wanted() {
        staged.take();
    }
    WAKE.notify_one();
    Ok(())
}

pub fn request() -> String {
    MANUAL.store(true, Ordering::SeqCst);
    WAKE.notify_one();
    "Checking for a new version…".into()
}

fn wanted() -> bool {
    enabled() || MANUAL.load(Ordering::SeqCst)
}

fn can_install(auto: bool, manual: bool, running: bool, visible: bool, force: bool) -> bool {
    if force { manual } else { !running && (manual || (auto && !visible)) }
}

fn finished(app: &AppHandle, phase: &'static str, message: &str) {
    MANUAL.store(false, Ordering::SeqCst);
    status(app, phase, message);
}

fn signed_file(signature: &str) -> Option<String> {
    let text = String::from_utf8(crate::bridge::base64_decode(signature.trim())?).ok()?;
    let signature = minisign_verify::Signature::decode(&text).ok()?;
    signature.trusted_comment().split('\t').find_map(|field| field.strip_prefix("file:")).map(str::to_string)
}

fn made_for(file: &str, version: &str) -> bool {
    file.starts_with(&format!("Alter_{version}_"))
}

async fn check(app: &AppHandle) -> tauri_plugin_updater::Result<()> {
    status(app, "checking", "Checking for a new version…");
    let builder = app.updater_builder().timeout(Duration::from_secs(30));
    #[cfg(windows)]
    let builder = {
        let app = app.clone();
        builder.on_before_exit(move || {
            crate::shutdown();
            app.cleanup_before_exit();
        })
    };
    let Some(mut update) = builder.build()?.check().await? else {
        super::set_available("");
        finished(app, "idle", "Alter is up to date.");
        return Ok(());
    };
    super::set_available(&update.version);
    if !wanted() {
        status(
            app,
            "idle",
            &format!(
                "Alter {} is available. Click Update to install it.",
                update.version
            ),
        );
        return Ok(());
    }
    status(
        app,
        "downloading",
        &format!("Downloading Alter {}…", update.version),
    );
    update.timeout = Some(Duration::from_secs(600));
    let bytes = update.download(|_, _| {}, || {}).await?;
    let signed = signed_file(&update.signature).unwrap_or_default();
    if !made_for(&signed, &update.version) {
        return Err(Error::SignedVersionMismatch { signed, announced: update.version });
    }
    let mut staged = STAGED.lock().unwrap_or_else(|e| e.into_inner());
    if wanted() {
        *staged = Some((update, bytes));
    } else {
        status(
            app,
            "idle",
            &format!(
                "Alter {} is available. Click Update to install it.",
                update.version
            ),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn force_update(app: AppHandle) -> Result<(), String> {
    if (supported() && install(&app, false, true)) || super::force(&app) {
        Ok(())
    } else {
        Err("The pending update is no longer available. Check for updates again.".into())
    }
}

fn install(app: &AppHandle, quitting: bool, force: bool) -> bool {
    let visible = !quitting && !crate::window::closed();
    let mut staged = STAGED.lock().unwrap_or_else(|e| e.into_inner());
    let Some((update, _)) = staged.as_ref() else {
        return INSTALLING.load(Ordering::SeqCst);
    };
    let manual = MANUAL.load(Ordering::SeqCst);
    if force && !manual {
        return false;
    }
    let terminal = !quitting && crate::project_terminal::any_busy();
    let wait = !quitting && crate::remote::on();
    let working = terminal || busy(app);
    let running = working || (!quitting && crate::remote::linked());
    if !can_install(enabled() && !wait, manual, running, visible, force) {
        if !quitting {
            let (phase, note) = if manual && terminal {
                ("ready", "A program is still running in a terminal. Alter will restart after it ends.")
            } else if manual && !working {
                ("ready", "Alter will restart after your phone disconnects.")
            } else if manual {
                ("ready", "Alter will restart after active work finishes.")
            } else if wait {
                ("idle", "Remote control is on, so Alter waits. Click Update or quit Alter to install it.")
            } else if enabled() {
                (
                    "idle",
                    "Close the window to install after active work finishes, or click Update.",
                )
            } else {
                ("idle", "Click Update to install it.")
            };
            let text = format!("Alter {} is ready. {note}", update.version);
            if super::LAST.lock().unwrap_or_else(|e| e.into_inner()).1 != text {
                status(app, phase, &text);
            }
        }
        return false;
    }
    let (update, bytes) = staged.take().unwrap();
    INSTALLING.store(true, Ordering::SeqCst);
    drop(staged);
    let app = app.clone();
    std::thread::spawn(move || {
        status(&app, "installing", "Installing the verified update…");
        if !quitting && !visible {
            let _ = crate::replace_storage_file(&restart_marker(), update.version.as_bytes());
        }
        let installed = match update.restart_after_install(!quitting).install(bytes) {
            Ok(()) => true,
            Err(e) => {
                let _ = std::fs::remove_file(restart_marker());
                eprintln!("[update] {e}");
                finished(
                    &app,
                    "error",
                    "Couldn’t install the update. Check folder permissions and try again.",
                );
                false
            }
        };
        INSTALLING.store(false, Ordering::SeqCst);
        if quitting {
            app.exit(0);
        } else if installed {
            app.request_restart();
        }
    });
    true
}

fn restart_marker() -> std::path::PathBuf {
    crate::data_dir().join("background-restart")
}

pub fn background_restart() -> bool {
    let path = restart_marker();
    let Ok(version) = std::fs::read_to_string(&path) else {
        return false;
    };
    let recent = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age < Duration::from_secs(60));
    let _ = std::fs::remove_file(path);
    recent && version == env!("CARGO_PKG_VERSION")
}

pub fn before_exit(app: &AppHandle) -> bool {
    install(app, true, false)
}

pub fn start(app: AppHandle) {
    ENABLED.store(load(&preference()), Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        let mut delay = Duration::from_secs(10);
        loop {
            tokio::select! {
                _ = tokio::time::sleep(delay) => (),
                _ = WAKE.notified() => (),
            }
            if INSTALLING.load(Ordering::SeqCst) {
                continue;
            }
            if STAGED.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
                if let Err(error) = check(&app).await {
                    eprintln!("[update] {error}");
                    finished(
                        &app,
                        "retry",
                        "Couldn’t check or verify the update. Try again later.",
                    );
                }
            }
            install(&app, false, false);
            delay = if STAGED.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                Duration::from_secs(10)
            } else {
                Duration::from_secs(3600)
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_default_to_on_and_preserve_opt_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("automatic-updates");
        assert!(load(&path));
        for (value, expected) in [("off", false), ("unknown", false), ("on", true)] {
            crate::replace_storage_file(&path, value.as_bytes()).unwrap();
            assert_eq!(load(&path), expected);
        }
    }

    #[test]
    fn an_update_must_be_signed_for_the_version_it_is_offered_as() {
        for file in ["Alter_0.2.105_aarch64.app.tar.gz", "Alter_0.2.105_amd64.AppImage", "Alter_0.2.105_x64_en-US.msi", "Alter_0.2.105_x64-setup.exe"] {
            assert!(made_for(file, "0.2.105"));
            assert!(!made_for(file, "0.2.106") && !made_for(file, "0.2.10"));
        }
        assert!(!made_for("Alter.app.tar.gz", "0.2.105") && !made_for("", "0.2.105"));
        let text = "untrusted comment: file:Alter_9.9.9_amd64.AppImage\nRUT+TLOyLXTNW+5fAG1CB+27u0Y06TvSOLasVNzu/8CfF/jXAeTEm1P66dFP5luaqDypuH38JnJaz9vwW7DiFbSbBfwx1YLCzAU=\ntrusted comment: timestamp:1798632870\tfile:Alter_0.2.100_amd64.AppImage\nET0JZpPg3nCTpKspfNGt+17+zDxdBcHmwvO3y5Rjf2KEs6ndpWUQ7dIU+cny0XCOSBS5J7sWN09rvoMZ/gi6BA==\n";
        assert_eq!(signed_file(&crate::bridge::base64_encode(text.as_bytes())).as_deref(), Some("Alter_0.2.100_amd64.AppImage"));
        assert_eq!(signed_file("not a signature"), None);
    }

    #[test]
    fn only_confirmed_manual_updates_interrupt_running_work() {
        for auto in [true, false] {
            for manual in [true, false] {
                for visible in [true, false] {
                    assert!(!can_install(auto, manual, true, visible, false));
                    assert_eq!(can_install(auto, manual, true, visible, true), manual);
                }
            }
        }
    }

    #[test]
    fn disabling_after_download_prevents_hidden_or_exit_install() {
        assert!(can_install(true, false, false, false, false));
        assert!(!can_install(false, false, false, false, false));
        assert!(!can_install(true, false, false, true, false));
        assert!(can_install(false, true, false, true, false));
    }
}
