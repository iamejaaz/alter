use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::Message;

type Frame = Box<dyn Fn(Value) + Send>;
type Reply = Sender<Result<Value, String>>;

struct Link {
    id: u64,
    target: String,
    out: Sender<(Value, Option<Reply>)>,
    alive: Arc<AtomicBool>,
    frame: Arc<Mutex<Frame>>,
    question: Arc<Mutex<Question>>,
}

#[derive(Default)]
struct Question {
    open: Option<Value>,
    left: bool,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Relaxed);
    }
}

static LINK: Mutex<Option<Link>> = Mutex::new(None);

pub fn stop(id: Option<u64>) {
    LINK.lock().unwrap_or_else(|e| e.into_inner()).take_if(|link| {
        if id.is_some_and(|id| link.id != id) {
            return false;
        }
        let mut question = link.question.lock().unwrap_or_else(|e| e.into_inner());
        question.left = true;
        question.open.is_none()
    });
}

pub fn live(target: &str) -> bool {
    LINK.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .is_some_and(|link| link.streams(target))
}

pub fn asking(target: Option<&str>) -> bool {
    LINK.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .is_some_and(|link| link.streams(target.unwrap_or(&link.target)) && link.asks())
}

pub fn start(page: &str, target: &str, late: Option<Value>, frame: impl Fn(Value) + Send + 'static) -> Result<u64, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    if let Some(link) = LINK.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|link| link.streams(target)) {
        let mut question = link.question.lock().unwrap_or_else(|e| e.into_inner());
        question.left = false;
        if let Some(open) = &question.open {
            frame(open.clone());
        }
        *link.frame.lock().unwrap_or_else(|e| e.into_inner()) = Box::new(frame);
        drop(question);
        link.id = id;
        return Ok(id);
    }
    *LINK.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let (mut socket, _) = tungstenite::connect(page).map_err(|e| e.to_string())?;
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream.set_read_timeout(Some(Duration::from_millis(4))).map_err(|e| e.to_string())?;
        stream.set_nodelay(true).map_err(|e| e.to_string())?;
    }
    let (out, queue) = channel();
    let alive = Arc::new(AtomicBool::new(true));
    let (running, page) = (alive.clone(), target.to_owned());
    if let Some(late) = &late {
        frame(late.clone());
    }
    let question = Arc::new(Mutex::new(Question { open: late, left: false }));
    let frame: Arc<Mutex<Frame>> = Arc::new(Mutex::new(Box::new(frame)));
    let (show, asked) = (frame.clone(), question.clone());
    std::thread::spawn(move || {
        run(socket, queue, &page, &running, &show, &asked);
        running.store(false, Ordering::Relaxed);
    });
    let link = Link { id, target: target.to_owned(), out, alive, frame, question };
    link.send("Page.enable", json!({}), None);
    link.send("Inspector.enable", json!({}), None);
    link.send("Page.bringToFront", json!({}), None);
    link.send("Emulation.setFocusEmulationEnabled", json!({"enabled": true}), None);
    *LINK.lock().unwrap_or_else(|e| e.into_inner()) = Some(link);
    Ok(id)
}

impl Link {
    fn streams(&self, target: &str) -> bool {
        self.target == target && self.alive.load(Ordering::Relaxed)
    }

    fn asks(&self) -> bool {
        self.question.lock().unwrap_or_else(|e| e.into_inner()).open.is_some()
    }

    fn send(&self, method: &str, params: Value, reply: Option<Reply>) {
        let _ = self.out.send((json!({"method": method, "params": params}), reply));
    }
}

pub fn question(asked: &Value) -> Value {
    let short = |value: &Value| value.as_str().unwrap_or_default().chars().take(2000).collect::<String>();
    json!({"kind": asked["type"], "message": short(&asked["message"]), "text": short(&asked["defaultPrompt"]), "url": short(&asked["url"])})
}

pub fn send(target: &str, method: &str, params: Value) -> bool {
    let link = LINK.lock().unwrap_or_else(|e| e.into_inner());
    match link.as_ref() {
        Some(link) if link.streams(target) => {
            link.send(method, params, None);
            true
        }
        _ => false,
    }
}

pub fn call(target: &str, method: &str, params: Value) -> Option<Result<Value, String>> {
    let (reply, answer) = channel();
    {
        let link = LINK.lock().unwrap_or_else(|e| e.into_inner());
        let link = link.as_ref().filter(|link| link.streams(target))?;
        if link.asks() {
            return Some(Err("The page asks a question. Answer it first.".into()));
        }
        link.send(method, params, Some(reply));
    }
    Some(answer.recv_timeout(Duration::from_secs(1)).unwrap_or_else(|_| Err("The browser did not answer.".into())))
}

