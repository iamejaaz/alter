use super::{lock, now, store, wire, Live, Remote};
use iroh::endpoint::{Connection, VarInt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Semaphore};
use tokio::time::timeout;

pub const ENDED: VarInt = VarInt::from_u32(0);
pub const REMOVED: VarInt = VarInt::from_u32(1);
pub const QUIT: VarInt = VarInt::from_u32(5);
const SILENT: VarInt = VarInt::from_u32(2);
const REPLACED: VarInt = VarInt::from_u32(3);
const BROKE: VarInt = VarInt::from_u32(4);
const PING: Duration = Duration::from_secs(4);
const SILENCE: Duration = Duration::from_secs(8);
const PACE: Duration = Duration::from_millis(300);
const LOOK: Duration = Duration::from_secs(2);
const AT_ONCE: usize = 8;
const TEXT: usize = 20_000;

struct Link {
    id: u64,
    phone: String,
    name: String,
    nonce: String,
    greeted: std::sync::atomic::AtomicBool,
    ran: Mutex<HashSet<String>>,
    follow: AtomicU64,
    out: mpsc::Sender<Value>,
}

type Reply = Result<Value, Value>;

fn no(code: &str) -> Value {
    wire::refuse(code)
}

fn fields(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "list" => &["id", "do", "after"],
        "chats" => &["id", "do", "find", "after"],
        "projects" => &["id", "do"],
        "follow" => &["id", "do", "chat", "boot", "after"],
        "unfollow" => &["id", "do"],
        "older" => &["id", "do", "chat", "before"],
        "new" => &["id", "do", "project", "text", "nonce"],
        "send" => &["id", "do", "chat", "text", "mode", "nonce"],
        "stop" => &["id", "do", "chat", "run"],
        "answer" => &["id", "do", "chat", "ask", "allow", "card", "shown", "answers", "nonce"],
        "renew" | "leave" => &["id", "do", "nonce"],
        "push" => &["id", "do", "url", "nonce"],
        _ => return None,
    })
}

fn is_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
}

fn text<'a>(body: &'a Value, name: &str, most: usize) -> Result<&'a str, Value> {
    body[name].as_str().filter(|text| !text.is_empty() && text.len() <= most).ok_or_else(|| no("bad_request"))
}

fn words(body: &Value) -> Result<&str, Value> {
    let words = text(body, "text", TEXT * 4)?;
    if words.trim().is_empty() {
        return Err(no("bad_request"));
    }
    if words.chars().count() > TEXT { Err(no("too_big")) } else { Ok(words) }
}

