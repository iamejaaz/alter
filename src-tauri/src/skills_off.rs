use serde_json::{json, Map, Value};
use std::sync::Mutex;

static OFF: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn off() -> Vec<String> {
    OFF.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub fn set_skills_off(mut names: Vec<String>) {
    names.sort();
    names.dedup();
    *OFF.lock().unwrap_or_else(|e| e.into_inner()) = names;
}

#[tauri::command]
pub fn installed_skills() -> Vec<crate::SkillEntry> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(std::path::PathBuf::from) else { return Vec::new() };
    listed(&home)
}

fn listed(home: &std::path::Path) -> Vec<crate::SkillEntry> {
    let mut out: Vec<crate::SkillEntry> = Vec::new();
    for root in [".claude", ".agents", ".codex"] {
        for (name, description, file) in crate::claude_skill_files(&home.join(root)) {
            if !out.iter().any(|s| s.name == name) {
                out.push(crate::SkillEntry { name, description, project: false, file: file.display().to_string() });
            }
        }
    }
    out.sort_by_key(|s| s.name.to_lowercase());
    out
}

pub fn key() -> String {
    off().join("\n")
}

pub fn claude_settings(fast: bool, ask: &[String], limits: Option<&crate::panel_limits::Claude>) -> Option<String> {
    settings(fast, ask, &off(), limits)
}

fn settings(fast: bool, ask: &[String], off: &[String], limits: Option<&crate::panel_limits::Claude>) -> Option<String> {
    let mut settings = Map::new();
    if fast {
        settings.insert("fastMode".into(), true.into());
    }
    if !ask.is_empty() {
        settings.insert("permissions".into(), json!({ "ask": ask }));
    }
    if let Some(limits) = limits {
        limits.settings(&mut settings);
    }
    if !off.is_empty() {
        settings.insert("skillOverrides".into(), off.iter().map(|name| (name.clone(), json!("off"))).collect::<Map<_, _>>().into());
    }
    (!settings.is_empty()).then(|| Value::from(settings).to_string())
}

pub fn codex_config(config: &mut Value) {
    let off = off();
    if !off.is_empty() {
        config["skills.config"] = off.iter().map(|name| json!({ "name": name, "enabled": false })).collect();
    }
}

#[test]
fn skills_that_are_off_reach_claude_and_leave_other_settings_alone() {
    assert_eq!(settings(false, &[], &[], None), None);
    assert_eq!(settings(true, &[], &[], None).unwrap(), r#"{"fastMode":true}"#);
    let both: Value = serde_json::from_str(&settings(true, &["mcp__claude-in-chrome".into()], &["a \"b\"".into()], None).unwrap()).unwrap();
    assert_eq!(both, json!({ "fastMode": true, "permissions": { "ask": ["mcp__claude-in-chrome"] }, "skillOverrides": { "a \"b\"": "off" } }));
}

#[test]
fn the_same_skill_in_two_places_is_listed_once() {
    let home = tempfile::tempdir().unwrap();
    for dir in [".claude/skills/one", ".agents/skills/one", ".codex/skills/two"] {
        let dir = home.path().join(dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), "---\ndescription: d\n---\nbody").unwrap();
    }
    assert_eq!(listed(home.path()).into_iter().map(|s| s.name).collect::<Vec<_>>(), ["one", "two"]);
}
