use super::*;
use serde_json::{json, Value};
use std::io::Write;
use std::sync::Arc;
use tauri::test::MockRuntime;
use tokio::sync::watch;

const STEPS: usize = 6;
const NOTE: &str = "Task state kept by Alter. Messages from the user still waiting. Each arrives later as its own message, so keep them in mind but do not act on them yet:\n- Send the report to KESTREL.";

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

struct Chat {
    app: tauri::App<MockRuntime>,
    codex: bool,
    goal: Option<codex_goal::Goal>,
    folder: String,
    model: Option<String>,
    log: Arc<Mutex<std::fs::File>>,
    session: Arc<Mutex<Option<String>>>,
    working: watch::Sender<bool>,
}

fn note(log: &Mutex<std::fs::File>, event: Value) {
    let line = format!("{}\n", json!({ "at": chrono::Utc::now().timestamp_millis(), "alter": event }));
    log.lock().unwrap().write_all(line.as_bytes()).unwrap();
}

impl Chat {
    fn open(codex: bool, dir: &std::path::Path) -> Self {
        let app = tauri::test::mock_app();
        app.manage(local_runs::Registry::open(dir.join("runs")));
        app.manage(ChatCancel::default());
        app.manage(codex_follow_up::Routes::default());
        app.manage(ClaudeState::default());
        app.manage(AskReplies::default());
        app.manage(task_state::TaskStates::default());
        app.state::<task_state::TaskStates>().set("check".into(), NOTE.into());
        let log = std::fs::OpenOptions::new().append(true).create(true).open(dir.join("log.jsonl")).unwrap();
        Self {
            app,
            codex,
            goal: None,
            folder: dir.join("work").display().to_string(),
            model: var("ALTER_CHECK_MODEL"),
            log: Arc::new(Mutex::new(log)),
            session: Arc::default(),
            working: watch::channel(false).0,
        }
    }

    async fn turn(&self, run: &str, prompt: String) -> Option<String> {
        let (log, session, working) = (self.log.clone(), self.session.clone(), self.working.clone());
        let failure: Arc<Mutex<Option<String>>> = Arc::default();
        let failed = failure.clone();
        let channel = tauri::ipc::Channel::new(move |body| {
            let line: String = body.deserialize()?;
            if let Some(error) = line.strip_prefix("alter_stream_error:") {
                *failed.lock().unwrap() = Some(error.to_string());
            }
            let Ok(event) = serde_json::from_str::<Value>(&line) else { return Ok(()) };
            if let Some(id) = event["thread_id"].as_str().or(event["session_id"].as_str()) {
                *session.lock().unwrap() = Some(id.to_string());
            }
            if event["type"] == "alter_follow_up" {
                note(&log, json!({ "confirmed": event["followUpId"] }));
            }
            if event["type"] == "alter_commands_stopped" {
                note(&log, json!({ "stopped": event["commands"] }));
            }
            let tool = event["params"]["item"]["type"] == "commandExecution"
                || event["message"]["content"].as_array().is_some_and(|blocks| blocks.iter().any(|b| b["type"] == "tool_use"));
            if tool {
                working.send_replace(true);
            }
            Ok(())
        });
        let session = self.session.lock().unwrap().clone();
        let (app, chat, run_id, folder, model) = (self.app.handle().clone(), "check".to_string(), run.to_string(), Some(self.folder.clone()), self.model.clone());
        note(&self.log, json!({ "turn": run }));
        let effort = Some("low".to_string());
        let result = if self.codex {
            codex_chat(app, prompt, folder, chat, run_id, session, model, effort, None, Some("auto".into()), None, None, None, None, None, None, self.goal.clone(), None, None, channel).await
        } else {
            claude_code(app, prompt, folder, chat, run_id, session, model, effort, None, Some("bypassPermissions".into()), None, None, None, None, None, None, None, None, None, None, None, channel).await
        };
        let error = result.err().or(failure.lock().unwrap().take());
        note(&self.log, json!({ "ended": run, "error": error, "session": *self.session.lock().unwrap() }));
        error
    }