impl Remote {
    pub async fn link(self: Arc<Self>, conn: Connection, phone: String) {
        let Ok(Ok((mut send, mut recv))) = timeout(Duration::from_secs(5), conn.accept_bi()).await else {
            return conn.close(ENDED, b"");
        };
        let Ok(nonce) = wire::random::<32>() else { return conn.close(ENDED, b"") };
        let Some(name) = lock(&self.store).data.as_ref().ok().and_then(|data| data.phone(&phone)).map(|phone| phone.name.clone()) else {
            return conn.close(REMOVED, b"removed");
        };
        let (out, mut frames) = mpsc::channel::<Value>(32);
        let link = Arc::new(Link {
            id: self.next.fetch_add(1, Ordering::SeqCst), phone: phone.clone(), name, nonce: wire::b64(&nonce),
            greeted: Default::default(), ran: Mutex::default(), follow: AtomicU64::new(0), out,
        });
        let old = lock(&self.live).insert(phone.clone(), Live { id: link.id, conn: conn.clone(), follows: None });
        if let Some(old) = old {
            old.conn.close(REPLACED, b"replaced");
        }
        if !lock(&self.store).data.as_ref().is_ok_and(|data| data.on && data.phone(&phone).is_some()) {
            conn.close(REMOVED, b"removed");
        }
        self.seen(&phone);
        self.log(&link.name, "connect", "", "ok");
        self.changed();

        let writer = async move {
            let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING, PING);
            ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                let value = tokio::select! {
                    value = frames.recv() => match value { Some(value) => value, None => return },
                    _ = ping.tick() => json!({ "ping": 1 }),
                };
                if wire::write(&mut send, &value).await.is_err() {
                    return;
                }
            }
        };
        let heard = Mutex::new(Instant::now());
        let silence = async {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if lock(&heard).elapsed() > SILENCE {
                    return;
                }
            }
        };
        let gate = Arc::new(Semaphore::new(AT_ONCE));
        let reader = async {
            loop {
                let message = wire::read(&mut recv, wire::FROM_PHONE, || *lock(&heard) = Instant::now()).await;
                let message = match message {
                    Ok(message) => message,
                    Err("lost") => return ENDED,
                    Err(_) => return BROKE,
                };
                if message.get("ping").is_some() {
                    continue;
                }
                let parsed = message["body"].as_str().filter(|_| wire::only(&message, &["body", "sig"])).and_then(|raw| Some((raw.to_string(), serde_json::from_str::<Value>(raw).ok()?)));
                let Some((raw, body)) = parsed.filter(|(_, body)| body["id"].as_str().is_some_and(is_id)) else {
                    self.log(&link.name, "request", "", "bad_request");
                    return BROKE;
                };
                let sig = message["sig"].as_str().unwrap_or_default().to_string();
                let id = body["id"].clone();
                let Ok(place) = gate.clone().try_acquire_owned() else {
                    if link.out.send(super::pair::with(no("busy"), "id", id)).await.is_err() {
                        return ENDED;
                    }
                    continue;
                };
                let (remote, link) = (self.clone(), link.clone());
                tauri::async_runtime::spawn_blocking(move || {
                    let _place = place;
                    remote.handle(&link, &raw, &sig, &body);
                });
            }
        };
        let (code, why) = tokio::select! {
            code = reader => (code, "closed"),
            _ = writer => (ENDED, "closed"),
            _ = silence => (SILENT, "silent"),
            _ = conn.closed() => (ENDED, "closed"),
        };
        conn.close(code, why.as_bytes());
        link.follow.fetch_add(1, Ordering::SeqCst);
        let follows = {
            let mut live = lock(&self.live);
            if live.get(&phone).is_some_and(|live| live.id == link.id) { live.remove(&phone).and_then(|live| live.follows) } else { None }
        };
        self.seen(&phone);
        self.log(&link.name, "disconnect", "", why);
        self.changed();
        if let Some(chat) = follows {
            self.left(&phone, &chat);
        }
    }

    fn seen(&self, phone: &str) {
        let _ = self.save(|data| {
            if let Some(phone) = data.phones.iter_mut().find(|kept| kept.link == phone) {
                phone.seen_at = now();
            }
        });
    }

    fn handle(self: &Arc<Self>, link: &Arc<Link>, raw: &str, sig: &str, body: &Value) {
        let kind = body["do"].as_str().unwrap_or_default();
        let id = body["id"].as_str().unwrap_or_default();
        let answer = self.run(link, kind, id, raw, sig, body);
        let code = answer.as_ref().map_or_else(|error| error["code"].as_str().unwrap_or("failed").to_string(), |_| "ok".into());
        if code != "ok" && code != "starting" || matches!(kind, "new" | "send" | "stop" | "answer" | "renew" | "push" | "leave") {
            let action: String = if kind == "answer" { if body["allow"] == true { "allow" } else { "refuse" }.into() } else { kind.chars().take(20).collect() };
            self.log(&link.name, &action, &body[if kind == "new" { "id" } else { "chat" }].as_str().unwrap_or_default().chars().take(100).collect::<String>(), &code);
        }
        let good = answer.is_ok();
        let reply = match answer {
            Ok(ok) => json!({ "id": id, "ok": ok }),
            Err(error) => super::pair::with(error, "id", id.into()),
        };
        if link.out.blocking_send(reply).is_err() || !good {
            return;
        }
        match kind {
            "follow" => self.follow(link, body),
            "leave" => {
                std::thread::sleep(Duration::from_millis(500));
                self.cut(Some(&link.phone), REMOVED, b"removed");
            }
            _ => {}
        }
    }

    fn signed(&self, link: &Link, raw: &str, sig: &str, body: &Value) -> Result<(), Value> {
        let good = {
            let kept = lock(&self.store);
            let data = kept.data.as_ref().map_err(|_| no("sign"))?;
            let phone = data.phone(&link.phone).ok_or_else(|| no("sign"))?;
            let message = wire::signed(&wire::hex(data.mac().public().as_bytes()), &link.phone, raw);
            wire::verify(&wire::unb64(&phone.sign).unwrap_or_default(), message.as_bytes(), sig)
        };
        if !good {
            return Err(no("sign"));
        }
        if !wire::same(body["nonce"].as_str().unwrap_or_default().as_bytes(), link.nonce.as_bytes()) {
            return Err(no("nonce"));
        }
        Ok(())
    }

    fn acted(&self, link: &Link) {
        let _ = self.save(|data| {
            if let Some(phone) = data.phones.iter_mut().find(|phone| phone.link == link.phone) {
                (phone.signed_at, phone.reminded_at) = (now(), 0);
            }
        });
    }

    fn once(&self, link: &Link, id: &str) -> Result<(), Value> {
        if lock(&link.ran).insert(id.into()) || self.page.ran(id) { Ok(()) } else { Err(no("again")) }
    }

    fn page(&self, request: Value) -> Reply {
        let (status, mut value) = self.page.phone(request);
        if status == 200 {
            return Ok(value);
        }
        if value["code"] == "too_many" {
            value = no("busy");
        }
        Err(value)
    }

    fn run(self: &Arc<Self>, link: &Arc<Link>, kind: &str, id: &str, raw: &str, sig: &str, body: &Value) -> Reply {
        if kind == "hello" {
            return self.hello(link, body);
        }
        if !link.greeted.load(Ordering::SeqCst) {
            return Err(no("hello_first"));
        }
        if !lock(&self.store).data.as_ref().is_ok_and(|data| data.on && data.phone(&link.phone).is_some()) {
            return Err(no("sign"));
        }
        if !fields(kind).is_some_and(|names| wire::only(body, names)) {
            return Err(no("bad_request"));
        }
        match kind {
            "list" => {
                let after = body["after"].as_str().ok_or_else(|| no("bad_request"))?;
                let mut list = self.page(json!({ "id": id, "do": "list" }))?;
                let rev = &wire::hex(&wire::sha(list.to_string().as_bytes()))[..16];
                if rev == after {
                    return Ok(json!({ "same": true }));
                }
                list["rev"] = rev.into();
                Ok(list)
            }
            "follow" => {
                let chat = text(body, "chat", 100)?;
                if !body["boot"].is_string() || !body["after"].is_u64() {
                    return Err(no("bad_request"));
                }
                self.page(json!({ "id": id, "do": "open", "chat": chat }))?;
                Ok(json!({}))
            }
            "unfollow" => {
                link.follow.fetch_add(1, Ordering::SeqCst);
                self.follows(link, None);
                Ok(json!({}))
            }
            "older" => {
                let before = body["before"].as_u64().ok_or_else(|| no("bad_request"))?;
                let ok = self.page(json!({ "id": id, "do": "older", "chat": text(body, "chat", 100)?, "before": before }))?;
                Ok(json!({ "messages": crate::panel_chat::older(&ok["messages"]) }))
            }
            "chats" => {
                let word = |name: &str, most: usize| body[name].as_str().filter(|text| text.chars().count() <= most).ok_or_else(|| no("bad_request"));
                self.page(json!({ "id": id, "do": "chats", "find": word("find", 100)?, "after": word("after", 200)? }))
            }
            "projects" => self.page(json!({ "id": id, "do": "projects" })),
            "new" => {
                let words = words(body)?;
                let project = body["project"].as_str().filter(|project| project.len() <= 100).ok_or_else(|| no("bad_request"))?;
                self.signed(link, raw, sig, body)?;
                self.once(link, id)?;
                self.acted(link);
                self.page(json!({ "id": id, "do": "new", "chat": id, "project": project, "text": words }))
            }
            "send" => {
                let (chat, words, mode) = (text(body, "chat", 100)?, words(body)?, text(body, "mode", 20)?);
                self.signed(link, raw, sig, body)?;
                self.once(link, id)?;
                self.acted(link);
                self.page(json!({ "id": id, "do": "send", "chat": chat, "text": words, "mode": mode }))
            }
            "stop" => self.page(json!({ "id": id, "do": "stop", "chat": text(body, "chat", 100)?, "run": text(body, "run", 100)? })),
            "answer" => self.answer(link, id, raw, sig, body),
            "renew" => {
                self.signed(link, raw, sig, body)?;
                self.once(link, id)?;
                self.acted(link);
                Ok(json!({ "renewBy": self.renew_by(link) }))
            }
            "push" => {
                let url = text(body, "url", 2000)?;
                self.signed(link, raw, sig, body)?;
                self.once(link, id)?;
                self.acted(link);
                self.set_push(&link.phone, url).map_err(no)?;
                Ok(json!({}))
            }
            "leave" => {
                self.signed(link, raw, sig, body)?;
                self.once(link, id)?;
                self.save(|data| data.phones.retain(|phone| phone.link != link.phone)).map_err(|_| no("failed"))?;
                Ok(json!({}))
            }
            _ => Err(no("bad_request")),
        }
    }

    fn renew_by(&self, link: &Link) -> u64 {
        lock(&self.store).data.as_ref().ok().and_then(|data| data.phone(&link.phone)).map_or(0, |phone| phone.signed_at + store::FORGET)
    }

    fn hello(&self, link: &Link, body: &Value) -> Reply {
        if !body["versions"].as_array().is_some_and(|versions| versions.iter().any(|v| v == 1)) {
            return Err(no("versions"));
        }
        let answer = {
            let kept = lock(&self.store);
            let data = kept.data.as_ref().map_err(|_| no("failed"))?;
            json!({ "v": 1, "nonce": link.nonce, "alter": env!("CARGO_PKG_VERSION"), "relays": data.relays, "pushKey": data.push_public() })
        };
        let answer = super::pair::with(answer, "boot", self.page.boot().into());
        let answer = super::pair::with(answer, "mac", super::mac_name().into());
        link.greeted.store(true, Ordering::SeqCst);
        Ok(super::pair::with(answer, "renewBy", self.renew_by(link).into()))
    }

    fn answer(&self, link: &Link, id: &str, raw: &str, sig: &str, body: &Value) -> Reply {
        let (chat, ask) = (text(body, "chat", 100)?, text(body, "ask", 200)?);
        let allow = body["allow"].as_bool().ok_or_else(|| no("bad_request"))?;
        let ran = self.page.ran(id);
        let question = self.page.is_question(chat, ask);
        if allow || question == Some(true) {
            self.signed(link, raw, sig, body)?;
            self.once(link, id)?;
        }
        let mut request = json!({ "id": id, "do": "answer", "chat": chat, "ask": ask, "allow": allow });
        if ran {
            return self.page(request);
        }
        let question = question.ok_or_else(|| no("gone"))?;
        let hashes = body["card"].as_str().zip(body["shown"].as_str());
        if question != body["answers"].is_object() && allow || !question && allow && hashes.is_none() {
            return Err(no("bad_request"));
        }
        if allow || hashes.is_some() {
            request["raw"] = self.page.card(chat, ask, hashes).map_err(no)?.into();
        }
        if question && allow {
            let answers = body["answers"].as_object().filter(|answers| !answers.is_empty() && answers.values().all(Value::is_string)).ok_or_else(|| no("bad_request"))?;
            request["answers"] = answers.clone().into();
        }
        if allow || question {
            self.acted(link);
        }
        self.page(request)
    }

    fn follows(&self, link: &Link, chat: Option<String>) {
        if let Some(live) = lock(&self.live).get_mut(&link.phone).filter(|live| live.id == link.id) {
            live.follows = chat;
        }
    }

    fn follow(self: &Arc<Self>, link: &Arc<Link>, body: &Value) {
        let turn = link.follow.fetch_add(1, Ordering::SeqCst) + 1;
        let chat = body["chat"].as_str().unwrap_or_default().to_string();
        let resume = body["boot"] == self.page.boot().as_str();
        let after = body["after"].as_u64().filter(|_| resume).unwrap_or(0);
        self.follows(link, Some(chat.clone()));
        let (remote, link) = (self.clone(), link.clone());
        std::thread::spawn(move || remote.frames(&link, &chat, after, turn));
    }

    fn frames(&self, link: &Link, chat: &str, mut after: u64, turn: u64) {
        let mut sent = Sent::default();
        let boot = self.page.boot();
        while link.follow.load(Ordering::SeqCst) == turn && !link.out.is_closed() {
            let (status, value) = self.page.watch(&json!({ "chat": chat, "boot": boot, "after": after }), if sent.rev.is_null() { Duration::ZERO } else { LOOK });
            if link.follow.load(Ordering::SeqCst) != turn {
                return;
            }
            if status != 200 && value["code"] == "unknown_chat" {
                let _ = link.out.blocking_send(json!({ "chat": chat, "gone": true }));
                return;
            }
            if status != 200 {
                std::thread::sleep(PACE);
                continue;
            }
            if value["gone"] == true {
                let _ = self.page.phone(json!({ "id": uuid::Uuid::new_v4().to_string(), "do": "open", "chat": chat }));
                std::thread::sleep(PACE);
                continue;
            }
            after = value["rev"].as_u64().unwrap_or(after);
            if let Some(frame) = sent.frame(value) {
                if link.out.blocking_send(frame).is_err() {
                    return;
                }
                std::thread::sleep(PACE);
            }
        }
    }
}

