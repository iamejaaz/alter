use super::*;
use crate::panel_chat::{Relay, Who};
use iroh::{EndpointAddr, SecretKey};
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use std::sync::atomic::AtomicBool;

const FROM_MAC: usize = 2 * 1024 * 1024;

struct Mac {
    remote: Arc<Remote>,
    page: &'static Relay,
    owner: Arc<AtomicBool>,
    asked: Arc<Mutex<Vec<Value>>>,
    told: Arc<Mutex<Vec<String>>>,
    _dir: tempfile::TempDir,
}

struct Phone {
    link: SecretKey,
    sign: SigningKey,
    endpoint: Endpoint,
}

struct Line {
    conn: iroh::endpoint::Connection,
    send: iroh::endpoint::SendStream,
    recv: iroh::endpoint::RecvStream,
    nonce: String,
    mac: String,
}

fn view(card: &str, detail: &str, text: &str) -> Value {
    json!({
        "chat": "c1", "title": "Fix the login", "mode": "ask", "running": true, "run": "r1", "count": 1,
        "messages": [{ "i": 0, "role": "assistant", "text": text, "at": 1 }],
        "asks": [
            { "id": "a1", "kind": "command", "title": "Run a command?", "detail": detail, "note": "Runs the tests", "here": !detail.is_empty(), "raw": card, "questions": [] },
            { "id": "q1", "kind": "question", "title": "A question", "detail": "", "note": "", "here": true, "raw": "q", "questions": [{ "question": "Which?", "options": [{ "label": "One" }] }] },
        ],
    })
}

