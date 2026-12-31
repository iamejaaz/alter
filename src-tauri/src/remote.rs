mod link;
mod notice;
mod pair;
mod store;
#[cfg(test)]
mod tests;
mod wire;

use crate::panel_chat::{Relay, Who};
use iroh::endpoint::{presets, Endpoint, PortmapperConfig, QuicTransportConfig};
use iroh::{RelayConfig, RelayMap, RelayMode, RelayUrl, Watcher};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use store::Store;
use tauri::Emitter;
use tokio::sync::{watch, Semaphore};

const HANDSHAKES: usize = 16;
const HANDSHAKE: Duration = Duration::from_secs(if cfg!(test) { 30 } else { 5 });
const RELAY_DOWN: Duration = Duration::from_secs(30);
const TRYING: Duration = Duration::from_secs(10);
const GOODBYE: Duration = Duration::from_secs(10 * 60);
const LOG: u64 = 1024 * 1024;
const DOWNLOAD: &str = "https://github.com/iamejaaz/alter/releases/download/android/Alter.apk";

pub(crate) enum Told {
    Changed,
    Notice(String, String),
}

struct Live {
    id: u64,
    conn: iroh::endpoint::Connection,
    follows: Option<String>,
}

struct Spot {
    stop: watch::Sender<bool>,
    endpoint: Option<Endpoint>,
    up: Option<bool>,
}

pub(crate) struct Remote {
    store: Mutex<Store>,
    page: &'static Relay,
    live: Mutex<HashMap<String, Live>>,
    pairing: Mutex<Option<pair::Pairing>>,
    spots: Mutex<HashMap<String, Spot>>,
    ready: watch::Sender<u64>,
    waiting: Mutex<HashSet<String>>,
    awake: Mutex<Option<crate::awake::Job>>,
    pushed: Mutex<HashMap<String, Instant>>,
    unknown: Mutex<Option<Instant>>,
    removed: Mutex<Option<Instant>>,
    talks: AtomicU64,
    next: AtomicU64,
    owner: Box<dyn Fn(&str) -> Result<(), String> + Send + Sync>,
    tell: Box<dyn Fn(Told) + Send + Sync>,
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn mac_name() -> String {
    let named = crate::run_within(std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]), 5).ok();
    named.map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|name| !name.is_empty()).unwrap_or_else(|| "Mac".into())
}

fn qr(text: &str) -> Vec<String> {
    let Ok(code) = qrcode::QrCode::with_error_correction_level(text, qrcode::EcLevel::M) else { return Vec::new() };
    code.to_colors().chunks(code.width()).map(|row| row.iter().map(|color| color.select('1', '0')).collect()).collect()
}

