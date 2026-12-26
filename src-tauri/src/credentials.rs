use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;

const PREFIX: &str = "alter-keyring:";
const STORE_ERROR: &str =
    "Cannot access the system credential store. Unlock it or check its permissions and try again.";
const WRONG_ORIGIN: &str = "This key belongs to another server. Enter a key for this Base URL.";
const SLOW: &str = "The system credential store did not answer. Look for a question from your system, allow Alter and try again.";
const TOO_LONG: &str = "This is too long for the system credential store of this computer.";
const MISSING_VALUES: &str = "Its saved values are missing from the system credential store. Enter them again in Settings, Connectors.";
pub const CLAUDE: &str = "claude-code://local";
const CONNECTOR: &str = "connector:";
const COMMAND: &str = "connector:command";
static READ: Mutex<Option<HashMap<String, SavedKey>>> = Mutex::new(None);

#[derive(Clone, Serialize, Deserialize)]
struct SavedKey {
    origin: String,
    key: String,
}

fn origin(url: &str) -> Result<String, String> {
    if url == CLAUDE || url == COMMAND {
        return Ok(url.into());
    }
    if let Some(url) = url.strip_prefix(CONNECTOR) {
        return Ok(format!("{CONNECTOR}{}", origin(url)?));
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| WRONG_ORIGIN)?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(WRONG_ORIGIN.into());
    }
    Ok(parsed.origin().ascii_serialization())
}

fn entry(reference: &str) -> Result<Entry, String> {
    let id = reference
        .strip_prefix(PREFIX)
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
        .ok_or("Invalid system key reference. Re-enter the API key.")?;
    Entry::new("com.ejaaz.alter.api", &id.to_string()).map_err(|_| STORE_ERROR.into())
}

