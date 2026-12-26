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

const RESERVED: [&str; 8] = ["PATH", "HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GIT_", "DYLD_", "LD_"];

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
