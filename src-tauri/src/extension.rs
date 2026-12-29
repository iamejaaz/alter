use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[allow(dead_code)]
struct Browser {
    id: &'static str,
    name: &'static str,
    mac: &'static str,
    windows: &'static str,
    linux: &'static [&'static str],
}

const BROWSERS: [Browser; 7] = [
    Browser { id: "com.brave.browser", name: "Brave", mac: "Brave Browser.app", windows: "BraveSoftware/Brave-Browser/Application/brave.exe", linux: &["brave-browser", "brave"] },
    Browser { id: "com.google.chrome", name: "Chrome", mac: "Google Chrome.app", windows: "Google/Chrome/Application/chrome.exe", linux: &["google-chrome", "google-chrome-stable"] },
    Browser { id: "com.microsoft.edgemac", name: "Edge", mac: "Microsoft Edge.app", windows: "Microsoft/Edge/Application/msedge.exe", linux: &["microsoft-edge", "microsoft-edge-stable"] },
    Browser { id: "company.thebrowser.browser", name: "Arc", mac: "Arc.app", windows: "", linux: &[] },
    Browser { id: "com.vivaldi.vivaldi", name: "Vivaldi", mac: "Vivaldi.app", windows: "Vivaldi/Application/vivaldi.exe", linux: &["vivaldi", "vivaldi-stable"] },
    Browser { id: "com.operasoftware.opera", name: "Opera", mac: "Opera.app", windows: "Programs/Opera/opera.exe", linux: &["opera"] },
    Browser { id: "org.chromium.chromium", name: "Chromium", mac: "Chromium.app", windows: "Chromium/Application/chrome.exe", linux: &["chromium", "chromium-browser"] },
];

#[cfg(target_os = "macos")]
fn place(browser: &Browser) -> Option<PathBuf> {
    crate::agent_browser::app_path(browser.mac)
}

#[cfg(windows)]
fn place(browser: &Browser) -> Option<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join(browser.windows)).find(|p| p.is_file())
}

#[cfg(target_os = "linux")]
fn place(browser: &Browser) -> Option<PathBuf> {
    browser.linux.iter().find_map(|name| crate::local_cli::find(name))
}

#[derive(serde::Serialize)]
pub struct Found {
    id: &'static str,
    name: &'static str,
}

#[tauri::command(async)]
pub fn extension_browsers() -> Vec<Found> {
    #[cfg(target_os = "macos")]
    let usual = crate::agent_browser::default_browser_id();
    #[cfg(not(target_os = "macos"))]
    let usual: Option<String> = None;
    let mut found: Vec<Found> = BROWSERS.iter().filter(|b| place(b).is_some()).map(|b| Found { id: b.id, name: b.name }).collect();
    found.sort_by_key(|b| usual.as_deref() != Some(b.id));
    found
}

fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser-extension").join("Alter"))
}

fn shipped(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().resource_dir().map_err(|e| e.to_string())?.join("extension"))
}

fn files(root: &Path, inside: &Path, out: &mut Vec<(PathBuf, Vec<u8>)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(root.join(inside))? {
        let entry = entry?;
        let name = inside.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            files(root, &name, out)?;
        } else if kind.is_file() {
            out.push((name, std::fs::read(entry.path())?));
        }
    }
    Ok(())
}

const KEY: &str = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAjLZAElpRkpwRcd63Z3x73HLe+ocN4cp2wiRplvyFcJmXblPARIbBmB4tR9dofMcCCz7xEdenuJAy03ZuNes+M4EXWe/9vivJIYn/h7lz2HK/WXi7XRc4ihDdvUFSMtF/y4gAavtWAw9JxEKijadVxuaYJlzc7uZVR+f5tFXZlMSX1eKzgFGgxt9BMcuUKkpm8c9HDsq65LF+l1xaFq6aG2XMiGh6pb5zobT3Vw8uegbl5am7dDWTYLjofFZVfF2SLFD/z2qdFLJr/LNBc71W1jArrCgTdzC23UHqgIgBmtKo1mzEAnIIt3vzlpUvzhNxaxavi3/9e0nnaIlmrIPKhQIDAQAB";
const OWN: [&str; 1] = ["kamggjplhgplmfaimomkobdidmppoenc"];

fn beside(target: &Path, end: &str) -> PathBuf {
    target.with_extension(end)
}