impl Mac {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let page: &'static Relay = Box::leak(Box::new(Relay::new(Who::Phone)));
        let owner = Arc::new(AtomicBool::new(true));
        let (yes, told) = (owner.clone(), Arc::new(Mutex::new(Vec::new())));
        let notes = told.clone();
        let remote = Remote::new(dir.path().join("remote.json"), page, move |_| if yes.load(Ordering::SeqCst) { Ok(()) } else { Err("no".into()) }, move |news| {
            if let Told::Notice(title, _) = news {
                lock(&notes).push(title);
            }
        });
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        page.known(vec!["c1".into()]);
        page.publish(&view("card one", "npm test", "Hello")).unwrap();
        std::thread::spawn(move || loop {
            for request in page.take()["requests"].as_array().unwrap() {
                lock(&seen).push(request.clone());
                let answer = match request["do"].as_str().unwrap() {
                    "list" => json!({ "ok": { "chats": [{ "chat": "c1", "title": "Fix the login" }] } }),
                    "send" if request["mode"] != "ask" => json!({ "error": "This chat is now in Ask.", "code": "mode", "mode": "ask" }),
                    "send" => json!({ "ok": { "how": "started" } }),
                    "new" => json!({ "ok": { "chat": request["id"], "how": "started" } }),
                    _ => json!({ "ok": {} }),
                };
                page.done(request["id"].as_str().unwrap(), answer);
            }
            std::thread::sleep(Duration::from_millis(10));
        });
        Mac { remote, page, owner, asked, told, _dir: dir }
    }

    fn asked(&self, kind: &str) -> usize {
        lock(&self.asked).iter().filter(|request| request["do"] == kind).count()
    }

    async fn address(&self) -> EndpointAddr {
        for _ in 0..200 {
            let found = lock(&self.remote.spots).values().find_map(|spot| spot.endpoint.clone().filter(|_| spot.up == Some(true)));
            if let Some(endpoint) = found {
                let port = endpoint.bound_sockets().iter().find(|at| at.is_ipv4()).unwrap().port();
                return EndpointAddr::new(endpoint.id()).with_ip_addr(([127, 0, 0, 1], port).into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("no endpoint");
    }

    async fn code(&self) -> [u8; 32] {
        self.remote.show_code().await.unwrap();
        let text = lock(&self.remote.pairing).as_ref().unwrap().text.clone();
        let parts: Vec<&str> = text.split('|').collect();
        assert_eq!((parts[0], parts.len()), ("alter1", 4));
        wire::unb64(parts[2]).unwrap().try_into().unwrap()
    }

    fn stage(&self) -> Value {
        self.remote.state()["pairing"].clone()
    }

    fn add(&self, phone: &Phone) {
        let at = now();
        self.remote.save(|data| data.add(store::Phone {
            name: "Pixel 8".into(), link: phone.id(), sign: wire::b64(&phone.spki()), push: String::new(), paired_at: at, signed_at: at, seen_at: at, reminded_at: 0, v: 1,
        })).unwrap();
        self.remote.adjust();
    }
}

pub(super) fn here(builder: iroh::endpoint::Builder) -> iroh::endpoint::Builder {
    builder.clear_ip_transports().bind_addr("127.0.0.1:0").unwrap().portmapper_config(PortmapperConfig::Disabled)
}

impl Phone {
    async fn new() -> Self {
        let link = SecretKey::from_bytes(&wire::random().unwrap());
        let endpoint = here(Endpoint::builder(presets::Minimal)).secret_key(link.clone()).relay_mode(RelayMode::Disabled).bind().await.unwrap();
        Phone { link, sign: SigningKey::from_slice(&wire::random::<32>().unwrap()).unwrap(), endpoint }
    }

    fn id(&self) -> String {
        wire::hex(self.link.public().as_bytes())
    }

    fn spki(&self) -> Vec<u8> {
        let mut out = Vec::from([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]);
        out.extend(self.sign.verifying_key().to_sec1_point(false).as_bytes());
        out
    }

    fn sig(&self, message: &[u8]) -> String {
        let sig: Signature = self.sign.sign(message);
        wire::b64(sig.to_der().as_bytes())
    }

    async fn open(&self, mac: &Mac, alpn: &[u8]) -> Result<Line, String> {
        let conn = self.endpoint.connect(mac.address().await, alpn).await.map_err(|e| e.to_string())?;
        let (send, recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
        let mac = wire::hex(conn.remote_id().as_bytes());
        Ok(Line { conn, send, recv, nonce: String::new(), mac })
    }

    async fn refused(&self, mac: &Mac) -> u64 {
        ended(&self.endpoint.connect(mac.address().await, wire::LINK).await.unwrap()).await
    }

    async fn pair(&self, mac: &Mac, secret: &[u8]) -> Result<(Line, String), String> {
        let mut line = self.open(mac, wire::PAIR).await?;
        line.write(json!({ "v": 1, "secret": wire::b64(secret), "name": "Pixel\n 8", "signKey": wire::b64(&self.spki()) })).await;
        let first = line.read().await?;
        let commit = first["commit"].as_str().ok_or_else(|| first["code"].to_string())?.to_string();
        let mine = wire::random::<32>().unwrap();
        line.write(json!({ "nP": wire::b64(&mine) })).await;
        let theirs = wire::unb64(line.read().await?["nM"].as_str().unwrap()).unwrap();
        assert_eq!(wire::b64(&wire::sha(&theirs)), commit);
        let transcript = wire::transcript(line.conn.remote_id().as_bytes(), self.link.public().as_bytes(), &self.spki(), secret, &theirs, &mine);
        line.write(json!({ "sig": self.sig(&transcript) })).await;
        while mac.stage()["stage"] == "talking" {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Ok((line, wire::number(&transcript)))
    }

    async fn hello(&self, mac: &Mac) -> Line {
        let mut line = self.open(mac, wire::LINK).await.unwrap();
        let ok = line.ask(json!({ "do": "hello", "versions": [1], "app": "1.0", "new": true }), None).await;
        line.nonce = ok["ok"]["nonce"].as_str().unwrap().into();
        line
    }
}

impl Line {
    async fn write(&mut self, value: Value) {
        let _ = wire::write(&mut self.send, &value).await;
    }

    async fn read(&mut self) -> Result<Value, String> {
        loop {
            let value = tokio::time::timeout(Duration::from_secs(12), wire::read(&mut self.recv, FROM_MAC, || {})).await.map_err(|_| "slow")??;
            if value.get("ping").is_none() {
                return Ok(value);
            }
        }
    }

    async fn ask(&mut self, mut body: Value, phone: Option<&Phone>) -> Value {
        if body["id"].is_null() {
            body["id"] = uuid::Uuid::new_v4().to_string().into();
        }
        if phone.is_some() && body["nonce"].is_null() {
            body["nonce"] = self.nonce.clone().into();
        }
        let raw = body.to_string();
        let mut message = json!({ "body": raw });
        if let Some(phone) = phone {
            message["sig"] = phone.sig(wire::signed(&self.mac, &phone.id(), &raw).as_bytes()).into();
        }
        self.write(message).await;
        self.reply(&body["id"]).await
    }

    async fn reply(&mut self, id: &Value) -> Value {
        loop {
            let value = self.read().await.unwrap();
            if value["id"] == *id {
                return value;
            }
        }
    }

    async fn code(&mut self, body: Value, phone: Option<&Phone>) -> String {
        let answer = self.ask(body, phone).await;
        answer["code"].as_str().unwrap_or("ok").into()
    }

    async fn ended(&self) -> u64 {
        ended(&self.conn).await
    }
}

async fn ended(conn: &iroh::endpoint::Connection) -> u64 {
    match tokio::time::timeout(Duration::from_secs(12), conn.closed()).await.unwrap() {
        iroh::endpoint::ConnectionError::ApplicationClosed(closed) => closed.error_code.into_inner(),
        other => panic!("{other}"),
    }
}

fn many() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap()
}

#[test]
fn a_phone_pairs_with_the_code_and_the_number() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        assert_eq!(mac.remote.alpns().len(), 0);
        let secret = mac.code().await;
        let (mut line, number) = phone.pair(&mac, &secret).await.unwrap();
        assert_eq!((&mac.stage()["stage"], &mac.stage()["name"]), (&json!("number"), &json!("Pixel 8")));
        assert!(!mac.remote.state().to_string().contains(&number));
        assert!(Phone::new().await.pair(&mac, &secret).await.is_err_and(|code| code == "\"used\""));
        mac.remote.confirm(&number).unwrap();
        let ok = line.read().await.unwrap();
        assert_eq!((ok["ok"] == true, ok["relays"].as_array().unwrap().len(), wire::unb64(ok["pushKey"].as_str().unwrap()).unwrap().len()), (true, 2, 65));
        assert_eq!(mac.stage()["stage"], "checking");
        assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty() && !lock(&mac.remote.store).path.exists());
        assert!(mac.remote.alpns().iter().all(|name| name != wire::LINK));
        line.write(json!({ "saved": true })).await;
        line.write(json!({ "push": "https://fcm.googleapis.com/fcm/send/abc:def" })).await;
        assert_eq!(line.read().await.unwrap(), json!({ "ok": true }));
        let kept = std::fs::read_to_string(&lock(&mac.remote.store).path).unwrap();
        assert!(kept.contains(&phone.id()) && kept.contains("abc:def"));
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&lock(&mac.remote.store).path.metadata().unwrap().permissions()) & 0o777, 0o600);
        assert_eq!((mac.stage()["stage"].clone(), lock(&mac.told).len()), (json!("done"), 1));
        phone.hello(&mac).await;
    });
}

