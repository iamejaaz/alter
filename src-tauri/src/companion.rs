use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Request, Response, Server};
use uuid::Uuid;

#[derive(Default, Clone)]
pub struct Companion(Arc<Mutex<Option<Session>>>);
struct Session {
    id: String,
    key: String,
    paired: bool,
    heartbeat: Instant,
    expires: Instant,
    snapshot: Value,
    answer: Option<Value>,
    handled: Option<String>,
}
impl Session {
    fn live(&self) -> bool {
        Instant::now() < self.expires && self.heartbeat.elapsed() < Duration::from_secs(45)
    }
    fn request(&mut self, path: &str, key: &str) -> Option<Value> {
        if key != self.key || !self.live() {
            return None;
        }
        if !self.paired {
            if path != "/pair" {
                return None;
            }
            self.key = Uuid::new_v4().simple().to_string();
            self.paired = true;
            self.expires = Instant::now() + Duration::from_secs(4 * 3600);
            return Some(json!({"key":self.key}));
        }
        if path == "/status" {
            return Some(self.snapshot.clone());
        }
        let (verb, id) = path.strip_prefix('/')?.split_once('/')?;
        if !matches!(verb, "allow" | "deny")
            || self.snapshot["ask"]["id"].as_str() != Some(id)
            || self.handled.as_deref() == Some(id)
            || self.answer.is_some()
        {
            return None;
        }
        self.handled = Some(id.into());
        self.answer = Some(json!({"id":id,"allow":verb=="allow"}));
        Some(json!({"received":true}))
    }
}

fn serve(req: Request, host: &str, state: &Companion, id: &str) {
    let header = |name: &str| {
        req.headers()
            .iter()
            .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
            .map(|h| h.value.as_str())
    };
    let mut mime = "application/json";
    let mut body = None;
    if header("Host") == Some(host) {
        if req.method() == &Method::Get && req.url() == "/" {
            mime = "text/html; charset=utf-8";
            body = Some(include_str!("companion.html").to_string());
        } else if req.method() == &Method::Get && req.url() == "/app.js" {
            mime = "text/javascript";
            body = Some(include_str!("companion.js").to_string());
        } else if req.method() == &Method::Post
            && header("Origin") == Some(format!("http://{host}").as_str())
        {
            if let Some(key) = header("Authorization").and_then(|v| v.strip_prefix("Bearer ")) {
                body = state
                    .0
                    .lock()
                    .unwrap()
                    .as_mut()
                    .filter(|s| s.id == id)
                    .and_then(|s| s.request(req.url(), key))
                    .map(|v| v.to_string());
            }
        }
    }
    let status = if body.is_some() { 200 } else { 403 };
    let mut response = Response::from_string(body.unwrap_or_default()).with_status_code(status);
    for (h,v) in [("Content-Type",mime),("Cache-Control","no-store"),("X-Content-Type-Options","nosniff"),("Content-Security-Policy","default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")] {
        response.add_header(Header::from_bytes(h,v).unwrap());
    }
    let _ = req.respond(response);
}

#[tauri::command]
pub fn start_companion(state: tauri::State<Companion>) -> Result<Value, String> {
    start(state.inner().clone())
}

fn start(owner: Companion) -> Result<Value, String> {
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let host = server.server_addr().to_string();
    let id = Uuid::new_v4().to_string();
    let key = Uuid::new_v4().simple().to_string();
    let response = json!({"host":host,"key":key,"id":id});
    *owner.0.lock().unwrap() = Some(Session {
        id: id.clone(),
        key,
        heartbeat: Instant::now(),
        expires: Instant::now() + Duration::from_secs(300),
        paired: false,
        snapshot: json!({}),
        handled: None,
        answer: None,
    });
    std::thread::spawn(move || loop {
        if !owner
            .0
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|s| s.id == id && s.live())
        {
            let mut slot = owner.0.lock().unwrap();
            if slot.as_ref().is_some_and(|s| s.id == id) {
                *slot = None;
            }
            break;
        }
        match server.recv_timeout(Duration::from_secs(1)) {
            Ok(Some(req)) => serve(req, &host, &owner, &id),
            Ok(None) => (),
            Err(_) => break,
        }
    });
    Ok(response)
}

