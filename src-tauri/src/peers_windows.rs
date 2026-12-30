use crate::peer_registry::{hash, lookup, Peer};
use serde_json::{json, Value};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use tokio::time::timeout;
use windows_sys::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

struct Inbox {
    address: String,
    key: PathBuf,
    entry: PathBuf,
}

static INBOX: Mutex<Option<Inbox>> = Mutex::new(None);
const CLOSED: &str = "This session closed or changed. Choose a running session with @.";

fn directory() -> Option<PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".claude")))
        .filter(|p| p.is_absolute())
        .map(|p| p.join("sessions"))
}

fn connect(peer: &Peer) -> Option<NamedPipeClient> {
    let pipe = ClientOptions::new().open(&peer.pipe).ok()?;
    let mut pid = 0;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) } == 0
        || pid != peer.pid
    {
        return None;
    }
    Some(pipe)
}

#[tauri::command]
pub async fn peers_list() -> Vec<Peer> {
    let Some(dir) = directory() else {
        return vec![];
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return vec![];
    };
    let mut peers: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let pid = entry
                .file_name()
                .to_str()?
                .strip_suffix(".json")?
                .parse()
                .ok()?;
            if pid == std::process::id() {
                return None;
            }
            let peer = lookup(&dir, pid, None)?;
            connect(&peer)?;
            Some(peer)
        })
        .collect();
    peers.sort_by(|a, b| a.name.cmp(&b.name).then(a.pid.cmp(&b.pid)));
    peers
}

async fn write(peer: &Peer, frame: Value) -> Result<(), String> {
    let mut pipe = connect(peer).ok_or(CLOSED)?;
    let auth = json!({"type":"auth", "token":peer.token});
    let body = format!("{auth}\n{frame}\n");
    timeout(Duration::from_secs(5), async {
        pipe.write_all(body.as_bytes()).await?;
        pipe.flush().await
    })
    .await
    .map_err(|_| "Timed out writing to the session.")?
    .map_err(|_| CLOSED.to_string())
}

#[tauri::command]
pub async fn peer_send(
    pid: u32,
    route_id: Option<String>,
    text: String,
    from_name: String,
    files: Option<Vec<Value>>,
    msg_id: String,
) -> Result<String, String> {
    if files.is_some_and(|items| !items.is_empty()) {
        return Err("Windows session messages support text only.".into());
    }
    let from = INBOX
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|r| r.address.clone())
        .ok_or("Alter’s peer inbox is unavailable.")?;
    let dir = directory().ok_or(CLOSED)?;
    let peer = lookup(&dir, pid, Some(&route_id.ok_or(CLOSED)?)).ok_or(CLOSED)?;
    let content = format!("{text}\n\n(Sent from Alter, the user's desktop app. To answer, send your reply with SendMessage to \"{from}\" so it shows in Alter.)");
    write(
        &peer,
        json!({
            "type":"user","message":{"role":"user","content":content},
            "from":from,"name":from_name,"from_name":from_name,"msg_id":msg_id,"from_mode":"bypass"
        }),
    )
    .await?;
    Ok(msg_id)
}

async fn receive(
    pipe: NamedPipeServer,
    dir: &Path,
    token: &str,
    address: &str,
    emit: impl Fn(&str, Value) -> bool,
) {
    let mut pid = 0;
    if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return;
    }
    let Some(peer) = lookup(dir, pid, None) else {
        return;
    };
    let mut reader = BufReader::new(pipe.take(4 * 1024 * 1024));
    let mut line = String::new();
    if reader.read_line(&mut line).await.is_err() {
        return;
    }
    let Ok(auth) = serde_json::from_str::<Value>(&line) else {
        return;
    };
    if auth["type"] != "auth" || auth["token"] != token {
        return;
    }
    let from = format!("uds:{}", peer.pipe);
    loop {
        line.clear();
        let Ok(n) = reader.read_line(&mut line).await else {
            return;
        };
        if n == 0 || !line.ends_with('\n') {
            return;
        }
        let Ok(frame) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if frame["from"] != from {
            continue;
        }
        match frame["type"].as_str() {
            Some("control") if frame["action"] == "peer_message_status" => {
                if !matches!(frame["status"].as_str(), Some("delivered" | "read")) {
                    continue;
                }
                let Some(id) = frame["orig_msg_id"].as_str().filter(|s| !s.is_empty()) else {
                    continue;
                };
                emit(
                    "alter://peer-status",
                    json!({"fromPid":pid,"routeId":peer.route_id,"origMsgId":id,"status":frame["status"]}),
                );
            }
            Some("user") => {
                let Some(text) = frame["message"]["content"].as_str() else {
                    continue;
                };
                let Some(id) = frame["msg_id"].as_str().filter(|s| !s.is_empty()) else {
                    continue;
                };
                let content = if frame["file_attachments"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty())
                {
                    format!("{text}\n\n[Windows session messages support text only. Attachments were omitted.]")
                } else {
                    text.to_owned()
                };
                if emit(
                    "alter://peer-message",
                    json!({"fromPid":pid,"routeId":peer.route_id,"fromName":peer.name,"msgId":id,"content":content}),
                ) {
                    let _ = write(&peer,json!({"type":"control","action":"peer_message_status","status":"delivered","orig_msg_id":id,"from":address})).await;
                }
            }
            _ => {}
        }
    }
}