#[test]
fn pairing_ends_on_a_wrong_number_a_refused_touch_or_cancel() {
    many().block_on(async {
        let mac = Mac::new();
        for (step, code) in [("wrong", "wrong_number"), ("touch", "cancelled"), ("cancel", "cancelled"), ("late", "cancelled")] {
            let phone = Phone::new().await;
            let secret = mac.code().await;
            let (mut line, number) = phone.pair(&mac, &secret).await.unwrap();
            let wrong = if number == "000000" { "000001" } else { "000000" };
            mac.owner.store(step != "touch", Ordering::SeqCst);
            match step {
                "wrong" => mac.remote.confirm(wrong).unwrap(),
                "touch" => mac.remote.confirm(&number).unwrap(),
                "late" => {
                    mac.remote.confirm(&number).unwrap();
                    assert_eq!(line.read().await.unwrap()["ok"], true);
                    mac.remote.cancel();
                    line.write(json!({ "saved": true })).await;
                }
                _ => mac.remote.cancel(),
            }
            mac.owner.store(true, Ordering::SeqCst);
            assert_eq!(line.read().await.unwrap()["code"], code);
            assert!(mac.remote.confirm(&number).is_err(), "one try only");
            assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty());
            if step == "late" {
                assert_eq!(phone.refused(&mac).await, 1);
            }
        }
    });
}

