use crate::{replace_storage_file, storage_dir, storage_file, storage_id};
use futures_util::FutureExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::ipc::Channel;
use tokio::sync::watch;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_EVENTS: usize = 8192;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Running,
    Completed,
    Failed,
    Interrupted,
    Stopped,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    conv_id: String,
    run_id: String,
    provider: String,
    #[serde(default)]
    alter_profile: crate::profiles::Profile,
    status: Status,
    started_at: i64,
    #[serde(default, skip_deserializing)]
    can_attach: bool,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    probe: Option<&'static str>,
}

#[derive(Default)]
struct Replay {
    events: VecDeque<String>,
    bytes: usize,
    truncated: bool,
    earlier_follow_ups: VecDeque<String>,
    pending: HashMap<String, String>,
    session: Option<String>,
    interrupted: bool,
    failed: bool,
}

impl Replay {
    fn push(&mut self, line: String) {
        if let Ok(event) = serde_json::from_str::<Value>(&line) {
            match (event["type"].as_str(), event["method"].as_str()) {
                (Some("control_request"), _) | (_, Some(_))
                    if event.get("request_id").is_some() || event.get("id").is_some() =>
                {
                    let id = event.get("request_id").unwrap_or(&event["id"]);
                    self.pending.insert(id.to_string(), line);
                    return;
                }
                (Some("control_cancel_request"), _) => {
                    self.pending.remove(&event["request_id"].to_string());
                    return;
                }
                (_, Some("serverRequest/resolved")) => {
                    self.pending
                        .remove(&event["params"]["requestId"].to_string());
                    return;
                }
                (Some("alter_thread"), _) => {
                    self.session = Some(line);
                    return;
                }
                (Some("system"), _) if event["subtype"] == "init" => {
                    self.session = Some(serde_json::json!({"type":"system","subtype":"init","session_id":event["session_id"]}).to_string());
                    return;
                }
                (Some("user"), _) if event["isReplay"] == true => return,
                (Some("alter_interrupted"), _) => self.interrupted = true,
                (Some("result"), _) => {
                    self.failed = event["is_error"] == true
                        || event["subtype"]
                            .as_str()
                            .is_some_and(|kind| kind.starts_with("error"))
                }
                (_, Some("turn/completed")) => {
                    self.interrupted |= event["params"]["turn"]["status"] == "interrupted"
                }
                _ => {}
            }
        }
        self.bytes += line.len();
        self.events.push_back(line);
        while self.bytes > MAX_BYTES || self.events.len() > MAX_EVENTS {
            let dropped = self.events.pop_front().unwrap();
            self.bytes -= dropped.len();
            if dropped.contains(r#""alter_follow_up""#) {
                if let Ok(event) = serde_json::from_str::<Value>(&dropped) {
                    if event["type"] == "alter_follow_up" {
                        if let Some(id) = event["followUpId"].as_str().filter(|id| id.len() <= 256)
                        {
                            self.earlier_follow_ups.push_back(
                                serde_json::json!({"type":"alter_follow_up","followUpId":id})
                                    .to_string(),
                            );
                            if self.earlier_follow_ups.len() > MAX_EVENTS {
                                self.earlier_follow_ups.pop_front();
                            }
                        }
                    }
                }
            }
            self.truncated = true;
        }
    }

    fn replay(&self, channel: &Channel<String>) -> tauri::Result<()> {
        if self.truncated {
            channel.send("alter_stream_truncated".into())?;
        }
        let mut batch = Vec::new();
        for line in self
            .session
            .iter()
            .chain(self.earlier_follow_ups.iter())
            .chain(self.events.iter())
            .chain(self.pending.values())
        {
            batch.push(line);
            if batch.len() == 128 {
                channel.send(format!("alter_replay:{}", serde_json::to_string(&batch)?))?;
                batch.clear();
            }
        }
        if !batch.is_empty() {
            channel.send(format!("alter_replay:{}", serde_json::to_string(&batch)?))?;
        }
        if self.truncated {
            channel.send("alter_replay_end".into())?;
        }
        Ok(())
    }
}

