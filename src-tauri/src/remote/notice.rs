use super::{lock, now, store, wire, Remote, Told};
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};

const AWAY: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 30 });
const GOOGLE: &str = "https://fcm.googleapis.com/fcm/send/";

pub fn is_push(url: &str) -> bool {
    let token = url.strip_prefix(GOOGLE).unwrap_or_default();
    url.len() <= 1000 && !token.is_empty() && token.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b':'))
}

pub fn pass(key: &SigningKey, at: u64) -> String {
    let part = |value: &str| wire::b64(value.as_bytes());
    let claims = json!({ "aud": "https://fcm.googleapis.com", "exp": at / 1000 + 3600, "sub": "https://github.com/iamejaaz/alter" });
    let signed = format!("{}.{}", part(r#"{"typ":"JWT","alg":"ES256"}"#), part(&claims.to_string()));
    let sig: Signature = key.sign(signed.as_bytes());
    let public = key.verifying_key().to_sec1_point(false);
    format!("vapid t={signed}.{}, k={}", wire::b64(&sig.to_bytes()), wire::b64(public.as_bytes()))
}

#[cfg(any(test, feature = "remote-test"))]
fn place(url: &str) -> String {
    let other = std::env::var("ALTER_TEST_PUSH").unwrap_or_else(|_| "http://127.0.0.1:9/".into());
    format!("{other}{}", url.strip_prefix(GOOGLE).unwrap_or_default())
}

#[cfg(not(any(test, feature = "remote-test")))]
fn place(url: &str) -> String {
    url.into()
}

async fn post(url: &str, key: &SigningKey) -> Result<u16, String> {
    let mut body = wire::random::<302>()?.to_vec();
    body[16..22].copy_from_slice(&[0, 0, 16, 0, 65, 4]);
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let sent = client.post(place(url)).header("Authorization", pass(key, now())).header("TTL", "600").header("Urgency", "high")
        .header("Content-Encoding", "aes128gcm").header("Content-Type", "application/octet-stream").body(body).send().await;
    sent.map(|answer| answer.status().as_u16()).map_err(|e| e.without_url().to_string())
}

impl Remote {
    pub fn set_push(&self, phone: &str, url: &str) -> Result<(), &'static str> {
        if !is_push(url) {
            return Err("bad_request");
        }
        self.save(|data| {
            if let Some(phone) = data.phones.iter_mut().find(|kept| kept.link == phone) {
                phone.push = url.into();
            }
        }).map_err(|_| "failed")
    }

    fn push(self: &Arc<Self>, phone: &str, why: &'static str) {
        let found = {
            let kept = lock(&self.store);
            let Ok(data) = &kept.data else { return };
            if !data.on {
                return;
            }
            data.phone(phone).filter(|phone| is_push(&phone.push)).map(|phone| (phone.name.clone(), phone.push.clone())).zip(data.push())
        };
        let Some(((name, url), key)) = found else { return };
        let remote = self.clone();
        tauri::async_runtime::spawn(async move {
            for wait in [2, 10, 0] {
                let answer = post(&url, &key).await;
                let (done, result) = match &answer {
                    Ok(status) => (*status < 500 && *status != 429, status.to_string()),
                    Err(problem) => (false, problem.clone()),
                };
                remote.log(&name, "notice", "", &format!("{why} {result}"));
                if done || wait == 0 {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
        });
    }

    fn away(&self, chat: &str) -> Vec<String> {
        let live = lock(&self.live);
        let kept = lock(&self.store);
        let Ok(data) = &kept.data else { return Vec::new() };
        data.phones.iter().map(|phone| phone.link.clone()).filter(|link| live.get(link).is_none_or(|live| live.follows.as_deref() != Some(chat))).collect()
    }

    fn push_for(self: &Arc<Self>, chat: &str, why: &'static str) {
        for phone in self.away(chat) {
            lock(&self.pushed).insert(format!("{phone} {chat}"), Instant::now());
            self.push(&phone, why);
        }
    }

    pub fn notice(self: &Arc<Self>, chat: String, ask: bool, here: bool) {
        if !here {
            return self.push_for(&chat, if ask { "a step waits" } else { "a run ended" });
        }
        if !ask {
            return;
        }
        let remote = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(AWAY).await;
            if lock(&remote.waiting).contains(&chat) {
                remote.push_for(&chat, "a step waits");
            }
        });
    }

    pub fn asks(&self, chats: Vec<String>) {
        lock(&self.pushed).retain(|key, _| chats.iter().any(|chat| key.ends_with(&format!(" {chat}"))));
        *lock(&self.waiting) = chats.into_iter().collect();
    }

    pub fn left(self: &Arc<Self>, phone: &str, chat: &str) {
        if lock(&self.waiting).contains(chat) && lock(&self.pushed).insert(format!("{phone} {chat}"), Instant::now()).is_none() {
            self.push(phone, "a step waits");
        }
    }

    pub fn old_phones(self: &Arc<Self>) {
        self.old_at(now());
    }

    pub fn old_at(self: &Arc<Self>, at: u64) {
        let phones = lock(&self.store).data.as_ref().map(|data| data.phones.clone()).unwrap_or_default();
        for phone in phones {
            let idle = at.saturating_sub(phone.signed_at);
            if idle >= store::FORGET {
                let _ = self.remove(&phone.link, "not used for 14 days");
                (self.tell)(Told::Notice(format!("{} was removed from remote control", phone.name), "It was not used for 14 days. You can add it again in Settings, Remote control.".into()));
            } else if idle >= store::REMIND && at.saturating_sub(phone.reminded_at) >= store::DAY {
                let _ = self.save(|data| {
                    if let Some(kept) = data.phones.iter_mut().find(|kept| kept.link == phone.link) {
                        kept.reminded_at = at;
                    }
                });
                self.push(&phone.link, "keep this phone");
            }
        }
    }
}
