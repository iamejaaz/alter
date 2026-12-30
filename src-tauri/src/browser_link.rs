use std::collections::HashMap;
use std::io::{BufRead, BufReader, PipeReader, PipeWriter, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use serde_json::value::RawValue;
use serde_json::{json, Value};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::protocol::{Role, WebSocketConfig};
use tungstenite::{Message, WebSocket};

#[derive(serde::Serialize, serde::Deserialize)]
struct Wire<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    method: Option<String>,
    #[serde(borrow, skip_serializing_if = "Option::is_none")]
    params: Option<&'a RawValue>,
    #[serde(borrow, skip_serializing_if = "Option::is_none")]
    result: Option<&'a RawValue>,
    #[serde(borrow, skip_serializing_if = "Option::is_none")]
    error: Option<&'a RawValue>,
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    session: Option<String>,
}

enum Caller {
    Alter(Sender<Result<Value, String>>),
    Client(u64, i64),
}

struct Client {
    root: String,
    out: Sender<Message>,
}

#[derive(Default)]
struct Routes {
    last: i64,
    closed: bool,
    waiting: HashMap<i64, Caller>,
    clients: HashMap<u64, Client>,
    sessions: HashMap<String, (u64, String)>,
    targets: Vec<String>,
}

struct Icon {
    url: String,
    title: String,
    found: Option<String>,
}

pub struct Link {
    pub key: String,
    out: Sender<String>,
    routes: Mutex<Routes>,
    icons: Mutex<HashMap<String, Icon>>,
}

const PIPE_LIMIT: usize = 100 * 1024 * 1024;

const ICON: &str = r#"new Promise(done => {
  const read = () => done(document.querySelector('link[rel~="icon" i]')?.href || (location.protocol.startsWith("http") ? location.origin + "/favicon.ico" : ""));
  if (document.readyState === "complete") read(); else { addEventListener("load", read); setTimeout(read, 8000); }
})"#;

const LAST_SHOWN: &str = r#"document.visibilityState === "visible" ? Number.MAX_SAFE_INTEGER
  : Math.max(0, ...performance.getEntriesByType("visibility-state").filter(e => e.name === "visible").map(e => performance.timeOrigin + e.startTime))"#;

impl Link {
    pub fn new(input: PipeReader, output: PipeWriter) -> Arc<Link> {
        let (out, queue) = channel::<String>();
        let link = Arc::new(Link { key: crate::bridge::gen_token(), out, routes: Default::default(), icons: Default::default() });
        std::thread::spawn(move || write_pipe(output, queue));
        let reading = link.clone();
        std::thread::spawn(move || {
            let mut input = BufReader::with_capacity(1 << 16, input);
            let mut message = Vec::new();
            while input.read_until(0, &mut message).is_ok_and(|n| n > 0) {
                if message.pop() != Some(0) {
                    break;
                }
                reading.from_browser(&String::from_utf8_lossy(&message));
                message.clear();
            }
            reading.close();
        });
        link
    }

    fn routes(&self) -> MutexGuard<'_, Routes> {
        self.routes.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn close(&self) {
        let mut routes = self.routes();
        routes.closed = true;
        routes.waiting.clear();
        routes.clients.clear();
        routes.sessions.clear();
    }

    fn send(&self, caller: Caller, mut wire: Wire) -> Option<i64> {
        let mut routes = self.routes();
        if routes.closed {
            return None;
        }
        if let Caller::Client(client, _) = caller {
            let root = &routes.clients.get(&client)?.root;
            wire.session.get_or_insert_with(|| root.clone());
        }
        routes.last += 1;
        let id = routes.last;
        wire.id = Some(id);
        let text = serde_json::to_string(&wire).ok().filter(|text| text.len() < PIPE_LIMIT)?;
        routes.waiting.insert(id, caller);
        self.out.send(text).ok()?;
        Some(id)
    }

    fn call_in(&self, session: Option<&str>, method: &str, params: Value, wait: Duration) -> Result<Value, String> {
        let (reply, answer) = channel();
        let params = RawValue::from_string(params.to_string()).map_err(|e| e.to_string())?;
        let id = self
            .send(Caller::Alter(reply), Wire { id: None, method: Some(method.into()), params: Some(&params), result: None, error: None, session: session.map(String::from) })
            .ok_or("The agent browser is closed.")?;
        let answered = answer.recv_timeout(wait);
        self.routes().waiting.remove(&id);
        answered.unwrap_or_else(|_| Err("The agent browser did not answer.".into()))
    }