#[test]
fn pairing_tells_apart_a_phone_that_cancels_and_one_that_is_cut() {
    many().block_on(async {
        for (close, late, code) in [(5u32, false, "quit"), (0, false, "lost"), (0, true, "lost")] {
            let (mac, phone) = (Mac::new(), Phone::new().await);
            let secret = mac.code().await;
            let (mut line, number) = phone.pair(&mac, &secret).await.unwrap();
            if late {
                mac.remote.confirm(&number).unwrap();
                assert_eq!(line.read().await.unwrap()["ok"], true);
            }
            line.conn.close(close.into(), b"");
            for _ in 0..200 {
                if mac.stage()["stage"] == "failed" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(mac.stage()["code"], code);
            assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty());
        }
    });
}

#[test]
fn an_old_code_and_guessed_secrets_are_refused() {
    many().block_on(async {
        let mac = Mac::new();
        let old = mac.code().await;
        let secret = mac.code().await;
        assert!(Phone::new().await.pair(&mac, &old).await.is_err_and(|code| !code.contains("used")));
        let phone = Phone::new().await;
        for _ in 1..20 {
            assert!(phone.pair(&mac, &[7; 32]).await.is_err());
        }
        for _ in 0..100 {
            if mac.stage()["stage"] == "failed" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(mac.stage()["code"], "tries");
        assert!(phone.pair(&mac, &secret).await.is_err_and(|code| code == "\"used\""));
        assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty());
    });
}

#[test]
fn an_unknown_phone_and_a_removed_one_are_cut() {
    many().block_on(async {
        let (mac, phone, stranger) = (Mac::new(), Phone::new().await, Phone::new().await);
        mac.add(&phone);
        assert_eq!(stranger.refused(&mac).await, 1);
        let line = phone.hello(&mac).await;
        assert_eq!(mac.remote.state()["phones"][0]["connected"], true);
        let other = phone.hello(&mac).await;
        assert_eq!(line.ended().await, 3);
        let at = Instant::now();
        mac.remote.remove(&phone.id(), "test").unwrap();
        assert_eq!(other.ended().await, 1);
        assert!(at.elapsed() < Duration::from_secs(2));
        assert!(!mac.remote.active());
        assert_eq!(phone.refused(&mac).await, 1);
    });
}