fn known<T>(change: impl FnOnce(&mut HashMap<String, SavedKey>) -> T) -> T {
    change(READ.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

fn saved(reference: &str, url: &str) -> Result<String, String> {
    static ASKING: Mutex<()> = Mutex::new(());
    let find = || known(|all| all.get(reference).cloned());
    let key = match find() {
        Some(key) => key,
        None => {
            let _one = ASKING.lock().unwrap_or_else(|e| e.into_inner());
            match find() {
                Some(key) => key,
                None => {
                    let key = load(&entry(reference)?)?;
                    known(|all| all.insert(reference.into(), key.clone()));
                    key
                }
            }
        }
    };
    if key.origin != origin(url)? {
        return Err(WRONG_ORIGIN.into());
    }
    Ok(key.key)
}

fn load(entry: &Entry) -> Result<SavedKey, String> {
    let value = entry.get_password().map_err(|err| match err {
        keyring::Error::NoEntry => {
            "System key missing. Re-enter the API key in Settings → Connections."
        }
        _ => STORE_ERROR,
    })?;
    serde_json::from_str(&value).map_err(|_| STORE_ERROR.into())
}

fn read(entry: &Entry, url: &str) -> Result<String, String> {
    let saved = load(entry)?;
    if saved.origin != origin(url)? {
        return Err(WRONG_ORIGIN.into());
    }
    Ok(saved.key)
}

fn write(entry: &Entry, url: &str, key: String) -> Result<(), String> {
    if key.trim().is_empty() || key.trim().starts_with(PREFIX) {
        return Err("Enter a new API key.".into());
    }
    let saved = SavedKey {
        origin: origin(url)?,
        key,
    };
    entry
        .set_password(&serde_json::to_string(&saved).map_err(|_| STORE_ERROR)?)
        .map_err(|err| if matches!(err, keyring::Error::TooLong(..)) { TOO_LONG } else { STORE_ERROR })?;
    if read(entry, url).as_ref() != Ok(&saved.key) {
        let _ = entry.delete_credential();
        return Err("Could not verify the system key. The connection was not changed.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn store_api_key(url: String, key: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let reference = format!("{PREFIX}{}", uuid::Uuid::new_v4());
        write(&entry(&reference)?, &url, key)?;
        Ok(reference)
    })
    .await
    .map_err(|_| STORE_ERROR)?
}

fn connector_place(url: Option<&str>) -> String {
    url.map_or(COMMAND.into(), |url| format!("{CONNECTOR}{url}"))
}

fn connector_values(reference: &str, place: &str) -> Result<BTreeMap<String, String>, String> {
    let text = saved(reference, place).map_err(|err| match err.as_str() {
        WRONG_ORIGIN => "The address changed. Enter the values again.".into(),
        _ => err,
    })?;
    serde_json::from_str(&text).map_err(|_| STORE_ERROR.into())
}

fn store_values(url: Option<&str>, mut values: BTreeMap<String, String>) -> Result<String, String> {
    let place = connector_place(url);
    for (name, value) in values.iter_mut().filter(|(_, value)| value.starts_with(PREFIX)) {
        *value = connector_values(value, &place)?.remove(name).ok_or(MISSING_VALUES)?;
    }
    let reference = format!("{PREFIX}{}", uuid::Uuid::new_v4());
    write(&entry(&reference)?, &place, serde_json::to_string(&values).map_err(|_| STORE_ERROR)?)?;
    Ok(reference)
}

#[tauri::command]
pub async fn store_connector_values(url: Option<String>, values: BTreeMap<String, String>) -> Result<String, String> {
    in_time(move || store_values(url.as_deref(), values)).await
}

pub fn fill_env(mut env: BTreeMap<String, String>) -> Result<BTreeMap<String, String>, String> {
    for (name, value) in env.iter_mut().filter(|(_, value)| value.starts_with(PREFIX)) {
        *value = connector_values(value, COMMAND)
            .and_then(|mut values| values.remove(name).ok_or_else(|| MISSING_VALUES.into()))
            .map_err(|err| format!("The environment settings of this connection could not be read. {}", err.replace("Settings, Connectors", "Settings, Connections")))?;
    }
    Ok(env)
}

pub fn is_reference(value: &str) -> bool {
    value.starts_with(PREFIX)
}

pub fn plugin_value(reference: &str, place: &str) -> Result<String, String> {
    connector_values(reference, COMMAND)?.remove(place).ok_or_else(|| MISSING_VALUES.into())
}

fn fill(server: &mut serde_json::Value) -> Result<(), String> {
    let place = connector_place(server["url"].as_str());
    for field in ["headers", "env"] {
        for (name, value) in server.get_mut(field).and_then(|v| v.as_object_mut()).into_iter().flatten() {
            if let Some(reference) = value.as_str().filter(|v| v.starts_with(PREFIX)) {
                *value = connector_values(reference, &place)?.remove(name).ok_or(MISSING_VALUES)?.into();
            }
        }
    }
    Ok(())
}

fn fill_all(servers: &mut serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    let mut failed = Vec::new();
    servers.retain(|name, server| match fill(server) {
        Ok(()) => true,
        Err(err) => {
            failed.push(format!("{name} is off for this message. {err}"));
            false
        }
    });
    failed
}

pub async fn fill_connectors(mcp: &mut Option<serde_json::Value>) -> Vec<String> {
    let Some(servers) = mcp.as_ref().filter(|m| m.to_string().contains(PREFIX)).and_then(|m| m.as_object()).cloned() else {
        return Vec::new();
    };
    let kept = servers.iter().filter(|(_, server)| !server.to_string().contains(PREFIX)).map(|(name, server)| (name.clone(), server.clone())).collect();
    let mut servers = servers;
    let (servers, failed) = in_time(move || {
        let failed = fill_all(&mut servers);
        Ok((servers, failed))
    })
    .await
    .unwrap_or_else(|err| (kept, vec![err]));
    *mcp = Some(servers.into());
    failed
}

pub(crate) async fn in_time<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let work = tokio::task::spawn_blocking(work);
    tokio::time::timeout(std::time::Duration::from_secs(120), work).await.map_err(|_| SLOW)?.map_err(|_| STORE_ERROR)?
}

#[tauri::command]
pub async fn delete_api_key(reference: String) -> Result<(), String> {
    known(|all| all.remove(&reference));
    tokio::task::spawn_blocking(move || match entry(&reference)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(STORE_ERROR.into()),
    })
    .await
    .map_err(|_| STORE_ERROR)?
}

