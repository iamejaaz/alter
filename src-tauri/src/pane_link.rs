use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::Message;

type Frame = Box<dyn Fn(String) + Send>;
type Reply = Sender<Result<Value, String>>;

struct Link {
    id: u64,
    target: String,
    out: Sender<(Value, Option<Reply>)>,
    alive: Arc<AtomicBool>,
    frame: Arc<Mutex<Frame>>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Relaxed);
    }
}

static LINK: Mutex<Option<Link>> = Mutex::new(None);

pub fn stop(id: Option<u64>) {
    LINK.lock().unwrap_or_else(|e| e.into_inner()).take_if(|link| id.is_none_or(|id| link.id == id));
}

pub fn live(target: &str) -> bool {
    LINK.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .is_some_and(|link| link.streams(target))
}

pub fn start(port: u16, target: &str, frame: impl Fn(String) + Send + 'static) -> Result<u64, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    if let Some(link) = LINK.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|link| link.streams(target)) {
        *link.frame.lock().unwrap_or_else(|e| e.into_inner()) = Box::new(frame);
        link.id = id;
        return Ok(id);
    }
    stop(None);
    let (mut socket, _) = tungstenite::connect(format!("ws://127.0.0.1:{port}/devtools/page/{target}")).map_err(|e| e.to_string())?;
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream.set_read_timeout(Some(Duration::from_millis(4))).map_err(|e| e.to_string())?;
        stream.set_nodelay(true).map_err(|e| e.to_string())?;
    }
    let (out, queue) = channel();
    let alive = Arc::new(AtomicBool::new(true));
    let running = alive.clone();
    let frame: Arc<Mutex<Frame>> = Arc::new(Mutex::new(Box::new(frame)));
    let show = frame.clone();
    std::thread::spawn(move || {
        run(socket, queue, &running, &show);
        running.store(false, Ordering::Relaxed);
    });
    let link = Link { id, target: target.to_owned(), out, alive, frame };
    link.send("Page.bringToFront", json!({}), None);
    *LINK.lock().unwrap_or_else(|e| e.into_inner()) = Some(link);
    Ok(id)
}

impl Link {
    fn streams(&self, target: &str) -> bool {
        self.target == target && self.alive.load(Ordering::Relaxed)
    }

    fn send(&self, method: &str, params: Value, reply: Option<Reply>) {
        let _ = self.out.send((json!({"method": method, "params": params}), reply));
    }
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
        link.send(method, params, Some(reply));
    }
    Some(answer.recv_timeout(Duration::from_secs(1)).unwrap_or_else(|_| Err("The browser did not answer.".into())))
}

fn run(
    mut socket: tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>,
    queue: Receiver<(Value, Option<Reply>)>,
    alive: &AtomicBool,
    frame: &Mutex<Frame>,
) {
    let mut next = 0u64;
    let mut waiting: HashMap<u64, Reply> = HashMap::new();
    while alive.load(Ordering::Relaxed) {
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
            if let Value::String(data) = message["params"]["data"].take() {
                (frame.lock().unwrap_or_else(|e| e.into_inner()))(data);
            }
        } else if let Some(reply) = message["id"].as_u64().and_then(|id| waiting.remove(&id)) {
            let _ = reply.send(match message.get("error") {
                Some(error) => Err(error["message"].as_str().unwrap_or("The browser refused the command.").to_owned()),
                None => Ok(message["result"].take()),
            });
        }
    }
    let _ = socket.close(None);
}
