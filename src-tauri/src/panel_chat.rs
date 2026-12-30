use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

type Answer = (u16, Value);

const TAKE: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_secs(20);
const WATCHED: Duration = Duration::from_secs(60);
const KEPT: usize = 200;
const WAITING: usize = 8;
const WATCHERS: usize = 8;
const RUNNING: usize = 3;
const MESSAGES: usize = 60;
const VIEW_TEXT: usize = 400_000;
const DETAIL: usize = 12_000;
const PHONE_MESSAGES: usize = 20;
const PHONE_TEXT: usize = 100_000;
const BUSY: &str = "Alter is busy. Try again in a moment.";
const ANSWERED_BY_PAGE: [&str; 6] = ["home", "open", "send", "stop", "answer", "show"];

enum Step {
    Waiting,
    Taken,
    Done(u16, Value),
}

struct Entry {
    kind: String,
    chat: String,
    step: Step,
}

struct Message {
    i: u64,
    rev: u64,
    data: Value,
}

struct Card {
    id: String,
    question: bool,
    here: bool,
    raw: String,
    card: String,
    shown: String,
}

struct View {
    rev: u64,
    whole: u64,
    base: Value,
    cards: Vec<Card>,
    messages: Vec<Message>,
    at: Instant,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Who {
    Panel,
    Phone,
}

#[derive(Default)]
struct State {
    boot: String,
    ready: bool,
    known: HashSet<String>,
    deleted: HashSet<String>,
    inbox: Vec<Value>,
    entries: HashMap<String, Entry>,
    order: VecDeque<String>,
    browsers: HashMap<String, String>,
    views: HashMap<String, View>,
    seen: BTreeMap<String, Instant>,
    told: Vec<String>,
    rev: u64,
    waiting: usize,
    watching: usize,
}

pub struct Relay {
    who: Who,
    state: Mutex<State>,
    changed: Condvar,
    tell: OnceLock<Box<dyn Fn() + Send + Sync>>,
}

fn relay() -> &'static Relay {
    static RELAY: OnceLock<Relay> = OnceLock::new();
    RELAY.get_or_init(|| Relay::new(Who::Panel))
}

pub fn phone() -> &'static Relay {
    static RELAY: OnceLock<Relay> = OnceLock::new();
    RELAY.get_or_init(|| Relay::new(Who::Phone))
}

fn of(who: Option<Who>) -> &'static Relay {
    if who == Some(Who::Phone) { phone() } else { relay() }
}

fn fail(code: &str) -> Answer {
    let (status, error) = match code {
        "bad_request" => (400, "This request is not valid."),
        "starting" => (409, "Alter is still starting. Try again in a moment."),
        "no_answer" => (409, "Alter did not answer in time. Try again."),
        "unknown_chat" => (409, "This chat is not in Alter any more."),
        "not_new" => (409, "A plugin button needs a new chat."),
        "not_for_page" => (409, "This button does not belong to this page."),
        "not_installed" => (409, "This plugin is not installed in Alter any more."),
        "too_big" => (413, "This message is too long."),
        "busy" => return (429, json!({ "error": BUSY, "code": "too_many" })),
        "too_many" => (429, "Three panel chats are already working. Wait for one to finish."),
        _ => (409, "Alter could not do this. Try again."),
    };
    (status, json!({ "error": error, "code": code }))
}

fn status_of(code: &str) -> u16 {
    match code {
        "bad_request" => 400,
        "too_big" => 413,
        "too_many" => 429,
        _ => 409,
    }
}

fn word(value: &Value, max: usize) -> Option<&str> {
    value.as_str().filter(|text| !text.trim().is_empty() && text.chars().count() <= max)
}

fn field(from: &Value, name: &str, max: usize) -> Result<String, &'static str> {
    match &from[name] {
        Value::Null => Ok(String::new()),
        Value::String(text) if text.chars().count() > max => Err("too_big"),
        Value::String(text) => Ok(text.clone()),
        _ => Err("bad_request"),
    }
}

fn address(raw: &Value) -> Result<String, &'static str> {
    let mut url = raw.as_str().and_then(|url| reqwest::Url::parse(url).ok()).filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host()).ok_or("bad_request")?;
    url.set_query(None);
    url.set_fragment(None);
    let _ = url.set_username("");
    let _ = url.set_password(None);
    let url = url.to_string();
    if url.chars().count() > 500 { Err("bad_request") } else { Ok(url) }
}

fn page(raw: &Value) -> Result<Value, &'static str> {
    if !raw.is_object() {
        return Err("bad_request");
    }
    let mut page = json!({
        "url": address(&raw["url"])?,
        "title": field(raw, "title", 200)?,
        "cut": raw["cut"] == true,
        "same": raw["same"] == true,
    });
    if let Some(tab) = raw["tab"].as_u64() {
        page["tab"] = tab.into();
    }
    if raw["same"] != true {
        page["selection"] = field(raw, "selection", 5_000)?.into();
        page["text"] = field(raw, "text", 40_000)?.into();
    }
    Ok(page)
}

fn request(sent: &Value) -> Result<Value, &'static str> {
    if !sent.is_object() || !sent["mode"].is_null() {
        return Err("bad_request");
    }
    let id = sent["id"].as_str().filter(|id| uuid::Uuid::parse_str(id).is_ok()).ok_or("bad_request")?;
    let kind = sent["do"].as_str().filter(|kind| *kind == "hello" || ANSWERED_BY_PAGE.contains(kind)).ok_or("bad_request")?;
    let mut out = json!({ "id": id, "do": kind });
    if matches!(kind, "open" | "send" | "stop" | "answer") || !sent["chat"].is_null() {
        out["chat"] = sent["chat"].as_str().filter(|chat| chat.len() <= 100 && crate::storage_id(chat)).ok_or("bad_request")?.into();
    }
    match kind {
        "send" => {
            out["browser"] = word(&sent["browser"], 100).ok_or("bad_request")?.into();
            if !sent["page"].is_null() {
                out["page"] = page(&sent["page"])?;
            }
            for name in ["connection", "model"] {
                if !sent[name].is_null() {
                    out[name] = word(&sent[name], 300).ok_or("bad_request")?.into();
                }
            }
            if sent["plugin"].is_null() {
                let text = field(sent, "text", 20_000)?;
                if text.trim().is_empty() {
                    return Err("bad_request");
                }
                out["text"] = text.into();
            } else {
                let plugin = &sent["plugin"];
                if out["page"].is_null() {
                    return Err("bad_request");
                }
                out["plugin"] = json!({ "key": word(&plugin["key"], 300).ok_or("bad_request")?, "action": word(&plugin["action"], 100).ok_or("bad_request")? });
            }
        }
        "answer" => {
            out["ask"] = word(&sent["ask"], 300).ok_or("bad_request")?.into();
            out["allow"] = sent["allow"].as_bool().ok_or("bad_request")?.into();
            match &sent["forChat"] {
                Value::Null => {}
                Value::Bool(all) => out["forChat"] = (*all).into(),
                _ => return Err("bad_request"),
            }
            match &sent["answers"] {
                Value::Null => {}
                Value::Object(answers) if answers.len() <= 20 && answers.values().all(Value::is_string) => {
                    if answers.iter().any(|(_, answer)| answer.as_str().unwrap_or_default().chars().count() > 20_000) {
                        return Err("too_big");
                    }
                    out["answers"] = sent["answers"].clone();
                }
                _ => return Err("bad_request"),
            }
        }
        _ => {}
    }
    Ok(out)
}

