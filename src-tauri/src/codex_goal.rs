use serde_json::{json, Value};

pub const BEFORE_TURN: u64 = 9;
pub const STATUS: &str = "alter-goal";

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", tag = "action", content = "text")]
pub enum Goal {
    Set(String),
    Resume,
    Clear,
}

impl Goal {
    pub fn before_turn(&self, thread: &str) -> Value {
        let (method, params) = match self {
            Goal::Set(text) => ("thread/goal/set", json!({ "threadId": thread, "objective": text, "status": "paused", "origin": "user" })),
            Goal::Resume => ("thread/goal/get", json!({ "threadId": thread })),
            Goal::Clear => ("thread/goal/clear", json!({ "threadId": thread, "origin": "user" })),
        };
        json!({ "id": BEFORE_TURN, "method": method, "params": params })
    }

    pub fn check(&self, answer: Result<Value, String>) -> Result<bool, String> {
        let answer = answer.map_err(|e| format!("Codex did not accept the goal. {e}"))?;
        if matches!(self, Goal::Resume) && !answer["goal"].is_object() {
            return Err("Codex has no goal for this chat. Set one with /goal.".into());
        }
        Ok(matches!(self, Goal::Clear))
    }
}

pub fn status(thread: &str, status: &str) -> Value {
    json!({ "id": STATUS, "method": "thread/goal/set", "params": { "threadId": thread, "status": status, "origin": "user" } })
}

pub async fn pause(stdin: &mut tokio::process::ChildStdin, lines: &mut crate::CodexLines, thread: &str) {
    if crate::codex_send(stdin, status(thread, "paused")).await.is_err() {
        return;
    }
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while let Some(line) = lines.recv().await {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            if event["id"] == STATUS && event["result"]["goal"]["status"] != "active" {
                break;
            }
        }
    })
    .await;
}