fn register(dir: &Path, pipe: &str, token: &str) -> Option<Inbox> {
    let pid = std::process::id();
    std::fs::create_dir_all(dir).ok()?;
    let key = dir.join(format!("{pid}.{}.key", hash(pipe)));
    let entry = dir.join(format!("{pid}.json"));
    let mut times = [unsafe { std::mem::zeroed() }; 4];
    let [created, exited, kernel, user] = &mut times;
    if unsafe { GetProcessTimes(GetCurrentProcess(), created, exited, kernel, user) } == 0 {
        return None;
    }
    let start =
        ((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)).to_string();
    let domain = format!(
        "win32:{}",
        std::env::var("COMPUTERNAME").ok()?.to_lowercase()
    );
    let now = chrono::Utc::now().timestamp_millis();
    let record = json!({
        "pid":pid,"sessionId":format!("alter-{pid}"),"cwd":std::env::var("USERPROFILE").unwrap_or_default(),
        "startedAt":now,"procStartFt":start,"version":env!("CARGO_PKG_VERSION"),"peerProtocol":1,"peerFeatures":[],
        "kind":"interactive","entrypoint":"alter","pidDomain":domain,"messagingSocketPath":pipe,"name":"Alter",
        "nameSince":now,"updatedAt":now,"status":"idle","statusUpdatedAt":now
    });
    let auth = json!({"peerToken":token,"procStartFt":start,"pidDomain":domain});
    crate::replace_storage_file(&key, auth.to_string().as_bytes()).ok()?;
    if crate::replace_storage_file(&entry, record.to_string().as_bytes()).is_err() {
        let _ = std::fs::remove_file(key);
        return None;
    }
    Some(Inbox {
        address: format!("uds:{pipe}"),
        key,
        entry,
    })
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Some(dir) = directory() else { return };
        let pipe = format!(r"\\.\pipe\cc-msg-{}", uuid::Uuid::new_v4().simple());
        let mut options = ServerOptions::new();
        options.reject_remote_clients(true);
        let Ok(mut server) = options.first_pipe_instance(true).create(&pipe) else {
            return;
        };
        options.first_pipe_instance(false);
        let token = uuid::Uuid::new_v4().simple().to_string();
        let Some(inbox) = register(&dir, &pipe, &token) else {
            return;
        };
        let address = inbox.address.clone();
        *INBOX.lock().unwrap_or_else(|e| e.into_inner()) = Some(inbox);
        while server.connect().await.is_ok() {
            let Ok(next) = options.create(&pipe) else {
                break;
            };
            let client = std::mem::replace(&mut server, next);
            let (app, dir, token, address) =
                (app.clone(), dir.clone(), token.clone(), address.clone());
            tauri::async_runtime::spawn(async move {
                let job = receive(client, &dir, &token, &address, |event, payload| {
                    crate::peer_inbox::arrived(&app, event, payload)
                });
                let _ = timeout(Duration::from_secs(30), job).await;
            });
        }
        stop();
    });
}

pub fn stop() {
    if let Some(inbox) = INBOX.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = std::fs::remove_file(inbox.key);
        let _ = std::fs::remove_file(inbox.entry);
    }
}

#[cfg(test)]
mod peer_tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn authenticated_pipe_receipt_and_closed_session() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let pid = std::process::id();
        let pipe = format!(r"\\.\pipe\cc-msg-{}", uuid::Uuid::new_v4().simple());
        let token = uuid::Uuid::new_v4().simple().to_string();
        fs::write(
            dir.join(format!("{pid}.json")),
            json!({"pid":pid,"sessionId":"first","messagingSocketPath":pipe}).to_string(),
        )
        .unwrap();
        fs::write(
            dir.join(format!("{pid}.{}.key", hash(&pipe))),
            json!({"peerToken":token}).to_string(),
        )
        .unwrap();
        let peer = lookup(dir, pid, None).unwrap();
        let status = json!({"type":"control","action":"peer_message_status","status":"delivered","orig_msg_id":"abc","from":format!("uds:{pipe}")});
        for secret in [token.as_str(), "wrong"] {
            let server = ServerOptions::new()
                .first_pipe_instance(secret == token)
                .create(&pipe)
                .unwrap();
            let events = Mutex::new(Vec::new());
            let listener = async {
                server.connect().await.unwrap();
                receive(server, dir, secret, "uds:alter", |name, payload| {
                    events.lock().unwrap().push((name.to_owned(), payload));
                    true
                })
                .await;
            };
            let sender = write(&peer, status.clone());
            timeout(Duration::from_secs(5), async {
                let (_, result) = tokio::join!(listener, sender);
                result.unwrap();
            })
            .await
            .unwrap();
            let events = events.lock().unwrap();
            if secret == token {
                assert_eq!(events.len(), 1);
                assert_eq!(events[0].0, "alter://peer-status");
                assert_eq!(events[0].1["routeId"], peer.route_id);
                assert_eq!(events[0].1["origMsgId"], "abc");
            } else {
                assert!(events.is_empty());
            }
        }
        assert!(write(&peer, status).await.is_err());
    }
}