impl Remote {
    pub(crate) fn new(path: PathBuf, page: &'static Relay, owner: impl Fn(&str) -> Result<(), String> + Send + Sync + 'static, tell: impl Fn(Told) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Remote {
            store: Mutex::new(Store::open(path)),
            page,
            live: Mutex::default(),
            pairing: Mutex::default(),
            spots: Mutex::default(),
            ready: watch::channel(0).0,
            waiting: Mutex::default(),
            awake: Mutex::default(),
            pushed: Mutex::default(),
            unknown: Mutex::default(),
            removed: Mutex::default(),
            talks: AtomicU64::new(0),
            next: AtomicU64::new(1),
            owner: Box::new(owner),
            tell: Box::new(tell),
        })
    }

    fn changed(&self) {
        (self.tell)(Told::Changed);
    }

    fn active(&self) -> bool {
        lock(&self.store).data.as_ref().is_ok_and(|data| data.on && !data.phones.is_empty())
    }

    fn log(&self, phone: &str, action: &str, chat: &str, result: &str) {
        use std::io::Write;
        let path = lock(&self.store).path.with_file_name("remote.log");
        if path.metadata().is_ok_and(|meta| meta.len() > LOG) {
            let _ = std::fs::rename(&path, path.with_file_name("remote.log.old"));
        }
        let mut open = std::fs::OpenOptions::new();
        open.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
        if let Ok(mut file) = open.open(path) {
            let time = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%:z");
            let _ = writeln!(file, "{}", json!({ "time": time.to_string(), "phone": phone, "action": action, "chat": chat, "result": result }));
        }
    }

    fn alpns(&self) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        let on = lock(&self.store).data.as_ref().is_ok_and(|data| data.on);
        let goodbye = lock(&self.removed).is_some_and(|at| at.elapsed() < GOODBYE);
        if self.active() || on && goodbye {
            out.push(wire::LINK.to_vec());
        }
        if lock(&self.pairing).as_ref().is_some_and(pair::Pairing::open) {
            out.push(wire::PAIR.to_vec());
        }
        out
    }

    pub(crate) fn adjust(self: &Arc<Self>) {
        let alpns = self.alpns();
        let relays = match &lock(&self.store).data {
            Ok(data) if !alpns.is_empty() => data.relays.clone(),
            _ => Vec::new(),
        };
        let mut spots = lock(&self.spots);
        spots.retain(|relay, spot| {
            let keep = relays.contains(relay);
            if !keep {
                let _ = spot.stop.send(true);
            }
            keep
        });
        for relay in relays {
            if let Some(spot) = spots.get(&relay) {
                if let Some(endpoint) = &spot.endpoint {
                    endpoint.set_alpns(alpns.clone());
                }
                continue;
            }
            let (stop, stopped) = watch::channel(false);
            spots.insert(relay.clone(), Spot { stop, endpoint: None, up: None });
            tauri::async_runtime::spawn(self.clone().stand(relay, stopped));
        }
        drop(spots);
        let hold = self.active() && lock(&self.store).data.as_ref().is_ok_and(|data| data.awake);
        let mut awake = lock(&self.awake);
        if hold != awake.is_some() {
            *awake = hold.then(crate::awake::job);
        }
    }

    async fn bind(&self, relay: &str) -> Result<Endpoint, String> {
        let url: RelayUrl = relay.parse().map_err(|_| "relay address")?;
        let key = lock(&self.store).data.as_ref().map_err(Clone::clone)?.mac();
        let builder = Endpoint::builder(presets::Minimal);
        #[cfg(test)]
        let builder = tests::here(builder);
        builder
            .secret_key(key)
            .alpns(self.alpns())
            .relay_mode(if cfg!(test) { RelayMode::Disabled } else { RelayMode::Custom(RelayMap::from_iter([RelayConfig::from(url)])) })
            .portmapper_config(PortmapperConfig::Disabled)
            .transport_config(QuicTransportConfig::builder().send_window(128 * 1024).build())
            .bind()
            .await
            .map_err(|e| e.to_string())
    }

    fn mark(&self, relay: &str, stopped: &watch::Receiver<bool>, endpoint: Option<Endpoint>, up: Option<bool>) -> bool {
        let mut spots = lock(&self.spots);
        if *stopped.borrow() {
            return false;
        }
        let Some(spot) = spots.get_mut(relay) else { return false };
        let up = up.or(spot.up.map(|_| false));
        let news = spot.up != up;
        (spot.endpoint, spot.up) = (endpoint, up);
        drop(spots);
        if news {
            self.ready.send_modify(|n| *n += 1);
            self.changed();
        }
        true
    }

    async fn stand(self: Arc<Self>, relay: String, mut stopped: watch::Receiver<bool>) {
        let mut patience = RELAY_DOWN;
        while !*stopped.borrow() {
            let endpoint = match self.bind(&relay).await {
                Ok(endpoint) => endpoint,
                Err(problem) => {
                    self.log("", "start", "", &problem);
                    self.mark(&relay, &stopped, None, Some(false));
                    tokio::select! {
                        _ = tokio::time::sleep(RELAY_DOWN) => continue,
                        _ = stopped.changed() => return,
                    }
                }
            };
            if self.mark(&relay, &stopped, Some(endpoint.clone()), None) {
                endpoint.set_alpns(self.alpns());
                self.accept(&relay, &endpoint, &mut stopped, &mut patience).await;
                self.mark(&relay, &stopped, None, None);
            }
            for _ in 0..80 {
                if self.talks.load(Ordering::SeqCst) == 0 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            let _ = tokio::time::timeout(Duration::from_secs(5), endpoint.close()).await;
        }
    }

    async fn accept(self: &Arc<Self>, relay: &str, endpoint: &Endpoint, stopped: &mut watch::Receiver<bool>, patience: &mut Duration) {
        let mut home = endpoint.home_relay_status();
        let gate = Arc::new(Semaphore::new(HANDSHAKES));
        let mut tick = tokio::time::interval(Duration::from_millis(500));
        let (began, mut down) = (Instant::now(), Instant::now());
        let (mut wall, mut clock) = (SystemTime::now(), Instant::now());
        loop {
            tokio::select! {
                _ = stopped.changed() => return,
                incoming = endpoint.accept() => {
                    let Some(incoming) = incoming else { return };
                    let Ok(place) = gate.clone().try_acquire_owned() else {
                        incoming.refuse();
                        continue;
                    };
                    let remote = self.clone();
                    tauri::async_runtime::spawn(async move {
                        let conn = tokio::time::timeout(HANDSHAKE, incoming).await;
                        drop(place);
                        if let Ok(Ok(conn)) = conn {
                            remote.arrived(conn).await;
                        }
                    });
                }
                _ = tick.tick() => {
                    let up = cfg!(test) || home.get().iter().any(|relay| relay.is_connected());
                    let failed = began.elapsed() > TRYING || home.get().iter().any(|relay| relay.last_error().is_some());
                    if up {
                        down = Instant::now();
                        *patience = RELAY_DOWN;
                    }
                    self.mark(relay, stopped, Some(endpoint.clone()), if up { Some(true) } else { failed.then_some(false) });
                    let slept = wall.elapsed().unwrap_or_default().saturating_sub(clock.elapsed()) > Duration::from_secs(10);
                    (wall, clock) = (SystemTime::now(), Instant::now());
                    if slept || down.elapsed() > *patience {
                        if !slept {
                            *patience = (*patience * 2).min(Duration::from_secs(300));
                        }
                        return;
                    }
                }
            }
        }
    }

    async fn arrived(self: Arc<Self>, conn: iroh::endpoint::Connection) {
        let phone = wire::hex(conn.remote_id().as_bytes());
        if conn.alpn() == wire::PAIR {
            self.talks.fetch_add(1, Ordering::SeqCst);
            self.clone().pair(conn, phone).await;
            self.talks.fetch_sub(1, Ordering::SeqCst);
            return;
        }
        let checking = self.checking(None);
        let (on, listed) = match &lock(&self.store).data {
            Ok(data) => (data.on, data.phone(&phone).is_some()),
            Err(_) => (false, true),
        };
        if !listed && checking {
            conn.close(link::ENDED, b"not yet");
        } else if !listed {
            conn.close(link::REMOVED, b"removed");
            let mut last = lock(&self.unknown);
            if last.is_none_or(|at| at.elapsed() > Duration::from_secs(10)) {
                *last = Some(Instant::now());
                drop(last);
                self.log(&phone[..8], "connect", "", "not on the list");
            }
        } else if on {
            self.link(conn, phone).await;
        } else {
            conn.close(link::ENDED, b"off");
        }
    }

    pub(crate) fn state(&self) -> Value {
        let app = json!({ "url": DOWNLOAD, "qr": qr(DOWNLOAD) });
        let live = lock(&self.live);
        let kept = lock(&self.store);
        let data = match &kept.data {
            Ok(data) => data,
            Err(problem) => return json!({ "broken": problem, "file": kept.path, "phones": [], "app": app }),
        };
        let phones: Vec<Value> = data.phones.iter().map(|phone| json!({
            "id": phone.link, "name": phone.name, "connected": live.contains_key(&phone.link), "seenAt": phone.seen_at, "pairedAt": phone.paired_at,
        })).collect();
        let spots = lock(&self.spots);
        json!({
            "on": data.on, "phones": phones, "awake": data.awake, "relays": data.relays, "ownRelays": data.relays != store::RELAYS,
            "offline": !spots.is_empty() && spots.values().all(|spot| spot.up == Some(false)),
            "connecting": spots.values().any(|spot| spot.up.is_none()) && spots.values().all(|spot| spot.up != Some(true)),
            "pairing": lock(&self.pairing).as_ref().map(pair::Pairing::shown), "app": app,
        })
    }

    fn save<T>(&self, change: impl FnOnce(&mut store::Data) -> T) -> Result<T, String> {
        lock(&self.store).change(change).map_err(|e| format!("Alter could not save the list of phones. {e}"))
    }

    fn cut(&self, phone: Option<&str>, code: iroh::endpoint::VarInt, reason: &[u8]) {
        let gone: Vec<Live> = {
            let mut live = lock(&self.live);
            let links: Vec<String> = live.keys().filter(|link| phone.is_none_or(|phone| phone == link.as_str())).cloned().collect();
            links.iter().filter_map(|link| live.remove(link)).collect()
        };
        for live in gone {
            live.conn.close(code, reason);
        }
    }

    pub(crate) fn switch(self: &Arc<Self>, on: bool) -> Result<(), String> {
        if on {
            (self.owner)("turn on remote control")?;
        }
        let saved = self.save(|data| data.on = on);
        if !on {
            self.cut(None, link::ENDED, b"off");
            if saved.is_err() {
                if let Ok(data) = &mut lock(&self.store).data {
                    data.on = false;
                }
            }
        }
        self.log("", if on { "on" } else { "off" }, "", "ok");
        self.adjust();
        self.changed();
        saved
    }

    pub(crate) fn remove(self: &Arc<Self>, phone: &str, why: &str) -> Result<(), String> {
        let name = lock(&self.store).data.as_ref().ok().and_then(|data| data.phone(phone)).map(|phone| phone.name.clone()).ok_or("This phone is not on the list any more.")?;
        let saved = self.save(|data| data.phones.retain(|kept| kept.link != phone));
        if saved.is_err() {
            if let Ok(data) = &mut lock(&self.store).data {
                data.phones.retain(|kept| kept.link != phone);
            }
        }
        *lock(&self.removed) = Some(Instant::now());
        self.cut(Some(phone), link::REMOVED, b"removed");
        self.log(&name, "remove", "", why);
        self.adjust();
        self.changed();
        saved
    }

    fn relays(self: &Arc<Self>, relays: Vec<String>) -> Result<(), String> {
        let relays: Vec<String> = relays.iter().map(|relay| relay.trim().to_string()).filter(|relay| !relay.is_empty()).collect();
        let relays = if relays.is_empty() { store::RELAYS.map(String::from).to_vec() } else { relays };
        if relays.len() > 2 || !relays.iter().all(|relay| store::is_relay(relay)) {
            return Err("Use one or two addresses that start with https://".into());
        }
        self.save(|data| data.relays = relays)?;
        self.adjust();
        self.changed();
        Ok(())
    }

    fn keep_awake(self: &Arc<Self>, on: bool) -> Result<(), String> {
        self.save(|data| data.awake = on)?;
        self.adjust();
        self.changed();
        Ok(())
    }

    fn start_over(self: &Arc<Self>) -> Result<(), String> {
        (self.owner)("start remote control over")?;
        lock(&self.store).start_over()?;
        self.log("", "start over", "", "ok");
        self.adjust();
        self.changed();
        Ok(())
    }
}