    async fn kept(&self) -> Option<u32> {
        let slot = self.app.state::<ClaudeState>().slot("check").await;
        let guard = slot.lock().await;
        guard.as_ref().and_then(|p| p.pid)
    }

    async fn follow_up(&self, id: &str, text: String) -> bool {
        note(&self.log, json!({ "sent": id }));
        let (chat, run, id) = ("check".to_string(), "task".to_string(), id.to_string());
        let answer = if self.codex {
            codex_follow_up::codex_follow_up(self.app.state(), chat, run, text, id.clone()).await
        } else {
            claude_follow_up(self.app.state(), chat, run, id.clone(), text).await
        };
        note(&self.log, json!({ "answered": id, "accepted": answer }));
        answer == Ok(false)
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "started by scripts/three-tasks.mjs"]
async fn drive() {
    let dir = std::path::PathBuf::from(var("ALTER_CHECK_DIR").expect("run scripts/three-tasks.mjs"));
    let chat = Chat::open(var("ALTER_CHECK_PROVIDER").as_deref() == Some("codex"), &dir);
    let seconds = var("ALTER_CHECK_STEP").unwrap_or_else(|| "2".into());
    let steps: String = (1..=STEPS).map(|n| format!("sleep {seconds}; echo step-{n} >> steps.txt\n")).collect();
    let task = format!("Run these {STEPS} shell commands in order. Make one separate tool call per command, in the foreground, and wait for each to finish before the next:\n\n{steps}\nAfter the last one, reply with the word done.");
    let ask = |n: usize| format!("Also run this once, as its own tool call: echo extra-{n} >> extras.txt");
    let gap = std::time::Duration::from_millis(var("ALTER_CHECK_GAP").and_then(|ms| ms.parse().ok()).unwrap_or(500));
    let mut working = chat.working.subscribe();
    let send = async {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(120), working.wait_for(|on| *on)).await;
        let one = |n: usize| {
            let (chat, text) = (&chat, ask(n));
            async move {
                tokio::time::sleep(gap * n as u32).await;
                chat.follow_up(&n.to_string(), text).await
            }
        };
        <[bool; 3]>::from(tokio::join!(one(1), one(2), one(3)))
    };
    let (_, queued) = tokio::join!(chat.turn("task", task), send);
    for (i, _) in queued.iter().enumerate().filter(|(_, queued)| **queued) {
        chat.turn(&format!("queued-{}", i + 1), ask(i + 1)).await;
    }
    chat.turn("next", "Reply with the word ready.".into()).await;
    chat.turn("compact", "/compact".into()).await;
    chat.turn("recall", "Without tools, in at most 3 short lines: what was my first request in this chat, is it finished, and which of my messages are still waiting?".into()).await;
    chat.app.state::<ClaudeState>().close("check").await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "started by scripts/three-tasks.mjs"]
