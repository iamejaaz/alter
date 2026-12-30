use super::{link, lock, now, store, wire, Remote, Told};
use iroh::endpoint::{Connection, ConnectionError, SendStream};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use tokio::time::timeout;

const SHOWN: u64 = 2 * 60 * 1000;
const SAVED: Duration = Duration::from_secs(15);
const TRIES: u32 = 20;
const NAME: usize = 40;

type Done = oneshot::Sender<Result<(), &'static str>>;

pub enum Stage {
    Waiting,
    Code(Vec<String>),
    Talking,
    Number { name: String, number: String, done: Done },
    Checking(String),
    Done(String),
    Failed(&'static str),
}

pub struct Pairing {
    id: u64,
    secret: [u8; 32],
    until: u64,
    tries: u32,
    burned: bool,
    #[cfg(any(test, feature = "remote-test"))]
    pub text: String,
    pub stage: Stage,
}

impl Pairing {
    pub fn open(&self) -> bool {
        !matches!(self.stage, Stage::Waiting) && now() < self.until || matches!(self.stage, Stage::Waiting)
    }

    pub fn shown(&self) -> Value {
        match &self.stage {
            Stage::Waiting => json!({ "stage": "waiting" }),
            Stage::Code(qr) => json!({ "stage": "code", "qr": qr, "until": self.until }),
            Stage::Talking => json!({ "stage": "talking" }),
            Stage::Number { name, .. } => json!({ "stage": "number", "name": name, "until": self.until }),
            Stage::Checking(name) => json!({ "stage": "checking", "name": name }),
            Stage::Done(name) => json!({ "stage": "done", "name": name }),
            Stage::Failed(code) => json!({ "stage": "failed", "code": code }),
        }
    }
}

fn clean(name: &str) -> String {
    let name = crate::link_draft::visible(name);
    let name: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME).collect();
    if name.trim().is_empty() { "Phone".into() } else { name.trim().into() }
}

async fn part(recv: &mut iroh::endpoint::RecvStream, names: &[&str], wait: Duration) -> Result<Value, &'static str> {
    let value = timeout(wait, wire::read(recv, 4096, || {})).await.map_err(|_| "expired")??;
    if wire::only(&value, names) { Ok(value) } else { Err("bad_request") }
}

async fn end(conn: &Connection, send: &mut SendStream, last: Value) {
    let _ = wire::write(send, &last).await;
    let _ = send.finish();
    let _ = timeout(Duration::from_secs(3), send.stopped()).await;
    conn.close(link::ENDED, b"");
}