#[test]
fn signed_requests_need_the_right_key_text_and_link() {
    many().block_on(async {
        let (mac, phone, other) = (Mac::new(), Phone::new().await, Phone::new().await);
        mac.add(&phone);
        let mut early = phone.open(&mac, wire::LINK).await.unwrap();
        assert_eq!(early.code(json!({ "do": "list", "after": "" }), None).await, "hello_first");
        assert_eq!(early.code(json!({ "do": "hello", "versions": [9] }), None).await, "versions");
        let mut line = phone.hello(&mac).await;
        let send = |text: &str| json!({ "do": "send", "chat": "c1", "text": text, "mode": "ask" });
        assert_eq!(line.code(send("hi"), None).await, "sign");
        assert_eq!(line.code(send("hi"), Some(&other)).await, "sign");
        let mut old = send("hi");
        old["nonce"] = wire::b64(&[1; 32]).into();
        assert_eq!(line.code(old, Some(&phone)).await, "nonce");
        let id = uuid::Uuid::new_v4().to_string();
        let (said, changed) = (json!({ "id": id, "do": "renew", "nonce": line.nonce }).to_string(), json!({ "id": id, "do": "leave", "nonce": line.nonce }).to_string());
        let sig = phone.sig(wire::signed(&line.mac, &phone.id(), &said).as_bytes());
        line.write(json!({ "body": changed, "sig": sig })).await;
        assert_eq!(line.reply(&json!(id)).await["code"], "sign");
        let mut mode = send("hi");
        mode["mode"] = "auto".into();
        let answer = line.ask(mode, Some(&phone)).await;
        assert_eq!((&answer["code"], &answer["mode"]), (&json!("mode"), &json!("ask")));
        assert_eq!(line.code(send(&"é".repeat(20_001)), Some(&phone)).await, "too_big");
        let mut extra = send("hi");
        extra["always"] = true.into();
        assert_eq!(line.code(extra, Some(&phone)).await, "bad_request");
        assert_eq!(line.code(json!({ "do": "set_mode", "chat": "c1" }), Some(&phone)).await, "bad_request");
        for url in ["https://example.com/fcm/send/a", "http://fcm.googleapis.com/fcm/send/a", "https://fcm.googleapis.com.example.com/fcm/send/a", "https://fcm.googleapis.com/fcm/send/../a", "https://fcm.googleapis.com/fcm/send/"] {
            assert_eq!(line.code(json!({ "do": "push", "url": url }), Some(&phone)).await, "bad_request");
        }
        assert_eq!(line.code(json!({ "do": "push", "url": "https://fcm.googleapis.com/fcm/send/a:b-c_D" }), Some(&phone)).await, "ok");
        assert_eq!(mac.asked("send"), 1);
    });
}

#[test]
fn a_message_sent_again_on_a_new_link_runs_once() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        mac.add(&phone);
        let mut line = phone.hello(&mac).await;
        let send = json!({ "id": uuid::Uuid::new_v4().to_string(), "do": "send", "chat": "c1", "text": "/goal ship it", "mode": "ask" });
        assert_eq!(line.ask(send.clone(), Some(&phone)).await["ok"]["how"], "started");
        let mut line = phone.hello(&mac).await;
        assert_eq!(line.ask(send.clone(), Some(&phone)).await["ok"]["how"], "started");
        for _ in 0..210 {
            assert!(line.ask(json!({ "do": "list", "after": "" }), None).await["ok"].is_object());
        }
        assert_eq!(line.ask(send, Some(&phone)).await["ok"]["how"], "started");
        assert_eq!(mac.asked("send"), 1);
    });
}

#[test]
fn a_new_chat_is_signed_names_only_a_project_and_starts_once() {
    many().block_on(async {
        let (mac, phone, other) = (Mac::new(), Phone::new().await, Phone::new().await);
        mac.add(&phone);
        let mut line = phone.hello(&mac).await;
        let start = json!({ "id": uuid::Uuid::new_v4().to_string(), "do": "new", "project": "p1", "text": "Hello" });
        let with = |name: &str, value: Value| { let mut body = start.clone(); body["id"] = Value::Null; body[name] = value; body };
        assert_eq!(line.code(with("project", "p1".into()), None).await, "sign");
        assert_eq!(line.code(with("project", "p1".into()), Some(&other)).await, "sign");
        for (name, value) in [("folder", json!("/tmp")), ("mode", json!("auto")), ("connection", json!("k")), ("chat", json!("c1")), ("project", json!(["p1"])), ("project", json!("p".repeat(101))), ("text", json!(" "))] {
            assert_eq!(line.code(with(name, value), Some(&phone)).await, "bad_request", "{name}");
        }
        assert_eq!(line.code(with("text", "é".repeat(20_001).into()), Some(&phone)).await, "too_big");
        assert_eq!(mac.asked("new"), 0);
        let first = line.ask(start.clone(), Some(&phone)).await;
        let mut line = phone.hello(&mac).await;
        for _ in 0..210 {
            assert!(line.ask(json!({ "do": "projects" }), None).await["ok"].is_object());
        }
        assert_eq!((&line.ask(start.clone(), Some(&phone)).await["ok"], &first["ok"]["chat"]), (&first["ok"], &start["id"]));
        assert_eq!(mac.asked("new"), 1);
    });
}

