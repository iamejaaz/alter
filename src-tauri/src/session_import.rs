use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const LISTED: usize = 200;
const SCANNED: usize = 2000;
const HEAD: u64 = 512 * 1024;
const END: u64 = 64 * 1024;
const LINE: u64 = 16 * 1024 * 1024;
const MESSAGES: usize = 200;
const TAIL: u64 = 16 * 1024 * 1024;
const LONGEST_TAIL: u64 = 512 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    agent: Agent,
    id: String,
    title: String,
    folder: String,
    folder_exists: bool,
    at: i64,
}

#[derive(Serialize)]
pub struct Sessions {
    sessions: Vec<Session>,
    compressed: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    role: &'static str,
    content: String,
    created_at: Option<i64>,
}

struct Homes {
    claude: PathBuf,
    codex: PathBuf,
}

fn homes() -> Homes {
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let dir = |name: &str, folder: &str| {
        std::env::var_os(name).filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(folder))
    };
    Homes { claude: dir("CLAUDE_CONFIG_DIR", ".claude").join("projects"), codex: dir("CODEX_HOME", ".codex") }
}

fn session_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == b'-' } else { c.is_ascii_hexdigit() })
}

fn id_of(agent: Agent, path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?.strip_suffix(".jsonl")?;
    let id = match agent {
        Agent::Claude => name,
        Agent::Codex => name.strip_prefix("rollout-")?.split('_').next()?.get(20..)?,
    };
    session_id(id).then(|| id.to_string())
}

fn entries(dir: &Path, dirs: bool) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rows| {
            rows.flatten()
                .filter(|e| e.file_type().is_ok_and(|kind| if dirs { kind.is_dir() } else { kind.is_file() }))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    found.sort();
    found.reverse();
    found
}

fn paths(homes: &Homes, agent: Agent) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    match agent {
        Agent::Claude => {
            for project in entries(&homes.claude, true) {
                paths.extend(entries(&project, false));
            }
        }
        Agent::Codex => {
            for year in entries(&homes.codex.join("sessions"), true) {
                for month in entries(&year, true) {
                    for day in entries(&month, true) {
                        paths.extend(entries(&day, false));
                    }
                }
            }
        }
    }
    paths
}

fn files(paths: Vec<PathBuf>, agent: Agent) -> Vec<(PathBuf, String, i64)> {
    let mut found: Vec<(PathBuf, String, i64)> = paths
        .into_iter()
        .filter_map(|path| {
            let id = id_of(agent, &path)?;
            let at = path.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
            Some((path, id, at))
        })
        .collect();
    found.sort_by_key(|(_, _, at)| std::cmp::Reverse(*at));
    let mut seen = HashSet::new();
    found.retain(|(_, id, _)| seen.insert(id.clone()));
    found
}

fn records(reader: impl Read, limit: u64, mut each: impl FnMut(Value) -> bool) -> std::io::Result<()> {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::new();
    let mut read = 0;
    loop {
        line.clear();
        if read >= limit || reader.by_ref().take(LINE).read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        read += line.len() as u64;
        if line.len() as u64 == LINE && line.last() != Some(&b'\n') {
            loop {
                let (used, end) = {
                    let rest = reader.fill_buf()?;
                    match rest.iter().position(|c| *c == b'\n') {
                        Some(at) => (at + 1, true),
                        None => (rest.len(), rest.is_empty()),
                    }
                };
                reader.consume(used);
                if end {
                    break;
                }
            }
            continue;
        }
        if let Ok(record) = serde_json::from_slice::<Value>(&line) {
            if !each(record) {
                return Ok(());
            }
        }
    }
}

fn text_of(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.trim().to_string();
    }
    let blocks = content.as_array().map(Vec::as_slice).unwrap_or_default();
    blocks
        .iter()
        .filter(|b| matches!(b["type"].as_str(), Some("text" | "input_text" | "output_text")))
        .filter_map(|b| b["text"].as_str())
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn tag<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(&format!("<{name}>"))?;
    Some(rest.split_once(&format!("</{name}>"))?.0.trim())
}

