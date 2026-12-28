use crate::plugin_page::{text, valid_key};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

type Vars = BTreeMap<String, String>;
type Failed = (u16, String);

const GITHUB: &str = "https://github.com";
const HELPDESK: &str = "https://support.frappe.io";
const PLUGINS: [(&str, &str); 2] = [("frappe-pr-review", "Frappe"), ("frappe-support-diagnosis", "Frappe Support")];
const OFFICIAL_PANEL: [&str; 3] = ["helpdesk", "feedback", "auto"];
const OFFICIAL_ACTION: [&str; 6] = ["mode", "prepares", "skill", "context", "skip_section", "turns"];
const CHOICES: [(&str, &[&str]); 7] = [
    ("mode", &["auto", "verify", "fix", "push-pr", "push-own"]), ("opens", &["preview", "chat", "fr-assistant"]), ("output", &["review"]),
    ("context", &["ticket"]), ("prepares", &["answer", "commit"]), ("model", &["fast"]), ("resume", &["full", "short"]),
];
const SHOW: [&str; 5] = ["answer", "prepared", "not-prepared", "not-ready", "pr-link"];
const SHORT_TEXT: [&str; 7] = ["label", "title", "hint", "say", "asked", "run", "chat_title"];
const LONG_TEXT: [&str; 3] = ["note", "offer", "confirm"];
const PANEL_SENT: [&str; 12] = ["title", "sites", "helpdesk", "path", "ref", "connection", "feedback", "keep", "start", "auto", "ask", "footer"];
const ACTION_SENT: [&str; 17] = [
    "label", "title", "hint", "asked", "say", "model", "context", "output", "opens", "replaces", "then", "carry_on", "note", "offer", "confirm", "show", "prepares",
];
const PULL: &str = "/{owner}/{repo}/pull/{num:digits}";
const CHANGED: &str = "This page changed. Open the panel again.";
const NOT_INSTALLED: &str = "This panel is not installed. Install its plugin in Alter, Settings, Plugins.";
const TOO_LONG: &str = "This conversation is too long. Start the action again.";

fn placeholder(text: &str) -> Option<(&str, &str, usize)> {
    let end = text.find('}')?;
    let (name, other) = text[1..end].split_once('|').unwrap_or((&text[1..end], ""));
    (valid_name(name) && !other.contains('{')).then_some((name, other, end + 1))
}

fn fill(text: &str, vars: &Vars) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(['[', '{']) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some((part, after)) = rest.strip_prefix("[[").and_then(|r| r.split_once("]]")) {
            let empty = part.match_indices('{').any(|(i, _)| placeholder(&part[i..]).is_some_and(|(name, other, _)| other.is_empty() && vars.get(name).is_some_and(String::is_empty)));
            if !empty {
                out.push_str(&fill(part, vars));
            }
            rest = after;
        } else if let Some((value, len)) = placeholder(rest).filter(|_| rest.starts_with('{')).and_then(|(name, other, len)| vars.get(name).map(|v| (if v.is_empty() { other } else { v }, len))) {
            out.push_str(value);
            rest = &rest[len..];
        } else {
            out.push_str(&rest[..1]);
            rest = &rest[1..];
        }
    }
    out + rest
}

fn match_path(pattern: &str, path: &str) -> Option<(Vars, String)> {
    let mut parts = path.trim_start_matches('/').split('/');
    let (mut names, mut taken) = (Vars::new(), String::new());
    for want in pattern.trim_start_matches('/').split('/') {
        let got = parts.next()?;
        if let Some((name, digits)) = path_name(want) {
            let fits = if digits { got.len() < 16 && got.bytes().all(|b| b.is_ascii_digit()) } else { got.len() <= 100 && !matches!(got, "." | "..") && got.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)) };
            if got.is_empty() || !fits {
                return None;
            }
            names.insert(name.into(), got.into());
        } else if want != got {
            return None;
        }
        taken = format!("{taken}/{got}");
    }
    Some((names, taken))
}

fn match_url(pattern: &str, address: &str) -> Option<(Vars, String, String)> {
    let rest = address.strip_prefix("https://")?;
    let (host, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b"-.:".contains(&b)) {
        return None;
    }
    let (names, taken) = match_path(pattern, path.split(['?', '#']).next()?)?;
    Some((names, format!("https://{host}"), format!("https://{host}{taken}")))
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
}

fn path_name(part: &str) -> Option<(&str, bool)> {
    let name = part.strip_prefix('{')?.strip_suffix('}')?;
    Some(name.strip_suffix(":digits").map_or((name, false), |name| (name, true)))
}

fn valid_path(path: &str) -> bool {
    let named = |part: &str| path_name(part).is_some_and(|(name, _)| valid_name(name));
    path.starts_with('/') && path.chars().count() <= 200
        && path.split('/').all(|part| !part.contains(['{', '}']) || named(part))
        && path.split('/').any(|part| !part.is_empty() && !named(part))
}

fn valid_id(id: &str) -> bool {
    valid_key(&id.replace('-', "_"))
}

fn short(value: &Value) -> String {
    text(&json!(value.as_str().map_or_else(|| value.to_string(), str::to_string)), 40)
}

fn cut(value: &Value, max: usize) -> String {
    value.as_str().unwrap_or_default().chars().take(max).collect()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn read(file: &Path, max: u64) -> Result<Value, String> {
    let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let meta = std::fs::metadata(file).map_err(|_| format!("{name} was not found"))?;
    if !meta.is_file() || meta.len() > max {
        return Err(format!("{name} is larger than {} KB", max / 1024));
    }
    let raw = std::fs::read_to_string(file).map_err(|_| format!("{name} could not be read"))?;
    serde_json::from_str(&raw).map_err(|e| format!("{name} is not valid JSON: {e}"))
}

fn prompt(doc: &Value, paths: &Value) -> Option<String> {
    let one = |path: &Value| {
        let found = path.as_str()?.split('.').try_fold(doc, |at, key| at.get(key))?;
        Some(crate::bridge::join_lines(found)).filter(|text| !text.is_empty())
    };
    match paths {
        Value::Array(all) if !all.is_empty() => Some(all.iter().map(one).collect::<Option<Vec<_>>>()?.join(" ")),
        _ => one(paths),
    }
}

struct Source<'a> {
    home: &'a Path,
    trusted: &'a dyn Fn(&str) -> bool,
}

