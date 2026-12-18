use keyring::Entry;
use serde::{Deserialize, Serialize};

const PREFIX: &str = "alter-keyring:";
const STORE_ERROR: &str =
    "Cannot access the system credential store. Unlock it or check its permissions and try again.";
const WRONG_ORIGIN: &str = "This key belongs to another server. Enter a key for this Base URL.";
pub const CLAUDE: &str = "claude-code://local";

#[derive(Serialize, Deserialize)]
struct SavedKey {
    origin: String,
    key: String,
}

fn origin(url: &str) -> Result<String, String> {
    if url == CLAUDE {
        return Ok(CLAUDE.into());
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

fn read(entry: &Entry, url: &str) -> Result<String, String> {
    let value = entry.get_password().map_err(|err| match err {
        keyring::Error::NoEntry => {
            "System key missing. Re-enter the API key in Settings → Connections."
        }
        _ => STORE_ERROR,
    })?;
    let saved: SavedKey = serde_json::from_str(&value).map_err(|_| STORE_ERROR)?;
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
        .map_err(|_| STORE_ERROR)?;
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

#[tauri::command]
pub async fn delete_api_key(reference: String) -> Result<(), String> {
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
    tokio::task::spawn_blocking(move || read(&entry(&key)?, &url))
        .await
        .map_err(|_| STORE_ERROR)?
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
}