enum Health {
    Active(Instant),
    Checking(Instant),
    Responsive(Instant),
}

impl Health {
    fn begin(&mut self, now: Instant) -> bool {
        match *self {
            Self::Active(at) | Self::Responsive(at) if now.duration_since(at).as_secs() >= 900 => {
                *self = Self::Checking(now);
                true
            }
            _ => false,
        }
    }

    fn report(&self, now: Instant) -> Option<&'static str> {
        match *self {
            Self::Active(_) => None,
            Self::Responsive(_) => Some("responsive"),
            Self::Checking(at) if now.duration_since(at).as_secs() >= 30 => Some("unanswered"),
            Self::Checking(_) => Some("checking"),
        }
    }
}

#[test]
fn quiet_run_checks_once_until_reply_or_progress() {
    use std::time::Duration;
    let t = Instant::now();
    let mut health = Health::Active(t);
    let at = |s| t + Duration::from_secs(s);
    assert!(!health.begin(at(899)));
    assert!(health.begin(at(900)));
    assert_eq!(health.report(at(929)), Some("checking"));
    assert_eq!(health.report(at(930)), Some("unanswered"));
    assert!(!health.begin(at(1900)));
    health = Health::Responsive(at(1901));
    assert_eq!(health.report(at(1902)), Some("responsive"));
    assert!(!health.begin(at(2800)));
    assert!(health.begin(at(2801)));
    health = Health::Active(at(2802));
    assert_eq!(health.report(at(2802)), None);
}

struct Stream {
    health: Health,
    receipt: Receipt,
    replay: Replay,
    channel: Option<Channel<String>>,
}

pub struct Run {
    path: PathBuf,
    stream: Mutex<Stream>,
    done: watch::Sender<bool>,
}

