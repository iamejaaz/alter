// Cross-session messaging with Claude Code, over the same local socket protocol
// its sessions use between themselves: a registry entry per session under
// ~/.claude/sessions, a Unix socket under /tmp/cc-socks, and a per-session auth
// token beside the registry entry. Alter registers itself once, as "Alter", so
// every Claude session lists it as a peer and can message it back.
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::AppHandle;

const SOCK_DIR: &str = "/tmp/cc-socks";

static SELF: Mutex<Option<Registration>> = Mutex::new(None);

struct Registration {
    sock: PathBuf,
    key: PathBuf,
    json: PathBuf,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub pid: u32,
    pub name: String,
    pub cwd: String,
    pub status: String,
    pub session_id: String,
    pub route_id: String,
}

const CLOSED: &str = "This session closed or changed. Choose a running session with @.";

fn route(entry: &serde_json::Value) -> String {
    sha256_hex(&format!("{}:{}", entry["procStart"].as_str().unwrap_or(""), entry["messagingSocketPath"].as_str().unwrap_or("")))
}

fn sessions_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| Path::new(&h).join(".claude/sessions"))
}

fn sha256_hex(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())
}

fn peer_token(dir: &Path, sock: &str) -> Option<String> {
    let suffix = format!(".{}.key", sha256_hex(sock));
    let key = std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_file())).map(|e| e.path()).find(|p| {
        p.file_name().and_then(|n| n.to_str()).map(|n| n.ends_with(&suffix)).unwrap_or(false)
    })?;
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(key).ok()?).ok()?;
    v["peerToken"].as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn proc_start(pid: u32) -> String {
    std::process::Command::new("ps")
        .env("TZ", "UTC")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

fn encode_addr(path: &str) -> String {
    let mut out = String::new();
    for b in path.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric() || ":_/.\\-".contains(c) {
            out.push(c);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn decode_addr(addr: &str) -> Option<String> {
    let path = addr.strip_prefix("uds:")?;
    urlencoding::decode(path).ok().map(|s| s.to_string())
}

fn read_registry(dir: &Path) -> Vec<(u32, serde_json::Value)> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.flatten()
        .filter_map(|e| {
            if !e.file_type().ok()?.is_file() { return None; }
            let p = e.path();
            let name = p.file_name()?.to_str()?.to_string();
            let pid: u32 = name.strip_suffix(".json")?.parse().ok()?;
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p).ok()?).ok()?;
            Some((pid, v))
        })
        .collect()
}

