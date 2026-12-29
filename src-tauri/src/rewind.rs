use serde_json::Value;
use std::io::BufRead;
use std::path::{Path, PathBuf};

#[derive(serde::Deserialize)]
pub struct Rewind {
    pub at: String,
    pub prompt: String,
}

fn claude_folder(cmd: &std::process::Command) -> Option<PathBuf> {
    if let Some((_, value)) = cmd.get_envs().find(|(key, _)| *key == "CLAUDE_CONFIG_DIR") {
        return value.map(PathBuf::from);
    }
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|dir| !dir.is_empty()) {
        return Some(dir.into());
    }
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(|home| Path::new(&home).join(".claude"))
}

fn reaches(transcript: &Path, at: &str) -> bool {
    let Ok(file) = std::fs::File::open(transcript) else { return false };
    let mut found = false;
    for line in std::io::BufReader::new(file).split(b'\n') {
        let Ok(line) = line else { return false };
        let line = String::from_utf8_lossy(&line);
        if found {
            if line.contains("compact_boundary")
                && serde_json::from_str::<Value>(&line).is_ok_and(|v| v["subtype"] == "compact_boundary")
            {
                return false;
            }
        } else if line.contains(at) {
            found = serde_json::from_str::<Value>(&line)
                .is_ok_and(|v| v["uuid"] == at && v["type"] == "assistant" && v["isSidechain"] != true);
        }
    }
    found
}

fn session_files(cmd: &std::process::Command, session: uuid::Uuid) -> impl Iterator<Item = PathBuf> {
    claude_folder(cmd).and_then(|dir| std::fs::read_dir(dir.join("projects")).ok()).into_iter().flatten().flatten()
        .map(move |project| project.path().join(format!("{session}.jsonl")))
}

fn goal_end(transcript: &Path) -> Option<&'static str> {
    let file = std::fs::File::open(transcript).ok()?;
    let mut end = None;
    for line in std::io::BufReader::new(file).split(b'\n') {
        let line = line.ok()?;
        let line = String::from_utf8_lossy(&line);
        if !line.contains("goal_status") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        let goal = &entry["attachment"];
        if entry["type"] == "attachment" && goal["type"] == "goal_status" && entry["isSidechain"] != true {
            end = match (goal["met"] == true, goal["failed"] == true, goal["sentinel"] == true) {
                (true, _, true) => None,
                (true, ..) => Some("met"),
                (_, true, _) => Some("failed"),
                _ => Some("open"),
            };
        }
    }
    end
}

#[tauri::command]
pub async fn claude_goal(session_id: String, alter_profile: crate::profiles::Profile) -> Result<Option<&'static str>, String> {
    let session = uuid::Uuid::parse_str(&session_id).map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new("claude");
    if alter_profile.own() {
        cmd.env("CLAUDE_CONFIG_DIR", alter_profile.folder("claude"));
    }
    tokio::task::spawn_blocking(move || session_files(&cmd, session).find(|path| path.is_file()).and_then(|path| goal_end(&path)))
        .await
        .map_err(|e| e.to_string())
}

pub async fn claude_can(cmd: std::process::Command, session: Option<&str>, at: &str) -> bool {
    let (Some(Ok(session)), Ok(at)) = (session.map(uuid::Uuid::parse_str), uuid::Uuid::parse_str(at)) else { return false };
    tokio::task::spawn_blocking(move || {
        session_files(&cmd, session).any(|path| reaches(&path, &at.to_string()))
    })
    .await
    .unwrap_or(false)
}

pub fn codex_ends_at(opened: &Value, at: &str) -> bool {
    opened["thread"]["turns"].as_array().and_then(|turns| turns.last()).is_some_and(|turn| turn["id"] == at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_goal_counts_as_met_only_when_claude_saved_it_as_met() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let end = |goals: &[Value]| {
            let lines: Vec<_> = goals.iter().map(|goal| serde_json::json!({ "type": "attachment", "attachment": goal }).to_string()).collect();
            std::fs::write(file.path(), lines.join("\n") + "\n{\"type\":\"assistant\",\"text\":\"goal_status\"}\n").unwrap();
            goal_end(file.path())
        };
        let set = serde_json::json!({ "type": "goal_status", "met": false, "sentinel": true });
        let met = serde_json::json!({ "type": "goal_status", "met": true });
        let failed = serde_json::json!({ "type": "goal_status", "met": false, "failed": true });
        let cleared = serde_json::json!({ "type": "goal_status", "met": true, "sentinel": true });
        assert_eq!(end(&[set.clone(), met.clone()]), Some("met"));
        assert_eq!(end(&[met.clone(), set.clone(), failed]), Some("failed"));
        assert_eq!(end(&[met, set.clone()]), Some("open"));
        assert_eq!(end(&[set, cleared]), None);
        assert_eq!(end(&[]), None);
    }

    #[tokio::test]
    async fn a_claude_session_is_rewound_only_to_a_point_it_still_reads() {
        let home = tempfile::tempdir().unwrap();
        let (session, first, last) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let project = home.path().join("projects/-example");
        std::fs::create_dir_all(&project).unwrap();
        let line = |id: &str, kind: &str| format!("{{\"type\":\"{kind}\",\"uuid\":\"{id}\",\"isSidechain\":false}}\n");
        let file = project.join(format!("{session}.jsonl"));
        let can = |id: String, at: String| {
            let mut cmd = std::process::Command::new("claude");
            cmd.env("CLAUDE_CONFIG_DIR", home.path());
            async move { claude_can(cmd, Some(&id), &at).await }
        };
        std::fs::write(&file, line(&first, "assistant") + &line(&last, "user")).unwrap();
        assert!(can(session.clone(), first.clone()).await);
        assert!(!can(session.clone(), last.clone()).await);
        assert!(!can(session.clone(), uuid::Uuid::new_v4().to_string()).await);
        assert!(!can("../secret".into(), first.clone()).await);
        let compacted = line(&first, "assistant") + "{\"type\":\"system\",\"subtype\":\"compact_boundary\"}\n" + &line(&last, "assistant");
        std::fs::write(&file, compacted).unwrap();
        assert!(!can(session.clone(), first).await);
        assert!(can(session, last).await);
    }
}