impl Remote {
    pub async fn show_code(self: &Arc<Self>) -> Result<(), String> {
        let relays = lock(&self.store).data.as_ref().map_err(Clone::clone)?.relays.clone();
        if lock(&self.store).data.as_ref().is_ok_and(|data| data.phones.len() >= store::PHONES) {
            return Err("Ten phones are on the list. Remove one first.".into());
        }
        self.cancel();
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let secret = wire::random::<32>()?;
        *lock(&self.pairing) = Some(Pairing {
            id, secret, until: 0, tries: 0, burned: false, stage: Stage::Waiting,
            #[cfg(any(test, feature = "remote-test"))]
            text: String::new(),
        });
        let mut news = self.ready.subscribe();
        self.adjust();
        self.changed();
        let up = || relays.iter().find(|relay| lock(&self.spots).get(*relay).is_some_and(|spot| spot.up == Some(true))).cloned();
        let relay = timeout(Duration::from_secs(12), async {
            loop {
                if let Some(relay) = up() {
                    return relay;
                }
                let _ = news.changed().await;
            }
        }).await;
        let Ok(relay) = relay else {
            self.fail(id, "offline");
            return Ok(());
        };
        let mac = lock(&self.store).data.as_ref().map_err(Clone::clone)?.mac().public();
        let text = format!("alter1|{}|{}|{relay}", wire::b64(mac.as_bytes()), wire::b64(&secret));
        {
            let mut pairing = lock(&self.pairing);
            let Some(pairing) = pairing.as_mut().filter(|pairing| pairing.id == id) else { return Ok(()) };
            pairing.stage = Stage::Code(super::qr(&text));
            pairing.until = now() + SHOWN;
            #[cfg(any(test, feature = "remote-test"))]
            {
                pairing.text = text;
            }
        }
        self.adjust();
        self.changed();
        let remote = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(SHOWN)).await;
            let shown = lock(&remote.pairing).as_ref().is_some_and(|pairing| pairing.id == id && matches!(pairing.stage, Stage::Code(_)));
            if shown {
                remote.fail(id, "expired");
            }
        });
        Ok(())
    }

    fn fail(self: &Arc<Self>, id: u64, code: &'static str) {
        {
            let mut pairing = lock(&self.pairing);
            let Some(pairing) = pairing.as_mut().filter(|pairing| pairing.id == id && !matches!(pairing.stage, Stage::Done(_) | Stage::Failed(_))) else { return };
            pairing.stage = Stage::Failed(code);
            pairing.burned = true;
        }
        self.log("", "pair", "", code);
        self.adjust();
        self.changed();
    }

    pub fn checking(&self, id: Option<u64>) -> bool {
        lock(&self.pairing).as_ref().is_some_and(|pairing| id.is_none_or(|id| pairing.id == id) && matches!(pairing.stage, Stage::Checking(_)))
    }

    pub fn cancel(self: &Arc<Self>) {
        let old = lock(&self.pairing).take();
        if let Some(Pairing { stage: Stage::Number { done, .. }, .. }) = old {
            let _ = done.send(Err("cancelled"));
        }
        self.adjust();
        self.changed();
    }

    pub fn confirm(self: &Arc<Self>, typed: &str) -> Result<(), String> {
        let typed: String = typed.chars().filter(|c| !c.is_whitespace()).collect();
        if typed.len() != 6 || !typed.bytes().all(|c| c.is_ascii_digit()) {
            return Err("Type all 6 digits.".into());
        }
        let (id, name, number, done) = {
            let mut pairing = lock(&self.pairing);
            let Some(pairing) = pairing.as_mut().filter(|pairing| matches!(pairing.stage, Stage::Number { .. })) else {
                return Err("This took too long. Show a new code.".into());
            };
            let Stage::Number { name, number, done } = std::mem::replace(&mut pairing.stage, Stage::Talking) else { return Ok(()) };
            pairing.stage = Stage::Checking(name.clone());
            (pairing.id, name, number, done)
        };
        self.changed();
        let code = if !wire::same(number.as_bytes(), typed.as_bytes()) {
            Some("wrong_number")
        } else {
            (self.owner)(&format!("let {name} control Alter")).err().map(|_| "cancelled")
        };
        let code = if self.checking(Some(id)) { code } else { Some("cancelled") };
        if done.send(code.map_or(Ok(()), Err)).is_err() {
            self.fail(id, "lost");
        } else if let Some(code) = code {
            self.fail(id, code);
        }
        Ok(())
    }

    pub async fn pair(self: Arc<Self>, conn: Connection, phone: String) {
        let Ok(Ok((mut send, mut recv))) = timeout(Duration::from_secs(5), conn.accept_bi()).await else {
            return conn.close(link::ENDED, b"");
        };
        let first = part(&mut recv, &["v", "secret", "name", "signKey"], Duration::from_secs(5)).await;
        let secret = first.as_ref().ok().and_then(|first| wire::exact::<32>(&first["secret"])).unwrap_or_default();
        let (id, good) = {
            let mut open = lock(&self.pairing);
            let Some(pairing) = open.as_mut().filter(|pairing| pairing.open()) else {
                return conn.close(link::ENDED, b"");
            };
            (pairing.id, wire::same(&pairing.secret, &secret))
        };
        if !good {
            conn.close(link::ENDED, b"");
            let spent = {
                let mut open = lock(&self.pairing);
                match open.as_mut().filter(|pairing| pairing.id == id && matches!(pairing.stage, Stage::Code(_))) {
                    Some(pairing) => {
                        pairing.tries += 1;
                        pairing.tries >= TRIES
                    }
                    None => false,
                }
            };
            if spent {
                self.fail(id, "tries");
            }
            return;
        }
        let first = first.unwrap_or_default();
        let sign = first["signKey"].as_str().and_then(wire::unb64).filter(|key| wire::is_sign_key(key));
        let used = {
            let mut open = lock(&self.pairing);
            let Some(pairing) = open.as_mut().filter(|pairing| pairing.id == id) else {
                return conn.close(link::ENDED, b"");
            };
            let used = std::mem::replace(&mut pairing.burned, true);
            if !used {
                pairing.stage = Stage::Talking;
                pairing.until = now() + SHOWN;
            }
            used
        };
        if used {
            return end(&conn, &mut send, wire::refuse("used")).await;
        }
        self.changed();
        let name = clean(first["name"].as_str().unwrap_or_default());
        let (mut told, mut added) = (false, false);
        let talked = async {
            let sign = sign.ok_or("bad_request")?;
            if first["v"].as_u64().is_none_or(|v| v < 1) {
                return Err("versions");
            }
            let mac = lock(&self.store).data.as_ref().map(|data| data.mac().public()).map_err(|_| "failed")?;
            let mine = wire::random::<32>().map_err(|_| "failed")?;
            wire::write(&mut send, &json!({ "commit": wire::b64(&wire::sha(&mine)) })).await.map_err(|_| "lost")?;
            let theirs = part(&mut recv, &["nP"], Duration::from_secs(30)).await?;
            let theirs = wire::exact::<32>(&theirs["nP"]).ok_or("bad_request")?;
            wire::write(&mut send, &json!({ "nM": wire::b64(&mine) })).await.map_err(|_| "lost")?;
            let transcript = wire::transcript(mac.as_bytes(), conn.remote_id().as_bytes(), &sign, &secret, &mine, &theirs);
            let signed = part(&mut recv, &["sig"], Duration::from_millis(SHOWN)).await?;
            if !wire::verify(&sign, &transcript, signed["sig"].as_str().unwrap_or_default()) {
                return Err("bad_request");
            }
            let (done, answer) = oneshot::channel();
            {
                let mut open = lock(&self.pairing);
                let pairing = open.as_mut().filter(|pairing| pairing.id == id && matches!(pairing.stage, Stage::Talking)).ok_or("cancelled")?;
                pairing.stage = Stage::Number { name: name.clone(), number: wire::number(&transcript), done };
                pairing.until = now() + SHOWN;
            }
            self.changed();
            tokio::select! {
                answer = answer => answer.unwrap_or(Err("cancelled"))?,
                _ = conn.closed() => return Err("lost"),
                _ = tokio::time::sleep(Duration::from_millis(SHOWN)) => return Err("expired"),
            }
            let at = now();
            let phone = store::Phone {
                name: name.clone(), link: phone.clone(), sign: wire::b64(&sign), push: String::new(), paired_at: at, signed_at: at, seen_at: at, reminded_at: 0, v: 1,
            };
            let answer = lock(&self.store).data.as_ref().map(|data| json!({ "ok": true, "v": 1, "relays": data.relays, "pushKey": data.push_public() })).map_err(|_| "failed")?;
            let answer = with(answer, "mac", super::mac_name().into());
            told = true;
            wire::write(&mut send, &answer).await.map_err(|_| "lost")?;
            let saved = part(&mut recv, &["saved"], SAVED).await.map_err(|_| "lost")?;
            if saved["saved"] != true {
                return Err("lost");
            }
            if !self.checking(Some(id)) {
                return Err("cancelled");
            }
            self.save(|data| data.add(phone)).map_err(|_| "failed")?;
            added = true;
            let mut open = lock(&self.pairing);
            let pairing = open.as_mut().filter(|pairing| pairing.id == id && matches!(pairing.stage, Stage::Checking(_))).ok_or("cancelled")?;
            pairing.stage = Stage::Done(name.clone());
            pairing.until = now() + SHOWN;
            Ok(())
        }.await;
        if let Err(code) = talked {
            if added {
                let _ = self.remove(&phone, "not saved on the phone");
            } else if told {
                let _ = self.save(|data| data.on |= data.phones.is_empty());
                *lock(&self.removed) = Some(Instant::now());
                self.adjust();
            }
            let quit = matches!(conn.close_reason(), Some(ConnectionError::ApplicationClosed(closed)) if closed.error_code == link::QUIT);
            let code = if quit { "quit" } else { code };
            self.fail(id, code);
            return end(&conn, &mut send, wire::refuse(code)).await;
        }
        self.log(&name, "pair", "", "ok");
        self.adjust();
        self.changed();
        (self.tell)(Told::Notice(format!("{name} can now control Alter"), "If this was not you, open Settings, Remote control and remove it.".into()));
        let last = part(&mut recv, &["push"], Duration::from_secs(60)).await;
        let last = match last {
            Ok(value) => match self.set_push(&phone, value["push"].as_str().unwrap_or_default()) {
                Ok(()) => json!({ "ok": true }),
                Err(code) => wire::refuse(code),
            },
            Err(_) => return conn.close(link::ENDED, b""),
        };
        end(&conn, &mut send, last).await;
    }
}

pub fn with(mut value: Value, name: &str, field: Value) -> Value {
    value[name] = field;
    value
}
