use crate::plugin_page::{text, valid_key};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

type Vars = BTreeMap<String, String>;

const EMPTY: [&str; 12] = ["benches", "checks", "voice", "author", "pr_link", "answer", "turns", "transcript", "question", "report", "last", "headings"];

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
    saved: &'a dyn Fn(&str, &str) -> Option<String>,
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

fn action(raw: &Value, own: &Value, source: &Source, lost: &mut dyn FnMut(String)) -> Result<Value, String> {
    let mut out = Map::new();
    for field in ["label", "asked", "chat_title"] {
        let value = text(&raw[field], 80);
        if !value.is_empty() {
            out.insert(field.into(), value.into());
        }
    }
    if !out.contains_key("label") {
        return Err("no label".into());
    }
    let other = match &raw["skill"] {
        Value::Null => None,
        Value::String(skill) if valid_folder(skill) && source.home.join(skill).is_dir() => {
            out.insert("skill".into(), skill.clone().into());
            Some(source.prompts(skill).map_err(|why| format!("{skill}: {why}"))?)
        }
        other => return Err(format!("needs the skill {}", short(other))),
    };
    let doc = other.as_ref().unwrap_or(own);
    for field in ["prompt", "system", "fresh"] {
        if field == "prompt" || !raw[field].is_null() {
            let found = prompt(doc, &raw[field]).ok_or_else(|| format!("{field} names no text in prompts.json"))?;
            out.insert(field.into(), found.into());
        }
    }
    out.insert("values".into(), values(&raw["values"], lost));
    Ok(out.into())
}

fn valid_folder(name: &str) -> bool {
    !name.starts_with('.') && !name.contains(['/', '\\'])
}

fn valid_site(site: &str) -> bool {
    site.strip_prefix("https://").is_some_and(|host| {
        host.len() <= 200 && host.contains('.') && host.split('.').all(|part| {
            !part.is_empty() && !part.starts_with('-') && !part.ends_with('-') && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        }) && host.rsplit('.').next().is_some_and(|end| !end.bytes().all(|b| b.is_ascii_digit()))
            && reqwest::Url::parse(site).is_ok_and(|url| url.domain() == Some(host))
    })
}

fn saved_site(raw: &str) -> Option<String> {
    let host = raw.trim().trim_end_matches('/').to_ascii_lowercase();
    let site = if host.contains("://") { host } else { format!("https://{host}") };
    valid_site(&site).then_some(site)
}

struct Panel {
    key: String,
    skill: String,
    sites: Vec<String>,
    path: String,
    name: String,
    values: Value,
    start: Vec<(String, Value)>,
}

fn panel(raw: &Value, skill: &str, own: &Value, source: &Source, dropped: &mut Vec<String>) -> Option<Panel> {
    let key = format!("{skill}/{}", short(&raw["id"]));
    let mut lost = |why: String| dropped.push(format!("{key}: {why}"));
    let wrong = [
        ("id", !raw["id"].as_str().is_some_and(valid_id)),
        ("title", text(&raw["title"], 80).is_empty()),
        ("path", !raw["path"].as_str().is_some_and(valid_path)),
        ("ref", !raw["ref"].as_str().is_some_and(|name| !name.trim().is_empty() && name.chars().count() <= 200)),
    ];
    if let Some((field, _)) = wrong.iter().find(|(_, wrong)| *wrong) {
        lost(format!("{field} is missing or not valid"));
        return None;
    }
    let mut sites: Vec<String> = Vec::new();
    if list(&raw["sites"]).len() > 5 {
        lost("only the first 5 sites are used".into());
    }
    for site in list(&raw["sites"]).iter().take(5) {
        let found = match site["value"].as_str() {
            Some(name) => (source.saved)(skill, name).and_then(|value| saved_site(&value)),
            None => {
                let found = site.as_str().filter(|site| valid_site(site)).map(str::to_string);
                if found.is_none() {
                    lost(format!("the site {} is not valid", short(site)));
                }
                found
            }
        };
        if let Some(site) = found.filter(|site| !sites.contains(site)) {
            sites.push(site);
        }
    }
    if sites.is_empty() {
        lost("no site is left".into());
        return None;
    }
    let kept = values(&raw["values"], &mut lost);
    let entries = list(&raw["start"]);
    if entries.len() > 3 {
        lost("only the first 3 entries of start are used".into());
    }
    let mut start: Vec<(String, Value)> = Vec::new();
    for entry in entries.iter().take(3) {
        let name = short(entry);
        let Some(id) = entry.as_str().filter(|id| valid_id(id) && raw["actions"][*id].is_object()) else {
            lost(format!("start: there is no action {name}"));
            continue;
        };
        if start.iter().any(|(other, _)| other == id) {
            continue;
        }
        match action(&raw["actions"][id], own, source, &mut |why| lost(format!("action {name}: {why}"))) {
            Ok(found) => start.push((id.into(), found)),
            Err(why) => lost(format!("action {name}: {why}")),
        }
    }
    if start.is_empty() {
        lost("no start action is left".into());
        return None;
    }
    Some(Panel {
        key: format!("{skill}/{}", raw["id"].as_str()?),
        skill: skill.into(),
        sites,
        path: raw["path"].as_str()?.into(),
        name: raw["ref"].as_str()?.into(),
        values: kept,
        start,
    })
}