#[derive(Default)]
pub struct Sent {
    base: Value,
    rev: Value,
    messages: HashMap<u64, Value>,
}

impl Sent {
    pub fn frame(&mut self, mut view: Value) -> Option<Value> {
        let first = self.rev.is_null();
        if !first && view["rev"] == self.rev {
            return None;
        }
        self.rev = view["rev"].clone();
        let mut frame = json!({ "chat": view["chat"], "boot": view["boot"], "rev": view["rev"] });
        if view["whole"] == true {
            frame["whole"] = true.into();
            self.messages.clear();
        }
        let messages = view["messages"].take();
        if let Some(fields) = view.as_object_mut() {
            for name in ["chat", "boot", "rev", "whole", "messages"] {
                fields.remove(name);
            }
        }
        if view != self.base {
            let count = view["count"].as_u64().unwrap_or(0);
            self.messages.retain(|i, _| *i < count);
            frame["base"] = view.clone();
            self.base = view;
        }
        let (mut set, mut add) = (Vec::new(), Vec::new());
        for message in messages.as_array().into_iter().flatten() {
            let Some(i) = message["i"].as_u64() else { continue };
            let more = self.messages.get(&i).and_then(|old| {
                let rest = message["text"].as_str()?.strip_prefix(old["text"].as_str()?)?;
                let same = ["role", "at", "req", "cut", "files"].iter().all(|name| old[*name] == message[*name]);
                same.then(|| rest.to_string())
            });
            match more {
                Some(more) if more.is_empty() => {}
                Some(more) => add.push(json!({ "i": i, "text": more })),
                None => set.push(message.clone()),
            }
            self.messages.insert(i, message.clone());
        }
        if !set.is_empty() {
            frame["set"] = set.into();
        }
        if !add.is_empty() {
            frame["add"] = add.into();
        }
        Some(frame)
    }
}