pub fn navigate(page: &str, url: &str) -> Result<(), String> {
    let (mut socket, _) = tungstenite::connect(page).map_err(|e| e.to_string())?;
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream.set_read_timeout(Some(crate::browser_pane::CALL_WAIT)).map_err(|e| e.to_string())?;
    }
    socket.send(Message::text(json!({"id": 1, "method": "Page.navigate", "params": {"url": url}}).to_string())).map_err(|e| e.to_string())?;
    loop {
        let Message::Text(text) = socket.read().map_err(|e| e.to_string())? else { continue };
        let Ok(answer) = serde_json::from_str::<Value>(text.as_str()) else { continue };
        if answer["id"] == 1 {
            return match answer["error"]["message"].as_str().or(answer["result"]["errorText"].as_str()) {
                Some(problem) => Err(problem.to_owned()),
                None => Ok(()),
            };
        }
    }
}

fn run(
    mut socket: tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>,
    queue: Receiver<(Value, Option<Reply>)>,
    target: &str,
    alive: &AtomicBool,
    frame: &Mutex<Frame>,
    question: &Mutex<Question>,
) {
    let mut next = 0u64;
    let mut waiting: HashMap<u64, Reply> = HashMap::new();
    let mut unanswered: Option<(Instant, Value)> = None;
    let mut downloads: HashMap<String, Value> = HashMap::new();
    while alive.load(Ordering::Relaxed) {
        if let Some((_, open)) = unanswered.take_if(|(since, _)| since.elapsed() > Duration::from_secs(1)) {
            question.lock().unwrap_or_else(|e| e.into_inner()).open = Some(open.clone());
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(open);
        }
        for (mut message, reply) in queue.try_iter() {
            next += 1;
            message["id"] = json!(next);
            if let Some(reply) = reply {
                waiting.insert(next, reply);
            }
            if socket.send(Message::text(message.to_string())).is_err() {
                return;
            }
        }
        let text = match socket.read() {
            Ok(Message::Text(text)) => text,
            Ok(Message::Close(_)) => return,
            Ok(_) => continue,
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(_) => return,
        };
        let Ok(mut message) = serde_json::from_str::<Value>(text.as_str()) else { continue };
        if message["method"] == "Page.screencastFrame" {
            next += 1;
            let ack = json!({"id": next, "method": "Page.screencastFrameAck", "params": {"sessionId": message["params"]["sessionId"]}});
            if socket.send(Message::text(ack.to_string())).is_err() {
                return;
            }
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(message["params"]["data"].take());
        } else if message["method"] == "Page.javascriptDialogOpening" {
            let open = self::question(&message["params"]);
            waiting.clear();
            if crate::browser::driven(target) {
                unanswered = Some((Instant::now(), open));
                continue;
            }
            question.lock().unwrap_or_else(|e| e.into_inner()).open = Some(open.clone());
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(open);
        } else if message["method"] == "Page.javascriptDialogClosed" {
            unanswered = None;
            let mut question = question.lock().unwrap_or_else(|e| e.into_inner());
            question.open = None;
            if question.left {
                break;
            }
            drop(question);
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(Value::Null);
        } else if message["method"] == "Inspector.targetCrashed" || message["method"] == "Inspector.targetReloadedAfterCrash" {
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(json!({"crashed": message["method"] == "Inspector.targetCrashed"}));
        } else if message["method"] == "Page.fileChooserOpened" {
            let asked = &message["params"];
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(json!({"files": asked["backendNodeId"], "many": asked["mode"] == "selectMultiple"}));
        } else if message["method"] == "Page.downloadWillBegin" {
            let name = message["params"]["suggestedFilename"].take();
            downloads.insert(message["params"]["guid"].as_str().unwrap_or_default().to_owned(), name.clone());
            (frame.lock().unwrap_or_else(|e| e.into_inner()))(json!({"download": name, "state": "inProgress"}));
        } else if message["method"] == "Page.downloadProgress" && message["params"]["state"] != "inProgress" {
            if let Some(name) = downloads.remove(message["params"]["guid"].as_str().unwrap_or_default()) {
                (frame.lock().unwrap_or_else(|e| e.into_inner()))(json!({"download": name, "state": message["params"]["state"]}));
            }
        } else if let Some(reply) = message["id"].as_u64().and_then(|id| waiting.remove(&id)) {
            let _ = reply.send(match message.get("error") {
                Some(error) => Err(error["message"].as_str().unwrap_or("The browser refused the command.").to_owned()),
                None => Ok(message["result"].take()),
            });
        }
    }
    if question.lock().unwrap_or_else(|e| e.into_inner()).open.is_some() {
        let _ = socket.send(Message::text(json!({"id": next + 1, "method": "Page.handleJavaScriptDialog", "params": {"accept": false}}).to_string()));
    }
    let _ = socket.close(None);
}
