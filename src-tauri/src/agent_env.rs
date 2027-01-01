use crate::profiles::Profile;
use std::collections::BTreeMap;
use std::sync::Mutex;

type Values = BTreeMap<String, String>;

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    codex: bool,
    alter_profile: Profile,
    api_key: bool,
    env: Values,
}

static SETUPS: Mutex<Vec<Setup>> = Mutex::new(Vec::new());

const RESERVED: [&str; 9] = ["PATH", "HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_REMOTE_MEMORY_DIR", "CODEX_HOME", "GIT_", "DYLD_", "LD_"];

fn reserved(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    RESERVED.iter().any(|own| if own.ends_with('_') { name.starts_with(own) } else { name == *own })
}

#[tauri::command]
pub fn set_agent_env(setups: Vec<Setup>) {
    *SETUPS.lock().unwrap_or_else(|e| e.into_inner()) = setups;
}

fn saved(codex: bool, alter_profile: Profile, api_key: bool) -> Values {
    let setups = SETUPS.lock().unwrap_or_else(|e| e.into_inner());
    let found = setups.iter().find(|s| s.codex == codex && s.alter_profile == alter_profile && s.api_key == api_key);
    found.map(|s| s.env.iter().filter(|(name, _)| !reserved(name)).map(|(n, v)| (n.clone(), v.clone())).collect()).unwrap_or_default()
}

pub fn key(codex: bool, alter_profile: Profile, api_key: bool) -> String {
    let env = saved(codex, alter_profile, api_key);
    if env.is_empty() { String::new() } else { format!("{env:?}") }
}

pub async fn ready(codex: bool, alter_profile: Profile, api_key: bool) -> Result<(), String> {
    crate::plugin_page::ready().await;
    let env = saved(codex, alter_profile, api_key);
    crate::credentials::in_time(move || crate::credentials::fill_env(env)).await.map(|_| ())
}

pub fn apply(cmd: &mut std::process::Command, codex: bool, alter_profile: Profile, api_key: bool) -> Result<(), String> {
    cmd.envs(crate::credentials::fill_env(saved(codex, alter_profile, api_key))?);
    Ok(())
}

#[tauri::command]
pub async fn claude_reachable(alter_profile: Option<Profile>, api_key: bool) -> bool {
    let profile = alter_profile.unwrap_or_default();
    let env = saved(false, profile, api_key);
    let mut env = crate::credentials::in_time(move || crate::credentials::fill_env(env)).await.unwrap_or_default();
    env.extend(claude_settings(&settings_file(profile)));
    let value = |name: &str| env.get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|value| !value.is_empty());
    let base = env.get("ANTHROPIC_BASE_URL").cloned().or_else(|| value("ANTHROPIC_BASE_URL").filter(|_| !profile.own()));
    let except = ["no_proxy", "NO_PROXY"].into_iter().find_map(value).and_then(|hosts| reqwest::NoProxy::from_string(&hosts));
    let proxy = ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"].into_iter().find_map(value)
        .and_then(|url| reqwest::Proxy::https(url).ok()).map(|proxy| proxy.no_proxy(except));
    answers(base.as_deref().unwrap_or("https://api.anthropic.com"), proxy).await
}

fn settings_file(profile: Profile) -> std::path::PathBuf {
    let home = || std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(|home| std::path::PathBuf::from(home).join(".claude"));
    let folder = if profile.own() { Some(profile.folder("claude")) } else { std::env::var_os("CLAUDE_CONFIG_DIR").map(Into::into).or_else(home) };
    folder.unwrap_or_default().join("settings.json")
}

fn claude_settings(file: &std::path::Path) -> Values {
    let settings: serde_json::Value = std::fs::read(file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    settings["env"].as_object().into_iter().flatten().filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_string()))).collect()
}

fn no_answer(error: &reqwest::Error) -> bool {
    let mut cause: Option<&dyn std::error::Error> = Some(error);
    while let Some(error) = cause {
        if error.to_string().contains("certificate") {
            return false;
        }
        cause = error.source();
    }
    !error.is_builder()
}

async fn answers(url: &str, proxy: Option<reqwest::Proxy>) -> bool {
    let client = crate::http_builder().redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(5));
    let client = match proxy {
        Some(proxy) => client.proxy(proxy),
        None if url.starts_with("http:") => client.no_proxy(),
        None => client,
    };
    match client.build() {
        Ok(client) => !matches!(client.head(url).send().await, Err(e) if no_answer(&e)),
        Err(_) => true,
    }
}

#[test]
fn a_server_that_refuses_still_counts_as_reached() {
    use std::io::{Read, Write};
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", server.local_addr().unwrap());
    std::thread::spawn(move || {
        let (mut stream, _) = server.accept().unwrap();
        let _ = stream.read(&mut [0; 1024]);
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    });
    let run = tokio::runtime::Runtime::new().unwrap();
    assert!(run.block_on(answers(&url, None)));
    assert!(!run.block_on(answers(&url, None)));
}

#[test]
fn settings_reach_only_the_account_they_belong_to() {
    let _turn = crate::credentials::stand_in::use_it();
    let own: Profile = serde_json::from_str("7").unwrap();
    let secret = tokio::runtime::Runtime::new().unwrap()
        .block_on(crate::credentials::store_connector_values(None, BTreeMap::from([("ANTHROPIC_AUTH_TOKEN".into(), "placeholder".into())])))
        .unwrap();
    let list = serde_json::json!([{ "codex": false, "alterProfile": 7, "apiKey": false, "env": {
        "ANTHROPIC_BASE_URL": "https://router.example.com", "ANTHROPIC_AUTH_TOKEN": secret, "Path": "/tmp", "GIT_CONFIG_COUNT": "0", "CLAUDE_CONFIG_DIR": "/tmp",
    } }]);
    set_agent_env(serde_json::from_value(list).unwrap());
    let env = |codex: bool, profile: Profile, api_key: bool| {
        let mut cmd = std::process::Command::new("claude");
        apply(&mut cmd, codex, profile, api_key).map(|_| {
            cmd.get_envs().map(|(k, v)| (k.to_string_lossy().into_owned(), v.unwrap().to_string_lossy().into_owned())).collect::<Vec<_>>()
        })
    };
    let expected = [("ANTHROPIC_AUTH_TOKEN", "placeholder"), ("ANTHROPIC_BASE_URL", "https://router.example.com")];
    assert_eq!(env(false, own, false).unwrap(), expected.map(|(k, v)| (k.to_string(), v.to_string())));
    for (codex, profile, api_key) in [(true, own, false), (false, Profile::default(), false), (false, own, true)] {
        assert!(env(codex, profile, api_key).unwrap().is_empty());
        assert!(key(codex, profile, api_key).is_empty());
    }
    assert!(!key(false, own, false).contains("placeholder"));
    crate::credentials::stand_in::forget_and_lock();
    assert!(env(false, own, false).is_err());
    set_agent_env(Vec::new());
}