impl Source<'_> {
    fn prompts(&self, skill: &str) -> Result<Value, String> {
        read(&self.home.join(skill).join("prompts.json"), 256 * 1024)
    }
}

fn values(raw: &Value, lost: &mut dyn FnMut(String)) -> Value {
    let all = raw.as_object().cloned().unwrap_or_default();
    if all.len() > 10 {
        lost("only the first 10 values are used".into());
    }
    let mut kept = Map::new();
    for (name, value) in all.iter().take(10) {
        if valid_name(name) && value.is_string() {
            kept.insert(name.clone(), cut(value, 500).into());
        } else {
            lost(format!("value {} is not valid", short(&json!(name))));
        }
    }
    kept.into()
}

fn action(raw: &Value, official: bool, own: &Value, source: &Source, lost: &mut dyn FnMut(String)) -> Result<Value, String> {
    if !official {
        if let Some(field) = OFFICIAL_ACTION.iter().find(|field| !raw[**field].is_null()) {
            return Err(format!("{field} is only for the official plugins"));
        }
        if matches!(raw["opens"].as_str(), Some("chat" | "fr-assistant")) {
            return Err(format!("opens {} is only for the official plugins", short(&raw["opens"])));
        }
    }
    let mut out = Map::new();
    for (field, allowed) in CHOICES {
        match &raw[field] {
            Value::Null => {}
            Value::String(value) if allowed.contains(&value.as_str()) => { out.insert(field.into(), raw[field].clone()); }
            other => return Err(format!("unknown {field} value {}", short(other))),
        }
    }
    if !raw["show"].is_null() {
        if let Some(bad) = list(&raw["show"]).iter().find(|value| !value.as_str().is_some_and(|value| SHOW.contains(&value))) {
            return Err(format!("unknown show value {}", short(bad)));
        }
        if !raw["show"].is_array() {
            return Err(format!("unknown show value {}", short(&raw["show"])));
        }
        out.insert("show".into(), raw["show"].clone());
    }
    for (fields, max) in [(&SHORT_TEXT[..], 80), (&LONG_TEXT[..], 300)] {
        for field in fields {
            let value = text(&raw[*field], max);
            if !value.is_empty() {
                out.insert((*field).into(), value.into());
            }
        }
    }
    if !out.contains_key("label") {
        return Err("no label".into());
    }
    let pushes = raw["mode"].as_str().is_some_and(|mode| mode.starts_with("push-"));
    if pushes && !out.contains_key("confirm") {
        return Err("a push needs confirm".into());
    }
    if !raw["prepares"].is_null() && raw["mode"] != "fix" {
        return Err("prepares needs the mode fix".into());
    }
    let other = match &raw["skill"] {
        Value::Null => None,
        Value::String(skill) if !source.home.join(skill).is_dir() => {
            return Err(PLUGINS.iter().find(|(name, _)| name == skill).map_or_else(|| format!("needs the skill {}", short(&raw["skill"])), |(_, plugin)| format!("needs the {plugin} plugin")));
        }
        Value::String(skill) if (source.trusted)(skill) => {
            out.insert("skill".into(), skill.clone().into());
            Some(source.prompts(skill).map_err(|why| format!("{skill}: {why}"))?)
        }
        other => return Err(format!("needs the skill {} from its official plugin", short(other))),
    };
    let doc = other.as_ref().unwrap_or(own);
    for field in ["prompt", "system", "fresh", "voice"] {
        if field == "prompt" || !raw[field].is_null() {
            let found = prompt(doc, &raw[field]).ok_or_else(|| format!("{field} names no text in prompts.json"))?;
            out.insert(field.into(), found.into());
        }
    }
    if !raw["turns"].is_null() {
        let turns = raw["turns"].as_str().and_then(|path| path.split('.').try_fold(doc, |at, key| at.get(key))).and_then(Value::as_u64);
        out.insert("turns".into(), turns.ok_or("turns names no number in prompts.json")?.into());
    }
    if raw["context"] == "ticket" {
        out.insert("header".into(), doc["context_header"].as_str().unwrap_or("TICKET CONTEXT:\n").into());
        out.insert("skip_section".into(), text(&raw["skip_section"], 80).into());
    }
    if raw["replaces"] == true {
        out.insert("replaces".into(), true.into());
    }
    for field in ["then", "carry_on"] {
        out.insert(field.into(), raw[field].clone());
    }
    out.insert("values".into(), values(&raw["values"], lost));
    Ok(out.into())
}

fn known(entries: &[Value], name: &str, max: usize, actions: &Map<String, Value>, gone: &[String], lost: &mut dyn FnMut(String)) -> Vec<Value> {
    if entries.len() > max {
        lost(format!("only the first {max} entries of {name} are used"));
    }
    entries.iter().take(max).filter(|id| {
        let found = id.as_str().is_some_and(|id| actions.contains_key(id));
        if !found && !id.as_str().is_some_and(|id| gone.iter().any(|name| name == id)) {
            lost(format!("{name}: there is no action {}", short(id)));
        }
        found
    }).cloned().collect()
}