fn without_leading(mut text: &str, names: &[&str]) -> String {
    'next: loop {
        text = text.trim_start();
        for name in names {
            let Some(rest) = text.strip_prefix(&format!("<{name}")) else { continue };
            if !rest.starts_with(['>', ' ', '\n']) {
                continue;
            }
            let close = format!("</{name}>");
            if let Some(at) = rest.find(&close) {
                text = &rest[at + close.len()..];
                continue 'next;
            }
        }
        return text.trim().to_string();
    }
}

fn claude_user_text(text: String) -> String {
    if text.starts_with("[Request interrupted by user") {
        return String::new();
    }
    if text.starts_with("<command-name>") || text.starts_with("<command-message>") {
        let name = tag(&text, "command-name").unwrap_or_default();
        return format!("{name} {}", tag(&text, "command-args").unwrap_or_default()).trim().to_string();
    }
    if let Some(command) = tag(&text, "bash-input").filter(|_| text.starts_with("<bash-input>")) {
        return format!("!{command}");
    }
    let text = without_leading(&text, &[
        "system-reminder", "task-notification", "ci-monitor-event", "side-sessions-event", "cross-session-message", "preview-annotation-context",
        "ide_opened_file", "ide_selection", "local-command-stdout", "local-command-stderr", "local-command-caveat", "bash-stdout", "bash-stderr",
    ]);
    let shown: Vec<&str> = text
        .lines()
        .filter(|l| *l != "<artifact-content-authored-by-others/>" && !(l.starts_with("<!-- reply ") && l.ends_with("-->")) && *l != "<!-- attach -->")
        .collect();
    shown.join("\n").trim().to_string()
}

fn codex_user_text(text: &str) -> String {
    let text = without_leading(text, &["environment_context", "user_instructions", "INSTRUCTIONS", "recommended_plugins", "codex_internal_context", "hook_prompt", "user_shell_command", "turn_aborted", "permissions", "image"]);
    if text.starts_with("# AGENTS.md instructions") {
        return text.split_once("</INSTRUCTIONS>").map(|(_, rest)| codex_user_text(rest)).unwrap_or_default();
    }
    match text.split_once("## My request for Codex:") {
        Some((_, request)) => request.trim().to_string(),
        None => text,
    }
}

struct Line {
    role: &'static str,
    text: String,
    repeated: bool,
}

fn line(agent: Agent, record: &Value) -> Option<Line> {
    let found = |role, text: String| (!text.is_empty()).then_some(Line { role, text, repeated: false });
    match agent {
        Agent::Claude => {
            if ["isSidechain", "isMeta", "isCompactSummary"].iter().any(|key| record[*key] == true) {
                return None;
            }
            let message = &record["message"];
            match record["type"].as_str()? {
                "user" => found("user", claude_user_text(text_of(&message["content"]))),
                "assistant" if message["model"] != "<synthetic>" => found("assistant", text_of(&message["content"])),
                "attachment" => {
                    let sent = &record["attachment"];
                    let own = sent["type"] == "queued_command" && sent["commandMode"] == "prompt" && sent["isMeta"] != true;
                    own.then(|| found("user", claude_user_text(text_of(&sent["prompt"]))))?
                }
                _ => None,
            }
        }
        Agent::Codex => {
            let payload = &record["payload"];
            match (record["type"].as_str()?, payload["type"].as_str()?, payload["role"].as_str()) {
                ("event_msg", "user_message", _) => found("user", codex_user_text(payload["message"].as_str()?)),
                ("response_item", "message", Some("assistant")) => found("assistant", text_of(&payload["content"])),
                ("response_item", "message", Some("user")) => {
                    found("user", codex_user_text(&text_of(&payload["content"]))).map(|line| Line { repeated: true, ..line })
                }
                _ => None,
            }
        }
    }
}

fn short(text: &str) -> String {
    text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().chars().take(80).collect()
}

