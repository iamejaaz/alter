use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub type Values = BTreeMap<String, BTreeMap<String, String>>;

const SHARED: [&str; 7] = [
    "ALTER_REPRO_DEVELOP", "ALTER_REPRO_VERSION_16", "ALTER_REPRO_VERSION_15",
    "MYSQL_ROOT_PASSWORD", "FRAPPE_SITE", "FRAPPE_API_KEY", "FRAPPE_API_SECRET",
];
const KINDS: [&str; 5] = ["text", "secret", "folder", "switch", "choice"];

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct Choice {
    value: String,
    label: String,
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct Field {
    pub key: String,
    label: String,
    #[serde(rename = "type")]
    kind: String,
    description: String,
    placeholder: String,
    options: Vec<Choice>,
    pub env: String,
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct Section {
    title: String,
    description: String,
    import: bool,
    pub fields: Vec<Field>,
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct Page {
    title: String,
    description: String,
    pub sections: Vec<Section>,
}

pub(crate) fn text(value: &serde_json::Value, max: usize) -> String {
    value.as_str().unwrap_or_default().trim().chars().filter(|c| !c.is_control()).take(max).collect()
}

fn or(first: String, second: &str) -> String {
    if first.is_empty() { second.to_string() } else { first }
}

fn capitals(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '_' }).collect()
}

pub(crate) fn valid_key(key: &str) -> bool {
    key.len() <= 40 && key.starts_with(|c: char| c.is_ascii_lowercase()) && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub fn env_name(plugin: &str, key: &str) -> String {
    format!("PLUGIN_{}_{}", capitals(plugin), capitals(key))
}

pub fn read(manifest: &serde_json::Value, plugin: &str, title: &str, official: bool) -> Option<Page> {
    let page = manifest.get("settings")?;
    let mut keys = HashSet::new();
    let mut names = HashSet::new();
    let mut sections = Vec::new();
    for section in page["sections"].as_array()?.iter().take(20) {
        let mut fields = Vec::new();
        for field in section["fields"].as_array().into_iter().flatten().take(40) {
            let key = field["key"].as_str().unwrap_or_default().to_string();
            let kind = field["type"].as_str().unwrap_or("text").to_string();
            if !valid_key(&key) || !KINDS.contains(&kind.as_str()) {
                continue;
            }
            let options: Vec<Choice> = field["options"].as_array().into_iter().flatten().take(50).filter_map(|option| {
                let value = text(&option["value"], 200);
                (!value.is_empty()).then(|| Choice { label: or(text(&option["label"], 80), &value), value })
            }).collect();
            let env = field["env"].as_str().filter(|name| official && SHARED.contains(name)).map_or_else(|| env_name(plugin, &key), str::to_string);
            if (kind == "choice" && options.is_empty()) || keys.contains(&key) || !names.insert(env.clone()) {
                continue;
            }
            keys.insert(key.clone());
            fields.push(Field {
                label: or(text(&field["label"], 80), &key),
                description: text(&field["description"], 300),
                placeholder: text(&field["placeholder"], 120),
                key, kind, options, env,
            });
        }
        if !fields.is_empty() {
            sections.push(Section {
                title: text(&section["title"], 80),
                description: text(&section["description"], 400),
                import: official && section["import"] == "frappectl",
                fields,
            });
        }
    }
    (!sections.is_empty()).then(|| Page { title: or(text(&page["title"], 40), title), description: text(&page["description"], 400), sections })
}

#[derive(Debug, PartialEq)]
struct Entry {
    env: String,
    place: String,
    value: String,
}

fn entries(pages: &BTreeMap<String, Page>, values: &Values) -> Vec<Entry> {
    let mut used = HashSet::new();
    let mut list = Vec::new();
    for (plugin, page) in pages {
        let Some(saved) = values.get(plugin) else { continue };
        for field in page.sections.iter().flat_map(|section| &section.fields) {
            let Some(value) = saved.get(&field.key).filter(|value| !value.trim().is_empty() && !value.contains('\0')) else { continue };
            if used.insert(field.env.clone()) {
                list.push(Entry { env: field.env.clone(), place: format!("{plugin}/{}", field.key), value: value.clone() });
            }
        }
    }
    list
}

#[derive(Default)]
struct Shown {
    before: BTreeMap<String, Option<std::ffi::OsString>>,
    now: BTreeMap<String, String>,
}

static SHOWN: Mutex<Shown> = Mutex::new(Shown { before: BTreeMap::new(), now: BTreeMap::new() });
static ASKED: AtomicU64 = AtomicU64::new(0);
static DONE: AtomicU64 = AtomicU64::new(0);
static CHANGES: AtomicU64 = AtomicU64::new(0);

fn shown() -> std::sync::MutexGuard<'static, Shown> {
    SHOWN.lock().unwrap_or_else(|e| e.into_inner())
}

fn show(shown: &mut Shown, next: BTreeMap<String, String>) {
    if shown.now == next {
        return;
    }
    let gone: Vec<String> = shown.before.keys().filter(|name| !next.contains_key(*name)).cloned().collect();
    for name in gone {
        match shown.before.remove(&name).flatten() {
            Some(old) => std::env::set_var(&name, old),
            None => std::env::remove_var(&name),
        }
    }
    for (name, value) in &next {
        shown.before.entry(name.clone()).or_insert_with(|| std::env::var_os(name));
        std::env::set_var(name, value);
    }
    shown.now = next;
    CHANGES.fetch_add(1, SeqCst);
}

pub fn exports() -> String {
    shown().now.iter().map(|(name, value)| format!("export {name}='{}'\n", value.replace('\'', "'\\''"))).collect()
}

pub fn hide(cmd: &mut std::process::Command) {
    for name in SHARED {
        cmd.env_remove(name);
    }
    for (name, _) in std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("PLUGIN_")) {
        cmd.env_remove(name);
    }
}