fn pick(from: &Value, texts: &[&str], switches: &[&str]) -> Map<String, Value> {
    let mut out = Map::new();
    for name in texts {
        out.insert((*name).into(), from[*name].as_str().unwrap_or_default().into());
    }
    for name in switches {
        out.insert((*name).into(), (from[*name] == true).into());
    }
    out
}

fn texts(from: &Value) -> Value {
    from.as_array().into_iter().flatten().filter(|text| text.is_string()).cloned().collect()
}

fn card(raw: &Value) -> Value {
    let mut out = pick(raw, &["id", "kind", "title", "detail"], &["here", "always"]);
    if raw["detail"].as_str().is_some_and(|text| text.chars().count() > DETAIL) {
        out.insert("detail".into(), "".into());
        out.insert("here".into(), false.into());
    }
    let questions = raw["questions"].as_array().into_iter().flatten().map(|question| {
        let mut out = pick(question, &["question", "header"], &["multiSelect"]);
        out.insert("options".into(), question["options"].as_array().into_iter().flatten().map(|option| Value::from(pick(option, &["label", "description"], &[]))).collect());
        Value::from(out)
    }).collect();
    out.insert("questions".into(), questions);
    out.into()
}

fn sha(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn phone_card(raw: &Value) -> (Value, Card) {
    let mut out = card(raw);
    let text = |out: &Value, name: &str| out[name].as_str().unwrap_or_default().to_string();
    if out["here"] != true {
        out["detail"] = "".into();
    }
    out["note"] = raw["note"].as_str().filter(|_| out["here"] == true).unwrap_or_default().into();
    let raw = raw["raw"].as_str().unwrap_or_default().to_string();
    let kept = Card {
        id: text(&out, "id"),
        question: out["kind"] == "question",
        here: out["here"] == true,
        card: sha(&raw),
        shown: sha(&[text(&out, "title"), text(&out, "detail"), text(&out, "note")].join("\n")),
        raw,
    };
    out["card"] = kept.card.clone().into();
    if let Some(out) = out.as_object_mut() {
        out.remove("always");
    }
    (out, kept)
}

fn message(raw: &Value) -> Option<(u64, Value)> {
    let i = raw["i"].as_u64()?;
    let mut out = pick(raw, &["role", "text"], &[]);
    out.insert("i".into(), i.into());
    out.insert("at".into(), raw["at"].as_i64().unwrap_or_default().into());
    if let Some(req) = raw["req"].as_str() {
        out.insert("req".into(), req.into());
    }
    if raw["cut"] == true {
        out.insert("cut".into(), true.into());
    }
    if let Some(files) = raw["files"].as_str() {
        out.insert("files".into(), files.into());
    }
    if raw["page"].is_object() {
        out.insert("page".into(), pick(&raw["page"], &["title", "site"], &["cut", "selection"]).into());
    }
    Some((i, out.into()))
}

fn last(all: Vec<(u64, Value)>, most: usize, full: usize, who: Who) -> Vec<(u64, Value)> {
    let (mut kept, mut room) = (0, full);
    for (_, message) in all.iter().rev().take(most) {
        let long = message["text"].as_str().unwrap_or_default().chars().count();
        if long > room {
            break;
        }
        room -= long;
        kept += 1;
    }
    let left = all.len() - kept.max(1).min(all.len());
    let mut messages: Vec<(u64, Value)> = all.into_iter().skip(left).collect();
    if let Some((_, long)) = messages.first_mut().filter(|_| kept == 0) {
        long["text"] = long["text"].as_str().unwrap_or_default().chars().take(full).collect::<String>().into();
        if who == Who::Phone {
            long["cut"] = true.into();
        }
    }
    messages
}

pub fn older(raw: &Value) -> Value {
    let all = raw.as_array().into_iter().flatten().filter_map(message).collect();
    last(all, PHONE_MESSAGES, PHONE_TEXT, Who::Phone).into_iter().map(|(_, message)| message).collect()
}

fn view(raw: &Value, who: Who) -> (Value, Vec<Card>, Vec<(u64, Value)>) {
    let raw_asks = raw["asks"].as_array().into_iter().flatten();
    let mut cards = Vec::new();
    let (most, room) = if who == Who::Phone { (PHONE_MESSAGES, PHONE_TEXT) } else { (MESSAGES, VIEW_TEXT) };
    let mut base = if who == Who::Phone {
        let mut base = pick(raw, &["title", "mode", "run", "step", "notice", "error", "blocked"], &["running", "forced"]);
        base.insert("queued".into(), raw["queued"].as_array().into_iter().flatten().map(|item| Value::from(pick(item, &["text", "req"], &[]))).collect());
        let (shown, kept): (Vec<Value>, Vec<Card>) = raw_asks.map(phone_card).unzip();
        cards = kept;
        base.insert("asks".into(), shown.into());
        base
    } else {
        let mut base = pick(raw, &["title", "step", "notice", "error", "blocked", "connection", "model"], &["running", "earlier"]);
        base.insert("steps".into(), texts(&raw["steps"]));
        base.insert("queued".into(), texts(&raw["queued"]));
        base.insert("asks".into(), raw_asks.map(card).collect());
        base
    };
    let all: Vec<(u64, Value)> = raw["messages"].as_array().into_iter().flatten().filter_map(message).collect();
    base.insert("count".into(), raw["count"].as_u64().unwrap_or(all.len() as u64).into());
    let long = all.len();
    let messages = last(all, most, room, who);
    if messages.len() < long && who == Who::Panel {
        base.insert("earlier".into(), true.into());
    }
    (base.into(), cards, messages)
}

impl Relay {
    pub fn new(who: Who) -> Self {
        let mut boot = crate::bridge::gen_token();
        if who == Who::Phone {
            boot.truncate(8);
        }
        Relay { who, state: Mutex::new(State { boot, ..Default::default() }), changed: Condvar::new(), tell: OnceLock::new() }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn wait<'a>(&self, state: MutexGuard<'a, State>, until: Instant) -> MutexGuard<'a, State> {
        self.changed.wait_timeout(state, until.saturating_duration_since(Instant::now())).unwrap_or_else(|e| e.into_inner()).0
    }

    fn told(&self) {
        self.changed.notify_all();
        if let Some(tell) = self.tell.get() {
            tell();
        }
    }

    pub fn boot(&self) -> String {
        self.lock().boot.clone()
    }

    pub fn ran(&self, id: &str) -> bool {
        self.lock().entries.contains_key(id)
    }

    pub fn is_question(&self, chat: &str, ask: &str) -> Option<bool> {
        self.lock().views.get(chat)?.cards.iter().find(|kept| kept.id == ask).map(|kept| kept.question)
    }

    pub fn card(&self, chat: &str, ask: &str, hashes: Option<(&str, &str)>) -> Result<String, &'static str> {
        let state = self.lock();
        let found = state.views.get(chat).and_then(|view| view.cards.iter().find(|kept| kept.id == ask)).ok_or("gone")?;
        if hashes.is_some_and(|(card, shown)| found.card != card || found.shown != shown) {
            return Err("changed");
        }
        if found.here { Ok(found.raw.clone()) } else { Err("not_here") }
    }

    fn ask(&self, sent: &Value, running: &[String], show: &dyn Fn(), limit: Duration) -> Answer {
        match request(sent) {
            Ok(request) => self.pass(request, running, show, limit),
            Err(code) => fail(code),
        }
    }

    pub fn phone(&self, request: Value) -> Answer {
        self.pass(request, &[], &|| {}, TAKE)
    }

    fn pass(&self, mut request: Value, running: &[String], show: &dyn Fn(), limit: Duration) -> Answer {
        let id = request["id"].as_str().unwrap_or_default().to_string();
        let kind = request["do"].as_str().unwrap_or_default().to_string();
        let chat = request["chat"].as_str().unwrap_or_default().to_string();
        if kind == "hello" {
            return (200, json!({ "boot": self.lock().boot, "tabs": crate::tab_control::enabled() }));
        }
        let mut state = self.lock();
        let again = state.entries.get(&id).is_some_and(|entry| entry.kind == kind && entry.chat == chat);
        if !again {
            if state.entries.contains_key(&id) {
                return fail("bad_request");
            }
            if kind == "show" {
                drop(state);
                show();
                state = self.lock();
            }
            if !state.ready {
                return fail("starting");
            }
            let known = state.known.contains(&chat);
            if matches!(kind.as_str(), "open" | "stop" | "answer") && !known && self.who == Who::Panel {
                return fail("unknown_chat");
            }
            if known && !request["plugin"].is_null() {
                return fail("not_new");
            }
        }
        if let Some(Step::Done(status, value)) = state.entries.get(&id).map(|entry| &entry.step) {
            return (*status, value.clone());
        }
        if state.waiting >= WAITING {
            return fail("busy");
        }
        if !again {
            if kind == "send" && self.who == Who::Panel {
                let mut busy: HashSet<&str> = state.views.iter().filter(|(_, view)| view.base["running"] == true).map(|(chat, _)| chat.as_str()).collect();
                busy.extend(running.iter().map(String::as_str).filter(|chat| state.known.contains(*chat)));
                busy.remove(chat.as_str());
                if busy.len() >= RUNNING {
                    return fail("too_many");
                }
            }
            if !request["plugin"].is_null() {
                let found = crate::panels::start(request["plugin"]["key"].as_str().unwrap_or_default(), request["plugin"]["action"].as_str().unwrap_or_default(), request["page"]["url"].as_str().unwrap_or_default());
                match found {
                    Ok(start) => {
                        request["prompt"] = start.prompt.into();
                        request["shown"] = start.shown.into();
                        request["title"] = start.title.into();
                    }
                    Err(code) => return fail(code),
                }
            }
            if matches!(kind.as_str(), "open" | "send") {
                state.seen.insert(chat.clone(), Instant::now());
            }
            state.entries.insert(id.clone(), Entry { kind: kind.clone(), chat: chat.clone(), step: Step::Waiting });
            state.order.push_back(id.clone());
            state.inbox.push(request);
            state.forget_old();
            state.told = state.watched();
            state.waiting += 1;
            drop(state);
            if kind == "stop" {
                crate::tab_control::stopped(&chat);
            }
            self.told();
            state = self.lock();
        } else {
            state.waiting += 1;
        }
        let until = Instant::now() + limit;
        let answer = loop {
            match state.entries.get(&id).map(|entry| &entry.step) {
                None => break fail("no_answer"),
                Some(Step::Done(status, value)) => break (*status, value.clone()),
                Some(step) if Instant::now() >= until => {
                    if matches!(step, Step::Waiting) {
                        state.entries.remove(&id);
                        state.order.retain(|other| *other != id);
                        state.inbox.retain(|request| request["id"] != id.as_str());
                    }
                    break fail("no_answer");
                }
                Some(_) => state = self.wait(state, until),
            }
        };
        state.waiting -= 1;
        if self.who == Who::Phone && matches!(kind.as_str(), "list" | "chats" | "projects" | "older" | "open") {
            state.entries.remove(&id);
            state.order.retain(|other| *other != id);
        }
        answer
    }

    pub fn watch(&self, sent: &Value, limit: Duration) -> Answer {
        let (Some(chat), Some(boot)) = (word(&sent["chat"], 100), sent["boot"].as_str()) else { return fail("bad_request") };
        let after = match &sent["after"] {
            Value::Null => 0,
            after => match after.as_u64() {
                Some(after) => after,
                None => return fail("bad_request"),
            },
        };
        let mut state = self.lock();
        if !state.ready {
            return fail("starting");
        }
        if !state.known.contains(chat) {
            return fail("unknown_chat");
        }
        if state.boot != boot || !state.views.contains_key(chat) {
            return (200, json!({ "gone": true }));
        }
        if state.watching >= WATCHERS && state.views.get(chat).is_some_and(|view| view.rev <= after) {
            return fail("busy");
        }
        state.watching += 1;
        let new = state.seen.insert(chat.into(), Instant::now()).is_none();
        if new {
            state.told = state.watched();
            drop(state);
            self.told();
            state = self.lock();
        }
        let until = Instant::now() + limit;
        while state.known.contains(chat) && state.views.get(chat).is_some_and(|view| view.rev <= after) && Instant::now() < until {
            state = self.wait(state, until);
        }
        state.watching -= 1;
        if !state.known.contains(chat) {
            return fail("unknown_chat");
        }
        state.seen.insert(chat.into(), Instant::now());
        let Some(view) = state.views.get(chat) else { return (200, json!({ "gone": true })) };
        let mut out = view.base.clone();
        out["boot"] = state.boot.clone().into();
        out["rev"] = view.rev.into();
        out["chat"] = chat.into();
        let whole = self.who == Who::Phone && after < view.whole;
        if whole {
            out["whole"] = true.into();
        }
        out["messages"] = view.messages.iter().filter(|message| whole || message.rev > after).map(|message| message.data.clone()).collect();
        (200, out)
    }

    pub fn known(&self, chats: Vec<String>) {
        let mut state = self.lock();
        state.ready = true;
        let ties: Vec<(String, String)> = chats.iter().filter_map(|chat| Some((chat.clone(), state.browsers.remove(chat)?))).collect();
        state.known.extend(chats);
        drop(state);
        for (chat, browser) in ties {
            crate::tab_control::tie(&chat, &browser);
        }
    }

    pub fn take(&self) -> Value {
        let mut state = self.lock();
        let requests = std::mem::take(&mut state.inbox);
        let mut ties = Vec::new();
        for request in &requests {
            if let Some(entry) = request["id"].as_str().and_then(|id| state.entries.get_mut(id)) {
                entry.step = Step::Taken;
            }
            if let (Some(chat), Some(browser)) = (request["chat"].as_str(), request["browser"].as_str()) {
                if state.known.contains(chat) {
                    ties.push((chat.to_string(), browser.to_string()));
                } else {
                    state.browsers.insert(chat.into(), browser.into());
                }
            }
        }
        state.tidy(Instant::now());
        state.told = state.watched();
        let watched = state.told.clone();
        drop(state);
        for (chat, browser) in ties {
            crate::tab_control::tie(&chat, &browser);
        }
        json!({ "requests": requests, "watched": watched })
    }

    pub fn done(&self, id: &str, result: Value) {
        let mut state = self.lock();
        let boot = state.boot.clone();
        let Some(entry) = state.entries.get_mut(id) else { return };
        if matches!(entry.step, Step::Done(..)) {
            return;
        }
        let chat = entry.chat.clone();
        entry.step = if result["ok"].is_object() {
            let mut ok = result["ok"].clone();
            if entry.kind == "home" {
                ok["boot"] = boot.into();
                ok["tabs"] = crate::tab_control::enabled().into();
            }
            Step::Done(200, ok)
        } else {
            let code = result["code"].as_str().unwrap_or_default();
            let own = fail(code);
            match result["error"].as_str().filter(|error| !error.is_empty()) {
                Some(error) if result["mode"].is_string() => Step::Done(status_of(code), json!({ "error": error, "code": code, "mode": result["mode"] })),
                Some(error) => Step::Done(status_of(code), json!({ "error": error, "code": code })),
                None => Step::Done(own.0, own.1),
            }
        };
        state.browsers.remove(&chat);
        self.changed.notify_all();
    }

    pub fn publish(&self, raw: &Value) -> Result<(), String> {
        let chat = raw["chat"].as_str().unwrap_or_default().to_string();
        if raw["gone"] == true && self.who == Who::Phone {
            self.forget(&chat);
            return Ok(());
        }
        let (base, cards, messages) = view(raw, self.who);
        let mut state = self.lock();
        if !state.known.contains(&chat) {
            return Err("This chat is not in Alter any more.".into());
        }
        let rev = state.rev + 1;
        let old = state.views.remove(&chat);
        let mut changed = old.as_ref().is_none_or(|old| old.base != base || old.messages.len() != messages.len());
        let messages = messages.into_iter().map(|(i, data)| {
            let same = old.as_ref().and_then(|old| old.messages.iter().find(|message| message.i == i && message.data == data)).map(|message| message.rev);
            changed |= same.is_none();
            Message { i, rev: same.unwrap_or(rev), data }
        }).collect();
        let now = if changed { rev } else { old.as_ref().map_or(rev, |old| old.rev) };
        state.rev = state.rev.max(now);
        let whole = old.as_ref().filter(|old| old.base["count"].as_u64() <= base["count"].as_u64()).map_or(rev, |old| old.whole);
        state.views.insert(chat, View { rev: now, whole, base, cards, messages, at: Instant::now() });
        drop(state);
        if changed {
            self.changed.notify_all();
        }
        Ok(())
    }

    fn forget(&self, chat: &str) {
        let mut state = self.lock();
        if state.known.remove(chat) {
            state.deleted.insert(chat.into());
        }
        state.views.remove(chat);
        state.seen.remove(chat);
        drop(state);
        self.changed.notify_all();
    }

    fn watch_the_clock(&self) {
        let mut state = self.lock();
        loop {
            let now = Instant::now();
            state.tidy(now);
            if state.watched() != state.told {
                state.told = state.watched();
                drop(state);
                self.told();
                state = self.lock();
                continue;
            }
            let next = state.next_change();
            state = match next {
                Some(at) => self.wait(state, (at + WATCHED).max(now + Duration::from_millis(100))),
                None => self.changed.wait(state).unwrap_or_else(|e| e.into_inner()),
            };
        }
    }
}

