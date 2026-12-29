use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

type Key = (String, String);
type Receipt = oneshot::Sender<Result<bool, String>>;
const UNCERTAIN: &str = "Codex didn’t confirm delivery. Check the chat before sending the follow-up again.";

struct Request {
    child: Option<String>,
    text: Option<String>,
    follow_up_id: String,
    claimed: Arc<AtomicBool>,
    receipt: Option<Receipt>,
}

impl Drop for Request {
    fn drop(&mut self) {
        if let Some(receipt) = self.receipt.take() {
            let _ = receipt.send(Ok(false));
        }
    }
}

#[derive(Default)]
pub struct Routes(Mutex<HashMap<Key, mpsc::Sender<Request>>>);

impl Routes {
    pub fn attach(&self, chat: &str, run: &str) -> Result<Turn<'_>, String> {
        let key = (chat.to_string(), run.to_string());
        let (tx, rx) = mpsc::channel(16);
        let mut routes = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if routes.contains_key(&key) {
            return Err("This Codex turn is already running.".into());
        }
        routes.insert(key.clone(), tx);
        Ok(Turn { routes: self, key, rx, next_id: 6, workers: HashMap::new(), commands: HashMap::new(), goal_active: false, pending: HashMap::new() })
    }

    async fn send(&self, key: Key, text: String, follow_up_id: String, child: Option<String>) -> Result<bool, String> {
        if text.trim().is_empty() {
            return Err("Enter a follow-up message.".into());
        }
        self.dispatch(key, Some(text), follow_up_id, child).await
    }

    async fn dispatch(&self, key: Key, text: Option<String>, follow_up_id: String, child: Option<String>) -> Result<bool, String> {
        let stop = text.is_none();
        if stop && child.is_none() { return Ok(false); }
        let (tx, rx) = oneshot::channel();
        let claimed = Arc::new(AtomicBool::new(false));
        {
            let routes = self.0.lock().unwrap_or_else(|e| e.into_inner());
            let Some(route) = routes.get(&key) else { return Ok(false) };
            let request = Request { child, text, follow_up_id, claimed: claimed.clone(), receipt: Some(tx) };
            if route.try_send(request).is_err() {
                return Ok(false);
            }
        }
        match tokio::time::timeout(Duration::from_secs(30), rx).await {
            Ok(Ok(receipt)) => receipt,
            _ if !claimed.swap(true, Ordering::SeqCst) => Ok(false),
            _ if stop => Err("Codex did not confirm the stop request.".into()),
            _ => Err(UNCERTAIN.into()),
        }
    }
}

#[tauri::command]
pub async fn codex_follow_up(
    routes: tauri::State<'_, Routes>,
    conv_id: String,
    run_id: String,
    text: String,
    follow_up_id: String,
) -> Result<bool, String> {
    crate::tab_control::message_sent(&conv_id, &follow_up_id);
    routes.send((conv_id, run_id), text, follow_up_id, None).await
}

#[tauri::command]
pub async fn message_worker(
    routes: tauri::State<'_, Routes>,
    conv_id: String,
    run_id: String,
    child: String,
    text: String,
) -> Result<bool, String> {
    routes.send((conv_id, run_id), text, String::new(), Some(child)).await
}

#[tauri::command]
pub async fn stop_worker(
    routes: tauri::State<'_, Routes>,
    conv_id: String,
    run_id: String,
    child: String,
) -> Result<bool, String> {
    routes.dispatch((conv_id, run_id), None, String::new(), Some(child)).await
}

struct Pending {
    stop: bool,
    turn: String,
    follow_up_id: String,
    receipt: Receipt,
}

pub struct Turn<'a> {
    routes: &'a Routes,
    key: Key,
    rx: mpsc::Receiver<Request>,
    next_id: u64,
    workers: HashMap<String, String>,
    commands: HashMap<String, Value>,
    goal_active: bool,
    pending: HashMap<u64, Pending>,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.routes.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
    }
}