pub fn key() -> String {
    format!("plugins:{}", CHANGES.load(SeqCst))
}

pub struct Finish(u64);

pub fn turn() -> Finish {
    Finish(ASKED.fetch_add(1, SeqCst) + 1)
}

impl Drop for Finish {
    fn drop(&mut self) {
        DONE.fetch_max(self.0, SeqCst);
    }
}

pub async fn set(turn: Finish, pages: BTreeMap<String, Page>, values: Values, own: BTreeMap<String, String>) -> Vec<String> {
    let (secrets, plain): (Vec<Entry>, Vec<Entry>) = entries(&pages, &values).into_iter().partition(|entry| crate::credentials::is_reference(&entry.value));
    let mut next: BTreeMap<String, String> = own.into_iter().filter(|(_, value)| !value.is_empty() && !value.contains('\0')).collect();
    next.extend(plain.into_iter().map(|entry| (entry.env, entry.value)));
    {
        let mut shown = shown();
        if ASKED.load(SeqCst) == turn.0 {
            let mut first = next.clone();
            for entry in &secrets {
                if let Some(value) = shown.now.get(&entry.env) {
                    first.insert(entry.env.clone(), value.clone());
                }
            }
            show(&mut shown, first);
        }
    }
    if secrets.is_empty() {
        return Vec::new();
    }
    let places: Vec<String> = secrets.iter().map(|entry| entry.place.clone()).collect();
    let read = crate::credentials::in_time(move || {
        Ok(secrets.into_iter().map(|entry| (crate::credentials::plugin_value(&entry.value, &entry.place), entry)).collect::<Vec<_>>())
    }).await;
    let Ok(read) = read else { return places };
    let mut failed = Vec::new();
    for (value, entry) in read {
        match value {
            Ok(value) if !value.contains('\0') => { next.insert(entry.env, value); }
            _ => {
                next.remove(&entry.env);
                failed.push(entry.place);
            }
        }
    }
    let mut shown = shown();
    if ASKED.load(SeqCst) == turn.0 {
        show(&mut shown, next);
    }
    failed
}

fn waiting(asked: u64, since: Instant) -> bool {
    DONE.load(SeqCst) < asked && since.elapsed() < Duration::from_secs(125)
}