impl State {
    fn watched(&self) -> Vec<String> {
        self.seen.keys().cloned().collect()
    }

    fn tidy(&mut self, now: Instant) {
        self.seen.retain(|_, at| now.saturating_duration_since(*at) < WATCHED);
        let seen = &self.seen;
        self.views.retain(|chat, view| seen.contains_key(chat) || now.saturating_duration_since(view.at) < WATCHED);
    }

    fn next_change(&self) -> Option<Instant> {
        let left = self.views.iter().filter(|(chat, _)| !self.seen.contains_key(*chat)).map(|(_, view)| view.at);
        self.seen.values().copied().chain(left).min()
    }

    fn forget_old(&mut self) {
        while self.order.len() > KEPT {
            let Some(at) = self.order.iter().position(|id| self.entries.get(id).is_none_or(|entry| !matches!(entry.step, Step::Waiting))) else { return };
            if let Some(id) = self.order.remove(at) {
                self.entries.remove(&id);
            }
        }
    }
}

pub fn start(who: Who, tell: impl Fn() + Send + Sync + 'static) {
    let relay = of(Some(who));
    if relay.tell.set(Box::new(tell)).is_ok() {
        std::thread::spawn(|| relay.watch_the_clock());
    }
}

fn answer((status, value): Answer) -> (u16, String) {
    (status, value.to_string())
}