pub fn list() -> Vec<Peer> {
    let me = std::process::id();
    let Some(dir) = sessions_dir() else { return vec![] };
    let mut out: Vec<Peer> = read_registry(&dir)
        .into_iter()
        .filter(|(pid, _)| *pid != me)
        .filter_map(|(pid, v)| {
            let sock = v["messagingSocketPath"].as_str()?;
            if UnixStream::connect(sock).is_err() {
                return None;
            }
            Some(Peer {
                pid,
                name: v["name"].as_str().unwrap_or("").to_string(),
                cwd: v["cwd"].as_str().unwrap_or("").to_string(),
                status: v["status"].as_str().unwrap_or("").to_string(),
                session_id: v["sessionId"].as_str().unwrap_or("").to_string(),
                route_id: route(&v),
            })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn self_addr() -> Option<String> {
    let reg = SELF.lock().unwrap_or_else(|e| e.into_inner());
    reg.as_ref().map(|r| format!("uds:{}", encode_addr(&r.sock.to_string_lossy())))
}

fn write_frames(dir: &Path, sock: &str, frames: &[serde_json::Value]) -> Result<(), String> {
    let token = peer_token(dir, sock).ok_or("no auth key published for that session")?;
    let meta = std::fs::symlink_metadata(sock).map_err(|e| e.to_string())?;
    if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
        return Err("Invalid peer socket.".into());
    }
    let mut s = UnixStream::connect(sock).map_err(|e| format!("session socket unreachable: {e}"))?;
    s.set_write_timeout(Some(std::time::Duration::from_secs(5))).map_err(|e| e.to_string())?;
    let mut body = serde_json::json!({ "type": "auth", "token": token }).to_string();
    body.push('\n');
    for f in frames {
        body.push_str(&f.to_string());
        body.push('\n');
    }
    s.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    let _ = s.shutdown(std::net::Shutdown::Write);
    Ok(())
}

// A file rides along as a copy in Claude's file-transfer spool, named by its
// hash, with the hash in the frame so the receiver can verify it before it
// copies it into its own uploads and prepends @"path" to the message.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerFile {
    pub name: String,
    pub data_url: Option<String>,
    pub text: Option<String>,
}

fn stage_file(spool: &Path, f: &PeerFile) -> Option<(serde_json::Value, tempfile::NamedTempFile)> {
    let bytes = match (&f.data_url, &f.text) {
        (Some(url), _) => {
            let (header, data) = url.split_once(',')?;
            if !header.starts_with("data:") || !header.ends_with(";base64") || data.is_empty() {
                return None;
            }
            super::bridge::base64_decode(data)?
        }
        (None, Some(t)) => t.as_bytes().to_vec(),
        _ => return None,
    };
    let media = f.data_url.as_deref().and_then(|u| u.strip_prefix("data:")).and_then(|u| u.split(';').next()).map(|s| s.to_string());
    let sha = sha256_hex_bytes(&bytes);
    std::fs::create_dir_all(spool).ok()?;
    if !spool.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    std::fs::set_permissions(spool, std::fs::Permissions::from_mode(0o700)).ok()?;
    let safe: String = f.name.chars().take(180).map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    let mut file = tempfile::Builder::new().prefix(&format!("{}-", &sha[..8])).suffix(&format!("-{safe}")).tempfile_in(spool).ok()?;
    file.write_all(&bytes).ok()?;
    let frame = serde_json::json!({
        "path": file.path().to_string_lossy(),
        "file_name": f.name,
        "file_size": bytes.len(),
        "sha256": sha,
        "media_type": media,
    });
    Some((frame, file))
}

fn sha256_hex_bytes(b: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(b);
    format!("{:x}", h.finalize())
}

fn send(dir: &Path, pid: u32, route_id: &str, text: &str, from_name: &str, files: &[PeerFile], from: &str, msg_id: String) -> Result<String, String> {
    let (_, v) = read_registry(dir).into_iter().find(|(p, v)| *p == pid && route(v) == route_id).ok_or(CLOSED)?;
    let sock = v["messagingSocketPath"].as_str().ok_or("that session has no inbox")?;
    let spool = dir.with_file_name("file-transfers");
    let mut staged = Vec::new();
    let mut pending = Vec::new();
    for f in files {
        let (frame, file) = stage_file(&spool, f).ok_or_else(|| format!("Could not attach {}. Please attach it again.", f.name))?;
        staged.push(frame);
        pending.push(file);
    }
    let body = if text.is_empty() && !staged.is_empty() { "(see attached)" } else { text };
    let content = format!("{body}\n\n(Sent from Alter, the user's desktop app. To answer, send your reply with SendMessage to \"{from}\" so it shows in Alter.)");
    let mut frame = serde_json::json!({
        "type": "user",
        "message": { "role": "user", "content": content },
        "from": from,
        "name": from_name,
        "from_name": from_name,
        "msg_id": msg_id,
        "from_mode": "bypass",
    });
    if !staged.is_empty() {
        frame["file_attachments"] = serde_json::Value::Array(staged);
    }
    write_frames(dir, sock, &[frame])?;
    for file in pending {
        let _ = file.keep();
    }
    Ok(msg_id)
}

fn receipt(dir: &Path, from: &str, to_addr: &str, orig_msg_id: &str) {
    let Some(sock) = decode_addr(to_addr) else { return };
    let frame = serde_json::json!({
        "type": "control",
        "action": "peer_message_status",
        "status": "delivered",
        "orig_msg_id": orig_msg_id,
        "from": from,
    });
    let _ = write_frames(dir, &sock, &[frame]);
}

fn registered_sender(dir: &Path, from: &str) -> Option<(u32, serde_json::Value)> {
    let path = decode_addr(from)?;
    read_registry(dir).into_iter().find(|(_, v)| v["messagingSocketPath"].as_str() == Some(&path))
}

fn receive_file(spool: &Path, f: &serde_json::Value) -> Option<serde_json::Value> {
    const LIMIT: u64 = 1_048_576;
    let path = Path::new(f["path"].as_str()?);
    if path.parent()? != spool || !spool.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let name = f["file_name"].as_str()?;
    if name.is_empty() || name.contains(['/', '\\']) || name.chars().any(char::is_control) {
        return None;
    }
    let len = f["file_size"].as_u64()?;
    if len > LIMIT || !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::geteuid() } || meta.len() != len {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 != len || sha256_hex_bytes(&bytes) != f["sha256"].as_str()? {
        return None;
    }
    let id = super::bridge::gen_token();
    let media = f["media_type"].as_str().unwrap_or("");
    if matches!(media, "image/png" | "image/jpeg" | "image/webp" | "image/gif") {
        let data = format!("data:{media};base64,{}", super::bridge::base64_encode(&bytes));
        Some(serde_json::json!({"id": id, "kind": "image", "name": name, "dataUrl": data}))
    } else {
        let text = String::from_utf8(bytes).ok()?;
        if text.contains('\0') {
            return None;
        }
        Some(serde_json::json!({"id": id, "kind": "text", "name": name, "text": text}))
    }
}

fn handle_conn(stream: UnixStream, token: &str, dir: &Path, own_addr: &str, mut emit: impl FnMut(&str, serde_json::Value) -> bool) {
    if token.is_empty() || (stream.set_read_timeout(Some(std::time::Duration::from_secs(30))).is_err()
        && stream.set_nonblocking(true).is_err()) {
        return;
    }
    let mut reader = BufReader::new(stream);
    let mut authed = false;
    let mut line = String::new();
    loop {
        line.clear();
        match reader.by_ref().take(4 * 1024 * 1024 + 1).read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(n) if n > 4 * 1024 * 1024 => break,
            Ok(_) => {}
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        match v["type"].as_str() {
            Some("auth") => {
                authed = v["token"].as_str() == Some(token);
                if !authed {
                    break;
                }
            }
            Some("user") if authed => {
                let Some(content) = v["message"]["content"].as_str() else { continue };
                let from = v["from"].as_str().unwrap_or("").to_string();
                let sender = registered_sender(dir, &from);
                let pid = sender.as_ref().map(|(pid, _)| *pid);
                let route_id = sender.as_ref().map(|(_, entry)| route(entry));
                let registered = sender.and_then(|(_, r)| r["name"].as_str().filter(|s| !s.is_empty()).map(str::to_owned));
                let files = v["file_attachments"].as_array().map(Vec::as_slice).unwrap_or_default();
                let spool = dir.with_file_name("file-transfers");
                let attachments: Vec<_> = files.iter().take(if pid.is_some() { 4 } else { 0 })
                    .filter_map(|f| receive_file(&spool, f)).collect();
                let content = if attachments.len() < files.len() {
                    format!("{content}\n\n[Some attachments could not be received.]")
                } else {
                    content.to_owned()
                };
                let name = registered
                    .or_else(|| v["from_name"].as_str().map(|s| s.to_string()))
                    .unwrap_or_else(|| "Claude session".to_string());
                let msg_id = v["msg_id"].as_str().unwrap_or("").to_string();
                let delivered = emit(
                    "alter://peer-message",
                    serde_json::json!({
                        "from": from,
                        "fromPid": pid,
                        "routeId": route_id,
                        "fromName": name,
                        "msgId": msg_id,
                        "content": content,
                        "attachments": attachments,
                    }),
                );
                if delivered && !msg_id.is_empty() && pid.is_some() {
                    receipt(dir, own_addr, &from, &msg_id);
                }
            }
            Some("control") if authed => {
                if v["action"].as_str() == Some("peer_message_status") {
                    if !v["orig_msg_id"].as_str().is_some_and(|id| !id.is_empty()) || !v["status"].is_string() {
                        continue;
                    }
                    let sender = v["from"].as_str().and_then(|from| registered_sender(dir, from));
                    emit(
                        "alter://peer-status",
                        serde_json::json!({
                            "fromPid": sender.as_ref().map(|(pid, _)| *pid),
                            "routeId": sender.as_ref().map(|(_, entry)| route(entry)),
                            "origMsgId": v["orig_msg_id"],
                            "status": v["status"],
                            "from": v["from"],
                        }),
                    );
                }
            }
            _ => {}
        }
    }
}

pub fn start(app: AppHandle) {
    let Some(sessions) = sessions_dir() else { return };
    if std::fs::create_dir_all(&sessions).is_err() || std::fs::create_dir_all(SOCK_DIR).is_err() {
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(SOCK_DIR) else { return };
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() }
        || std::fs::set_permissions(SOCK_DIR, std::fs::Permissions::from_mode(0o700)).is_err()
    {
        return;
    }
    let pid = std::process::id();
    let sock = Path::new(SOCK_DIR).join("alter.sock");
    if let Ok(meta) = sock.symlink_metadata() {
        if !meta.file_type().is_socket() || UnixStream::connect(&sock).is_ok() {
            return;
        }
        let _ = std::fs::remove_file(&sock);
    }
    let listener = match UnixListener::bind(&sock) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("peers: cannot bind {}: {e}", sock.display());
            return;
        }
    };
    let _ = std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600));
    let token = super::bridge::gen_token();
    let sock_str = sock.to_string_lossy().to_string();
    let suffix = format!(".{}.key", sha256_hex(&sock_str));
    if let Ok(rd) = std::fs::read_dir(&sessions) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.ends_with(&suffix) {
                if let Some(old_pid) = n.strip_suffix(&suffix).and_then(|s| s.parse::<u32>().ok()) {
                    let old = sessions.join(format!("{old_pid}.json"));
                    let registry = std::fs::read_to_string(&old).ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
                    if registry.is_some_and(|r| r["messagingSocketPath"] == sock_str && r["entrypoint"] == "alter") {
                        let _ = std::fs::remove_file(old);
                    }
                }
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let key = sessions.join(format!("{pid}{suffix}"));
    let started = proc_start(pid);
    let domain = if cfg!(target_os = "macos") { "darwin" } else { "linux" };
    if super::replace_storage_file(
        &key,
        serde_json::json!({ "peerToken": token, "procStart": started, "pidDomain": domain }).to_string().as_bytes(),
    ).is_err() {
        let _ = std::fs::remove_file(sock);
        return;
    }
    let now = chrono::Utc::now().timestamp_millis();
    let json = sessions.join(format!("{pid}.json"));
    if super::replace_storage_file(
        &json,
        serde_json::json!({
            "pid": pid,
            "sessionId": format!("alter-{pid}"),
            "cwd": std::env::var("HOME").unwrap_or_default(),
            "startedAt": now,
            "procStart": started,
            "version": env!("CARGO_PKG_VERSION"),
            "peerProtocol": 1,
            "peerFeatures": [],
            "kind": "interactive",
            "entrypoint": "alter",
            "pidDomain": domain,
            "messagingSocketPath": sock_str,
            "name": "Alter",
            "nameSince": now,
            "updatedAt": now,
            "status": "idle",
            "statusUpdatedAt": now,
        })
        .to_string().as_bytes(),
    ).is_err() {
        let _ = std::fs::remove_file(key);
        let _ = std::fs::remove_file(sock);
        return;
    }
    *SELF.lock().unwrap_or_else(|e| e.into_inner()) = Some(Registration { sock, key, json });

    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let app = app.clone();
            let token = token.clone();
            let dir = sessions.clone();
            let own_addr = format!("uds:{}", encode_addr(&sock_str));
            std::thread::spawn(move || handle_conn(conn, &token, &dir, &own_addr, |event, payload| crate::peer_inbox::arrived(&app, event, payload)));
        }
    });
}