#[tauri::command]
pub fn sync_companion(
    state: tauri::State<Companion>,
    id: String,
    snapshot: Option<Value>,
) -> Result<Value, String> {
    sync(state.inner(), &id, snapshot)
}

fn sync(state: &Companion, id: &str, snapshot: Option<Value>) -> Result<Value, String> {
    let mut slot = state.0.lock().unwrap();
    let s = slot
        .as_mut()
        .filter(|s| s.id == id && s.live())
        .ok_or("Pairing expired")?;
    let Some(snapshot) = snapshot else {
        *slot = None;
        return Ok(Value::Null);
    };
    s.heartbeat = Instant::now();
    if snapshot["ask"] != s.snapshot["ask"] {
        s.answer = None;
    }
    s.snapshot = snapshot;
    Ok(json!({"paired":s.paired,"answer":s.answer.take()}))
}

#[test]
fn single_device_and_single_response() {
    let mut s = Session {
        id: "a".into(),
        key: "code".into(),
        paired: false,
        heartbeat: Instant::now(),
        expires: Instant::now() + Duration::from_secs(10),
        snapshot: json!({"ask":{"id":"1"}}),
        handled: None,
        answer: None,
    };
    assert!(s.request("/status", "code").is_none());
    assert!(s.request("/pair", "wrong").is_none());
    let key = s.request("/pair", "code").unwrap()["key"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(s.request("/pair", "code").is_none());
    assert!(s.request("/status", "code").is_none());
    assert!(s.request("/allow/2", &key).is_none());
    assert!(s.request("/deny/1", &key).is_some());
    assert_eq!(s.answer.take().unwrap()["allow"], false);
    assert!(s.request("/allow/1", &key).is_none());
    s.expires = Instant::now();
    assert!(s.request("/status", &key).is_none());
}

#[tokio::test]
async fn loopback_pair_approve_and_revoke() {
    let state = Companion::default();
    let session = start(state.clone()).unwrap();
    let id = session["id"].as_str().unwrap();
    let code = session["key"].as_str().unwrap();
    let host = session["host"].as_str().unwrap();
    assert!(host.starts_with("127.0.0.1:"));
    let origin = format!("http://{host}");
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let post = |path: &str, key: &str| {
        client
            .post(format!("{origin}/{path}"))
            .header("Origin", origin.as_str())
            .bearer_auth(key)
            .send()
    };
    assert_eq!(post("status", code).await.unwrap().status(), 403);
    let pair = post("pair", code)
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let key = pair["key"].as_str().unwrap();
    assert_ne!(key, code);
    assert_eq!(post("status", code).await.unwrap().status(), 403);
    assert_eq!(post("allow/1", key).await.unwrap().status(), 403);
    let snapshot = json!({"ask":{"id":"1","details":"Write file"}});
    assert_eq!(
        sync(&state, id, Some(snapshot.clone())).unwrap()["paired"],
        true
    );
    assert_eq!(
        post("status", key)
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap(),
        snapshot
    );
    assert_eq!(post("allow/1", key).await.unwrap().status(), 200);
    assert_eq!(
        sync(&state, id, Some(snapshot.clone())).unwrap()["answer"],
        json!({"id":"1","allow":true})
    );
    assert_eq!(post("deny/1", key).await.unwrap().status(), 403);
    assert!(sync(&state, id, Some(snapshot)).unwrap()["answer"].is_null());
    sync(&state, id, None).unwrap();
    assert!(sync(&state, id, Some(json!({}))).is_err());
    if let Ok(response) = post("status", key).await {
        assert_eq!(response.status(), 403);
    }
}
