use super::wire;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const RELAYS: [&str; 2] = ["https://aps1-1.relay.n0.iroh.link./", "https://euc1-1.relay.n0.iroh.link./"];
pub const DAY: u64 = 24 * 60 * 60 * 1000;
pub const REMIND: u64 = 10 * DAY;
pub const FORGET: u64 = 14 * DAY;
pub const PHONES: usize = 10;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Phone {
    pub name: String,
    pub link: String,
    pub sign: String,
    #[serde(default)]
    pub push: String,
    pub paired_at: u64,
    pub signed_at: u64,
    #[serde(default)]
    pub seen_at: u64,
    #[serde(default)]
    pub reminded_at: u64,
    pub v: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Data {
    pub on: bool,
    pub mac_key: String,
    pub push_key: String,
    pub relays: Vec<String>,
    #[serde(default)]
    pub awake: bool,
    pub phones: Vec<Phone>,
}

impl Data {
    fn new() -> Result<Self, String> {
        let mut push = wire::random::<32>()?;
        while p256::ecdsa::SigningKey::from_slice(&push).is_err() {
            push = wire::random()?;
        }
        Ok(Data {
            on: false,
            mac_key: wire::b64(&wire::random::<32>()?),
            push_key: wire::b64(&push),
            relays: RELAYS.map(String::from).to_vec(),
            awake: false,
            phones: Vec::new(),
        })
    }

    fn check(&self) -> Result<(), String> {
        let key = |text: &str| wire::unb64(text).filter(|key| key.len() == 32);
        key(&self.mac_key).ok_or("macKey")?;
        key(&self.push_key).filter(|key| p256::ecdsa::SigningKey::from_slice(key).is_ok()).ok_or("pushKey")?;
        if self.relays.is_empty() || self.relays.iter().any(|relay| !is_relay(relay)) {
            return Err("relays".into());
        }
        for phone in &self.phones {
            if phone.link.len() != 64 || phone.link.parse::<iroh::EndpointId>().is_err() || !wire::unb64(&phone.sign).is_some_and(|key| wire::is_sign_key(&key)) {
                return Err("phones".into());
            }
        }
        Ok(())
    }

    pub fn mac(&self) -> iroh::SecretKey {
        let mut key = [0; 32];
        key.copy_from_slice(&wire::unb64(&self.mac_key).unwrap_or_default());
        iroh::SecretKey::from_bytes(&key)
    }

    pub fn push(&self) -> Option<p256::ecdsa::SigningKey> {
        p256::ecdsa::SigningKey::from_slice(&wire::unb64(&self.push_key)?).ok()
    }

    pub fn push_public(&self) -> String {
        self.push().map(|key| wire::b64(key.verifying_key().to_sec1_point(false).as_bytes())).unwrap_or_default()
    }

    pub fn phone(&self, link: &str) -> Option<&Phone> {
        self.phones.iter().find(|phone| phone.link == link)
    }

    pub fn add(&mut self, phone: Phone) {
        self.phones.retain(|old| old.link != phone.link && old.sign != phone.sign);
        self.phones.push(phone);
        self.on = true;
    }
}

pub fn is_relay(relay: &str) -> bool {
    relay.len() <= 300 && reqwest::Url::parse(relay).is_ok_and(|url| url.scheme() == "https" && url.has_host() && url.username().is_empty() && url.password().is_none() && url.query().is_none())
        && relay.parse::<iroh::RelayUrl>().is_ok()
}

pub struct Store {
    pub path: PathBuf,
    pub data: Result<Data, String>,
}

fn load(path: &Path) -> Result<Data, String> {
    let text = match std::fs::read(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Data::new(),
        Err(e) => return Err(e.to_string()),
    };
    let data: Data = serde_json::from_slice(&text).map_err(|e| e.to_string())?;
    data.check().map_err(|field| format!("{field} is not valid"))?;
    Ok(data)
}

impl Store {
    pub fn open(path: PathBuf) -> Self {
        let data = load(&path);
        Store { path, data }
    }

    pub fn change<T>(&mut self, change: impl FnOnce(&mut Data) -> T) -> Result<T, String> {
        let mut next = self.data.clone()?;
        let out = change(&mut next);
        let text = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        crate::replace_storage_file(&self.path, &text)?;
        self.data = Ok(next);
        Ok(out)
    }

    pub fn start_over(&mut self) -> Result<(), String> {
        if self.path.exists() {
            let aside = self.path.with_file_name(format!("remote.json.{}", super::now()));
            std::fs::rename(&self.path, aside).map_err(|e| e.to_string())?;
        }
        self.data = Data::new();
        Ok(())
    }
}