    pub fn call(&self, method: &str, params: Value, wait: Duration) -> Result<Value, String> {
        self.call_in(None, method, params, wait)
    }

    fn evaluate(&self, target: &str, expression: &str, wait: Duration) -> Result<Value, String> {
        let session = self.attach(Some(target))?;
        let answer = self.call_in(Some(&session), "Runtime.evaluate", json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }), wait);
        self.detach(&session);
        answer.map(|mut answer| answer["result"]["value"].take())
    }

    fn attach(&self, target: Option<&str>) -> Result<String, String> {
        let answer = match target {
            Some(target) => self.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), Duration::from_secs(5)),
            None => self.call("Target.attachToBrowserTarget", json!({}), Duration::from_secs(5)),
        }?;
        answer["sessionId"].as_str().map(String::from).ok_or_else(|| "The agent browser did not open a session.".into())
    }

    fn detach(&self, session: &str) {
        let _ = self.call("Target.detachFromTarget", json!({ "sessionId": session }), Duration::from_secs(1));
    }

    pub fn pages(self: &Arc<Self>) -> Option<Vec<Value>> {
        let mut found = self.call("Target.getTargets", json!({}), Duration::from_secs(3)).ok()?;
        let mut pages: Vec<Value> = found["targetInfos"].as_array_mut()?.drain(..).filter(|t| t["type"] == "page").collect();
        let order = self.routes().targets.clone();
        pages.sort_by_key(|t| order.iter().position(|id| t["targetId"] == id.as_str()).unwrap_or(order.len()));
        let mut icons = self.icons.lock().unwrap_or_else(|e| e.into_inner());
        icons.retain(|id, _| pages.iter().any(|t| t["targetId"] == id.as_str()));
        Some(pages.iter().map(|page| {
            let (id, url) = (page["targetId"].as_str().unwrap_or_default(), page["url"].as_str().unwrap_or_default());
            let title = page["title"].as_str().unwrap_or_default();
            let settled = |icon: &Icon| icon.url == url && (icon.title == title || icon.found.as_deref() != Some(""));
            if url.starts_with("http") && !icons.get(id).is_some_and(settled) {
                icons.insert(id.into(), Icon { url: url.into(), title: title.into(), found: None });
                self.clone().find_icon(id.into(), url.into());
            }
            let icon = icons.get(id).filter(|icon| icon.url == url).and_then(|icon| icon.found.as_deref()).unwrap_or_default();
            json!({ "id": id, "type": "page", "url": url, "title": page["title"], "faviconUrl": icon })
        }).collect())
    }

    fn find_icon(self: Arc<Self>, id: String, url: String) {
        std::thread::spawn(move || {
            let icon = (0..2).find_map(|_| self.evaluate(&id, ICON, Duration::from_secs(10)).ok()?.as_str().map(String::from));
            let mut icons = self.icons.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = icons.get_mut(&id).filter(|entry| entry.url == url) {
                entry.found = Some(icon.unwrap_or_default());
            }
        });
    }

    pub fn last_shown(self: &Arc<Self>) -> Option<String> {
        let ids = self.pages()?.into_iter().filter_map(|page| page["id"].as_str().map(String::from));
        let shown = ids.map(|id| (self.evaluate(&id, LAST_SHOWN, Duration::from_secs(1)).ok().and_then(|at| at.as_f64()).unwrap_or(-1.0), id));
        shown.max_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, id)| id)
    }

    fn from_browser(&self, text: &str) {
        let Ok(mut wire) = serde_json::from_str::<Wire>(text) else { return };
        let detail = |wire: &Wire| wire.params.and_then(|p| serde_json::from_str::<Value>(p.get()).ok()).unwrap_or_default();
        let mut routes = self.routes();
        let mut to = wire.session.as_ref().and_then(|session| routes.sessions.get(session)).map(|(client, _)| *client);
        if let Some(id) = wire.id {
            match routes.waiting.remove(&id) {
                Some(Caller::Client(client, own)) => {
                    wire.id = Some(own);
                    to = Some(client);
                }
                Some(Caller::Alter(reply)) => {
                    let part = |raw: Option<&RawValue>| raw.and_then(|r| serde_json::from_str::<Value>(r.get()).ok()).unwrap_or_default();
                    let _ = reply.send(match wire.error {
                        Some(error) => Err(part(Some(error))["message"].as_str().unwrap_or("The browser refused the command.").to_owned()),
                        None => Ok(part(wire.result)),
                    });
                    return;
                }
                None => return,
            }
        }
        match (wire.method.as_deref(), to) {
            (Some("Target.attachedToTarget"), Some(client)) => {
                let detail = detail(&wire);
                if let Some(session) = detail["sessionId"].as_str() {
                    routes.sessions.insert(session.into(), (client, detail["targetInfo"]["targetId"].as_str().unwrap_or_default().into()));
                }
            }
            (Some("Target.detachedFromTarget"), _) => {
                let detail = detail(&wire);
                let session = detail["sessionId"].as_str().unwrap_or_default();
                let owner = routes.sessions.remove(session);
                if let Some((client, _)) = owner.filter(|(client, _)| routes.clients.get(client).is_some_and(|c| c.root == session)) {
                    routes.clients.remove(&client);
                }
            }
            (Some("Target.targetCreated"), None) => routes.targets.extend(detail(&wire)["targetInfo"]["targetId"].as_str().map(String::from)),
            (Some("Target.targetDestroyed"), None) => {
                let gone = detail(&wire);
                routes.targets.retain(|id| gone["targetId"] != id.as_str());
            }
            _ => {}
        }
        let Some(client) = to.and_then(|client| routes.clients.get(&client)) else { return };
        wire.session.take_if(|session| *session == client.root);
        if let Ok(text) = serde_json::to_string(&wire) {
            let _ = client.out.send(Message::text(text));
        }
    }

    fn serve(&self, stream: TcpStream, target: Option<&str>, connector: bool) -> Option<()> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let root = self.attach(target).ok()?;
        let client = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (out, queue) = channel();
        let writing = stream.try_clone().ok()?;
        {
            let mut routes = self.routes();
            if routes.closed {
                return None;
            }
            routes.sessions.insert(root.clone(), (client, String::new()));
            routes.clients.insert(client, Client { root: root.clone(), out });
        }
        std::thread::spawn(move || write_socket(writing, queue));
        let mut socket = WebSocket::from_raw_socket(ReadOnly(stream), Role::Server, Some(limits()));
        while let Ok(message) = socket.read() {
            match message {
                Message::Text(text) => {
                    if let Ok(wire) = serde_json::from_str::<Wire>(text.as_str()) {
                        let acts = wire.method.as_deref().is_some_and(|method| ["Input.", "Runtime.callFunctionOn", "Page.navigate"].iter().any(|own| method.starts_with(own)));
                        if let Some(page) = wire.session.as_ref().filter(|_| connector && acts).and_then(|session| self.routes().sessions.get(session).map(|(_, page)| page.clone())) {
                            crate::browser::user_acts(&page);
                        }
                        if self.send(Caller::Client(client, wire.id.unwrap_or_default()), wire).is_none() {
                            break;
                        }
                    }
                }
                Message::Ping(data) => {
                    if let Some(client) = self.routes().clients.get(&client) {
                        let _ = client.out.send(Message::Pong(data));
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        {
            let mut routes = self.routes();
            routes.clients.remove(&client);
            routes.sessions.retain(|_, (owner, _)| *owner != client);
            routes.waiting.retain(|_, caller| !matches!(caller, Caller::Client(owner, _) if *owner == client));
        }
        self.detach(&root);
        Some(())
    }
}

struct ReadOnly(TcpStream);

impl Read for ReadOnly {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for ReadOnly {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn limits() -> WebSocketConfig {
    WebSocketConfig::default().max_message_size(Some(PIPE_LIMIT)).max_frame_size(Some(PIPE_LIMIT))
}

fn write_pipe(mut output: PipeWriter, queue: Receiver<String>) {
    for text in queue {
        let mut bytes = text.into_bytes();
        bytes.push(0);
        if output.write_all(&bytes).is_err() {
            return;
        }
    }
}

fn write_socket(stream: TcpStream, queue: Receiver<Message>) {
    let Ok(end) = stream.try_clone() else { return };
    let mut socket = WebSocket::from_raw_socket(stream, Role::Server, None);
    for message in queue {
        if socket.send(message).is_err() {
            break;
        }
    }
    let _ = socket.close(None);
    let _ = end.shutdown(Shutdown::Both);
}

struct Server {
    port: u16,
    token: String,
}

fn server() -> Result<&'static Server, String> {
    static SERVER: OnceLock<Result<Server, String>> = OnceLock::new();
    SERVER.get_or_init(|| {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("Could not open the agent browser's control address: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                std::thread::spawn(move || accept(stream));
            }
        });
        Ok(Server { port, token: crate::bridge::gen_token() })
    }).as_ref().map_err(Clone::clone)
}

fn accept(stream: TcpStream) -> Option<()> {
    let server = server().ok()?;
    stream.set_nodelay(true).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut target = None;
    let mut link = None;
    let mut connector = false;
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        let signed = request.headers().get("authorization").is_some_and(|v| v.as_bytes() == format!("Bearer {}", server.token).as_bytes());
        let path = request.uri().path().strip_prefix(&format!("/{}/", server.token));
        target = path.and_then(|path| path.strip_prefix("page/")).map(String::from);
        let found = if signed { crate::agent_browser::started() } else { crate::agent_browser::link().ok_or_else(|| "The agent browser is closed.".into()) };
        let (status, problem) = match found {
            Ok(open) if signed || target.is_some() || path == Some(open.key.as_str()) => {
                link = Some(open);
                connector = signed;
                return Ok(response);
            }
            Err(problem) if signed => (tungstenite::http::StatusCode::SERVICE_UNAVAILABLE, Some(problem)),
            _ => (tungstenite::http::StatusCode::FORBIDDEN, None),
        };
        let mut refused = ErrorResponse::new(problem);
        *refused.status_mut() = status;
        Err(refused)
    };
    let stream = tungstenite::accept_hdr_with_config(stream, check, Some(limits())).ok()?.into_inner();
    stream.set_read_timeout(None).ok()?;
    link?.serve(stream, target.as_deref(), connector)
}