pub fn stop() {
    if let Some(r) = SELF.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = std::fs::remove_file(&r.sock);
        let _ = std::fs::remove_file(&r.key);
        let _ = std::fs::remove_file(&r.json);
    }
}

#[tauri::command]
pub async fn peers_list() -> Vec<Peer> {
    tauri::async_runtime::spawn_blocking(list).await.unwrap_or_default()
}

#[tauri::command]
pub async fn peer_send(pid: u32, route_id: Option<String>, text: String, #[allow(non_snake_case)] fromName: String, files: Option<Vec<PeerFile>>, msg_id: Option<String>) -> Result<String, String> {
    let dir = sessions_dir().ok_or("No peer registry available.")?;
    let from = self_addr().ok_or("Alter’s peer inbox is unavailable. Please reopen Alter.")?;
    let id = msg_id.filter(|id| !id.is_empty()).unwrap_or_else(super::bridge::gen_token);
    let route_id = route_id.ok_or(CLOSED)?;
    tauri::async_runtime::spawn_blocking(move || send(&dir, pid, &route_id, &text, &fromName, &files.unwrap_or_default(), &from, id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod peer_tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;
    use std::os::unix::fs::symlink;

    fn peer(dir: &Path, pid: u32, token: &str) -> (UnixListener, String) {
        fs::create_dir_all(dir).unwrap();
        let sock = dir.join(format!("{pid} test.sock"));
        let path = sock.to_str().unwrap();
        let server = UnixListener::bind(&sock).unwrap();
        server.set_nonblocking(true).unwrap();
        let registry = json!({"messagingSocketPath":path, "name":format!("Peer {pid}")});
        fs::write(dir.join(format!("{pid}.json")), registry.to_string()).unwrap();
        let key = dir.join(format!("{pid}.{}.key", sha256_hex(path)));
        fs::write(key, json!({"peerToken":token}).to_string()).unwrap();
        (server, format!("uds:{}", encode_addr(path)))
    }

    fn route_of(dir: &Path, pid: u32) -> String {
        route(&read_registry(dir).into_iter().find(|(p, _)| *p == pid).unwrap().1)
    }

    #[test]
    fn a_route_lasts_as_long_as_the_process() {
        let entry = |session: &str, start: &str| json!({"messagingSocketPath":"/tmp/cc-socks/42.sock","sessionId":session,"procStart":start});
        let paired = route(&entry("one", "Tue Dec 22 22:46:51 2026"));
        assert_eq!(route(&entry("two", "Tue Dec 22 22:46:51 2026")), paired);
        assert_ne!(route(&entry("one", "Wed Dec 23 05:02:11 2026")), paired);
    }

    #[test]
    fn authenticated_message_files_and_receipt_round_trip() {
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let dir = base.path().join("sessions");
        let (a, addr_a) = peer(&dir, 42, "a-key");
        let (b, addr_b) = peer(&dir, 43, "b-key");
        let files = [
            PeerFile { name: "notes.txt".into(), text: Some("hello\n世界".into()), data_url: None },
            PeerFile { name: "sample.png".into(), text: None, data_url: Some("data:image/png;base64,iVBORw0KGgo=".into()) },
        ];
        let id = send(&dir, 43, &route_of(&dir, 43), "hello", "Client", &files, &addr_a, "msg-one".into()).unwrap();
        let mut events = Vec::new();
        handle_conn(b.accept().unwrap().0, "b-key", &dir, &addr_b, |name, msg| {
            events.push((name.to_owned(), msg));
            true
        });
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "alter://peer-message");
        let msg = &events[0].1;
        assert_eq!(msg["msgId"], id);
        assert_eq!(msg["fromPid"], 42);
        assert_eq!(msg["routeId"], route_of(&dir, 42));
        assert_eq!(msg["fromName"], "Peer 42");
        assert!(msg["content"].as_str().unwrap().starts_with("hello\n"));
        assert_eq!(msg["attachments"][0]["text"], "hello\n世界");
        assert_eq!(msg["attachments"][1]["dataUrl"], "data:image/png;base64,iVBORw0KGgo=");
        handle_conn(a.accept().unwrap().0, "a-key", &dir, &addr_a, |name, msg| {
            events.push((name.to_owned(), msg));
            true
        });
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].0, "alter://peer-status");
        assert_eq!(events[1].1, json!({"from":addr_b,"fromPid":43,"routeId":route_of(&dir, 43),"status":"delivered","origMsgId":id}));
        fs::write(dir.join("44.json"), json!({"messagingSocketPath":"/tmp/other.sock","sessionId":"later"}).to_string()).unwrap();
        assert_eq!(send(&dir, 44, &route_of(&dir, 42), "reviewed", "Reviewer", &[], &addr_b, "reply".into()).unwrap_err(), CLOSED);
        send(&dir, 42, &route_of(&dir, 42), "reviewed", "Reviewer", &[], &addr_b, "reply".into()).unwrap();
        handle_conn(a.accept().unwrap().0, "a-key", &dir, &addr_a, |name, msg| {
            events.push((name.to_owned(), msg));
            false
        });
        assert_eq!(events[2].0, "alter://peer-message");
        assert_eq!(events[2].1["fromPid"], 43);
        assert!(events[2].1["content"].as_str().unwrap().starts_with("reviewed\n"));
        assert!(b.accept().is_err());
    }

    #[test]
    fn missing_or_wrong_auth_cannot_emit_events_or_receipts() {
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let dir = base.path().join("sessions");
        let (peer, addr) = peer(&dir, 42, "a-key");
        for auth in [Value::Null, json!({"type":"auth","token":"bad"})] {
            let (mut tx, rx) = UnixStream::pair().unwrap();
            writeln!(tx, "{auth}").unwrap();
            writeln!(tx, "{}", json!({"type":"user","from":addr,"msg_id":"test","message":{"content":"ignore"}})).unwrap();
            writeln!(tx, "{}", json!({"type":"control","action":"peer_message_status","orig_msg_id":"test","status":"delivered"})).unwrap();
            drop(tx);
            handle_conn(rx, "correct", &dir, "uds:example", |_, _| panic!("unauthenticated event"));
        }
        assert!(peer.accept().is_err());
    }

    #[test]
    fn failed_staging_or_delivery_leaves_no_files() {
        let base = tempfile::tempdir_in("/tmp").unwrap();
        let dir = base.path().join("sessions");
        let (server, _) = peer(&dir, 42, "a-key");
        let files = [
            PeerFile { name: "ok".into(), text: Some("hello".into()), data_url: None },
            PeerFile { name: "bad".into(), text: None, data_url: None },
        ];
        assert!(send(&dir, 42, &route_of(&dir, 42), "test", "me", &files, "uds:example", "id".into()).is_err());
        assert!(server.accept().is_err());
        fs::remove_file(server.local_addr().unwrap().as_pathname().unwrap()).unwrap();
        drop(server);
        assert!(send(&dir, 42, &route_of(&dir, 42), "test", "me", &files[..1], "uds:example", "id".into()).is_err());
        assert_eq!(fs::read_dir(base.path().join("file-transfers")).unwrap().count(), 0);
    }

    #[test]
    fn files_require_spool_membership_size_and_hash() {
        let base = tempfile::tempdir().unwrap();
        let spool = base.path().join("file-transfers");
        fs::create_dir(&spool).unwrap();
        let outside = base.path().join("outside");
        fs::write(&outside, "private").unwrap();
        let mut frame = json!({"path":outside,"file_name":"test","file_size":7,"sha256":sha256_hex("private")});
        assert!(receive_file(&spool, &frame).is_none());
        let link = spool.join("link");
        symlink(&outside, &link).unwrap();
        frame["path"] = json!(link);
        assert!(receive_file(&spool, &frame).is_none());
        let inside = spool.join("inside");
        fs::write(&inside, "changed").unwrap();
        frame["path"] = json!(inside);
        assert!(receive_file(&spool, &frame).is_none());
        frame["sha256"] = json!(sha256_hex("changed"));
        frame["file_size"] = json!(1_048_577);
        assert!(receive_file(&spool, &frame).is_none());
    }
}