fn panel(raw: &Value, skill: &str, official: bool, own: &Value, source: &Source, dropped: &mut Vec<String>) -> Option<Panel> {
    let key = format!("{skill}/{}", short(&raw["id"]));
    let mut lost = |why: String| dropped.push(format!("{key}: {why}"));
    let wrong = [
        ("id", !raw["id"].as_str().is_some_and(valid_id)),
        ("title", text(&raw["title"], 80).is_empty()),
        ("path", !raw["path"].as_str().is_some_and(valid_path)),
        ("ref", !raw["ref"].as_str().is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 200)),
        ("connection", !matches!(raw["connection"].as_str(), Some("prReview" | "support"))),
    ];
    if let Some((field, _)) = wrong.iter().find(|(_, wrong)| *wrong) {
        lost(format!("{field} is missing or not valid"));
        return None;
    }
    for field in OFFICIAL_PANEL.iter().filter(|field| !official && !raw[**field].is_null()) {
        lost(format!("{field} is only for the official plugins"));
    }
    let mut out = Map::from_iter(["path", "ref", "connection"].map(|field| (field.to_string(), raw[field].clone())));
    out.insert("title".into(), text(&raw["title"], 80).into());
    let helpdesk = official && raw["helpdesk"] == true;
    for (field, on) in [("helpdesk", helpdesk), ("keep", raw["keep"] == true)] {
        if on {
            out.insert(field.into(), true.into());
        }
    }
    let sites: Vec<Value> = list(&raw["sites"]).iter().filter(|site| {
        let allowed = *site == GITHUB || (helpdesk && *site == HELPDESK);
        if !allowed {
            lost(format!("the site {} is not allowed", short(site)));
        }
        allowed
    }).cloned().collect();
    if sites.is_empty() {
        lost("no site is left".into());
        return None;
    }
    out.insert("sites".into(), sites.into());
    if official && !raw["feedback"].is_null() {
        let (area, name) = (&raw["feedback"]["area"], cut(&raw["feedback"]["ref"], 200));
        if matches!(area.as_str(), Some("pr" | "support")) {
            out.insert("feedback".into(), json!({ "area": area, "ref": name }));
        } else {
            lost(format!("unknown feedback area {}", short(area)));
        }
    }
    out.insert("interrupted".into(), cut(&raw["interrupted"], 300).into());
    out.insert("values".into(), values(&raw["values"], &mut lost));

    let (mut actions, mut gone) = (Map::new(), Vec::new());
    let all = raw["actions"].as_object().cloned().unwrap_or_default();
    if all.len() > 20 {
        lost("only the first 20 actions are used".into());
    }
    for (id, raw) in all.iter().take(20) {
        let name = short(&json!(id));
        let kept = if valid_id(id) { action(raw, official, own, source, &mut |why| lost(format!("action {name}: {why}"))) } else { Err("the id is not valid".into()) };
        match kept {
            Ok(kept) => { actions.insert(id.clone(), kept); }
            Err(why) => {
                lost(format!("action {name}: {why}"));
                gone.push(id.clone());
            }
        }
    }
    let ids = actions.clone();
    for (id, action) in &mut actions {
        for field in ["then", "carry_on"] {
            let value = action[field].take();
            let kept = if field == "carry_on" && value == true { Some(value) } else if value.is_null() || value == false { None } else { known(&[value], &format!("action {id}: {field}"), 1, &ids, &gone, &mut lost).pop() };
            match kept {
                Some(value) => action[field] = value,
                None => { action.as_object_mut()?.remove(field); }
            }
        }
    }
    let start = known(list(&raw["start"]), "start", 3, &actions, &gone, &mut lost);
    if start.is_empty() {
        lost("no start action is left".into());
        return None;
    }
    out.insert("start".into(), start.into());
    if official && !raw["auto"].is_null() {
        if let Some(auto) = known(std::slice::from_ref(&raw["auto"]), "auto", 1, &actions, &gone, &mut lost).pop() {
            out.insert("auto".into(), auto);
        }
    }

    let entries = list(&raw["ask"]);
    if entries.len() > 6 {
        lost("only the first 6 entries of ask are used".into());
    }
    let mut ask = Vec::new();
    for entry in entries.iter().take(6) {
        let Some(action) = known(std::slice::from_ref(&entry["action"]), "ask", 1, &actions, &gone, &mut lost).pop() else { continue };
        if entry["words"].is_null() {
            ask.push(json!({ "action": action }));
            continue;
        }
        if list(&entry["words"]).len() > 40 {
            lost("only the first 40 words of an ask entry are used".into());
        }
        let words: Vec<String> = list(&entry["words"]).iter().take(40).map(|word| text(word, 40)).filter(|word| !word.is_empty()).collect();
        if words.is_empty() {
            lost(format!("ask: the words for {} are not valid", short(&action)));
        } else {
            ask.push(json!({ "words": words, "action": action }));
        }
    }
    if !ask.is_empty() {
        out.insert("ask".into(), ask.into());
    }

    let entries = list(&raw["footer"]);
    if entries.len() > 8 {
        lost("only the first 8 entries of footer are used".into());
    }
    let mut footer = Vec::new();
    for entry in entries.iter().take(8) {
        if entry["menu"].is_null() {
            footer.extend(known(std::slice::from_ref(entry), "footer", 1, &actions, &gone, &mut lost));
        } else {
            let (menu, items) = (text(&entry["menu"], 80), known(list(&entry["items"]), "footer", 8, &actions, &gone, &mut lost));
            if menu.is_empty() || items.is_empty() {
                lost("footer: a menu has no name or no action".into());
            } else {
                footer.push(json!({ "menu": menu, "items": items }));
            }
        }
    }
    if !footer.is_empty() {
        out.insert("footer".into(), footer.into());
    }
    out.insert("actions".into(), actions.into());
    Some(Panel { key: format!("{skill}/{}", raw["id"].as_str()?), skill: skill.into(), official, data: out.into() })
}

struct Panel {
    key: String,
    skill: String,
    official: bool,
    data: Value,
}

fn find(source: &Source) -> (Vec<Panel>, Vec<String>) {
    let mut skills: Vec<(bool, String)> = std::fs::read_dir(source.home).into_iter().flatten().flatten()
        .filter(|entry| entry.path().join("panel.json").is_file())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .map(|skill| (!(source.trusted)(&skill), skill))
        .collect();
    skills.sort();
    let (mut panels, mut dropped) = (Vec::new(), Vec::new());
    for (other, skill) in skills {
        let files = read(&source.home.join(&skill).join("panel.json"), 64 * 1024).and_then(|file| Ok((file, source.prompts(&skill)?)));
        let (file, own) = match files {
            Ok(files) => files,
            Err(why) => {
                dropped.push(format!("{skill}: {why}"));
                continue;
            }
        };
        let all = list(&file["panels"]);
        if all.is_empty() || all.len() > 5 {
            dropped.push(format!("{skill}: {}", if all.is_empty() { "panel.json has no panels" } else { "only the first 5 panels are used" }));
        }
        for raw in all.iter().take(5) {
            let Some(found) = panel(raw, &skill, !other, &own, source, &mut dropped) else { continue };
            if panels.len() == 20 || panels.iter().any(|panel: &Panel| panel.key == found.key) {
                dropped.push(format!("{}: {}", found.key, if panels.len() == 20 { "only 20 panels are used" } else { "this id is used twice" }));
            } else {
                panels.push(found);
            }
        }
    }
    dropped.truncate(100);
    (panels, dropped)
}