fn describe(agent: Agent, path: &Path, id: &str, at: i64, names: &HashMap<String, String>) -> Option<Session> {
    let mut file = std::fs::File::open(path).ok()?;
    let (mut folder, mut title, mut skip, mut name) = (String::new(), String::new(), false, String::new());
    records(&mut file, HEAD, |record| {
        let info = if agent == Agent::Codex { &record["payload"] } else { &record };
        if folder.is_empty() {
            folder = info["cwd"].as_str().unwrap_or_default().to_string();
        }
        skip |= match agent {
            Agent::Claude => record["isSidechain"] == true || record["entrypoint"].as_str().is_some_and(|e| e.starts_with("sdk-")),
            Agent::Codex => {
                record["type"] == "session_meta"
                    && (info["originator"] == "alter" || info["source"] == "exec" || info["source"].is_object())
            }
        };
        if title.is_empty() {
            if let Some(line) = line(agent, &record).filter(|l| l.role == "user") {
                title = short(&line.text);
            }
        }
        !skip && (folder.is_empty() || title.is_empty())
    })
    .ok()?;
    if skip || title.is_empty() || folder.is_empty() {
        return None;
    }
    match agent {
        Agent::Codex => name = names.get(id).cloned().unwrap_or_default(),
        Agent::Claude => {
            let start = file.metadata().ok()?.len().saturating_sub(END);
            let mut custom = String::new();
            if file.seek(SeekFrom::Start(start)).is_ok() {
                let _ = records(file, u64::MAX, |record| {
                    if let Some(text) = record["aiTitle"].as_str() {
                        name = text.trim().to_string();
                    }
                    if let Some(text) = record["customTitle"].as_str() {
                        custom = text.trim().to_string();
                    }
                    true
                });
            }
            if !custom.is_empty() {
                name = custom;
            }
        }
    }
    let title = if name.is_empty() { title } else { short(&name) };
    let folder_exists = Path::new(&folder).is_dir();
    Some(Session { agent, id: id.into(), title, folder, folder_exists, at })
}

fn list(homes: &Homes) -> Sessions {
    let mut names = HashMap::new();
    if let Ok(file) = std::fs::File::open(homes.codex.join("session_index.jsonl")) {
        let _ = records(file, u64::MAX, |record| {
            if let (Some(id), Some(name)) = (record["id"].as_str(), record["thread_name"].as_str().filter(|n| !n.trim().is_empty())) {
                names.insert(id.to_string(), name.to_string());
            }
            true
        });
    }
    let mut sessions = Vec::new();
    let mut compressed = false;
    for agent in [Agent::Claude, Agent::Codex] {
        let paths = paths(homes, agent);
        compressed |= paths.iter().any(|p| p.extension().is_some_and(|e| e == "zst"));
        let found = files(paths, agent);
        sessions.extend(found.iter().take(SCANNED).filter_map(|(path, id, at)| describe(agent, path, id, *at, &names)).take(LISTED));
    }
    sessions.sort_by_key(|s: &Session| std::cmp::Reverse(s.at));
    Sessions { sessions, compressed }
}

struct Said {
    line: Line,
    uuid: Option<String>,
    at: Option<i64>,
}