fn copy(source: &Path, target: &Path) -> std::io::Result<()> {
    let mut all = Vec::new();
    files(source, Path::new(""), &mut all)?;
    all.sort();
    let mut hash = Sha256::new();
    for (name, bytes) in &all {
        hash.update(name.to_string_lossy().as_bytes());
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }
    let mark: String = hash.finalize().iter().take(4).map(|b| format!("{b:02x}")).collect();
    let manifest = all.iter_mut().find(|(name, _)| name == Path::new("manifest.json")).ok_or(std::io::ErrorKind::NotFound)?;
    let mut json: serde_json::Value = serde_json::from_slice(&manifest.1)?;
    json["key"] = KEY.into();
    json["version_name"] = format!("{} ({mark})", json["version"].as_str().unwrap_or_default()).into();
    manifest.1 = serde_json::to_vec_pretty(&json)?;
    if all.iter().all(|(name, bytes)| std::fs::read(target.join(name)).is_ok_and(|now| now == *bytes)) {
        return Ok(());
    }
    let (new, old) = (beside(target, "new"), beside(target, "old"));
    let _ = std::fs::remove_dir_all(&new);
    for (name, bytes) in &all {
        let path = new.join(name);
        std::fs::create_dir_all(path.parent().unwrap_or(&new))?;
        std::fs::write(path, bytes)?;
    }
    if target.exists() {
        let _ = std::fs::remove_dir_all(&old);
        std::fs::rename(target, &old)?;
    }
    if let Err(e) = std::fs::rename(&new, target) {
        let _ = std::fs::rename(&old, target);
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

pub fn refresh(app: &AppHandle) {
    let result = folder(app).and_then(|target| {
        if !target.exists() && !beside(&target, "old").exists() {
            return Ok(());
        }
        copy(&shipped(app)?, &target).map_err(|e| e.to_string())
    });
    if let Err(e) = result {
        eprintln!("extension: the copy was not updated: {e}");
    }
}

fn open_browser(browser: &Browser) -> Result<(), String> {
    let program = place(browser).ok_or(format!("{} is not installed.", browser.name))?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut open = std::process::Command::new("open");
        open.arg("-a").arg(program).arg("chrome://extensions");
        open
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = std::process::Command::new(program);
    command.spawn().map(crate::reap).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn extension_set_up(app: AppHandle, browser: String) -> Result<serde_json::Value, String> {
    let browser = BROWSERS.iter().find(|b| b.id == browser).ok_or("Alter does not know this browser.")?;
    let target = folder(&app)?;
    copy(&shipped(&app)?, &target).map_err(|e| format!("The extension could not be copied: {e}"))?;
    open_browser(browser)?;
    let mut pairing = pairing();
    let setup = pairing.setup + 1;
    *pairing = Pairing { setup, chosen: Some(browser.name), ..Pairing::new() };
    Ok(serde_json::json!({ "folder": target.to_string_lossy(), "setup": setup }))
}

fn bring_forward(name: &str) {
    #[cfg(target_os = "macos")]
    if let Some(program) = BROWSERS.iter().find(|b| b.name == name).and_then(place) {
        let _ = std::process::Command::new("open").arg("-a").arg(program).spawn().map(crate::reap);
        std::thread::sleep(Duration::from_millis(700));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = name;
}

#[tauri::command(async)]
pub fn extension_show_folder(app: AppHandle) -> Result<(), String> {
    let chosen = pairing().chosen;
    if let Some(name) = chosen {
        bring_forward(name);
    }
    crate::agent_browser::media_reveal(folder(&app)?.to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub fn extension_pair_again() {
    let chosen = {
        let mut pairing = pairing();
        pairing.again();
        pairing.chosen
    };
    if let Some(name) = chosen {
        bring_forward(name);
    }
}

const LIFE: Duration = Duration::from_secs(120);
const ASKS: usize = 6;
const ASKS_WITHIN: Duration = Duration::from_secs(300);

struct Request {
    id: String,
    origin: String,
    code: String,
    browser: Option<&'static str>,
    at: Instant,
    allowed: Option<bool>,
}

struct Pairing {
    open: Option<Request>,
    asked: VecDeque<Instant>,
    refused: Option<Instant>,
    asking: bool,
    given: Option<Instant>,
    denied: bool,
    from: String,
    code: String,
    label: Option<&'static str>,
    setup: u32,
    chosen: Option<&'static str>,
}

static PAIRING: Mutex<Pairing> = Mutex::new(Pairing::new());

type Answer = (u16, serde_json::Value);

impl Pairing {
    const fn new() -> Self {
        Pairing { open: None, asked: VecDeque::new(), refused: None, asking: false, given: None, denied: false, from: String::new(), code: String::new(), label: None, setup: 0, chosen: None }
    }

    fn expire(&mut self, now: Instant) {
        if self.open.as_ref().is_some_and(|r| now.duration_since(r.at) >= LIFE) {
            self.open = None;
        }
    }

    fn ask(&mut self, origin: &str, browser: &str, from: &str, now: Instant) -> Answer {
        self.expire(now);
        if self.open.as_ref().is_some_and(|r| r.allowed.is_none()) {
            return (409, serde_json::json!({ "error": "Alter is already asking about another browser. Answer that first, or wait two minutes." }));
        }
        if self.refused.is_some_and(|at| now.duration_since(at) < ASKS_WITHIN) {
            return (429, serde_json::json!({ "error": "You chose not to allow this browser. To connect it now, open Settings, Browser extension in Alter and click Set up, or Go to your browser if you see that button. Or wait five minutes and try again." }));
        }
        self.asked.retain(|at| now.duration_since(*at) < ASKS_WITHIN);
        if self.asked.len() >= ASKS {
            return (429, serde_json::json!({ "error": "Alter was asked too many times. Wait five minutes, then try again." }));
        }
        self.asked.push_back(now);
        self.asking = true;
        self.given = None;
        self.denied = false;
        self.from = from.into();
        let number = u32::from_str_radix(&crate::bridge::gen_token()[..8], 16).unwrap_or(0) % 1_000_000;
        let request = Request {
            id: crate::bridge::gen_token(),
            origin: origin.into(),
            code: format!("{:03} {:03}", number / 1000, number % 1000),
            browser: BROWSERS.iter().find(|b| b.name == browser).map(|b| if b.name == "Chrome" && self.chosen == Some("Arc") { "Arc" } else { b.name }),
            at: now,
            allowed: None,
        };
        let out = serde_json::json!({ "id": request.id, "code": request.code, "seconds": LIFE.as_secs() });
        self.code = request.code.clone();
        self.label = request.browser;
        self.open = Some(request);
        (200, out)
    }

    fn status(&mut self, origin: &str, id: &str, token: &str, now: Instant) -> Answer {
        self.expire(now);
        let Some(request) = self.open.as_ref().filter(|r| r.id == id && r.origin == origin) else {
            return (200, serde_json::json!({ "state": "gone" }));
        };
        let Some(allowed) = request.allowed else { return (200, serde_json::json!({ "state": "waiting" })) };
        self.open = None;
        self.given = allowed.then_some(now);
        (200, if allowed { serde_json::json!({ "state": "allowed", "token": token }) } else { serde_json::json!({ "state": "denied" }) })
    }

    fn pending(&mut self, now: Instant) -> Option<serde_json::Value> {
        self.expire(now);
        self.open.as_ref().filter(|r| r.allowed.is_none()).map(|r| {
            serde_json::json!({ "id": r.id, "code": r.code, "browser": r.browser, "seconds": (LIFE - now.duration_since(r.at)).as_secs() })
        })
    }

    fn stage(&mut self, now: Instant, connected: impl Fn(&str, Instant) -> bool) -> &'static str {
        self.expire(now);
        if let Some(given) = self.given {
            if connected(&self.from, given) {
                self.chosen = None;
                return "connected";
            }
            return if now.duration_since(given) < LIFE { "allowed" } else { "expired" };
        }
        match &self.open {
            Some(r) if r.allowed.is_none() => "waiting",
            Some(r) if r.allowed == Some(true) => "allowed",
            _ if self.denied => "refused",
            _ if self.asking => "expired",
            _ => "",
        }
    }

    fn again(&mut self) {
        self.open = None;
        self.refused = None;
        self.asked.clear();
    }

    fn answer(&mut self, id: &str, allow: bool, now: Instant) -> bool {
        self.expire(now);
        let Some(request) = self.open.as_mut().filter(|r| r.id == id && r.allowed.is_none()) else { return false };
        request.allowed = Some(allow);
        self.refused = (!allow).then_some(now);
        self.denied = !allow;
        true
    }
}

fn pairing() -> std::sync::MutexGuard<'static, Pairing> {
    PAIRING.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn progress(connected: impl Fn(&str, Instant) -> bool) -> serde_json::Value {
    let mut p = pairing();
    let stage = p.stage(Instant::now(), connected);
    let code = if matches!(stage, "waiting" | "allowed") { p.code.as_str() } else { "" };
    serde_json::json!({ "setup": p.setup, "stage": stage, "code": code, "asker": p.label })
}

fn from_extension(origin: &str) -> bool {
    origin.strip_prefix("chrome-extension://").is_some_and(|id| OWN.contains(&id))
}

pub fn pair(app: &AppHandle, path: &str, origin: &str, body: &str, token: &str) -> (u16, String) {
    if !from_extension(origin) || token.is_empty() {
        return (403, r#"{"error":"Only the extension that Alter ships can ask to connect. Add it from Settings, Browser extension in Alter, or use the token there."}"#.into());
    }
    let body: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let text = |key: &str| body[key].as_str().unwrap_or_default();
    let now = Instant::now();
    let (status, out) = if path == "/pair" {
        let out = pairing().ask(origin, text("browser"), text("from"), now);
        if out.0 == 200 {
            let _ = app.emit("alter://extension-pair", ());
            crate::bridge::show_window(app);
        }
        out
    } else {
        pairing().status(origin, text("id"), token, now)
    };
    (status, out.to_string())
}

#[tauri::command]
pub fn extension_pair_pending() -> Option<serde_json::Value> {
    pairing().pending(Instant::now())
}

#[tauri::command(async)]
pub fn extension_pair_answer(id: String, allow: bool) -> bool {
    let (answered, browser) = {
        let mut pairing = pairing();
        let answered = pairing.answer(&id, allow, Instant::now());
        (answered, pairing.open.as_ref().and_then(|r| r.browser))
    };
    if let Some(name) = browser.filter(|_| answered && allow) {
        bring_forward(name);
    }
    answered
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    const TWO: &str = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

    fn fresh() -> Pairing {
        Pairing::new()
    }

    fn id(answer: &Answer) -> String {
        answer.1["id"].as_str().unwrap().to_string()
    }

    #[test]
    fn only_extension_pages_may_ask() {
        assert!(from_extension(&format!("chrome-extension://{}", OWN[0])));
        let der = crate::bridge::base64_decode(KEY).unwrap();
        let id: String = Sha256::digest(der).iter().take(16).flat_map(|b| [b >> 4, b & 15]).map(|n| (b'a' + n) as char).collect();
        assert_eq!(id, OWN[0]);
        for origin in [ONE, "", "null", "https://example.com", "http://127.0.0.1:8765", "chrome-extension://", "chrome-extension://abc", "https://example.com/chrome-extension://abcdefghijklmnopabcdefghijklmnop"] {
            assert!(!from_extension(origin), "{origin}");
        }
    }

    #[test]
    fn the_token_goes_once_to_the_one_that_asked() {
        let (mut p, now) = (fresh(), Instant::now());
        let asked = p.ask(ONE, "Brave", "b1", now);
        let id = id(&asked);
        assert_eq!(asked.1["code"].as_str().unwrap().len(), 7);
        assert_eq!(p.pending(now).unwrap()["code"], asked.1["code"]);
        assert_eq!(p.pending(now).unwrap()["browser"], "Brave");
        assert_eq!(p.status(ONE, &id, "secret", now).1["state"], "waiting");
        assert!(!p.answer("other", true, now));
        assert!(p.answer(&id, true, now));
        assert!(!p.answer(&id, false, now));
        assert!(p.pending(now).is_none());
        for (origin, id) in [(TWO, id.as_str()), (ONE, "other"), (ONE, "")] {
            let out = p.status(origin, id, "secret", now);
            assert_eq!(out.1, serde_json::json!({ "state": "gone" }));
        }
        assert_eq!(p.status(ONE, &id, "secret", now).1["token"], "secret");
        assert_eq!(p.status(ONE, &id, "secret", now).1, serde_json::json!({ "state": "gone" }));
    }

    #[test]
    fn a_refusal_carries_no_token_and_a_request_runs_out() {
        let (mut p, now) = (fresh(), Instant::now());
        let first = id(&p.ask(ONE, "made up <b>", "b1", now));
        assert!(p.pending(now).unwrap()["browser"].is_null());
        assert_eq!(p.ask(TWO, "", "b1", now).0, 409);
        assert!(p.answer(&first, false, now));
        assert_eq!(p.status(ONE, &first, "secret", now).1, serde_json::json!({ "state": "denied" }));
        assert_eq!(p.ask(ONE, "", "b1", now).0, 429);
        p.refused = None;
        let second = id(&p.ask(ONE, "", "b1", now));
        assert!(p.answer(&second, true, now));
        assert_eq!(p.status(ONE, &second, "secret", now + LIFE).1, serde_json::json!({ "state": "gone" }));
        let third = id(&p.ask(ONE, "", "b1", now + LIFE));
        assert!(!p.answer(&third, true, now + LIFE + LIFE));
    }

    #[test]
    fn the_setup_page_can_tell_every_stage() {
        let (mut p, now) = (fresh(), Instant::now());
        let (yes, no) = (|_: &str, _: Instant| true, |_: &str, _: Instant| false);
        assert_eq!(p.stage(now, yes), "");
        let first = id(&p.ask(ONE, "Brave", "b1", now));
        assert_eq!(p.stage(now, yes), "waiting");
        p.answer(&first, false, now);
        assert_eq!(p.stage(now, yes), "refused");
        p.status(ONE, &first, "secret", now);
        assert_eq!(p.stage(now, yes), "refused");
        assert_eq!(p.ask(ONE, "Brave", "b1", now).0, 429);
        p.again();
        assert_eq!(p.stage(now, yes), "refused");
        let second = id(&p.ask(ONE, "Brave", "b1", now));
        assert_eq!(p.stage(now + LIFE, no), "expired");
        assert!(!p.answer(&second, true, now + LIFE));
        let third = id(&p.ask(ONE, "Brave", "b1", now + LIFE));
        p.answer(&third, true, now + LIFE);
        assert_eq!(p.stage(now + LIFE, no), "allowed");
        p.status(ONE, &third, "secret", now + LIFE);
        assert_eq!(p.stage(now + LIFE, no), "allowed");
        assert_eq!(p.stage(now + LIFE, |from, at| from == "b1" && at == now + LIFE), "connected");
        assert_eq!(p.chosen, None);
        assert_eq!(p.stage(now + LIFE + LIFE, no), "expired");
        p.chosen = Some("Arc");
        p.ask(ONE, "Chrome", "b1", now + LIFE + LIFE);
        assert_eq!(p.pending(now + LIFE + LIFE).unwrap()["browser"], "Arc");
    }

    #[test]
    fn asking_again_and_again_is_stopped() {
        let (mut p, now) = (fresh(), Instant::now());
        for _ in 0..ASKS {
            let id = id(&p.ask(ONE, "", "b1", now));
            p.answer(&id, true, now);
        }
        assert_eq!(p.ask(TWO, "", "b1", now).0, 429);
        assert_eq!(p.ask(ONE, "", "b1", now + ASKS_WITHIN).0, 200);
    }

    #[test]
    fn the_copy_changes_only_when_the_files_do() {
        let tmp = tempfile::tempdir().unwrap();
        let (source, target) = (tmp.path().join("source"), tmp.path().join("app/Alter"));
        std::fs::create_dir_all(source.join("icons")).unwrap();
        std::fs::write(source.join("manifest.json"), r#"{"version":"1.2.3"}"#).unwrap();
        std::fs::write(source.join("icons/a.png"), "a").unwrap();
        std::fs::write(source.join("gone.js"), "x").unwrap();
        let name = || serde_json::from_slice::<serde_json::Value>(&std::fs::read(target.join("manifest.json")).unwrap()).unwrap()["version_name"].as_str().unwrap().to_string();
        copy(&source, &target).unwrap();
        let first = name();
        assert!(first.starts_with("1.2.3 ("));
        let at = || std::fs::metadata(target.join("icons/a.png")).unwrap().modified().unwrap();
        let before = at();
        copy(&source, &target).unwrap();
        assert_eq!((at(), name()), (before, first.clone()));
        std::fs::remove_file(source.join("gone.js")).unwrap();
        std::fs::write(source.join("icons/a.png"), "b").unwrap();
        copy(&source, &target).unwrap();
        assert_ne!(name(), first);
        assert!(!target.join("gone.js").exists());
        std::fs::write(target.join("manifest.json"), "broken").unwrap();
        copy(&source, &target).unwrap();
        assert_ne!(name(), first);
        assert_eq!(std::fs::read_dir(tmp.path().join("app")).unwrap().count(), 1);
        std::fs::write(source.join("manifest.json"), "not json").unwrap();
        assert!(copy(&source, &target).is_err());
        assert_ne!(name(), first);
    }

    #[test]
    fn the_app_ships_every_file_the_extension_needs() {
        let root = crate::bridge::repo_root();
        let config: serde_json::Value = serde_json::from_slice(&std::fs::read(root.join("src-tauri/tauri.conf.json")).unwrap()).unwrap();
        let shipped = config["bundle"]["resources"].as_object().unwrap();
        for entry in std::fs::read_dir(root.join("extension")).unwrap().flatten().filter(|e| e.path().is_file()) {
            let name = entry.file_name().into_string().unwrap();
            let end = name.rsplit('.').next().unwrap();
            assert!(end == "md" || shipped.contains_key(&format!("../extension/{name}")) || shipped.contains_key(&format!("../extension/*.{end}")), "{name}");
        }
    }
}