#[test]
fn a_chat_opened_again_answers_at_once_without_its_old_text() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        mac.add(&phone);
        let mut line = phone.hello(&mac).await;
        let mut after = json!(0);
        for old in [false, true] {
            let asked = std::time::Instant::now();
            line.write(json!({ "body": json!({ "id": uuid::Uuid::new_v4().to_string(), "do": "follow", "chat": "c1", "boot": mac.page.boot(), "after": after }).to_string() })).await;
            let frame = loop {
                let value = line.read().await.unwrap();
                if value["rev"].is_u64() {
                    break value;
                }
            };
            assert!(asked.elapsed() < Duration::from_millis(1000));
            assert_eq!(frame["set"].is_null(), old);
            after = frame["rev"].clone();
        }
    });
}

#[test]
fn a_step_is_allowed_only_with_the_card_that_waits() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        mac.add(&phone);
        let mut line = phone.hello(&mac).await;
        line.ask(json!({ "do": "follow", "chat": "c1", "boot": "", "after": 0 }), None).await;
        let frame = line.read().await.unwrap();
        let card = &frame["base"]["asks"][0];
        assert_eq!((frame["whole"] == true, &frame["set"][0]["text"], card["raw"].is_null()), (true, &json!("Hello"), true));
        let shown = |card: &Value| wire::hex(&wire::sha(format!("{}\n{}\n{}", card["title"].as_str().unwrap(), card["detail"].as_str().unwrap(), card["note"].as_str().unwrap()).as_bytes()));
        let allow = json!({ "do": "answer", "chat": "c1", "ask": "a1", "allow": true, "card": card["card"], "shown": shown(card) });
        let with = |name: &str, value: Value| { let mut body = allow.clone(); body[name] = value; body };
        assert_eq!(line.code(allow.clone(), None).await, "sign");
        assert_eq!(line.code(with("shown", wire::hex(&[0; 32]).into()), Some(&phone)).await, "changed");
        assert_eq!(line.code(with("card", wire::hex(&[0; 32]).into()), Some(&phone)).await, "changed");
        assert_eq!(line.code(with("card", Value::Null), Some(&phone)).await, "bad_request");
        assert_eq!(line.code(with("ask", "a9".into()), Some(&phone)).await, "gone");
        assert_eq!(line.code(with("answers", json!({ "Which?": "One" })), Some(&phone)).await, "bad_request");
        assert_eq!(line.code(json!({ "do": "answer", "chat": "c1", "ask": "q1", "allow": false }), None).await, "sign");
        assert_eq!(line.code(json!({ "do": "answer", "chat": "c1", "ask": "q1", "allow": true }), Some(&phone)).await, "bad_request");
        assert_eq!(mac.asked("answer"), 0);
        assert_eq!(line.code(json!({ "do": "answer", "chat": "c1", "ask": "q1", "allow": true, "answers": { "Which?": "One" } }), Some(&phone)).await, "ok");
        assert_eq!(line.code(json!({ "do": "answer", "chat": "c1", "ask": "q1", "allow": false }), Some(&phone)).await, "ok");
        mac.page.publish(&view("card two", "npm test", "Hello")).unwrap();
        assert_eq!(line.code(allow.clone(), Some(&phone)).await, "changed");
        mac.page.publish(&view("card three", &"x".repeat(12_001), "Hello")).unwrap();
        mac.page.publish(&view("card three", "", "Hello")).unwrap();
        let empty = json!({ "title": "Run a command?", "detail": "", "note": "" });
        let mut closed = with("shown", shown(&empty).into());
        closed["card"] = wire::hex(&wire::sha(b"card three")).into();
        assert_eq!(line.code(closed, Some(&phone)).await, "not_here");
        assert_eq!(line.code(json!({ "do": "answer", "chat": "c1", "ask": "a1", "allow": false }), None).await, "ok");
        mac.page.publish(&view("card one", "npm test", "Hello")).unwrap();
        assert_eq!(line.code(allow, Some(&phone)).await, "ok");
        assert_eq!(lock(&mac.asked).last().unwrap()["raw"], "card one");
    });
}