fn missing(source: &Source) -> Vec<Value> {
    PLUGINS.iter().filter_map(|(skill, name)| {
        let dir = source.home.join(skill);
        if !dir.is_dir() || dir.join("panel.json").is_file() {
            return None;
        }
        let how = if !dir.join(crate::plugins::OWNER).exists() { "install" } else if (source.trusted)(skill) { "update" } else { return None };
        Some(json!({ "name": name, "do": how }))
    }).collect()
}

fn send(from: &Value, fields: &[&str]) -> Map<String, Value> {
    fields.iter().filter(|field| !from[**field].is_null()).map(|field| (field.to_string(), from[*field].clone())).collect()
}

fn served(source: &Source) -> Value {
    let (panels, dropped) = find(source);
    let panels: Vec<Value> = panels.iter().map(|panel| {
        let mut out = send(&panel.data, &PANEL_SENT);
        out.insert("key".into(), panel.key.clone().into());
        if panel.official {
            out.insert("images".into(), true.into());
        }
        let actions = panel.data["actions"].as_object().into_iter().flatten().map(|(id, action)| {
            let mut sent = send(action, &ACTION_SENT);
            match action["mode"].as_str() {
                Some("push-pr") => { sent.insert("pushed".into(), "answer".into()); }
                Some("push-own") => { sent.insert("pushed".into(), "pr-link".into()); }
                _ => {}
            }
            (id.clone(), sent.into())
        });
        out.insert("actions".into(), actions.collect::<Map<_, _>>().into());
        out.into()
    }).collect();
    json!({ "panels": panels, "missing": missing(source), "dropped": dropped })
}

pub fn all() -> Value {
    match crate::plugins::skills_home() {
        Ok(home) => served(&Source { home: &home, trusted: &crate::plugins::panel_trusted }),
        Err(_) => json!({ "panels": [], "missing": [], "dropped": [] }),
    }
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct Turn {
    q: String,
    a: String,
}

#[derive(serde::Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Ask {
    key: String,
    action: String,
    #[serde(rename = "ref")]
    name: String,
    url: String,
    pub connection_id: String,
    pub model: Option<String>,
    pub run_id: Option<String>,
    start: String,
    answer: String,
    turns: Vec<Turn>,
    question: String,
    interrupted: bool,
    pub images: Vec<String>,
    resume: Option<String>,
    author: String,
    pr_link: String,
}

#[derive(Debug, Default)]
pub struct Context {
    pub ticket: String,
    pub header: String,
    pub skip: String,
}

#[derive(Debug, Default)]
pub struct Run {
    pub official: bool,
    pub system: String,
    pub prompt: String,
    pub mode: Option<&'static str>,
    pub push_pr: Option<String>,
    pub fast: bool,
    pub opens: String,
    pub chat_title: Option<String>,
    pub label: String,
    pub url: String,
    pub kind: &'static str,
    pub turns: Option<u32>,
    pub resume: Option<String>,
    pub short: bool,
    pub context: Option<Context>,
}