pub fn do_request(body: &str, running: &[String], show: &dyn Fn()) -> (u16, String) {
    answer(relay().ask(&serde_json::from_str(body).unwrap_or_default(), running, show, TAKE))
}

pub fn watch(body: &str) -> (u16, String) {
    answer(relay().watch(&serde_json::from_str(body).unwrap_or_default(), POLL))
}

pub fn ready() -> bool {
    relay().lock().ready
}

pub fn is_panel(chat: &str) -> bool {
    let state = relay().lock();
    state.known.contains(chat) || state.deleted.contains(chat)
}

pub fn forget(chat: &str) {
    relay().forget(chat);
    phone().forget(chat);
}

#[tauri::command]
pub fn panel_known(chats: Vec<String>, who: Option<Who>) {
    of(who).known(chats);
}

#[tauri::command]
pub fn panel_take(who: Option<Who>) -> Value {
    of(who).take()
}

#[tauri::command]
pub fn panel_done(id: String, result: Value, who: Option<Who>) {
    of(who).done(&id, result);
}

#[tauri::command]
pub fn panel_publish(view: Value, who: Option<Who>) -> Result<(), String> {
    of(who).publish(&view)
}

#[tauri::command]
pub fn panel_asks(count: u64) {
    crate::tab_control::set_asks(count);
}