#[test]
fn a_long_answer_costs_little_and_a_shorter_text_is_set() {
    let relay = Relay::new(Who::Phone);
    relay.known(vec!["c1".into()]);
    let (mut sent, mut after, mut cost, mut shown) = (link::Sent::default(), 0, 0, String::new());
    let text: String = (0..20_000).map(|n| char::from(b'a' + (n % 26) as u8)).collect();
    let mut step = |text: &str| {
        relay.publish(&view("card", "npm test", text)).unwrap();
        let (_, value) = relay.watch(&json!({ "chat": "c1", "boot": relay.boot(), "after": after }), Duration::ZERO);
        after = value["rev"].as_u64().unwrap();
        let frame = sent.frame(value).unwrap_or_default();
        cost += wire::frame(&frame).len();
        for message in frame["set"].as_array().into_iter().flatten() {
            shown = message["text"].as_str().unwrap().into();
        }
        for message in frame["add"].as_array().into_iter().flatten() {
            shown += message["text"].as_str().unwrap();
        }
        assert_eq!(shown, text);
        frame
    };
    for long in (100..=20_000).step_by(100) {
        step(&text[..long]);
    }
    assert!(step("short")["set"].is_array());
    assert!(cost < 60_000, "{cost}");
}

#[test]
fn a_broken_file_starts_nothing_and_stays() {
    let mac = Mac::new();
    let path = lock(&mac.remote.store).path.clone();
    for broken in ["{", r#"{"on":true}"#, r#"{"on":true,"macKey":"","pushKey":"","relays":[],"phones":[]}"#] {
        std::fs::write(&path, broken).unwrap();
        let remote = Remote::new(path.clone(), mac.page, |_| Ok(()), |_| {});
        many().block_on(async { remote.adjust() });
        assert!(remote.state()["broken"].is_string() && lock(&remote.spots).is_empty() && !remote.active());
        assert!(remote.switch(true).is_err() && remote.keep_awake(true).is_err());
        remote.old_phones();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);
        remote.start_over().unwrap();
        assert!(remote.state()["broken"].is_null() && !path.exists());
    }
}

#[test]
fn an_unused_phone_is_reminded_and_then_removed() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        mac.add(&phone);
        let start = now();
        let reminded = || lock(&mac.remote.store).data.as_ref().unwrap().phones[0].reminded_at;
        mac.remote.old_at(start + 9 * store::DAY);
        assert_eq!(reminded(), 0);
        mac.remote.old_at(start + 10 * store::DAY + 1000);
        assert_eq!(reminded(), start + 10 * store::DAY + 1000);
        mac.remote.old_at(start + 10 * store::DAY + 5000);
        assert_eq!(reminded(), start + 10 * store::DAY + 1000);
        let mut line = phone.hello(&mac).await;
        line.ask(json!({ "do": "list", "after": "" }), None).await;
        assert_ne!(reminded(), 0);
        assert!(line.ask(json!({ "do": "renew" }), Some(&phone)).await["ok"]["renewBy"].as_u64().unwrap() >= start + 14 * store::DAY);
        assert_eq!(reminded(), 0);
        mac.remote.old_at(start + 14 * store::DAY + 60_000);
        assert_eq!(line.ended().await, 1);
        assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty());
    });
}

#[test]
fn a_silent_link_ends_and_leaving_removes_the_phone() {
    many().block_on(async {
        let (mac, phone) = (Mac::new(), Phone::new().await);
        mac.add(&phone);
        let quiet = phone.hello(&mac).await;
        let at = Instant::now();
        assert_eq!(quiet.ended().await, 2);
        assert!(at.elapsed() < Duration::from_secs(10));
        let mut line = phone.hello(&mac).await;
        assert_eq!(line.code(json!({ "do": "leave" }), Some(&phone)).await, "ok");
        assert_eq!(line.ended().await, 1);
        assert!(mac.remote.state()["phones"].as_array().unwrap().is_empty());
        let log = std::fs::read_to_string(lock(&mac.remote.store).path.with_file_name("remote.log")).unwrap();
        assert!(log.contains("\"leave\"") && log.contains("silent"));
    });
}