fn messages_after(path: &Path, agent: Agent, start: u64) -> std::io::Result<Vec<Entry>> {
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut parents: HashMap<String, Option<String>> = HashMap::new();
    let mut said: Vec<Said> = Vec::new();
    let mut events = false;
    records(file, u64::MAX, |record| {
        let uuid = record["uuid"].as_str().map(str::to_string);
        if let Some(uuid) = &uuid {
            let parent = record["parentUuid"].as_str().or_else(|| record["logicalParentUuid"].as_str());
            parents.insert(uuid.clone(), parent.map(Into::into));
        }
        if let Some(line) = line(agent, &record) {
            events |= agent == Agent::Codex && line.role == "user" && !line.repeated;
            let at = record["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis());
            said.push(Said { line, uuid, at });
        }
        true
    })?;
    let mut branch = HashSet::new();
    let mut last = said.iter().rev().find_map(|s| s.uuid.clone());
    while let Some(uuid) = last {
        last = parents.get(&uuid).cloned().flatten();
        if !branch.insert(uuid) {
            break;
        }
    }
    let mut messages: Vec<Entry> = Vec::new();
    for Said { line, uuid, at } in said {
        if (events && line.repeated) || uuid.is_some_and(|uuid| !branch.contains(&uuid)) {
            continue;
        }
        match messages.last_mut().filter(|m| m.role == "assistant" && line.role == "assistant") {
            Some(previous) => {
                previous.content = format!("{}\n\n{}", previous.content, line.text);
                previous.created_at = at.or(previous.created_at);
            }
            None => messages.push(Entry { role: line.role, content: line.text, created_at: at }),
        }
    }
    Ok(messages)
}

fn read(homes: &Homes, agent: Agent, id: &str) -> Result<Vec<Entry>, String> {
    let gone = || "This conversation is no longer on this computer.".to_string();
    if !session_id(id) {
        return Err(gone());
    }
    let (path, ..) = files(paths(homes, agent), agent).into_iter().find(|(_, found, _)| found == id).ok_or_else(gone)?;
    let failed = |e: std::io::Error| format!("Cannot read this conversation: {e}");
    let size = path.metadata().map_err(failed)?.len();
    let mut tail = TAIL;
    loop {
        let start = size.saturating_sub(tail);
        let mut messages = messages_after(&path, agent, start).map_err(failed)?;
        if messages.len() > MESSAGES || start == 0 || tail >= LONGEST_TAIL {
            messages.drain(..messages.len().saturating_sub(MESSAGES));
            return if messages.is_empty() { Err("This conversation has no messages to import.".into()) } else { Ok(messages) };
        }
        tail *= 4;
    }
}

#[tauri::command]
pub async fn import_sessions() -> Result<Sessions, String> {
    tauri::async_runtime::spawn_blocking(|| list(&homes())).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_session(agent: Agent, id: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || read(&homes(), agent, &id)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn write(path: PathBuf, rows: &[Value]) -> Vec<u8> {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, rows.iter().map(|r| format!("{r}\n")).collect::<String>()).unwrap();
        fs::read(path).unwrap()
    }

    fn uuid(n: usize) -> String {
        format!("00000000-0000-4000-8000-{n:012}")
    }

    fn texts(found: &[Entry]) -> Vec<(&str, &str)> {
        found.iter().map(|m| (m.role, m.content.as_str())).collect()
    }

    #[test]
    fn claude_conversations_keep_only_what_the_user_saw() {
        let dir = tempfile::tempdir().unwrap();
        let homes = Homes { claude: dir.path().join("projects"), codex: dir.path().join("codex") };
        let cwd = dir.path().display().to_string();
        let file = homes.claude.join("-work").join(format!("{}.jsonl", uuid(1)));
        let row = |kind: &str, id: &str, parent: Option<&str>, content: Value| {
            json!({ "type": kind, "uuid": id, "parentUuid": parent, "cwd": cwd, "entrypoint": "cli", "timestamp": "2026-12-01T10:00:00.000Z", "message": { "role": kind, "content": content } })
        };
        let mut meta = row("user", "m", Some("a"), json!("hidden note"));
        meta["isMeta"] = true.into();
        let rows = [
            json!({ "type": "file-history-snapshot" }),
            row("user", "a", None, json!("<system-reminder>context</system-reminder>\nFix the order rate")),
            row("assistant", "b", Some("a"), json!([{ "type": "thinking", "thinking": "secret" }, { "type": "text", "text": "Looking." }])),
            row("assistant", "c", Some("b"), json!([{ "type": "tool_use", "id": "t", "name": "Bash", "input": {} }])),
            row("user", "d", Some("c"), json!([{ "type": "tool_result", "tool_use_id": "t", "content": "ok" }])),
            row("assistant", "e", Some("d"), json!([{ "type": "text", "text": "Fixed." }])),
            meta,
            row("user", "x", Some("e"), json!("A message that was rewound")),
            row("user", "f", Some("e"), json!("<command-name>/review</command-name><command-args>the diff</command-args>")),
            json!({ "type": "ai-title", "aiTitle": "Order rate fix" }),
        ];
        let before = write(file.clone(), &rows);
        let mut script = rows.to_vec();
        for r in &mut script {
            r["entrypoint"] = "sdk-cli".into();
        }
        write(homes.claude.join("-work").join(format!("{}.jsonl", uuid(2))), &script);
        write(homes.claude.join("-work/agent-1.jsonl"), &rows);

        let found = list(&homes).sessions;
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!((found[0].title.as_str(), found[0].folder.as_str(), found[0].folder_exists), ("Order rate fix", cwd.as_str(), true));
        let read = read(&homes, Agent::Claude, &found[0].id).unwrap();
        assert_eq!(texts(&read), [("user", "Fix the order rate"), ("assistant", "Looking.\n\nFixed."), ("user", "/review the diff")]);
        assert_eq!(read[0].created_at, Some(1_796_119_200_000));
        assert_eq!(fs::read(file).unwrap(), before);
        assert!(super::read(&homes, Agent::Claude, "../../secret").is_err());
    }

    #[test]
    fn codex_conversations_do_not_repeat_messages() {
        let dir = tempfile::tempdir().unwrap();
        let homes = Homes { claude: dir.path().join("projects"), codex: dir.path().join("codex") };
        let day = homes.codex.join("sessions/2026/12/01");
        let path = |n: usize| day.join(format!("rollout-2026-12-01T10-00-0{n}-{}.jsonl", uuid(n)));
        let meta = |source: Value, originator: &str| json!({ "type": "session_meta", "payload": { "id": "x", "cwd": "/gone/example", "source": source, "originator": originator } });
        let item = |role: &str, text: &str| json!({ "type": "response_item", "payload": { "type": "message", "role": role, "content": [{ "type": "text", "text": text }] } });
        let said = |text: &str| json!({ "type": "event_msg", "payload": { "type": "user_message", "message": text } });
        let rows = |head: Value| vec![
            head,
            item("user", "<environment_context>\n<cwd>/gone</cwd>\n</environment_context>"),
            item("user", "Check the export"),
            said("Check the export"),
            item("assistant", "It works."),
        ];
        write(path(1), &rows(meta("cli".into(), "codex_cli")));
        write(path(2), &rows(meta("vscode".into(), "alter")));
        write(path(3), &rows(meta(json!({ "subagent": "review" }), "codex_cli")));
        let mut old = rows(meta("cli".into(), "codex_cli"));
        old.remove(3);
        write(path(4), &old);
        write(homes.codex.join("session_index.jsonl"), &[json!({ "id": uuid(1), "thread_name": "Export check" })]);

        fs::write(day.join(format!("rollout-2026-12-01T10-00-05-{}.jsonl.zst", uuid(5))), "x").unwrap();
        let listed = list(&homes);
        assert!(listed.compressed);
        let mut found = listed.sessions;
        found.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(found.iter().map(|s| (s.title.as_str(), s.folder_exists)).collect::<Vec<_>>(), [("Export check", false), ("Check the export", false)]);
        for session in &found {
            let read = read(&homes, Agent::Codex, &session.id).unwrap();
            assert_eq!(texts(&read), [("user", "Check the export"), ("assistant", "It works.")]);
        }
    }

    #[test]
    fn long_conversations_keep_the_newest_messages_and_skip_huge_lines() {
        let dir = tempfile::tempdir().unwrap();
        let homes = Homes { claude: dir.path().join("projects"), codex: dir.path().join("codex") };
        let mut rows: Vec<Value> = (0..MESSAGES + 10)
            .map(|i| json!({ "type": if i % 2 == 0 { "user" } else { "assistant" }, "cwd": "/x", "message": { "content": format!("Line {i}") } }))
            .collect();
        rows.insert(MESSAGES, json!({ "type": "user", "message": { "content": "a".repeat(LINE as usize + 10) } }));
        write(homes.claude.join("-x").join(format!("{}.jsonl", uuid(1))), &rows);
        let read = read(&homes, Agent::Claude, &uuid(1)).unwrap();
        assert_eq!(read.len(), MESSAGES);
        assert_eq!(read.last().unwrap().content, format!("Line {}", MESSAGES + 9));

        let picture = json!([{ "type": "image", "source": { "data": "A".repeat(HEAD as usize) } }, { "type": "text", "text": "Fix this screen" }]);
        write(homes.claude.join("-x").join(format!("{}.jsonl", uuid(2))), &[json!({ "type": "user", "cwd": "/x", "message": { "content": picture } })]);
        let mut titles: Vec<String> = list(&homes).sessions.into_iter().map(|s| s.title).collect();
        titles.sort();
        assert_eq!(titles, ["Fix this screen", "Line 0"]);
    }
}