fn folder_in(data: &Path, chat: &str) -> PathBuf {
    data.join("panel").join(chat)
}

fn make_folder(data: &Path, chat: &str) -> Result<PathBuf, String> {
    if !crate::storage_id(chat) {
        return Err("bad chat id".into());
    }
    let dir = folder_in(data, chat);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the folder of this chat: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for dir in [&data.join("panel"), &dir] {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
        }
    }
    Ok(dir)
}

pub fn delete_folder(data: &Path, chat: &str) {
    if crate::storage_id(chat) && data.join("panel").symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
        let _ = std::fs::remove_dir_all(folder_in(data, chat));
    }
}

pub fn folder(chat: &str) -> Result<PathBuf, String> {
    make_folder(&crate::data_dir(), chat)
}

#[tauri::command]
pub fn panel_folder(chat: String) -> Result<String, String> {
    folder(&chat).map(|dir| dir.display().to_string())
}

pub fn limited(chat: &str, cwd: &str) -> bool {
    crate::storage_id(chat) && if cwd.is_empty() { is_panel(chat) } else { Path::new(cwd) == folder_in(&crate::data_dir(), chat) }
}

fn real(path: &Path) -> Option<PathBuf> {
    if path.symlink_metadata().is_ok() {
        return path.canonicalize().ok();
    }
    match path.components().next_back()? {
        Component::Normal(name) => Some(real(path.parent()?)?.join(name)),
        _ => None,
    }
}

fn inside(path: &Path, dir: &Path) -> bool {
    let low = |path: &Path| PathBuf::from(path.to_string_lossy().to_lowercase());
    low(path).starts_with(low(dir))
}

fn may(path: &str, chat: &str, home: &Path, data: &Path, skills: &[PathBuf]) -> &'static str {
    let own = folder_in(data, chat);
    let path = match path.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if path == "~" => home.into(),
        None => own.join(path),
    };
    if crate::agent_browser::on_other_computer(&path, &own) {
        return "no";
    }
    let full = |dir: &Path| dir.canonicalize().unwrap_or_else(|_| dir.into());
    let (home, data, own) = (full(home), full(data), full(&own));
    let Some(path) = real(&path).filter(|_| crate::storage_id(chat)) else { return "no" };
    let mine = path.starts_with(&own) || skills.iter().any(|dir| path.starts_with(dir));
    if crate::bridge::private_file(&path, &home) || (!mine && inside(&path, &data)) {
        "no"
    } else if mine {
        "read"
    } else {
        "write"
    }
}