impl Run {
    pub async fn execute(
        self: Arc<Self>,
        work: impl Future<Output = Result<bool, String>> + Send + 'static,
    ) -> Result<bool, String> {
        if self.interrupt_requested() {
            self.send(r#"{"type":"alter_interrupted"}"#.to_string());
            self.complete(Ok(false));
            return Ok(true);
        }
        let owner = self.clone();
        tokio::spawn(async move {
            let result = std::panic::AssertUnwindSafe(work)
                .catch_unwind()
                .await
                .unwrap_or_else(|_| Err("The background provider stopped unexpectedly.".into()));
            owner.complete(result);
        });
        self.wait().await
    }

    pub fn interrupt_requested(&self) -> bool {
        self.stream
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replay
            .interrupted
    }

    pub fn probe_due(&self) -> bool {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        !stream.replay.interrupted && stream.health.begin(Instant::now())
    }

    pub fn probe_reply(&self) {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(stream.health, Health::Checking(_)) {
            stream.health = Health::Responsive(Instant::now());
        }
    }

    pub fn send(&self, line: String) {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        stream.health = Health::Active(Instant::now());
        if let Some(channel) = &stream.channel {
            if channel.send(line.clone()).is_err() {
                stream.channel = None;
            }
        }
        stream.replay.push(line);
    }

    fn mark_stopped(&self, run_id: Option<&str>, provider: Option<&str>) {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        if stream.receipt.status != Status::Running
            || stream.replay.interrupted
            || run_id.is_some_and(|id| id != stream.receipt.run_id)
            || provider.is_some_and(|kind| kind != stream.receipt.provider)
        {
            return;
        }
        stream.replay.interrupted = true;
        let mut receipt = stream.receipt.clone();
        receipt.status = Status::Stopped;
        if let Err(error) = replace_storage_file(&self.path, &serde_json::to_vec(&receipt).unwrap())
        {
            eprintln!("Could not save the stop request: {error}");
        }
    }

    fn complete(&self, result: Result<bool, String>) {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        if stream.receipt.status != Status::Running {
            return;
        }
        stream.receipt.status = if stream.replay.interrupted {
            Status::Stopped
        } else if result.is_err() || stream.replay.failed {
            Status::Failed
        } else {
            Status::Completed
        };
        stream.replay.pending.clear();
        if let Err(error) =
            replace_storage_file(&self.path, &serde_json::to_vec(&stream.receipt).unwrap())
        {
            eprintln!("Could not save background run status: {error}");
        }
        if let Err(msg) = result {
            let marker = format!("alter_stream_error:{msg}");
            if let Some(channel) = &stream.channel {
                let _ = channel.send(marker.clone());
            }
            stream.replay.events.push_back(marker);
        }
        if let Some(channel) = stream.channel.take() {
            let _ = channel.send("alter_stream_end".into());
        }
        self.done.send_replace(true);
    }

    async fn wait(&self) -> Result<bool, String> {
        let mut rx = self.done.subscribe();
        rx.wait_for(|done| *done)
            .await
            .map_err(|_| "Lost the local run.")?;
        Ok(true)
    }

    fn attach(&self, run_id: &str, channel: Channel<String>) -> Result<(), String> {
        let mut stream = self.stream.lock().unwrap_or_else(|e| e.into_inner());
        if stream.receipt.run_id != run_id || !stream.receipt.can_attach {
            return Err("This run is no longer available.".into());
        }
        stream.replay.replay(&channel).map_err(|e| e.to_string())?;
        if stream.receipt.status == Status::Running {
            stream.channel = Some(channel);
        } else {
            channel
                .send("alter_stream_end".into())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

pub struct Registry {
    dir: PathBuf,
    runs: Mutex<HashMap<String, Arc<Run>>>,
    pending: Mutex<VecDeque<(String, String, String)>>,
}

impl Registry {
    pub fn open(dir: PathBuf) -> Self {
        let mut runs = HashMap::new();
        if let Ok(files) =
            storage_dir(dir.clone()).and_then(|d| std::fs::read_dir(d).map_err(|e| e.to_string()))
        {
            for file in files.flatten() {
                let Ok(path) = storage_file(file.path()) else {
                    continue;
                };
                let Ok(bytes) = std::fs::read(&path) else {
                    continue;
                };
                let Ok(mut receipt) = serde_json::from_slice::<Receipt>(&bytes) else {
                    continue;
                };
                if !storage_id(&receipt.conv_id)
                    || path != dir.join(format!("{}.json", receipt.conv_id))
                {
                    continue;
                }
                if receipt.status == Status::Running {
                    receipt.status = Status::Interrupted;
                }
                runs.insert(
                    receipt.conv_id.clone(),
                    Arc::new(Run {
                        path,
                        stream: Mutex::new(Stream {
                            health: Health::Active(Instant::now()),
                            receipt,
                            channel: None,
                            replay: Replay::default(),
                        }),
                        done: watch::channel(false).0,
                    }),
                );
            }
        }
        Self {
            dir,
            runs: Mutex::new(runs),
            pending: Mutex::default(),
        }
    }

    pub fn provider_running(&self, provider: &str) -> bool {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).values().any(|run| {
            let stream = run.stream.lock().unwrap_or_else(|e| e.into_inner());
            stream.receipt.status == Status::Running && stream.receipt.provider == provider
        })
    }

    pub fn start(
        &self,
        conv_id: &str,
        run_id: &str,
        provider: &str,
        alter_profile: crate::profiles::Profile,
        channel: Channel<String>,
    ) -> Result<Arc<Run>, String> {
        if !storage_id(conv_id) || !storage_id(run_id) {
            return Err("Invalid run identifier.".into());
        }
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(run) = runs.get(conv_id) {
            let stream = run.stream.lock().unwrap_or_else(|e| e.into_inner());
            if stream.receipt.status == Status::Running || stream.receipt.run_id == run_id {
                return Err(
                    "This chat already has a run. Reconnect to it before starting another.".into(),
                );
            }
        }
        let receipt = Receipt {
            conv_id: conv_id.to_owned(),
            run_id: run_id.to_owned(),
            provider: provider.to_owned(),
            alter_profile,
            status: Status::Running,
            started_at: chrono::Utc::now().timestamp_millis(),
            can_attach: true,
            probe: None,
        };
        let path = storage_file(storage_dir(self.dir.clone())?.join(format!("{conv_id}.json")))?;
        replace_storage_file(
            &path,
            &serde_json::to_vec(&receipt).map_err(|e| e.to_string())?,
        )?;
        let run = Arc::new(Run {
            path,
            stream: Mutex::new(Stream {
                health: Health::Active(Instant::now()),
                receipt,
                channel: Some(channel),
                replay: Replay::default(),
            }),
            done: watch::channel(false).0,
        });
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = pending
            .iter()
            .position(|(chat, id, kind)| chat == conv_id && id == run_id && kind == provider)
        {
            pending.remove(i);
            run.mark_stopped(Some(run_id), Some(provider));
        }
        runs.insert(conv_id.to_owned(), run.clone());
        Ok(run)
    }

    pub fn stop(&self, conv_id: &str, run_id: Option<&str>, provider: Option<&str>) {
        let runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(run) = runs.get(conv_id) {
            let matches = run_id.is_none_or(|id| {
                run.stream
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .receipt
                    .run_id
                    == id
            });
            if matches {
                run.mark_stopped(run_id, provider);
                return;
            }
        }
        if let (Some(id), Some(kind)) = (run_id, provider) {
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if pending.len() >= 128 {
                pending.pop_front();
            }
            pending.push_back((conv_id.into(), id.into(), kind.into()));
        }
    }

    pub fn answered(&self, conv_id: &str, message: &Value) {
        if let Some(run) = self
            .runs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(conv_id)
        {
            let id = message
                .get("id")
                .unwrap_or(&message["response"]["request_id"]);
            run.stream
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .replay
                .pending
                .remove(&id.to_string());
        }
    }

    pub fn running_chats(&self) -> Vec<String> {
        self.list().into_iter().filter(|run| run.status == Status::Running).map(|run| run.conv_id).collect()
    }

    pub fn running(&self) -> bool {
        self.list().iter().any(|r| r.status == Status::Running)
    }

    fn list(&self) -> Vec<Receipt> {
        self.runs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|r| {
                let stream = r.stream.lock().unwrap_or_else(|e| e.into_inner());
                let mut receipt = stream.receipt.clone();
                if receipt.status == Status::Running && !stream.replay.interrupted {
                    receipt.probe = stream.health.report(Instant::now());
                }
                receipt
            })
            .collect()
    }

    fn acknowledge(&self, conv_id: &str, run_id: &str) -> Result<(), String> {
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(run) = runs.get(conv_id) {
            let stream = run.stream.lock().unwrap_or_else(|e| e.into_inner());
            if stream.receipt.run_id != run_id || stream.receipt.status == Status::Running {
                return Ok(());
            }
            if let Err(e) = std::fs::remove_file(&run.path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(e.to_string());
                }
            }
        }
        runs.remove(conv_id);
        Ok(())
    }
}

#[tauri::command]
pub fn local_runs(registry: tauri::State<'_, Registry>) -> Vec<Receipt> {
    registry.list()
}

#[tauri::command]
pub fn acknowledge_local_run(
    registry: tauri::State<'_, Registry>,
    conv_id: String,
    run_id: String,
) -> Result<(), String> {
    registry.acknowledge(&conv_id, &run_id)
}

#[tauri::command]
pub async fn reattach_local_run(
    registry: tauri::State<'_, Registry>,
    conv_id: String,
    run_id: String,
    on_chunk: Channel<String>,
) -> Result<bool, String> {
    let run = registry
        .runs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&conv_id)
        .cloned()
        .ok_or("Run not found.")?;
    run.attach(&run_id, on_chunk)?;
    run.wait().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::InvokeResponseBody;

