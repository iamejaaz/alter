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

pub async fn claude_can(cmd: std::process::Command, session: Option<&str>, at: &str) -> bool {
    let (Some(Ok(session)), Ok(at)) = (session.map(uuid::Uuid::parse_str), uuid::Uuid::parse_str(at)) else { return false };
    tokio::task::spawn_blocking(move || {
        let Some(projects) = claude_folder(&cmd).and_then(|dir| std::fs::read_dir(dir.join("projects")).ok()) else { return false };
        projects.flatten().any(|project| reaches(&project.path().join(format!("{session}.jsonl")), &at.to_string()))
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