#[tauri::command(async)]
pub fn panel_path(chat: String, path: String) -> &'static str {
    let home = PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default());
    let data = crate::data_dir();
    may(&path, &chat, &home, &data, &crate::panel_limits::all_skill_folders())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use std::sync::Arc;

    const LONG: Duration = Duration::from_secs(5);
    const SHORT: Duration = Duration::from_millis(60);

    fn new(known: &[&str]) -> (Arc<Relay>, Arc<AtomicUsize>) {
        let relay = Arc::new(Relay::new(Who::Panel));
        let told = Arc::new(AtomicUsize::new(0));
        let count = told.clone();
        let _ = relay.tell.set(Box::new(move || { count.fetch_add(1, SeqCst); }));
        relay.known(known.iter().map(|chat| chat.to_string()).collect());
        (relay, told)
    }

    fn id() -> String {
        uuid::Uuid::new_v4().to_string()
    }

    fn ask(relay: &Relay, body: Value, limit: Duration) -> Answer {
        relay.ask(&body, &[], &|| {}, limit)
    }

    fn later(relay: &Arc<Relay>, body: Value) -> std::thread::JoinHandle<Answer> {
        let relay = relay.clone();
        std::thread::spawn(move || ask(&relay, body, LONG))
    }

    fn taken(relay: &Relay) -> Vec<Value> {
        for _ in 0..200 {
            let requests = relay.take()["requests"].as_array().unwrap().clone();
            if !requests.is_empty() {
                return requests;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("no request");
    }

    fn send(chat: &str) -> Value {
        json!({ "do": "send", "id": id(), "chat": chat, "browser": "b1", "text": "review this" })
    }

    fn code(answer: &Answer) -> &str {
        answer.1["code"].as_str().unwrap_or_default()
    }

    #[test]
    fn one_id_is_one_request() {
        let (relay, told) = new(&["a"]);
        let body = send("a");
        let first = later(&relay, body.clone());
        let request = taken(&relay).remove(0);
        let second = later(&relay, body.clone());
        std::thread::sleep(SHORT);
        assert!(relay.take()["requests"].as_array().unwrap().is_empty());
        relay.done(request["id"].as_str().unwrap(), json!({ "ok": { "chat": "a", "how": "queued" } }));
        let good = (200, json!({ "chat": "a", "how": "queued" }));
        assert_eq!((first.join().unwrap(), second.join().unwrap()), (good.clone(), good.clone()));
        relay.done(request["id"].as_str().unwrap(), json!({ "error": "x", "code": "gone" }));
        assert_eq!(ask(&relay, body.clone(), LONG), good);
        assert_eq!(told.load(SeqCst), 1);
        let mut other = body;
        other["chat"] = "b".into();
        assert_eq!(code(&ask(&relay, other, LONG)), "bad_request");
    }

    #[test]
    fn a_late_request_never_runs() {
        let (relay, _) = new(&["a"]);
        let body = send("a");
        assert_eq!(code(&ask(&relay, body.clone(), SHORT)), "no_answer");
        assert!(relay.take()["requests"].as_array().unwrap().is_empty());
        let slow = { let (relay, body) = (relay.clone(), body.clone()); std::thread::spawn(move || ask(&relay, body, SHORT * 3)) };
        taken(&relay);
        assert_eq!(code(&slow.join().unwrap()), "no_answer");
        relay.done(body["id"].as_str().unwrap(), json!({ "error": "This chat now works in a folder. Go on in Alter.", "code": "has_folder" }));
        let answer = ask(&relay, body, LONG);
        assert_eq!((answer.0, code(&answer)), (409, "has_folder"));
    }

    #[test]
    fn a_chat_of_the_app_is_not_a_panel_chat() {
        let (relay, _) = new(&["a"]);
        for body in [json!({ "do": "open" }), json!({ "do": "stop" }), json!({ "do": "answer", "ask": "x", "allow": true })] {
            let mut body = body;
            (body["id"], body["chat"]) = (id().into(), "desk".into());
            let answer = ask(&relay, body, LONG);
            assert_eq!((answer.0, code(&answer)), (409, "unknown_chat"));
        }
        let answer = relay.watch(&json!({ "chat": "desk", "boot": "x", "after": 0 }), LONG);
        assert_eq!((answer.0, code(&answer)), (409, "unknown_chat"));
        assert!(relay.publish(&json!({ "chat": "desk" })).is_err());
    }

    #[test]
    fn nothing_waits_while_the_page_is_loading() {
        let relay = Relay::new(Who::Panel);
        let shown = AtomicUsize::new(0);
        assert_eq!(ask(&relay, json!({ "do": "hello", "id": id() }), LONG).1["boot"], relay.lock().boot);
        assert_eq!(code(&ask(&relay, send("a"), LONG)), "starting");
        assert_eq!(code(&relay.ask(&json!({ "do": "show", "id": id() }), &[], &|| { shown.fetch_add(1, SeqCst); }, LONG)), "starting");
        assert_eq!(shown.load(SeqCst), 1);
    }

    #[test]
    fn requests_are_checked_and_rebuilt() {
        let base = send("a");
        let with = |more: Value| {
            let mut body = base.clone();
            body.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            request(&body)
        };
        for bad in [
            json!({ "mode": "auto" }), json!({ "id": "x" }), json!({ "do": "run" }), json!({ "chat": "../a" }), json!({ "chat": null }), json!({ "browser": null }), json!({ "text": " " }), json!({ "text": 1 }),
            json!({ "page": "x" }), json!({ "page": { "url": "file:///etc/hosts" } }), json!({ "page": { "url": format!("https://example.com/{}", "a".repeat(500)) } }),
            json!({ "plugin": { "key": "a/b", "action": "x" } }), json!({ "do": "answer", "ask": "x" }), json!({ "do": "answer", "ask": "x", "allow": "yes" }), json!({ "do": "answer", "ask": "x", "allow": true, "answers": { "a": 1 } }),
        ] {
            assert_eq!(with(bad.clone()).unwrap_err(), "bad_request", "{bad}");
        }
        let page = |more: Value| {
            let mut page = json!({ "url": "https://example.com/a" });
            page.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            with(json!({ "page": page }))
        };
        for (name, most) in [("text", 40_000), ("selection", 5_000), ("title", 200)] {
            assert!(page(json!({ name: "é".repeat(most) })).is_ok());
            assert_eq!(page(json!({ name: "é".repeat(most + 1) })).unwrap_err(), "too_big");
        }
        assert_eq!(with(json!({ "text": "a".repeat(20_001) })).unwrap_err(), "too_big");
        assert_eq!(fail("too_big").0, 413);
        let kept = with(json!({ "prompt": "x", "shown": "x", "title": "x", "page": { "url": "https://me:pw@example.com/a?key=1#b", "tab": 3, "text": "t", "same": true, "extra": 1 } })).unwrap();
        assert_eq!(kept["page"], json!({ "url": "https://example.com/a", "title": "", "tab": 3, "cut": false, "same": true }));
        assert!(["prompt", "shown", "title"].iter().all(|name| kept[*name].is_null()));
        let plugin = with(json!({ "page": { "url": "https://example.com/a" }, "plugin": { "key": "a/b", "action": "x" } })).unwrap();
        assert!(plugin["text"].is_null() && plugin["plugin"]["key"] == "a/b");
    }

    #[test]
    fn a_plugin_button_needs_a_new_chat_and_its_own_page() {
        let (relay, _) = new(&["a"]);
        let body = |chat: &str| json!({ "do": "send", "id": id(), "chat": chat, "browser": "b", "page": { "url": "https://example.com/a" }, "plugin": { "key": "no-such-skill/x", "action": "x" } });
        assert_eq!(code(&ask(&relay, body("a"), LONG)), "not_new");
        assert_eq!(code(&ask(&relay, body("n"), LONG)), "not_installed");
    }

    #[test]
    fn only_so_much_at_the_same_time() {
        let (relay, _) = new(&["a", "r1", "r2", "r3"]);
        for chat in ["r1", "r2"] {
            relay.publish(&json!({ "chat": chat, "running": true })).unwrap();
        }
        assert_eq!(code(&ask(&relay, send("a"), SHORT)), "no_answer");
        let mine = ["r3".to_string(), "desk".to_string()];
        let full = relay.ask(&send("a"), &mine, &|| {}, SHORT);
        assert_eq!((full.0, code(&full), full.1["error"].as_str().unwrap()), (429, "too_many", "Three panel chats are already working. Wait for one to finish."));
        assert_eq!(code(&relay.ask(&send("r1"), &mine, &|| {}, SHORT)), "no_answer");
        let waiting: Vec<_> = (0..WAITING).map(|_| later(&relay, json!({ "do": "home", "id": id() }))).collect();
        std::thread::sleep(SHORT * 3);
        let ninth = ask(&relay, json!({ "do": "home", "id": id() }), LONG);
        assert_eq!((ninth.0, code(&ninth), ninth.1["error"].as_str().unwrap()), (429, "too_many", BUSY));
        relay.lock().entries.insert("0d9c1a52-5b0e-4b57-9f0f-1f3f6a5f7c11".into(), Entry { kind: "stop".into(), chat: "a".into(), step: Step::Done(200, json!({ "ok": true })) });
        assert_eq!(ask(&relay, json!({ "do": "stop", "id": "0d9c1a52-5b0e-4b57-9f0f-1f3f6a5f7c11", "chat": "a" }), LONG).0, 200);
        for request in taken(&relay) {
            relay.done(request["id"].as_str().unwrap(), json!({ "ok": { "recent": [], "boot": "other" } }));
        }
        for answer in waiting {
            let answer = answer.join().unwrap();
            assert_eq!((answer.0, &answer.1["boot"], &answer.1["recent"]), (200, &relay.lock().boot.clone().into(), &json!([])));
        }
    }

    fn view(chat: &str, texts: &[&str]) -> Value {
        let messages: Vec<Value> = texts.iter().enumerate().map(|(i, text)| json!({ "i": i, "role": "assistant", "text": text, "at": 5, "prompt": "hidden" })).collect();
        json!({ "chat": chat, "title": "T", "running": true, "messages": messages, "secret": "hidden",
            "asks": [{ "id": "q", "kind": "step", "title": "Click", "detail": "x", "here": true, "always": true, "input": "hidden", "questions": [] }] })
    }

    #[test]
    fn a_watcher_gets_only_what_changed() {
        let (relay, _) = new(&["a"]);
        let boot = relay.lock().boot.clone();
        let watch = |after: u64, limit| relay.watch(&json!({ "chat": "a", "boot": boot, "after": after }), limit).1;
        assert_eq!(watch(0, LONG), json!({ "gone": true }));
        relay.publish(&view("a", &["one", "two"])).unwrap();
        assert_eq!(relay.watch(&json!({ "chat": "a", "boot": "old", "after": 0 }), LONG).1, json!({ "gone": true }));
        let first = watch(0, LONG);
        assert_eq!((first["messages"].as_array().unwrap().len(), &first["count"], &first["title"], &first["boot"]), (2, &json!(2), &json!("T"), &json!(boot)));
        assert!(!first.to_string().contains("hidden"));
        let rev = first["rev"].as_u64().unwrap();
        relay.publish(&view("a", &["one", "two"])).unwrap();
        let same = watch(rev, SHORT);
        assert_eq!((same["rev"].as_u64(), same["messages"].as_array().unwrap().len()), (Some(rev), 0));
        relay.lock().watching = WATCHERS;
        assert_eq!((watch(0, LONG)["rev"].as_u64(), code(&relay.watch(&json!({ "chat": "a", "boot": boot, "after": rev }), LONG))), (Some(rev), "too_many"));
        relay.lock().watching = 0;
        let waiting = { let (relay, boot) = (relay.clone(), boot.clone()); std::thread::spawn(move || relay.watch(&json!({ "chat": "a", "boot": boot, "after": rev }), LONG).1) };
        std::thread::sleep(SHORT);
        relay.publish(&view("a", &["one", "two more", "three"])).unwrap();
        let next = waiting.join().unwrap();
        assert_eq!(next["messages"].as_array().unwrap().iter().map(|m| m["text"].as_str().unwrap()).collect::<Vec<_>>(), ["two more", "three"]);
        relay.publish(&view("a", &["one"])).unwrap();
        let cut = watch(next["rev"].as_u64().unwrap(), LONG);
        assert_eq!((&cut["count"], &cut["messages"]), (&json!(1), &json!([])));
        relay.forget("a");
        assert_eq!(code(&relay.watch(&json!({ "chat": "a", "boot": boot, "after": 0 }), LONG)), "unknown_chat");
    }

    #[test]
    fn a_long_view_keeps_its_end() {
        let many: Vec<String> = (0..70).map(|n| n.to_string()).collect();
        let (base, _, kept) = super::view(&view("a", &many.iter().map(String::as_str).collect::<Vec<_>>()), Who::Panel);
        assert_eq!((kept.len(), kept[0].0, &base["earlier"], &base["count"]), (MESSAGES, 10, &json!(true), &json!(70)));
        let long = "é".repeat(150_000);
        assert_eq!(super::view(&view("a", &[&long, &long, &long]), Who::Panel).2.len(), 2);
        let (base, _, kept) = super::view(&view("a", &["one", &"é".repeat(VIEW_TEXT + 1)]), Who::Panel);
        assert_eq!((kept.len(), kept[0].0, kept[0].1["text"].as_str().unwrap().chars().count(), &base["earlier"]), (1, 1, VIEW_TEXT, &json!(true)));
        assert!(super::view(&view("a", &[]), Who::Panel).2.is_empty());
        let ask = card(&json!({ "id": "q", "detail": "x".repeat(DETAIL + 1), "here": true }));
        assert_eq!((&ask["detail"], &ask["here"]), (&json!(""), &json!(false)));
    }

    #[test]
    fn the_app_hears_when_the_watched_chats_change() {
        let (relay, told) = new(&["a", "b"]);
        let opened = later(&relay, json!({ "do": "open", "id": id(), "chat": "a" }));
        let taken = taken(&relay).remove(0);
        assert_eq!((told.load(SeqCst), relay.take()["watched"].clone()), (1, json!(["a"])));
        relay.publish(&view("b", &["x"])).unwrap();
        relay.done(taken["id"].as_str().unwrap(), json!({ "ok": { "ok": true } }));
        opened.join().unwrap();
        let boot = relay.lock().boot.clone();
        for _ in 0..2 {
            relay.watch(&json!({ "chat": "b", "boot": boot, "after": 0 }), LONG);
        }
        assert_eq!((told.load(SeqCst), relay.take()["watched"].clone()), (2, json!(["a", "b"])));
        relay.lock().views.get_mut("b").unwrap().at -= WATCHED * 2;
        assert!(relay.lock().next_change().unwrap() + WATCHED > Instant::now() + SHORT);
        for at in relay.lock().seen.values_mut() {
            *at -= WATCHED - SHORT;
        }
        { let relay = relay.clone(); std::thread::spawn(move || relay.watch_the_clock()); }
        std::thread::sleep(SHORT * 6);
        assert_eq!((told.load(SeqCst), relay.lock().views.len()), (3, 0));
        assert_eq!(relay.take()["watched"], json!([]));
    }

    #[test]
    fn old_answers_are_forgotten_but_never_a_waiting_request() {
        let mut state = State::default();
        for n in 0..KEPT + 5 {
            let step = if n == 0 { Step::Waiting } else { Step::Done(200, Value::Null) };
            state.entries.insert(n.to_string(), Entry { kind: "send".into(), chat: "a".into(), step });
            state.order.push_back(n.to_string());
            state.forget_old();
        }
        assert_eq!(state.entries.len(), KEPT);
        assert!(state.entries.contains_key("0") && !state.entries.contains_key("5") && state.entries.contains_key("6"));
    }

    #[test]
    fn only_its_own_folder_limits_a_panel_chat() {
        let chat = format!("limited-{}", id());
        let own = folder_in(&crate::data_dir(), &chat).display().to_string();
        assert!(!limited(&chat, ""));
        panel_known(vec![chat.clone()], None);
        assert!(is_panel(&chat) && limited(&chat, "") && limited(&chat, &own));
        assert!(!limited(&chat, "/work") && !limited("another", &own));
        forget(&chat);
        assert!(is_panel(&chat) && !relay().lock().known.contains(&chat));
    }

    #[cfg(unix)]
    #[test]
    fn a_panel_chat_reads_its_folder_and_skills_only() {
        let base = tempfile::tempdir().unwrap();
        let home = base.path().canonicalize().unwrap();
        let data = home.join("Library/Application Support/com.example.alter");
        let own = make_folder(&data, "chat-1").unwrap();
        use std::os::unix::fs::{symlink, PermissionsExt};
        assert_eq!(own.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        for file in ["bridge.token", "chats/a.json", "panel/chat-2/note.txt", "panel/chat-1/note.txt", "panel/chat-1/.env", "skills/one/SKILL.md"] {
            std::fs::create_dir_all(data.join(file).parent().unwrap()).unwrap();
            std::fs::write(data.join(file), "x").unwrap();
        }
        for file in [".ssh/config", "work/a.txt", ".claude/skills/two/rules.md"] {
            std::fs::create_dir_all(home.join(file).parent().unwrap()).unwrap();
            std::fs::write(home.join(file), "x").unwrap();
        }
        for (to, name) in [(home.join(".ssh/config"), "key"), (home.join("work"), "work"), (data.join("panel/chat-2"), "other"), (home.join("gone"), "dangling")] {
            symlink(to, own.join(name)).unwrap();
        }
        let skills = [data.join("skills"), home.join(".claude/skills/two")];
        let see = |path: &str| may(path, "chat-1", &home, &data, &skills);
        let at = |dir: &Path, rest: &str| dir.join(rest).display().to_string();
        for (path, answer) in [
            ("".to_string(), "read"), (".".into(), "read"), ("note.txt".into(), "read"), ("new/deep.txt".into(), "read"), (at(&own, "note.txt"), "read"),
            (at(&data, "skills/one/SKILL.md"), "read"), (at(&home, ".claude/skills/two/rules.md"), "read"), ("~/.claude/skills/two/rules.md".into(), "read"),
            (at(&home, "work/a.txt"), "write"), ("~/work/new.txt".into(), "write"), ("~".into(), "write"), ("work/a.txt".into(), "write"), (at(&home, ".claude/skills/three/SKILL.md"), "write"),
            (at(&data, "bridge.token"), "no"), (at(&data, "chats/a.json"), "no"), (at(&data, "new.txt"), "no"), (at(&data, ""), "no"),
            (at(&data, "panel/chat-2/note.txt"), "no"), ("../chat-2/note.txt".into(), "no"), ("other/note.txt".into(), "no"), ("../chat-3".into(), "no"),
            (at(&home, ".ssh/config"), "no"), (at(&home, ".ssh/new/key"), "no"), ("~/.ssh/config".into(), "no"), ("key".into(), "no"), (".env".into(), "no"), ("dangling".into(), "no"), ("none/../../x".into(), "no"),
        ] {
            assert_eq!(see(&path), answer, "{path}");
        }
        #[cfg(target_os = "macos")]
        for path in [at(&home, ".SSH/config"), at(&data, "BRIDGE.token"), at(&data, "Chats/a.json"), at(&home, "library/application support/COM.example.alter/chats/a.json")] {
            assert_eq!(see(&path), "no", "{path}");
        }
        delete_folder(&data, "chat-1");
        assert!(!own.exists() && data.join("panel/chat-2/note.txt").exists() && home.join("work/a.txt").exists());
        delete_folder(&data, "../skills");
        assert!(data.join("skills").exists());
    }
}