pub async fn ready() {
    let (asked, since) = (ASKED.load(SeqCst), Instant::now());
    while waiting(asked, since) {
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

pub fn wait() {
    let (asked, since) = (ASKED.load(SeqCst), Instant::now());
    while waiting(asked, since) {
        std::thread::sleep(Duration::from_millis(40));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(settings: serde_json::Value, plugin: &str, official: bool) -> Option<Page> {
        read(&serde_json::json!({ "settings": settings }), plugin, "Example", official)
    }

    fn values(plugin: &str, list: &[(&str, &str)]) -> Values {
        BTreeMap::from([(plugin.to_string(), list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())])
    }

    #[test]
    fn a_page_keeps_only_what_alter_can_draw() {
        let fields = serde_json::json!([
            { "key": "site", "env": "PATH" }, { "key": "token", "type": "secret", "env": "FRAPPE_API_KEY" },
            { "key": "A B" }, { "key": "x;y" }, { "key": "site" }, { "key": "run", "type": "script" }, { "key": "level", "type": "choice" },
        ]);
        let settings = serde_json::json!({ "sections": [{ "import": "frappectl", "fields": fields }, { "fields": [] }] });
        let names = |official| {
            let page = page(settings.clone(), "my-plugin.x", official).unwrap();
            assert_eq!((page.title.as_str(), page.sections.len(), page.sections[0].import), ("Example", 1, official));
            page.sections[0].fields.iter().map(|f| f.env.clone()).collect::<Vec<_>>()
        };
        assert_eq!(names(false), ["PLUGIN_MY_PLUGIN_X_SITE", "PLUGIN_MY_PLUGIN_X_TOKEN"]);
        assert_eq!(names(true), ["PLUGIN_MY_PLUGIN_X_SITE", "FRAPPE_API_KEY"]);
        assert!(page(serde_json::json!({ "sections": [] }), "a", false).is_none());
        assert!(page(serde_json::json!("text"), "a", false).is_none());
    }

    #[test]
    fn values_reach_the_environment_and_leave_it_again() {
        let _turn = crate::credentials::stand_in::use_it();
        let run = tokio::runtime::Runtime::new().unwrap();
        let settings = serde_json::json!({ "sections": [{ "fields": [{ "key": "site" }, { "key": "token", "type": "secret" }, { "key": "lost", "type": "secret" }] }] });
        let pages = BTreeMap::from([("page-test".to_string(), page(settings, "page-test", false).unwrap())]);
        let store = |name: &str| run.block_on(crate::credentials::store_connector_values(None, BTreeMap::from([(name.to_string(), "placeholder".to_string())]))).unwrap();
        let (token, other) = (store("page-test/token"), store("another/lost"));
        let env = |name: &str| std::env::var(format!("PLUGIN_PAGE_TEST_{name}")).ok();
        std::env::set_var("PLUGIN_PAGE_TEST_SITE", "earlier");

        let saved = values("page-test", &[("site", "it's here"), ("token", &token), ("lost", &other)]);
        let own = BTreeMap::from([("PLUGIN_PAGE_TEST_OWN".to_string(), "own".to_string()), ("PLUGIN_PAGE_TEST_SITE".to_string(), "old".to_string())]);
        let start = key();
        assert_eq!(run.block_on(set(turn(), pages.clone(), saved.clone(), own.clone())), ["page-test/lost"]);
        assert_eq!((env("SITE").as_deref(), env("TOKEN").as_deref(), env("LOST"), env("OWN").as_deref()), (Some("it's here"), Some("placeholder"), None, Some("own")));
        assert!(exports().contains("export PLUGIN_PAGE_TEST_SITE='it'\\''s here'\n"));
        let changed = key();
        assert!(changed != start && !changed.contains("placeholder"));
        run.block_on(set(turn(), pages.clone(), saved, own));
        assert_eq!(key(), changed);
        run.block_on(ready());
        let mut child = std::process::Command::new("agent");
        child.env("FRAPPE_API_KEY", "placeholder").env("ALTER_KEPT", "1");
        hide(&mut child);
        let given: BTreeMap<_, _> = child.get_envs().collect();
        assert_eq!(given.get(std::ffi::OsStr::new("PLUGIN_PAGE_TEST_TOKEN")), Some(&None));
        assert_eq!(given.get(std::ffi::OsStr::new("FRAPPE_API_KEY")), Some(&None));
        assert!(given[std::ffi::OsStr::new("ALTER_KEPT")].is_some());

        run.block_on(set(turn(), BTreeMap::new(), Values::new(), BTreeMap::new()));
        assert_eq!((env("SITE").as_deref(), env("TOKEN"), env("OWN")), (Some("earlier"), None, None));
        assert!(exports().is_empty() && key() != changed);
        std::env::remove_var("PLUGIN_PAGE_TEST_SITE");
    }
}