pub fn browser_url(link: &Link) -> Option<String> {
    server().ok().map(|s| format!("ws://127.0.0.1:{}/{}/{}", s.port, s.token, link.key))
}

pub fn page_url(target: &str) -> Result<String, String> {
    server().map(|s| format!("ws://127.0.0.1:{}/{}/page/{target}", s.port, s.token))
}

pub fn connector_env() -> Result<[(&'static str, String); 2], String> {
    server().map(|s| [("PLAYWRIGHT_MCP_CDP_ENDPOINT", format!("ws://127.0.0.1:{}", s.port)), ("PLAYWRIGHT_MCP_CDP_HEADERS", format!("Authorization: Bearer {}", s.token))])
}

pub fn connect(command: &mut std::process::Command) -> std::io::Result<(PipeReader, PipeWriter, impl Sized)> {
    let (theirs_in, ours_out) = std::io::pipe()?;
    let (ours_in, theirs_out) = std::io::pipe()?;
    command.arg("--remote-debugging-pipe");
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::process::CommandExt;
        let (input, output) = (theirs_in.as_raw_fd(), theirs_out.as_raw_fd());
        let check = |r: i32| if r < 0 { Err(std::io::Error::last_os_error()) } else { Ok(r) };
        unsafe {
            command.pre_exec(move || {
                let input = check(libc::fcntl(input, libc::F_DUPFD_CLOEXEC, 10))?;
                let output = check(libc::fcntl(output, libc::F_DUPFD_CLOEXEC, 10))?;
                check(libc::dup2(input, 3))?;
                check(libc::dup2(output, 4))?;
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
        let (input, output) = (theirs_in.as_raw_handle(), theirs_out.as_raw_handle());
        for handle in [input, output] {
            if unsafe { SetHandleInformation(handle as _, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
        command.arg(format!("--remote-debugging-io-pipes={},{}", input as usize, output as usize));
    }
    Ok((ours_in, ours_out, (theirs_in, theirs_out)))
}