static REMOTE: OnceLock<Arc<Remote>> = OnceLock::new();

fn remote() -> Result<&'static Arc<Remote>, String> {
    REMOTE.get().ok_or_else(|| "Alter is still starting. Try again in a moment.".into())
}

#[cfg(not(any(test, feature = "remote-test")))]
fn owner(reason: &str) -> Result<(), String> {
    use objc2_foundation::NSString;
    use objc2_local_authentication::{LAContext, LAPolicy};
    let (done, answer) = std::sync::mpsc::channel();
    let reply = block2::RcBlock::new(move |yes: objc2::runtime::Bool, _: *mut objc2_foundation::NSError| {
        let _ = done.send(yes.as_bool());
    });
    let context = unsafe { LAContext::new() };
    unsafe { context.evaluatePolicy_localizedReason_reply(LAPolicy::DeviceOwnerAuthentication, &NSString::from_str(reason), &reply) };
    match answer.recv_timeout(Duration::from_secs(120)) {
        Ok(true) => Ok(()),
        _ => Err("Touch ID or your Mac password is needed for this. Nothing was changed.".into()),
    }
}

#[cfg(any(test, feature = "remote-test"))]
fn owner(_: &str) -> Result<(), String> {
    if crate::data_dir().join("test/owner-says-no").exists() {
        return Err("Touch ID or your Mac password is needed for this. Nothing was changed.".into());
    }
    Ok(())
}