pub async fn resolve(key: String, url: &str) -> Result<String, String> {
    if !key.starts_with(PREFIX) {
        return Ok(key);
    }
    let url = url.to_owned();
    in_time(move || saved(&key, &url)).await
}

pub async fn provider(key: String, url: &str) -> Result<(reqwest::Client, String), String> {
    let mut builder = crate::http_builder();
    if key.starts_with(PREFIX) {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    Ok((
        builder.build().map_err(|e| e.to_string())?,
        resolve(key, url).await?,
    ))
}

#[cfg(test)]
pub(crate) mod stand_in {
    use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi};
    use keyring::Error;
    use std::collections::HashMap;
    use std::sync::{Mutex, MutexGuard, Once};

    #[derive(Default)]
    pub struct Store {
        pub items: HashMap<String, Vec<u8>>,
        pub locked: bool,
        pub changes_what_it_saves: bool,
        pub reads: usize,
    }

    static STORE: Mutex<Option<Store>> = Mutex::new(None);
    static TURN: Mutex<()> = Mutex::new(());

    pub fn store<T>(change: impl FnOnce(&mut Store) -> T) -> T {
        change(STORE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Store::default))
    }

    struct Item(String);

    fn refused() -> Error {
        Error::NoStorageAccess("denied".into())
    }

    impl CredentialApi for Item {
        fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
            store(|s| {
                if s.locked {
                    return Err(refused());
                }
                let secret = if s.changes_what_it_saves { &secret[..secret.len() / 2] } else { secret };
                s.items.insert(self.0.clone(), secret.to_vec());
                Ok(())
            })
        }
        fn get_secret(&self) -> keyring::Result<Vec<u8>> {
            store(|s| {
                s.reads += 1;
                if s.locked { Err(refused()) } else { s.items.get(&self.0).cloned().ok_or(Error::NoEntry) }
            })
        }
        fn delete_credential(&self) -> keyring::Result<()> {
            store(|s| if s.locked { Err(refused()) } else { s.items.remove(&self.0).map(|_| ()).ok_or(Error::NoEntry) })
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    struct Builder;

    impl CredentialBuilderApi for Builder {
        fn build(&self, _: Option<&str>, service: &str, user: &str) -> keyring::Result<Box<Credential>> {
            Ok(Box::new(Item(format!("{service}/{user}"))))
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    pub fn forget_and_lock() {
        super::known(|all| all.clear());
        store(|s| s.locked = true);
    }

    pub fn use_it() -> MutexGuard<'static, ()> {
        static ONCE: Once = Once::new();
        let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        ONCE.call_once(|| keyring::set_default_credential_builder(Box::new(Builder)));
        store(|s| *s = Store::default());
        super::known(|all| all.clear());
        turn
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keyring::mock::MockCredential;

    #[test]
    fn key_is_bound_to_destination() {
        let entry = Entry::new_with_credential(Box::new(MockCredential::default()));
        let base = "https://example.test/v1";
        assert!(read(&entry, base).is_err());
        write(&entry, base, "fixture".into()).unwrap();
        assert_eq!(
            read(&entry, "https://EXAMPLE.test:443/v1/chat/completions").unwrap(),
            "fixture"
        );
        for url in [
            "https://evil.test",
            "http://example.test",
            "https://example.test:8080",
            "https://evil.test@example.test",
            CLAUDE,
        ] {
            assert_eq!(read(&entry, url).unwrap_err(), WRONG_ORIGIN);
        }
        write(&entry, CLAUDE, "local fixture".into()).unwrap();
        assert_eq!(read(&entry, CLAUDE).unwrap(), "local fixture");
        assert_eq!(read(&entry, base).unwrap_err(), WRONG_ORIGIN);
        entry.delete_credential().unwrap();
        assert!(read(&entry, CLAUDE).is_err());
    }

    fn values(list: &[(&str, &str)]) -> BTreeMap<String, String> {
        list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn connector_values_stay_out_of_settings_and_reach_only_their_server() {
        let _turn = stand_in::use_it();
        let url = "https://example.test/mcp";
        let first = store_values(Some(url), values(&[("Authorization", "Bearer placeholder"), ("X-Team", "one")])).unwrap();
        let kept = store_values(Some(url), values(&[("Authorization", first.as_str()), ("X-Team", "two")])).unwrap();
        assert_ne!(first, kept);
        let env = store_values(None, values(&[("TOKEN", "placeholder")])).unwrap();
        let mut servers = serde_json::json!({
            "docs": { "url": url, "headers": { "Authorization": kept, "X-Team": kept, "X-Plain": "shown" } },
            "local": { "command": "docs", "args": [], "env": { "TOKEN": env } },
            "moved": { "url": "https://other.test/mcp", "headers": { "Authorization": kept } },
            "renamed": { "command": "docs", "env": { "OTHER": env } },
        });
        let failed = fill_all(servers.as_object_mut().unwrap());
        assert_eq!(servers, serde_json::json!({
            "docs": { "url": url, "headers": { "Authorization": "Bearer placeholder", "X-Team": "two", "X-Plain": "shown" } },
            "local": { "command": "docs", "args": [], "env": { "TOKEN": "placeholder" } },
        }));
        assert_eq!(failed.len(), 2);
        assert!(store_values(Some("https://other.test/mcp"), values(&[("Authorization", kept.as_str())])).is_err());
    }

    #[test]
    fn nothing_is_handed_out_when_the_store_is_locked_or_changes_the_value() {
        let _turn = stand_in::use_it();
        stand_in::store(|s| s.changes_what_it_saves = true);
        assert!(store_values(None, values(&[("TOKEN", "placeholder")])).is_err());
        assert!(stand_in::store(|s| s.items.is_empty()));
        stand_in::store(|s| *s = Default::default());
        let saved = store_values(None, values(&[("TOKEN", "placeholder")])).unwrap();
        known(|all| all.clear());
        stand_in::store(|s| s.locked = true);
        assert!(store_values(None, values(&[("TOKEN", "other")])).is_err());
        assert!(store_values(None, values(&[("TOKEN", saved.as_str())])).is_err());
        let mut servers = serde_json::json!({ "docs": { "command": "docs", "env": { "TOKEN": saved } }, "plain": { "command": "plain" } });
        assert_eq!(fill_all(servers.as_object_mut().unwrap()), [format!("docs is off for this message. {STORE_ERROR}")]);
        assert_eq!(servers, serde_json::json!({ "plain": { "command": "plain" } }));
        stand_in::store(|s| s.locked = false);
        let mut servers = serde_json::json!({ "docs": { "command": "docs", "env": { "TOKEN": saved } } });
        assert!(fill_all(servers.as_object_mut().unwrap()).is_empty());
        assert_eq!(servers["docs"]["env"]["TOKEN"], "placeholder");
    }

    #[test]
    fn the_system_is_asked_once_for_each_key() {
        let _turn = stand_in::use_it();
        let run = |work: std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>>>>| {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(work)
        };
        let base = "https://example.test/v1";
        let reference = run(Box::pin(store_api_key(base.into(), "fixture".into()))).unwrap();
        let before = stand_in::store(|s| s.reads);
        for _ in 0..3 {
            assert_eq!(run(Box::pin(resolve(reference.clone(), base))).unwrap(), "fixture");
        }
        assert_eq!(stand_in::store(|s| s.reads), before + 1);
        assert_eq!(run(Box::pin(resolve(reference.clone(), "https://evil.test"))).unwrap_err(), WRONG_ORIGIN);
        tokio::runtime::Runtime::new().unwrap().block_on(delete_api_key(reference.clone())).unwrap();
        assert!(run(Box::pin(resolve(reference, base))).is_err());
    }
}