    fn sink() -> Channel<String> {
        Channel::new(|_| Ok(()))
    }

    fn capture(lines: &Arc<Mutex<Vec<String>>>) -> Channel<String> {
        let captured = lines.clone();
        Channel::new(move |data| {
            let InvokeResponseBody::Json(line) = data else {
                panic!()
            };
            captured
                .lock()
                .unwrap()
                .push(serde_json::from_str::<String>(&line).unwrap());
            Ok(())
        })
    }

    #[tokio::test]
    async fn dropping_the_first_waiter_does_not_cancel_or_relaunch_the_worker() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::open(dir.path().to_owned());
        let run = registry.start("c", "r", "claude", false.into(), sink()).unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (finish, waiting) = tokio::sync::oneshot::channel();
        let provider = run.clone();
        let wait = tokio::spawn(run.clone().execute(async move {
            provider.send("early".into());
            started.send(()).unwrap();
            waiting.await.unwrap();
            provider.send("late".into());
            Ok(true)
        }));
        ready.await.unwrap();
        wait.abort();
        assert!(registry.running());
        assert!(registry.start("c", "other", "codex", true.into(), sink()).is_err());
        assert!(run.attach("wrong", sink()).is_err());
        registry.acknowledge("c", "r").unwrap();
        assert!(registry.running());
        let lines = Arc::new(Mutex::new(Vec::new()));
        run.attach("r", capture(&lines)).unwrap();
        finish.send(()).unwrap();
        assert!(run.wait().await.unwrap());
        assert_eq!(
            *lines.lock().unwrap(),
            vec!["alter_replay:[\"early\"]", "late", "alter_stream_end"]
        );
        assert!(!registry.running());
        assert_eq!(registry.list()[0].status, Status::Completed);
        let next = registry.start("c", "r2", "codex", true.into(), sink()).unwrap();
        registry.acknowledge("c", "r").unwrap();
        assert!(registry.running());
        next.complete(Err("provider error".into()));
        assert_eq!(registry.list()[0].status, Status::Failed);
        registry.acknowledge("c", "r2").unwrap();
        assert!(registry.list().is_empty());
    }

    #[test]
    fn cold_start_retains_only_receipts_and_never_claims_a_lost_process_is_alive() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::open(dir.path().to_owned());
        let active = registry.start("one", "a", "claude", false.into(), sink()).unwrap();
        active.send("private output".into());
        registry
            .start("two", "b", "codex", true.into(), sink())
            .unwrap()
            .complete(Ok(true));
        let json = std::fs::read_to_string(active.path.clone()).unwrap();
        assert!(!json.contains("private output"));
        let restart = Registry::open(dir.path().to_owned());
        assert!(!restart.running());
        for receipt in restart.list() {
            assert!(!receipt.can_attach);
            assert_eq!(
                receipt.status,
                if receipt.conv_id == "one" {
                    Status::Interrupted
                } else {
                    Status::Completed
                }
            );
        }
        assert!(restart.runs.lock().unwrap()["one"]
            .attach("a", sink())
            .is_err());
    }

    #[tokio::test]
    async fn early_interrupt_skips_only_the_requested_provider_turn() {
        for provider in ["claude", "codex"] {
            let dir = tempfile::tempdir().unwrap();
            let registry = Registry::open(dir.path().to_owned());
            registry.stop("one", Some("first"), Some(provider));
            let run = registry
                .start("one", "first", provider, false.into(), sink())
                .unwrap();
            assert!(run.interrupt_requested());
            let called = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let sent = called.clone();
            run.execute(async move {
                sent.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(true)
            })
            .await
            .unwrap();
            assert!(!called.load(std::sync::atomic::Ordering::SeqCst));
            let next = registry
                .start("one", "second", provider, false.into(), sink())
                .unwrap();
            assert!(!next.interrupt_requested());
        }
    }

    #[test]
    fn late_claude_interrupt_cannot_stop_the_next_turn() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::open(dir.path().to_owned());
        let first = registry
            .start("one", "first", "claude", false.into(), sink())
            .unwrap();
        first.complete(Ok(true));
        let next = registry
            .start("one", "next", "claude", false.into(), sink())
            .unwrap();
        registry.stop("one", Some("first"), Some("claude"));
        assert!(!next.interrupt_requested());
        registry.stop("one", Some("next"), Some("claude"));
        assert!(next.interrupt_requested());
    }

    #[test]
    fn intentional_stop_survives_restart_even_before_provider_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::open(dir.path().to_owned());
        let run = registry
            .start("one", "active", "codex", true.into(), sink())
            .unwrap();
        registry.stop("one", Some("old"), None);
        registry.stop("one", None, Some("claude"));
        let restart = || Registry::open(dir.path().to_owned()).list().pop().unwrap();
        assert_eq!(restart().status, Status::Interrupted);
        registry.stop("one", Some("active"), Some("codex"));
        assert!(registry.running());
        assert_eq!(restart().status, Status::Stopped);
        assert!(restart().alter_profile.own());
        run.send(r#"{"method":"turn/completed","params":{"turn":{"status":"completed"}}}"#.into());
        run.complete(Ok(true));
        assert!(!registry.running());
        assert_eq!(restart().status, Status::Stopped);
        run.complete(Err("duplicate terminal".into()));
        assert_eq!(restart().status, Status::Stopped);
    }

    #[test]
    fn replay_is_bounded_and_only_outstanding_questions_survive() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::open(dir.path().to_owned());
        let run = registry.start("c", "r", "claude", false.into(), sink()).unwrap();
        run.send(r#"{"type":"control_request","request_id":"old"}"#.into());
        registry.answered("c", &serde_json::json!({"response":{"request_id":"old"}}));
        run.send(r#"{"method":"item/commandExecution/requestApproval","id":4}"#.into());
        run.send(r#"{"method":"serverRequest/resolved","params":{"requestId":4}}"#.into());
        run.send(r#"{"method":"item/commandExecution/requestApproval","id":5}"#.into());
        run.send(r#"{"type":"alter_follow_up","followUpId":"f1","text":"sensitive text"}"#.into());
        run.send("x".repeat(MAX_BYTES + 1));
        for _ in 0..MAX_EVENTS + 1 {
            run.send("{}".into());
        }
        {
            let stream = run.stream.lock().unwrap();
            assert_eq!(stream.replay.events.len(), MAX_EVENTS);
            assert!(stream.replay.truncated);
            assert_eq!(stream.replay.earlier_follow_ups.len(), 1);
            assert!(stream.replay.earlier_follow_ups[0].contains("f1"));
            assert!(!stream.replay.earlier_follow_ups[0].contains("sensitive text"));
            assert_eq!(stream.replay.pending.len(), 1);
            assert!(stream.replay.pending.contains_key("5"));
        }
        let lines = Arc::new(Mutex::new(Vec::new()));
        run.attach("r", capture(&lines)).unwrap();
        run.send(r#"{"type":"alter_interrupted"}"#.into());
        run.complete(Ok(true));
        let lines = lines.lock().unwrap();
        assert_eq!(lines[0], "alter_stream_truncated");
        assert!(lines[1].contains("f1"));
        assert!(lines[1..lines.len() - 3]
            .iter()
            .all(|s| s.starts_with("alter_replay:")));
        assert_eq!(lines[lines.len() - 3], "alter_replay_end");
        assert!(lines[lines.len() - 2].contains("alter_interrupted"));
        assert_eq!(lines.last().unwrap(), "alter_stream_end");
        assert_eq!(registry.list()[0].status, Status::Stopped);
        assert!(run.stream.lock().unwrap().replay.pending.is_empty());
    }
}