static TRAY: AtomicBool = AtomicBool::new(false);

pub fn start(app: tauri::AppHandle) {
    let page = app.clone();
    crate::panel_chat::start(Who::Phone, move || {
        let _ = page.emit("alter://phone-chat", ());
    });
    let shown = app.clone();
    let remote = Remote::new(crate::data_dir().join("remote.json"), crate::panel_chat::phone(), owner, move |told| match told {
        Told::Changed => {
            let _ = shown.emit("alter://remote", ());
            let now = on();
            if TRAY.swap(now, Ordering::SeqCst) != now {
                crate::update_tray(&shown, now);
            }
        }
        Told::Notice(title, body) => {
            let _ = crate::notices::notify(shown.clone(), title, body, None, Some(true));
        }
    });
    if REMOTE.set(remote.clone()).is_err() {
        return;
    }
    TRAY.store(on(), Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        loop {
            remote.adjust();
            remote.old_phones();
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

pub fn on() -> bool {
    REMOTE.get().is_some_and(|remote| remote.active())
}

pub fn linked() -> bool {
    REMOTE.get().is_some_and(|remote| !lock(&remote.live).is_empty())
}

pub fn turn_off() {
    if let Some(remote) = REMOTE.get() {
        let _ = remote.switch(false);
    }
}

async fn blocking<T: Send + 'static>(work: impl FnOnce(&'static Arc<Remote>) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let remote = remote()?;
    tauri::async_runtime::spawn_blocking(move || work(remote)).await.map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn remote_state() -> Option<Value> {
    remote().ok().map(|remote| remote.state())
}

#[tauri::command]
pub async fn remote_switch(on: bool) -> Result<(), String> {
    blocking(move |remote| remote.switch(on)).await
}

#[tauri::command]
pub async fn remote_add() -> Result<(), String> {
    blocking(|remote| (remote.owner)("add a phone that can control Alter")).await?;
    remote()?.show_code().await
}

#[tauri::command]
pub async fn remote_confirm(number: String) -> Result<(), String> {
    blocking(move |remote| remote.confirm(&number)).await
}

#[tauri::command(async)]
pub fn remote_cancel() -> Result<(), String> {
    remote()?.cancel();
    Ok(())
}

#[tauri::command(async)]
pub fn remote_remove(phone: String) -> Result<(), String> {
    remote()?.remove(&phone, "on the Mac")
}

#[tauri::command(async)]
pub fn remote_keep_awake(on: bool) -> Result<(), String> {
    remote()?.keep_awake(on)
}

#[tauri::command(async)]
pub fn remote_relays(relays: Vec<String>) -> Result<(), String> {
    remote()?.relays(relays)
}

#[tauri::command]
pub async fn remote_start_over() -> Result<(), String> {
    blocking(|remote| remote.start_over()).await
}

#[tauri::command(async)]
pub fn phone_notice(chat: String, kind: String, here: bool) {
    if let Ok(remote) = remote() {
        remote.notice(chat, kind == "ask", here);
    }
}

#[tauri::command(async)]
pub fn phone_asks(chats: Vec<String>) {
    if let Ok(remote) = remote() {
        remote.asks(chats);
    }
}

#[cfg(feature = "remote-test")]
pub fn test_hands(app: tauri::AppHandle) {
    use tauri::Manager;
    let dir = crate::data_dir().join("test");
    let _ = std::fs::create_dir_all(&dir);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(100));
        if let Ok(remote) = remote() {
            let code = lock(&remote.pairing).as_ref().map(|pairing| pairing.text.clone()).unwrap_or_default();
            let _ = std::fs::write(dir.join("qr.txt"), code);
        }
        let Ok(script) = std::fs::read_to_string(dir.join("do.js")) else { continue };
        let _ = std::fs::remove_file(dir.join("do.js"));
        let said = dir.join("said.txt");
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval_with_callback(script, move |answer| {
                let _ = std::fs::write(&said, answer);
            });
        }
    });
}