fn login(name: &str) -> bool {
    name.len() <= 39 && !name.starts_with('-') && !name.ends_with('-') && !name.contains("--") && !name.contains("-_")
        && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn without_json(answer: &str) -> &str {
    let answer = answer.trim();
    match answer.to_ascii_lowercase().find("```json") {
        Some(at) if answer.len() >= at + 10 && answer.ends_with("```") => answer[..at].trim(),
        _ => answer,
    }
}

fn prepare(source: &Source, ask: &Ask, live: &dyn Fn(&str, &str) -> String) -> Result<Run, Failed> {
    let fail = |code: u16, why: &str| (code, json!({ "error": why }).to_string());
    let long = |text: &str| text.chars().count() > 100_000;
    if ask.turns.len() > 50 || long(&ask.question) || long(&ask.answer) || ask.turns.iter().any(|turn| long(&turn.q) || long(&turn.a)) {
        return Err(fail(400, TOO_LONG));
    }
    let panel = find(source).0.into_iter().find(|panel| panel.key == ask.key).ok_or_else(|| fail(404, NOT_INSTALLED))?;
    let data = &panel.data;
    let action = data["actions"].get(&ask.action).ok_or_else(|| fail(404, NOT_INSTALLED))?;
    let get = |field: &str| action[field].as_str().unwrap_or_default();

    let (mut vars, origin, url) = match_url(data["path"].as_str().unwrap_or_default(), &ask.url).ok_or_else(|| fail(400, CHANGED))?;
    let name = fill(data["ref"].as_str().unwrap_or_default(), &vars);
    if name != ask.name || !(data["helpdesk"] == true || list(&data["sites"]).iter().any(|site| *site == origin)) {
        return Err(fail(400, CHANGED));
    }
    let pull = format!("{}/{}#{}", vars.get("owner").map_or("", String::as_str), vars.get("repo").map_or("", String::as_str), vars.get("num").map_or("", String::as_str));
    let ticket = vars.get("ticket").cloned().unwrap_or_default();
    let resume = ask.resume.clone().filter(|id| !id.is_empty() && !get("resume").is_empty());
    let short = resume.is_some() && get("resume") == "short";

    vars.insert("site".into(), origin.trim_start_matches("https://").into());
    vars.insert("ref".into(), name);
    vars.insert("url".into(), url.clone());
    let first = &data["actions"][if ask.start.is_empty() { data["start"][0].as_str().unwrap_or_default() } else { &ask.start }];
    let asked = fill(["asked", "say", "label"].iter().find_map(|field| first[*field].as_str()).unwrap_or_default(), &vars);
    let mut turns: Vec<(&str, &str)> = ask.turns.iter().map(|turn| (turn.q.as_str(), turn.a.as_str())).collect();
    let said = |turns: &[(&str, &str)]| turns.iter().map(|(q, a)| format!("\n\nUser: {q}\nYou: {a}")).collect::<String>();
    let later = said(&turns);
    if !ask.answer.is_empty() {
        turns.insert(0, (&asked, &ask.answer));
    }
    let own = |skill: &str| source.home.join(skill).to_string_lossy().into_owned();
    let question = if ask.interrupted { format!("{}{}", ask.question, data["interrupted"].as_str().unwrap_or_default()) } else { ask.question.clone() };
    vars.extend([
        ("question", question),
        ("answer", ask.answer.clone()),
        ("report", without_json(&ask.answer).into()),
        ("turns", later),
        ("transcript", said(&turns)),
        ("headings", turns.iter().map(|(q, a)| format!("\n\n### {q}\n{a}")).collect()),
        ("last", said(&turns[turns.len().saturating_sub(1)..])),
        ("pr_link", match_url(PULL, &ask.pr_link).filter(|(_, origin, _)| origin == GITHUB).map(|(_, _, link)| link).unwrap_or_default()),
        ("author", if login(&ask.author) { ask.author.clone() } else { String::new() }),
        ("voice", if get("voice").is_empty() { String::new() } else { live("voice", get("voice")) }),
        ("skill", own(if get("skill").is_empty() { &panel.skill } else { get("skill") })),
        ("skills", source.home.to_string_lossy().into_owned()),
    ].map(|(name, value)| (name.to_string(), value)));

    let system = if short { "" } else { get("system") };
    let prompt = if turns.is_empty() && !get("fresh").is_empty() { get("fresh") } else { get("prompt") };
    let extra: Vars = [&data["values"], &action["values"]].into_iter().filter_map(Value::as_object).flatten()
        .map(|(name, value)| (name.clone(), value.as_str().unwrap_or_default().to_string())).collect();
    let uses = |name: &str| [system, prompt].into_iter().chain(extra.values().map(String::as_str)).any(|text| text.contains(&format!("{{{name}")));
    if uses("checks") {
        vars.insert("checks".into(), live("checks", &pull).trim().chars().take(4000).collect());
    }
    if uses("benches") {
        vars.insert("benches".into(), live("benches", ""));
    }
    let extra: Vars = extra.into_iter().map(|(name, value)| (name, fill(&value, &vars))).collect();
    vars.extend(extra);
    if short {
        vars.insert("transcript".into(), String::new());
    }
    let label = if get("run").is_empty() { format!("{} {}", get("label"), vars["ref"]) } else { fill(get("run"), &vars) };
    Ok(Run {
        official: panel.official,
        system: fill(system, &vars),
        prompt: fill(prompt, &vars),
        mode: match get("mode") {
            "auto" => Some("auto"),
            "verify" => Some("verify"),
            "fix" => Some("pr"),
            "push-pr" | "push-own" => Some("pr-push"),
            _ => (!panel.official).then_some("plugin"),
        },
        push_pr: (get("mode") == "push-pr").then_some(pull),
        fast: get("model") == "fast",
        opens: get("opens").into(),
        chat_title: Some(fill(get("chat_title"), &vars)).filter(|title| !title.is_empty()),
        label: label.chars().take(200).collect(),
        url,
        kind: if data["connection"] == "support" { "support" } else { "review" },
        turns: action["turns"].as_u64().map(|turns| turns as u32),
        resume,
        short,
        context: (get("context") == "ticket" && !short).then(|| Context { ticket, header: get("header").into(), skip: get("skip_section").into() }),
    })
}

pub fn run(ask: &Ask, live: &dyn Fn(&str, &str) -> String) -> Result<Run, Failed> {
    let home = crate::plugins::skills_home().map_err(|why| (500, json!({ "error": why }).to_string()))?;
    prepare(&Source { home: &home, trusted: &crate::plugins::panel_trusted }, ask, live)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Home(std::path::PathBuf);

    impl Home {
        fn new() -> Self {
            Home(std::env::temp_dir().join(format!("alter-panels-test-{}", uuid::Uuid::new_v4())))
        }
        fn put(&self, skill: &str, panels: &[Value], prompts: Value) {
            std::fs::create_dir_all(self.0.join(skill)).unwrap();
            std::fs::write(self.0.join(skill).join("panel.json"), json!({ "panels": panels }).to_string()).unwrap();
            std::fs::write(self.0.join(skill).join("prompts.json"), prompts.to_string()).unwrap();
        }
        fn served(&self, trusted: &[&str]) -> Value {
            served(&Source { home: &self.0, trusted: &|skill| trusted.contains(&skill) })
        }
        fn run(&self, trusted: &[&str], ask: Value) -> Result<Run, Failed> {
            let ask: Ask = serde_json::from_value(ask).unwrap();
            prepare(&Source { home: &self.0, trusted: &|skill| trusted.contains(&skill) }, &ask, &|name, value| if name == "checks" { "é".repeat(5000) } else { format!("<{name} {value}>") })
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn vars(list: &[(&str, &str)]) -> Vars {
        list.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn example() -> (Value, Value) {
        let raw = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../skills/alter-plugin/SKILL.md")).unwrap();
        let (_, part) = raw.split_once("## Browser panel").unwrap();
        let mut blocks = part.split("```json\n").skip(1).map(|block| serde_json::from_str(block.split("```").next().unwrap()).unwrap());
        let file: Value = blocks.next().unwrap();
        (file["panels"][0].clone(), blocks.next().unwrap())
    }

    fn full() -> (Value, Value) {
        let panel = json!({
            "id": "pull", "title": "Pull", "sites": [GITHUB], "path": PULL, "ref": "{owner}/{repo}#{num}", "connection": "prReview",
            "feedback": { "area": "pr", "ref": "{ref}" }, "auto": "auto", "start": ["look"], "interrupted": " (stopped)",
            "values": { "issue": "{ref}", "transcript": "[[\n\nReview:\n{report}]]{turns}" },
            "ask": [{ "words": ["run it"], "action": "verify" }, { "action": "talk" }],
            "footer": [{ "menu": "More", "items": ["chat", "fix"] }, "push", "own"],
            "actions": {
                "look": { "label": "Look", "asked": "Review", "prompt": "look", "output": "review", "carry_on": true },
                "auto": { "label": "Auto", "prompt": "look", "mode": "auto" },
                "verify": { "label": "Verify", "prompt": "plain", "mode": "verify" },
                "talk": { "label": "Talk", "system": ["plain", "about"], "prompt": "talk", "resume": "short", "context": "ticket", "skip_section": "## Bot", "voice": "plain" },
                "chat": { "label": "Chat", "prompt": "talk", "fresh": "plain", "opens": "chat", "chat_title": "{ref}" },
                "fix": { "label": "Fix", "prompt": "fix.prompt", "skill": "helper", "mode": "fix", "prepares": "commit", "turns": "fix.turns" },
                "push": { "label": "Push", "prompt": "fix.prompt", "skill": "helper", "mode": "push-pr", "confirm": "Push **{ref}**?", "values": { "transcript": "{last}" } },
                "own": { "label": "Own", "prompt": "plain", "mode": "push-own", "confirm": "Push?" },
            },
        });
        let prompts = json!({
            "look": "Look at {ref}.[[ By @{author}.]] {checks}", "plain": "Plain {url}", "about": ["About", "{skill} {skills}"],
            "talk": "{ref}{transcript}\n\nUser: {question} {voice}", "context_header": "CONTEXT\n",
        });
        (panel, prompts)
    }

    fn both(home: &Home) -> Value {
        let (panel, prompts) = full();
        home.put("own", &[panel.clone()], prompts);
        home.put("helper", &[], json!({ "fix": { "prompt": "Fix {issue}{transcript} {skill}", "turns": 80 } }));
        std::fs::remove_file(home.0.join("helper/panel.json")).unwrap();
        panel
    }

    fn ask(action: &str) -> Value {
        json!({ "key": "own/pull", "action": action, "ref": "o/r#7", "url": "https://github.com/o/r/pull/7/files?x=1#y", "connectionId": "c1" })
    }

    fn with(mut ask: Value, more: Value) -> Value {
        ask.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        ask
    }

    #[test]
    fn values_are_put_in_once() {
        let v = vars(&[("ref", "o/r#7"), ("question", "why {ref}? [[x]]"), ("author", ""), ("answer", "")]);
        assert_eq!(fill("PR {ref}.[[ By @{author}.]] {question} {answer|(stopped)}", &v), "PR o/r#7. why {ref}? [[x]] (stopped)");
        assert_eq!(fill("{\"verb\":\"update\",\"name\":\"{ref}\"} {other} [customer] <é {", &v), "{\"verb\":\"update\",\"name\":\"o/r#7\"} {other} [customer] <é {");
        assert_eq!(fill("[[a {ref}]][[b {other}]]", &v), "a o/r#7b {other}");
    }

    #[test]
    fn a_path_gives_only_plain_names() {
        let (names, taken) = match_path(PULL, "/o/r.js/pull/7/files").unwrap();
        assert_eq!((names, taken.as_str()), (vars(&[("owner", "o"), ("repo", "r.js"), ("num", "7")]), "/o/r.js/pull/7"));
        for path in ["/o/r/pull/new", "/o/r/pull", "/o/../pull/7", "/o/%20/pull/7", "/o/r/issues/7", "/x/o/r/pull/7", ""] {
            assert!(match_path(PULL, path).is_none(), "{path}");
        }
        assert!(match_path("/helpdesk/tickets/{ticket:digits}", "/helpdesk/tickets/12").is_some());
        for path in ["o/{x}", "/{x}", "/{x}/{y:digits}", "/a/{x", "/a/{X}", "/a/b{x}", "/"] {
            assert!(!valid_path(path), "{path}");
        }
    }

    #[test]
    fn an_address_never_carries_its_query_or_fragment() {
        let issue = "/{owner}/{repo}/issues/{num:digits}";
        for end in ["", "?x=1", "#more-text", "/more?x#y"] {
            let (names, origin, url) = match_url(issue, &format!("https://github.com/o/r/issues/5{end}")).unwrap();
            assert_eq!((names["num"].as_str(), origin.as_str(), url.as_str()), ("5", GITHUB, "https://github.com/o/r/issues/5"));
        }
        for bad in ["http://github.com/o/r/issues/5", "https://github.com@example.com/o/r/issues/5", "https://github.com?/o/r/issues/5"] {
            assert!(match_url(issue, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn the_documented_example_works_from_any_plugin() {
        let home = Home::new();
        let (panel, prompts) = example();
        home.put("pr-summary", &[panel], prompts);
        let all = home.served(&[]);
        assert_eq!((all["dropped"].clone(), all["panels"][0]["key"].clone(), all["panels"][0]["images"].clone()), (json!([]), json!("pr-summary/summary"), Value::Null));
        let ask = |action| with(ask(action), json!({ "key": "pr-summary/summary", "question": "why?", "answer": "Short.", "resume": "s1" }));
        for action in ["summarize", "question"] {
            assert_eq!(home.run(&[], ask(action)).unwrap().mode, Some("plugin"));
        }
        assert_eq!(home.run(&[], ask("question")).unwrap().prompt, "We are talking about pull request o/r#7.\n\nUser: Summarize PR\nYou: Short.\n\nUser: why?");
        assert_eq!(home.run(&["pr-summary"], ask("question")).unwrap().mode, None);
    }

    #[test]
    fn an_official_panel_keeps_everything_and_another_one_only_reads() {
        let home = Home::new();
        both(&home);
        let all = home.served(&["own", "helper"]);
        assert_eq!(all["dropped"], json!([]));
        let sent = &all["panels"][0];
        assert_eq!((&sent["images"], &sent["auto"], &sent["footer"]), (&json!(true), &json!("auto"), &json!([{ "menu": "More", "items": ["chat", "fix"] }, "push", "own"])));
        assert_eq!(sent["actions"]["push"], json!({ "label": "Push", "confirm": "Push **{ref}**?", "pushed": "answer" }));
        assert_eq!(sent["actions"]["own"]["pushed"], "pr-link");
        let raw = all.to_string();
        assert!(["Look at", "\"mode\"", "\"values\"", "\"run\"", "interrupted"].iter().all(|hidden| !raw.contains(hidden)), "{raw}");

        let all = home.served(&["helper"]);
        let sent = &all["panels"][0];
        assert_eq!(sent["actions"].as_object().unwrap().keys().collect::<Vec<_>>(), ["look"]);
        assert!(["images", "auto", "feedback", "helpdesk", "ask", "footer"].iter().all(|field| sent[*field].is_null()), "{sent}");
        let dropped = all["dropped"].to_string();
        for gone in ["feedback is", "auto is", "auto: mode", "verify: mode", "talk: context", "chat: opens", "fix: mode", "push: mode", "own: mode"] {
            assert!(dropped.contains(gone), "{gone} {dropped}");
        }
        assert!(!dropped.contains("there is no action"), "{dropped}");
    }

    #[test]
    fn prompts_of_another_skill_need_its_official_plugin() {
        let home = Home::new();
        both(&home);
        let all = home.served(&["own"]);
        assert_eq!(all["dropped"][0], "own/pull: action fix: needs the skill helper from its official plugin");
        assert!(all["panels"][0]["actions"]["push"].is_null() && all["panels"][0]["actions"]["own"].is_object());
        assert_eq!(home.run(&["own"], ask("push")).unwrap_err().0, 404);

        let (mut panel, prompts) = full();
        for action in ["fix", "push"] {
            panel["actions"][action]["skill"] = json!(PLUGINS[1].0);
        }
        home.put("own", &[panel], prompts);
        assert_eq!(home.served(&["own", PLUGINS[1].0])["dropped"], json!(["own/pull: action fix: needs the Frappe Support plugin", "own/pull: action push: needs the Frappe Support plugin"]));
    }

    #[test]
    fn every_dropped_part_gives_a_line() {
        let (panel, prompts) = full();
        for (path, value, line, left) in [
            ("/id", json!("A b"), "id is missing or not valid", false),
            ("/title", json!(""), "title is missing or not valid", false),
            ("/path", json!("/{x}"), "path is missing or not valid", false),
            ("/ref", json!(7), "ref is missing or not valid", false),
            ("/connection", json!("other"), "connection is missing or not valid", false),
            ("/sites", json!(["https://example.com"]), "the site https://example.com is not allowed", false),
            ("/sites", json!([GITHUB, HELPDESK]), "the site https://support.frappe.io is not allowed", true),
            ("/start", json!(["gone"]), "no start action is left", false),
            ("/start", json!(["look", "gone"]), "start: there is no action gone", true),
            ("/auto", json!("gone"), "auto: there is no action gone", true),
            ("/feedback/area", json!("x"), "unknown feedback area x", true),
            ("/values/issue", json!(1), "value issue is not valid", true),
            ("/ask/1/action", json!("gone"), "ask: there is no action gone", true),
            ("/ask/0/words", json!("run"), "ask: the words for verify are not valid", true),
            ("/footer/0/items", json!([]), "footer: a menu has no name or no action", true),
            ("/actions/look/show", json!(["answered"]), "action look: unknown show value answered", false),
            ("/actions/look/label", json!(""), "action look: no label", false),
            ("/actions/look/prompt", json!("gone"), "action look: prompt names no text in prompts.json", false),
            ("/actions/look/carry_on", json!("gone"), "action look: carry_on: there is no action gone", true),
            ("/actions/look/output", json!("html"), "action look: unknown output value html", false),
            ("/actions/own/confirm", json!(""), "action own: a push needs confirm", true),
            ("/actions/own/mode", json!("push"), "action own: unknown mode value push", true),
            ("/actions/own/mode", json!("plugin"), "action own: unknown mode value plugin", true),
        ] {
            let home = Home::new();
            let mut changed = panel.clone();
            let (parent, field) = path.rsplit_once('/').unwrap();
            match changed.pointer_mut(parent).unwrap() {
                Value::Array(entries) => entries[field.parse::<usize>().unwrap()] = value,
                parent => parent[field] = value,
            }
            home.put("own", &[changed], prompts.clone());
            let all = home.served(&["own"]);
            assert!(list(&all["dropped"]).iter().any(|found| found.as_str().unwrap().ends_with(line)), "{path} {line} {}", all["dropped"]);
            assert_eq!(all["panels"].as_array().unwrap().len() == 1, left, "{path} {line}");
        }

        let home = Home::new();
        let mut many = panel.clone();
        for i in 0..30 {
            many["actions"][format!("a{i}")] = json!({ "label": "A", "prompt": "plain" });
            many["values"][format!("a_{}", "x".repeat(i + 1))] = json!("v");
        }
        many["start"] = json!(["a0", "a1", "a2", "a3"]);
        home.put("own", &[many, panel.clone(), panel.clone(), panel.clone(), panel.clone(), panel], prompts);
        let dropped = home.served(&["own"])["dropped"].to_string();
        for line in ["the first 20 actions", "the first 10 values", "the first 3 entries of start", "the first 5 panels", "this id is used twice"] {
            assert!(dropped.contains(line), "{line} {dropped}");
        }
        std::fs::write(home.0.join("own/panel.json"), " ".repeat(65 * 1024)).unwrap();
        assert_eq!(home.served(&["own"])["dropped"], json!(["own: panel.json is larger than 64 KB"]));
        std::fs::write(home.0.join("own/panel.json"), "{").unwrap();
        assert!(home.served(&["own"])["dropped"][0].as_str().unwrap().starts_with("own: panel.json is not valid JSON"));
    }

    #[test]
    fn a_run_belongs_to_the_page_it_was_opened_on() {
        let home = Home::new();
        both(&home);
        let trusted = ["own", "helper"];
        for more in [
            json!({ "ref": "o/r#8" }), json!({ "ref": "" }), json!({ "url": "https://github.com/o/r/pull/8" }), json!({ "url": "https://github.com/o/r/issues/7" }),
            json!({ "url": "https://example.com/o/r/pull/7" }), json!({ "url": "http://github.com/o/r/pull/7" }),
        ] {
            let (code, error) = home.run(&trusted, with(ask("look"), more)).unwrap_err();
            assert!(code == 400 && error.contains(CHANGED), "{error}");
        }
        for more in [json!({ "key": "own/other" }), json!({ "key": "../own/pull" }), json!({ "action": "gone" })] {
            let (code, error) = home.run(&trusted, with(ask("look"), more)).unwrap_err();
            assert!(code == 404 && error.contains(NOT_INSTALLED), "{error}");
        }
        let turn = json!({ "q": "", "a": "" });
        for more in [json!({ "question": "é".repeat(100_001) }), json!({ "answer": "a".repeat(100_001) }), json!({ "turns": [{ "a": "a".repeat(100_001) }] }), json!({ "turns": vec![turn; 51] })] {
            assert_eq!(home.run(&trusted, with(ask("look"), more)).unwrap_err().0, 400);
        }
        assert!(home.run(&trusted, with(ask("look"), json!({ "question": "é".repeat(100_000) }))).is_ok());

        let push = home.run(&trusted, with(ask("push"), json!({ "repo": "x/y", "num": "9", "push": "x/y:main", "mode": "fix", "prLink": "https://github.com/x/y/pull/9" }))).unwrap();
        assert_eq!((push.mode, push.push_pr.as_deref()), (Some("pr-push"), Some("o/r#7")));
        let own = home.run(&trusted, ask("own")).unwrap();
        assert_eq!((own.mode, own.push_pr), (Some("pr-push"), None));
    }

    #[test]
    fn a_custom_helpdesk_site_opens_only_a_helpdesk_panel() {
        let home = Home::new();
        let (mut panel, prompts) = full();
        panel["helpdesk"] = json!(true);
        panel["sites"] = json!([HELPDESK]);
        panel["path"] = json!("/helpdesk/tickets/{ticket:digits}");
        panel["ref"] = json!("{ticket}");
        home.put("own", &[panel], prompts);
        let ask = with(ask("talk"), json!({ "ref": "12", "url": "https://support.example.com/helpdesk/tickets/12" }));
        let run = home.run(&["own"], ask.clone()).unwrap();
        let context = run.context.unwrap();
        assert_eq!((context.ticket.as_str(), context.header.as_str(), context.skip.as_str()), ("12", "CONTEXT\n", "## Bot"));
        assert!(home.run(&["own"], with(ask, json!({ "resume": "s1" }))).unwrap().context.is_none());
        assert_eq!(home.served(&[])["panels"], json!([]));
    }

    #[test]
    fn a_prompt_gets_the_conversation() {
        let home = Home::new();
        both(&home);
        let run = |more: Value| home.run(&["own", "helper"], with(ask(more["action"].as_str().unwrap()), more)).unwrap();
        let look = run(json!({ "action": "look", "author": "some-one" }));
        assert_eq!((look.prompt, look.mode, look.label.as_str(), look.url.as_str(), look.kind), (format!("Look at o/r#7. By @some-one. {}", "é".repeat(4000)), None, "Look o/r#7", "https://github.com/o/r/pull/7", "review"));
        for bad in ["-x", "x-", "a--b", "a b", "@x", "a-_b"] {
            assert!(run(json!({ "action": "look", "author": bad })).prompt.starts_with("Look at o/r#7. é"), "{bad}");
        }
        let talk = json!({ "action": "talk", "answer": "Good\n\n```json\n{}\n```", "turns": [{ "q": "a {ref}", "a": "b" }], "question": "why?", "interrupted": true });
        let said = run(talk.clone());
        assert_eq!(said.prompt, "o/r#7\n\nReview:\nGood\n\nUser: a {ref}\nYou: b\n\nUser: why? (stopped) <voice Plain {url}>");
        assert_eq!(said.system, format!("Plain https://github.com/o/r/pull/7 About {} {}", home.0.join("own").display(), home.0.display()));
        let next = run(with(talk, json!({ "resume": "s1" })));
        assert_eq!((next.prompt.as_str(), next.system.as_str(), next.resume.as_deref(), next.short), ("o/r#7\n\nUser: why? (stopped) <voice Plain {url}>", "", Some("s1"), true));
        assert!(run(json!({ "action": "look", "resume": "s1" })).resume.is_none());

        let chat = run(json!({ "action": "chat" }));
        assert_eq!((chat.prompt.as_str(), chat.opens.as_str(), chat.chat_title.as_deref()), ("Plain https://github.com/o/r/pull/7", "chat", Some("o/r#7")));
        assert!(run(json!({ "action": "chat", "answer": "x" })).prompt.starts_with("o/r#7\n\nReview:\nx"));
        let fix = run(json!({ "action": "fix" }));
        assert_eq!((fix.prompt, fix.mode, fix.turns), (format!("Fix o/r#7 {}", home.0.join("helper").display()), Some("pr"), Some(80)));
        assert!(run(json!({ "action": "push", "answer": "one", "turns": [{ "q": "Fix", "a": "two" }] })).prompt.starts_with("Fix o/r#7\n\nUser: Fix\nYou: two "));
        assert!(run(json!({ "action": "push", "answer": "one" })).prompt.starts_with("Fix o/r#7\n\nUser: Review\nYou: one "));
    }

    #[test]
    fn missing_says_how_to_get_the_buttons_back() {
        let home = Home::new();
        for (skill, _) in PLUGINS {
            std::fs::create_dir_all(home.0.join(skill)).unwrap();
        }
        std::fs::write(home.0.join(PLUGINS[1].0).join(crate::plugins::OWNER), "x").unwrap();
        let missing = |trusted: &[&str]| home.served(trusted)["missing"].clone();
        assert_eq!(missing(&["frappe-pr-review", "frappe-support-diagnosis"]), json!([{ "name": "Frappe", "do": "install" }, { "name": "Frappe Support", "do": "update" }]));
        assert_eq!(missing(&["frappe-pr-review"]), json!([{ "name": "Frappe", "do": "install" }]));
        home.put("frappe-pr-review", &[], json!({}));
        assert_eq!(missing(&[]), json!([]));
    }

    #[test]
    #[ignore = "reads the skills folder of both official plugins from ALTER_PANEL_SKILLS"]
    fn the_official_panels_are_whole() {
        let home = std::path::PathBuf::from(std::env::var("ALTER_PANEL_SKILLS").unwrap());
        let all = served(&Source { home: &home, trusted: &|_| true });
        assert_eq!((all["panels"].as_array().unwrap().len(), &all["dropped"], &all["missing"]), (3, &json!([]), &json!([])));
        let other = served(&Source { home: &home, trusted: &|_| false });
        for panel in list(&other["panels"]) {
            assert!(OFFICIAL_PANEL.iter().all(|field| panel[*field].is_null()));
            assert!(panel["actions"].as_object().unwrap().values().all(|action| action["pushed"].is_null() && action["prepares"].is_null() && action["context"].is_null() && !matches!(action["opens"].as_str(), Some("chat" | "fr-assistant"))));
        }
    }
}
