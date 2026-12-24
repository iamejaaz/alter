use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub pid: u32,
    pub name: String,
    pub cwd: String,
    pub status: String,
    pub session_id: String,
    pub route_id: String,
    #[serde(skip)]
    pub pipe: String,
    #[serde(skip)]
    pub token: String,
}

pub fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn read(path: &Path) -> Option<Value> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub fn lookup(dir: &Path, pid: u32, expected: Option<&str>) -> Option<Peer> {
    let entry = read(&dir.join(format!("{pid}.json")))?;
    if pid == 0 || entry["pid"] != pid || entry["entrypoint"] == "alter" {
        return None;
    }
    let pipe = entry["messagingSocketPath"].as_str()?;
    let suffix = pipe
        .strip_prefix(r"\\.\pipe\cc-msg-")
        .or_else(|| pipe.strip_prefix(r"\\.\pipe\LOCAL\cc-msg-"))?;
    if suffix.len() != 32 || !suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let session_id = entry["sessionId"].as_str().filter(|id| !id.is_empty())?;
    let started = entry["procStartFt"].as_str().unwrap_or(session_id);
    let route_id = hash(&format!("{started}:{pipe}"));
    if expected.is_some_and(|id| id != route_id) {
        return None;
    }
    let key = read(&dir.join(format!("{pid}.{}.key", hash(pipe))))?;
    let token = key["peerToken"].as_str()?;
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(Peer {
        pid,
        name: entry["name"]
            .as_str()
            .filter(|n| !n.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Session {pid}")),
        cwd: entry["cwd"].as_str().unwrap_or_default().to_owned(),
        status: entry["status"].as_str().unwrap_or_default().to_owned(),
        session_id: session_id.to_owned(),
        route_id,
        pipe: pipe.to_owned(),
        token: token.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs::write;

    #[test]
    fn similar_names_reused_pid_and_closed_destination() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let register = |pid: u32, id: &str, started: &str, name: &str, pipe: &str| {
            write(
                dir.join(format!("{pid}.json")),
                json!({
                    "pid":pid,"sessionId":id,"procStartFt":started,"name":name,"messagingSocketPath":pipe
                })
                .to_string(),
            )
            .unwrap();
            write(
                dir.join(format!("{pid}.{}.key", hash(pipe))),
                json!({"peerToken":"a".repeat(32)}).to_string(),
            )
            .unwrap();
        };
        let first = format!(r"\\.\pipe\cc-msg-{}", "1".repeat(32));
        let second = format!(r"\\.\pipe\LOCAL\cc-msg-{}", "2".repeat(32));
        register(21, "one", "100", "Notes", &first);
        register(22, "two", "200", "Notes 2", &second);
        let selected = lookup(dir, 22, None).unwrap();
        assert_eq!(selected.pipe, second);
        assert!(!serde_json::to_string(&selected)
            .unwrap()
            .contains(&selected.token));
        let exact = Some(selected.route_id.as_str());
        assert!(lookup(dir, 21, exact).is_none());
        assert!(lookup(dir, 22, exact).is_some());
        register(22, "three", "200", "Notes 2", &second);
        assert!(lookup(dir, 22, exact).is_some());
        register(22, "three", "300", "Notes 2", &second);
        assert!(lookup(dir, 22, exact).is_none());
        std::fs::remove_file(dir.join("22.json")).unwrap();
        assert!(lookup(dir, 22, exact).is_none());
        register(23, "four", "400", "Notes", &first.replace(r"\\.", r"\\remote"));
        assert!(lookup(dir, 23, None).is_none());
    }
}