fn find(source: &Source) -> (Vec<Panel>, Vec<String>) {
    let mut skills: Vec<String> = std::fs::read_dir(source.home).into_iter().flatten().flatten()
        .filter(|entry| entry.path().join("panel.json").is_file())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    skills.sort();
    let (mut panels, mut dropped) = (Vec::new(), Vec::new());
    for skill in skills {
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
            let Some(found) = panel(raw, &skill, &own, source, &mut dropped) else { continue };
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

fn served(source: &Source) -> Value {
    let (panels, dropped) = find(source);
    let panels: Vec<Value> = panels.iter().map(|panel| {
        let start: Vec<Value> = panel.start.iter().map(|(id, action)| json!({ "id": id, "label": action["label"] })).collect();
        json!({ "key": panel.key, "sites": panel.sites, "path": panel.path, "start": start })
    }).collect();
    json!({ "panels": panels, "missing": [], "dropped": dropped })
}

fn installed<T>(home: &Path, get: impl FnOnce(&Source) -> T) -> T {
    let pages = std::cell::OnceCell::new();
    let saved = |skill: &str, key: &str| {
        let plugin = std::fs::read_to_string(home.join(skill).join(crate::plugins::OWNER)).ok()?;
        crate::plugin_page::saved(pages.get_or_init(crate::plugins::pages).get(plugin.trim())?, key)
    };
    get(&Source { home, saved: &saved })
}

pub fn all() -> Value {
    match crate::plugins::skills_home() {
        Ok(home) => installed(&home, served),
        Err(_) => json!({ "panels": [], "missing": [], "dropped": [] }),
    }
}

pub fn sites(home: &Path, skills: &[String]) -> Vec<String> {
    if !skills.iter().any(|skill| home.join(skill).join("panel.json").is_file()) {
        return Vec::new();
    }
    let mut sites: Vec<String> = installed(home, find).0.into_iter().filter(|panel| skills.contains(&panel.skill)).flat_map(|panel| panel.sites).collect();
    sites.sort();
    sites.dedup();
    sites
}

#[derive(Debug, Clone, PartialEq)]
pub struct Start {
    pub prompt: String,
    pub shown: String,
    pub title: String,
}

fn prepare(source: &Source, key: &str, action: &str, address: &str) -> Result<Start, &'static str> {
    let panel = find(source).0.into_iter().find(|panel| panel.key == key).ok_or("not_installed")?;
    let action = panel.start.iter().find(|(id, _)| id == action).map(|(_, action)| action).ok_or("not_installed")?;
    let get = |field: &str| action[field].as_str().unwrap_or_default();
    let (mut vars, origin, url) = match_url(&panel.path, address).ok_or("not_for_page")?;
    if !panel.sites.contains(&origin) {
        return Err("not_for_page");
    }
    let name = fill(&panel.name, &vars);
    let own = |skill: &str| source.home.join(skill).to_string_lossy().into_owned();
    vars.insert("site".into(), origin.trim_start_matches("https://").into());
    vars.insert("ref".into(), name.clone());
    vars.insert("url".into(), url);
    vars.insert("skill".into(), own(if get("skill").is_empty() { &panel.skill } else { get("skill") }));
    vars.insert("skills".into(), source.home.to_string_lossy().into_owned());
    vars.extend(EMPTY.map(|name| (name.to_string(), String::new())));
    let extra: Vars = [&panel.values, &action["values"]].into_iter().filter_map(Value::as_object).flatten()
        .filter(|(name, _)| !EMPTY.contains(&name.as_str()))
        .map(|(name, value)| (name.clone(), value.as_str().unwrap_or_default().to_string())).collect();
    let extra: Vars = extra.into_iter().map(|(name, value)| (name, fill(&value, &vars))).collect();
    vars.extend(extra);
    let said = if get("fresh").is_empty() { get("prompt") } else { get("fresh") };
    let prompt = [get("system"), said].map(|text| fill(text, &vars).trim().to_string()).into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n\n");
    let or = |first: String, second: String| if first.trim().is_empty() { second } else { first };
    Ok(Start {
        prompt,
        shown: or(fill(get("asked"), &vars), get("label").into()),
        title: or(fill(get("chat_title"), &vars), format!("{} {name}", get("label"))).chars().take(200).collect(),
    })
}

pub fn start(key: &str, action: &str, address: &str) -> Result<Start, &'static str> {
    let home = crate::plugins::skills_home().map_err(|_| "not_installed")?;
    installed(&home, |source| prepare(source, key, action, address))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PULL: &str = "/{owner}/{repo}/pull/{num:digits}";
    const SITE: &str = "https://github.com";

    struct Home(tempfile::TempDir);

    impl Home {
        fn new() -> Self {
            Home(tempfile::tempdir().unwrap())
        }
        fn put(&self, skill: &str, panels: &[Value], prompts: Value) {
            let dir = self.0.path().join(skill);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("panel.json"), json!({ "panels": panels }).to_string()).unwrap();
            std::fs::write(dir.join("prompts.json"), prompts.to_string()).unwrap();
        }
        fn with<T>(&self, get: impl FnOnce(&Source) -> T) -> T {
            get(&Source { home: self.0.path(), saved: &|skill, key| match (skill, key) {
                ("own", "site") => Some("Desk.example.com/".into()),
                ("own", "port") => Some("https://desk.example.com:8000".into()),
                _ => None,
            } })
        }
        fn served(&self) -> Value {
            self.with(served)
        }
        fn start(&self, key: &str, action: &str, url: &str) -> Result<Start, &'static str> {
            self.with(|source| prepare(source, key, action, url))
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
            "id": "pull", "title": "Pull", "sites": [SITE], "path": PULL, "ref": "{owner}/{repo}#{num}", "connection": "prReview",
            "feedback": { "area": "pr", "ref": "{ref}" }, "auto": "auto", "start": ["look", "fix"], "interrupted": " (stopped)", "keep": true, "helpdesk": true,
            "values": { "issue": "{ref}", "transcript": "[[\n\nReview:\n{report}]]{turns}" },
            "ask": [{ "words": ["run it"], "action": "verify" }, { "action": "talk" }],
            "footer": [{ "menu": "More", "items": ["chat", "fix"] }, "push"],
            "actions": {
                "look": { "label": "Look", "asked": "Review", "run": "Look {ref}", "system": ["plain", "about"], "prompt": "look", "output": "review", "carry_on": "talk", "context": "ticket", "skip_section": "## Bot", "turns": "gone", "model": "slow", "then": "gone" },
                "verify": { "label": "Verify", "prompt": "gone", "mode": "verify" },
                "fix": { "label": "Fix", "say": "Fix {ref}", "prompt": "fix.prompt", "skill": "helper", "mode": "fix", "prepares": "answer", "chat_title": "Fix for {num}" },
                "push": { "label": "Push", "prompt": "fix.prompt", "skill": "gone", "mode": "push-pr" },
            },
        });
        let prompts = json!({
            "look": "Look at {ref}.[[ By @{author}.]][[ Checks {checks}]]{transcript}", "plain": "Plain {url}", "about": ["About", "{skill} {skills} {benches}"],
        });
        (panel, prompts)
    }

    fn both(home: &Home) -> Value {
        let (panel, prompts) = full();
        home.put("own", &[panel.clone()], prompts);
        std::fs::create_dir_all(home.0.path().join("helper")).unwrap();
        std::fs::write(home.0.path().join("helper/prompts.json"), json!({ "fix": { "prompt": "Fix {issue} {skill}" } }).to_string()).unwrap();
        panel
    }

    const PAGE: &str = "https://github.com/o/r/pull/7/files";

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
            assert_eq!((names["num"].as_str(), origin.as_str(), url.as_str()), ("5", SITE, "https://github.com/o/r/issues/5"));
        }
        for bad in ["http://github.com/o/r/issues/5", "https://github.com@example.com/o/r/issues/5", "https://github.com?/o/r/issues/5"] {
            assert!(match_url(issue, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn the_documented_example_works() {
        let home = Home::new();
        let (panel, prompts) = example();
        let (id, action) = (panel["id"].as_str().unwrap().to_string(), panel["start"][0].as_str().unwrap().to_string());
        home.put("my-skill", &[panel], prompts);
        let all = home.served();
        assert_eq!((&all["dropped"], &all["panels"][0]["key"]), (&json!([]), &json!(format!("my-skill/{id}"))));
        let url = all["panels"][0]["sites"][0].as_str().unwrap().to_string() + &all["panels"][0]["path"].as_str().unwrap().split('/').map(|part| match path_name(part) {
            Some((_, true)) => "7",
            Some(_) => "x",
            None => part,
        }).collect::<Vec<_>>().join("/");
        assert!(!home.start(&format!("my-skill/{id}"), &action, &url).unwrap().prompt.contains('{'));
    }

    #[test]
    fn words_of_older_plugins_are_ignored_and_their_buttons_stay() {
        let home = Home::new();
        both(&home);
        assert_eq!(home.served(), json!({
            "panels": [{ "key": "own/pull", "sites": [SITE], "path": PULL, "start": [{ "id": "look", "label": "Look" }, { "id": "fix", "label": "Fix" }] }],
            "missing": [], "dropped": [],
        }));
        let root = home.0.path();
        assert_eq!(home.start("own/pull", "look", PAGE).unwrap(), Start {
            prompt: format!("Plain https://github.com/o/r/pull/7 About {} {}\n\nLook at o/r#7.", root.join("own").display(), root.display()),
            shown: "Review".into(), title: "Look o/r#7".into(),
        });
        assert_eq!(home.start("own/pull", "fix", PAGE).unwrap(), Start {
            prompt: format!("Fix o/r#7 {}", root.join("helper").display()), shown: "Fix".into(), title: "Fix for 7".into(),
        });
    }

    #[test]
    fn every_dropped_part_gives_a_line() {
        let (panel, prompts) = full();
        for (path, value, line, left) in [
            ("/id", json!("A b"), "id is missing or not valid", false),
            ("/title", json!(""), "title is missing or not valid", false),
            ("/path", json!("/{x}"), "path is missing or not valid", false),
            ("/ref", json!(7), "ref is missing or not valid", false),
            ("/sites", json!(["https://*.example.com"]), "the site https://*.example.com is not valid", false),
            ("/sites", json!([SITE, "http://example.com"]), "the site http://example.com is not valid", true),
            ("/sites", json!([{ "value": "none" }]), "no site is left", false),
            ("/start", json!(["gone"]), "no start action is left", false),
            ("/start", json!(["look", "gone"]), "start: there is no action gone", true),
            ("/values/issue", json!(1), "value issue is not valid", true),
            ("/actions/look/label", json!(""), "action look: no label", true),
            ("/actions/look/prompt", json!("gone"), "action look: prompt names no text in prompts.json", true),
            ("/actions/fix/skill", json!("../own"), "action fix: needs the skill ../own", true),
        ] {
            let home = Home::new();
            both(&home);
            let mut changed = panel.clone();
            let (parent, field) = path.rsplit_once('/').unwrap();
            changed.pointer_mut(parent).unwrap()[field] = value;
            home.put("own", &[changed], prompts.clone());
            let all = home.served();
            assert!(list(&all["dropped"]).iter().any(|found| found.as_str().unwrap().ends_with(line)), "{path} {line} {}", all["dropped"]);
            assert_eq!(all["panels"].as_array().unwrap().len() == 1, left, "{path} {line}");
        }

        let home = Home::new();
        let mut many = panel.clone();
        for i in 0..12 {
            many["actions"][format!("a{i}")] = json!({ "label": "A", "prompt": "plain" });
            many["values"][format!("a_{}", "x".repeat(i + 1))] = json!("v");
        }
        many["start"] = json!(["a0", "a1", "a2", "a3"]);
        many["sites"] = (0..6).map(|n| format!("https://s{n}.example.com")).collect();
        home.put("own", &[many, panel.clone(), panel.clone(), panel.clone(), panel.clone(), panel], prompts);
        let all = home.served();
        assert_eq!((list(&all["panels"][0]["sites"]).len(), list(&all["panels"][0]["start"]).len()), (5, 3));
        let dropped = all["dropped"].to_string();
        for line in ["the first 5 sites", "the first 10 values", "the first 3 entries of start", "the first 5 panels", "this id is used twice"] {
            assert!(dropped.contains(line), "{line} {dropped}");
        }
        let file = home.0.path().join("own/panel.json");
        std::fs::write(&file, " ".repeat(65 * 1024)).unwrap();
        assert_eq!(home.served()["dropped"], json!(["own: panel.json is larger than 64 KB"]));
        std::fs::write(&file, "{").unwrap();
        assert!(home.served()["dropped"][0].as_str().unwrap().starts_with("own: panel.json is not valid JSON"));
    }

    #[test]
    fn a_site_is_one_exact_name() {
        for good in ["https://example.com", "https://a-b.example.co", "https://1.example.com"] {
            assert!(valid_site(good), "{good}");
        }
        for bad in ["http://example.com", "https://*.example.com", "https://example.com/", "https://example.com/a", "https://example.com:8000", "https://127.0.0.1", "https://1.2", "https://0x7f.1", "https://localhost", "https://[::1]", "https://a@example.com", "https://example.com.", "https://Example.com", "https://", "example.com", "https://ex ample.com"] {
            assert!(!valid_site(bad), "{bad}");
        }
        let home = Home::new();
        let (mut panel, prompts) = full();
        panel["sites"] = json!([{ "value": "site" }, { "value": "port" }, { "value": "none" }]);
        home.put("own", &[panel], prompts);
        assert_eq!(home.served()["panels"][0]["sites"], json!(["https://desk.example.com"]));
    }

    #[test]
    fn a_button_belongs_to_its_page() {
        let home = Home::new();
        both(&home);
        for bad in ["https://github.com/o/r/issues/7", "https://example.com/o/r/pull/7", "http://github.com/o/r/pull/7", "https://github.com:8443/o/r/pull/7", "https://github.com/o/r/pull/{ref}", ""] {
            assert_eq!(home.start("own/pull", "look", bad), Err("not_for_page"), "{bad}");
        }
        for (key, action) in [("own/other", "look"), ("../own/pull", "look"), ("own/pull", "gone"), ("own/pull", "verify")] {
            assert_eq!(home.start(key, action, PAGE), Err("not_installed"), "{key} {action}");
        }
    }

    #[test]
    #[ignore = "reads a folder with the skills of installed plugins from ALTER_PANEL_SKILLS"]
    fn installed_plugins_keep_their_buttons() {
        let home = std::path::PathBuf::from(std::env::var("ALTER_PANEL_SKILLS").unwrap());
        let source = Source { home: &home, saved: &|_, _| None };
        let all = served(&source);
        println!("{all:#}");
        assert_eq!(all["dropped"], json!([]));
        for panel in find(&source).0 {
            let path = panel.path.split('/').map(|part| match path_name(part) {
                Some((_, true)) => "7",
                Some(_) => "x",
                None => part,
            }).collect::<Vec<_>>().join("/");
            for (id, _) in &panel.start {
                let start = prepare(&source, &panel.key, id, &format!("{}{path}", panel.sites[0])).unwrap();
                println!("{} {id}: {} | {} | {} characters", panel.key, start.shown, start.title, start.prompt.len());
                for name in EMPTY {
                    assert!(!start.prompt.contains(&format!("{{{name}}}")), "{name}");
                }
            }
        }
    }
}