impl Turn<'_> {
    pub fn goal_active(&self) -> bool {
        self.goal_active
    }

    pub fn commands(&self) -> Vec<&Value> {
        self.commands.values().collect()
    }

    pub fn start_goal(&mut self) {
        self.goal_active = true;
    }

    pub fn observe(&mut self, thread: &str, event: &Value) {
        let params = &event["params"];
        if let (Some("commandExecution"), Some(id)) = (params["item"]["type"].as_str(), params["item"]["id"].as_str()) {
            match event["method"].as_str() {
                Some("item/started") => { self.commands.insert(id.into(), params["item"].clone()); }
                Some("item/completed") => { self.commands.remove(id); }
                _ => {}
            }
        }
        if params["threadId"] == thread {
            match event["method"].as_str() {
                Some("thread/goal/updated") => self.goal_active = params["goal"]["status"] == "active",
                Some("thread/goal/cleared") => self.goal_active = false,
                _ => {}
            }
        }
        let (Some(child), Some(id)) = (params["threadId"].as_str(), params["turn"]["id"].as_str()) else { return };
        if child == thread || child.is_empty() || id.is_empty() { return; }
        match event["method"].as_str() {
            Some("turn/started") => { self.workers.insert(child.into(), id.into()); }
            Some("turn/completed") if self.workers.get(child).is_some_and(|active| active == id) => {
                self.workers.remove(child);
            }
            _ => {}
        }
    }

    pub fn next(&mut self, thread: &str, turn: &str) -> Option<Value> {
        self.pending.retain(|_, pending| !pending.receipt.is_closed());
        while let Ok(mut request) = self.rx.try_recv() {
            let receipt = request.receipt.take()?;
            if receipt.is_closed() || request.claimed.swap(true, Ordering::SeqCst) {
                continue;
            }
            let (thread, turn) = if let Some(child) = request.child.as_deref() {
                let Some(active) = self.workers.get(child) else {
                    let _ = receipt.send(Ok(false));
                    continue;
                };
                (child, active.as_str())
            } else {
                (thread, turn)
            };
            let id = self.next_id;
            self.next_id += 1;
            self.pending.insert(id, Pending {
                stop: request.text.is_none(),
                turn: turn.to_string(),
                follow_up_id: std::mem::take(&mut request.follow_up_id),
                receipt,
            });
            if request.text.is_none() {
                return Some(json!({
                    "id": id, "method": "turn/interrupt",
                    "params": { "threadId": thread, "turnId": turn }
                }));
            }
            return Some(json!({
                "id": id,
                "method": "turn/steer",
                "params": {
                    "threadId": thread,
                    "expectedTurnId": turn,
                    "input": [{ "type": "text", "text": request.text }]
                }
            }));
        }
        None
    }

    pub fn acknowledge(&mut self, event: &Value, notify: impl FnOnce(String)) {
        if event.get("method").is_some() {
            return;
        }
        let Some(id) = event["id"].as_u64() else { return };
        let Some(pending) = self.pending.remove(&id) else { return };
        let answer = if pending.stop {
            Ok(event["error"].is_null() && event["result"].is_object())
        } else if event["error"].is_null() && event["result"]["turnId"].as_str() == Some(pending.turn.as_str()) {
            if !pending.follow_up_id.is_empty() {
                notify(json!({ "type": "alter_follow_up", "followUpId": pending.follow_up_id }).to_string());
            }
            Ok(true)
        } else if event["result"].is_null()
            && (matches!(event["error"]["code"].as_i64(), Some(-32600 | -32601 | -32602))
                || event["error"]["data"].get("activeTurnNotSteerable").is_some())
        {
            Ok(false)
        } else {
            Err(UNCERTAIN.into())
        };
        let _ = pending.receipt.send(answer);
    }

    pub async fn finish(&mut self, lines: &mut mpsc::UnboundedReceiver<String>, notify: impl Fn(String)) -> bool {
        self.rx.close();
        while self.rx.try_recv().is_ok() {}
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            while !self.pending.is_empty() {
                let Some(line) = lines.recv().await else { break };
                if let Ok(event) = serde_json::from_str(&line) {
                    self.acknowledge(&event, &notify);
                }
            }
        }).await;
        let quiet = !self.goal_active && self.pending.is_empty() && self.workers.is_empty() && self.commands.is_empty();
        self.pending.clear();
        quiet
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send(routes: &Routes) -> impl std::future::Future<Output = Result<bool, String>> + '_ {
        routes.send(("chat".into(), "run".into()), "Add tests".into(), "f1".into(), None)
    }

    #[tokio::test]
    async fn stop_worker_only_interrupts_matching_live_child() {
        let routes = Routes::default();
        let mut t = routes.attach("chat", "run").unwrap();
        let stop = |run: &str| routes.dispatch(("chat".into(), run.into()), None, String::new(), Some("child".into()));
        let event = |method: &str| json!({"method":method,"params":{"threadId":"child","turn":{"id":"current"}}});
        t.observe("main", &event("turn/started"));
        assert_eq!(stop("old").await, Ok(false));
        let (result, ()) = tokio::join!(biased; stop("run"), async {
            let request = t.next("main", "parent").unwrap();
            assert_eq!(request["method"], "turn/interrupt");
            assert_eq!(request["params"], json!({"threadId":"child","turnId":"current"}));
            t.acknowledge(&json!({"id":request["id"],"result":{}}), |_| panic!());
        });
        assert_eq!(result, Ok(true));
        t.observe("main", &event("turn/completed"));
        let (result, ()) = tokio::join!(biased; stop("run"), async { assert!(t.next("main","parent").is_none()) });
        assert_eq!(result, Ok(false));
    }

    #[tokio::test]
    async fn worker_delivery_never_falls_back_to_parent() {
        let routes = Routes::default();
        let mut t = routes.attach("chat", "run").unwrap();
        let send = || routes.send(("chat".into(), "run".into()), "focus".into(), String::new(), Some("child".into()));
        let event = |method: &str| json!({"method":method,"params":{"threadId":"child","turn":{"id":"current"}}});
        t.observe("main", &event("turn/started"));
        let (result, ()) = tokio::join!(biased; send(), async {
            let request = t.next("main","parent").unwrap();
            assert_eq!(request["params"]["threadId"], "child");
            assert_eq!(request["params"]["expectedTurnId"], "current");
            t.acknowledge(&json!({"id":request["id"],"result":{"turnId":"current"}}), |_| panic!());
        });
        assert_eq!(result, Ok(true));
        t.observe("main", &event("turn/completed"));
        let (result, ()) = tokio::join!(biased; send(), async { assert!(t.next("main","parent").is_none()) });
        assert_eq!(result, Ok(false));
    }

    #[tokio::test]
    async fn follows_only_the_active_chat_run_and_turn() {
        let routes = Routes::default();
        let mut turn = routes.attach("chat", "run").unwrap();
        for (chat, run) in [("other", "run"), ("chat", "old")] {
            assert!(!routes.send((chat.into(), run.into()), "test".into(), "x".into(), None).await.unwrap());
        }
        let (receipt, ()) = tokio::join!(biased; send(&routes), async {
            let request = turn.next("thread", "turn").unwrap();
            assert_eq!(request["method"], "turn/steer");
            assert_eq!(request["params"]["expectedTurnId"], "turn");
            assert_eq!(request["params"]["threadId"], "thread");
            assert_eq!(request["params"]["input"][0]["text"], "Add tests");
            let ack = json!({"id": request["id"], "result": {"turnId": "turn"}});
            turn.acknowledge(&json!({"id":5, "result":{"turnId":"turn"}}), |_| panic!());
            let mut notified = false;
            turn.acknowledge(&ack, |line| {
                assert_eq!(serde_json::from_str::<Value>(&line).unwrap(), json!({"type":"alter_follow_up","followUpId":"f1"}));
                notified = true;
            });
            assert!(notified);
            turn.acknowledge(&ack, |_| panic!());
        });
        assert_eq!(receipt, Ok(true));
    }

    #[tokio::test]
    async fn only_definite_rejections_can_be_queued() {
        for (reply, safe) in [
            (json!({"id":6,"error":{"code":-32602}}), true),
            (json!({"id":6,"result":{"turnId":"other"}}), false),
            (json!({"id":6,"error":{"code":-32603}}), false),
            (json!({"id":6,"result":{}}), false),
        ] {
            let routes = Routes::default();
            let mut turn = routes.attach("chat", "run").unwrap();
            let (receipt, ()) = tokio::join!(biased; send(&routes), async {
                turn.next("thread", "turn").unwrap();
                turn.acknowledge(&reply, |_| panic!());
            });
            assert_eq!(receipt, if safe { Ok(false) } else { Err(UNCERTAIN.into()) });
        }
    }

    #[tokio::test]
    async fn dropped_turn_can_requeue_only_before_dispatch() {
        for dispatched in [false, true] {
            let routes = Routes::default();
            let mut turn = routes.attach("chat", "run").unwrap();
            let (receipt, ()) = tokio::join!(biased; send(&routes), async {
                if dispatched {
                    turn.next("thread", "turn").unwrap();
                }
                drop(turn);
            });
            assert_eq!(receipt, if dispatched { Err(UNCERTAIN.into()) } else { Ok(false) });
            assert_eq!(send(&routes).await, Ok(false));
        }
    }

    #[tokio::test]
    async fn completion_drains_late_receipts_and_requeues_unsent_text() {
        let routes = Routes::default();
        let mut turn = routes.attach("chat", "run").unwrap();
        let (first, second, ()) = tokio::join!(biased; send(&routes), send(&routes), async {
            turn.next("thread", "turn").unwrap();
            let (tx, mut lines) = mpsc::unbounded_channel();
            tx.send(json!({"id":6,"result":{"turnId":"turn"}}).to_string()).unwrap();
            assert!(turn.finish(&mut lines, |_| {}).await);
        });
        assert_eq!(first, Ok(true));
        assert_eq!(second, Ok(false));
    }
}
