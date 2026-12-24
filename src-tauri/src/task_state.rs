use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Default)]
pub struct TaskStates(Mutex<HashMap<String, String>>);

#[tauri::command]
pub fn set_task_state(states: tauri::State<'_, TaskStates>, conv_id: String, text: String) {
    states.set(conv_id, text);
}

const CLAUDE_HOOKS: &str = "alter-hooks";

pub fn claude_hooks() -> Value {
    json!({
        "type": "control_request", "request_id": CLAUDE_HOOKS,
        "request": { "subtype": "initialize", "hooks": { "SessionStart": [{ "matcher": "compact", "hookCallbackIds": ["alter-state"] }] } }
    })
}

pub fn claude_hook(line: &str) -> Option<Value> {
    if !line.contains("hook_callback") && !line.contains(CLAUDE_HOOKS) {
        return None;
    }
    serde_json::from_str(line).ok().filter(|event: &Value| {
        (event["type"] == "control_request" && event["request"]["subtype"] == "hook_callback")
            || (event["type"] == "control_response" && event["response"]["request_id"] == CLAUDE_HOOKS)
    })
}

impl TaskStates {
    pub fn set(&self, chat: String, text: String) {
        let mut states = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if text.is_empty() {
            states.remove(&chat);
        } else {
            states.insert(chat, text);
        }
    }

    fn get(&self, chat: &str) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).get(chat).cloned()
    }

    pub fn claude_answer(&self, chat: &str, event: &Value, stopped: bool) -> Option<Value> {
        if event["type"] != "control_request" {
            return None;
        }
        let input = &event["request"]["input"];
        let text = self.get(chat).filter(|_| !stopped && input["source"] == "compact" && input["agent_id"].is_null());
        let answer = text.map_or(json!({}), |text| json!({ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": text } }));
        Some(json!({ "type": "control_response", "response": { "subtype": "success", "request_id": event["request_id"], "response": answer } }))
    }

    pub fn codex_note(&self, chat: &str, thread: &str) -> Option<Value> {
        Some(json!({
            "id": 0, "method": "thread/inject_items",
            "params": { "threadId": thread, "items": [{ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": self.get(chat)? }] }] }
        }))
    }
}

#[derive(Default)]
pub struct CodexCompaction(bool);

impl CodexCompaction {
    pub fn note_due(&mut self, event: &Value, thread: &str) -> bool {
        let params = &event["params"];
        if params["threadId"] != thread {
            return false;
        }
        let item = params["item"]["type"].as_str();
        let read_next = match event["method"].as_str() {
            Some("item/completed") => {
                self.0 |= item == Some("contextCompaction");
                false
            }
            Some("item/started") => matches!(item, Some("commandExecution" | "fileChange" | "mcpToolCall" | "dynamicToolCall" | "collabAgentToolCall" | "imageView" | "sleep")),
            Some("turn/completed") => params["turn"]["status"] != "interrupted",
            _ => false,
        };
        read_next && std::mem::take(&mut self.0)
    }
}

#[test]
fn codex_note_waits_for_a_tool_or_the_end_of_the_turn() {
    let item = |state: &str, kind: &str, thread: &str| json!({ "method": format!("item/{state}"), "params": { "threadId": thread, "item": { "type": kind } } });
    let ended = |status: &str| json!({ "method": "turn/completed", "params": { "threadId": "t", "turn": { "status": status } } });
    let mut compaction = CodexCompaction::default();
    let mut due = |event: Value| compaction.note_due(&event, "t");
    assert!(!due(item("started", "commandExecution", "t")));
    assert!(!due(item("completed", "contextCompaction", "worker")));
    assert!(!due(ended("completed")));
    assert!(!due(item("completed", "contextCompaction", "t")));
    for kind in ["userMessage", "reasoning", "agentMessage", "webSearch"] {
        assert!(!due(item("started", kind, "t")));
    }
    assert!(!due(item("started", "commandExecution", "worker")));
    assert!(due(item("started", "mcpToolCall", "t")));
    assert!(!due(item("started", "commandExecution", "t")));
    assert!(!due(ended("completed")));
    assert!(!due(item("completed", "contextCompaction", "t")));
    assert!(!due(ended("interrupted")));
    assert!(due(ended("completed")));
}

#[test]
fn state_answers_only_the_main_chat_compaction_and_never_after_stop() {
    let states = TaskStates::default();
    let hook = |source: &str, agent: Value| json!({
        "type": "control_request", "request_id": "r",
        "request": { "subtype": "hook_callback", "callback_id": "alter-state", "input": { "source": source, "agent_id": agent } }
    });
    let text = |chat: &str, event: &Value, stopped| states.claude_answer(chat, event, stopped).unwrap()["response"]["response"]["hookSpecificOutput"]["additionalContext"].clone();
    states.set("chat".into(), "Request".into());
    assert_eq!(text("chat", &hook("compact", Value::Null), false), "Request");
    assert!(text("chat", &hook("compact", Value::Null), true).is_null());
    assert!(text("chat", &hook("compact", "sub".into()), false).is_null());
    assert!(text("other", &hook("compact", Value::Null), false).is_null());
    assert_eq!(states.codex_note("chat", "t").unwrap()["params"]["threadId"], "t");
    states.set("chat".into(), String::new());
    assert!(text("chat", &hook("compact", Value::Null), false).is_null());
    assert!(states.codex_note("chat", "t").is_none());
}