async fn codex_stays_open_only_while_idle() {
    let dir = std::path::PathBuf::from(var("ALTER_CHECK_DIR").expect("run scripts/three-tasks.mjs"));
    let mut chat = Chat::open(true, &dir);
    chat.turn("goal", "start a goal".into()).await;
    assert_eq!(chat.kept().await, None, "an active goal");
    chat.turn("resumed-goal", "ready".into()).await;
    assert_eq!(chat.kept().await, None, "a resumed active goal");
    chat.turn("goal-done", "finish the goal".into()).await;
    let first = chat.kept().await;
    assert!(first.is_some(), "a finished goal");
    chat.turn("same", "ready".into()).await;
    assert_eq!(chat.kept().await, first, "the same settings");
    chat.model = Some("other".into());
    chat.turn("model", "ready".into()).await;
    let second = chat.kept().await;
    assert!(second.is_some() && second != first, "another model");
    chat.app.state::<ClaudeState>().close_stale().await;
    assert_eq!(chat.kept().await, second, "an idle process");
    chat.turn("wakes", "wake up later".into()).await;
    for _ in 0..100 {
        chat.app.state::<ClaudeState>().close_stale().await;
        if chat.kept().await.is_none() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(chat.kept().await, None, "a turn that Codex started by itself");
    chat.working.send_replace(false);
    let mut working = chat.working.subscribe();
    let stop = async {
        working.wait_for(|on| *on).await.unwrap();
        chat.app.state::<local_runs::Registry>().stop("check", Some("late-stop"), Some("codex"));
    };
    tokio::join!(chat.turn("late-stop", "end as it is stopped".into()), stop);
    assert_eq!(chat.kept().await, None, "a stop that came as the turn ended");
    chat.turn("command", "leave a command".into()).await;
    assert_eq!(chat.kept().await, None, "a command that is still running");
    let log = std::fs::read_to_string(dir.join("log.jsonl")).unwrap();
    let stopped: Vec<Value> = log.lines().filter_map(|line| Some(serde_json::from_str::<Value>(line).ok()?["alter"].get("stopped")?.clone())).collect();
    assert_eq!(stopped, [json!([{ "type": "commandExecution", "id": "left", "command": "sleep 60" }])], "only the open command is named");
    assert!(chat.turn("failed", "fail".into()).await.is_some());
    assert_eq!(chat.kept().await, None, "a failed turn");
    let error = chat.turn("broken", "crash".into()).await.unwrap();
    assert!(error.ends_with("Codex error output:\n2026-01-01 ERROR bad [config]"), "{error:?}");
}

#[test]
#[ignore = "started by scripts/three-tasks.mjs"]
fn locate() {
    println!("found {}", json!({ "claude": local_cli::claude_bin(), "codex": local_cli::find("codex") }));
}

#[test]
fn three_follow_ups_are_read_while_the_first_task_runs() {
    let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/three-tasks.mjs");
    let out = std::process::Command::new("node").arg(script).env("ALTER_CHECK_BIN", std::env::current_exe().unwrap()).output().unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "started by scripts/three-tasks.mjs"]
async fn codex_works_until_the_goal_is_met() {
    let dir = std::path::PathBuf::from(var("ALTER_CHECK_DIR").expect("run scripts/three-tasks.mjs"));
    let mut chat = Chat::open(true, &dir);
    let goal = || serde_json::from_str::<Value>(&std::fs::read_to_string(dir.join("own-goal")).unwrap()).unwrap();
    chat.goal = Some(codex_goal::Goal::Resume);
    let none = chat.turn("no-goal", "Continue working toward the goal.".into()).await;
    assert_eq!(none.as_deref(), Some("Codex has no goal for this chat. Set one with /goal."));

    chat.goal = Some(codex_goal::Goal::Set("three turns".into()));
    assert_eq!(chat.turn("goal-set", "three turns".into()).await, None);
    assert_eq!((goal()["status"].as_str(), goal()["turns"].as_u64()), (Some("complete"), Some(3)));

    chat.goal = Some(codex_goal::Goal::Set("never".into()));
    let stop = async {
        while goal()["turns"].as_u64() < Some(2) || goal()["objective"] != "never" {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        codex_interrupt(chat.app.state(), "check".into(), "goal-stop".into());
    };
    tokio::join!(chat.turn("goal-stop", "never".into()), stop);
    assert_eq!((goal()["status"].as_str(), goal()["objective"].as_str()), (Some("paused"), Some("never")), "a stopped goal is paused");
    let turns = goal()["turns"].as_u64();

    chat.goal = None;
    chat.turn("goal-plain", "ready".into()).await;
    assert_eq!((goal()["status"].as_str(), goal()["turns"].as_u64()), (Some("paused"), turns), "a normal message leaves it paused");

    chat.goal = Some(codex_goal::Goal::Clear);
    assert_eq!(chat.turn("goal-clear", "/goal clear".into()).await, None);
    assert_eq!(goal(), Value::Null);
}
