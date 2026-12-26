use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

const DAYS: i64 = 30;
const LINE: u64 = 64 * 1024 * 1024;
const VERSION: u32 = 1;

static RUN: AtomicU64 = AtomicU64::new(0);
static ONE: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, PartialEq)]
enum Agent {
    Claude,
    Codex,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Row(u64, i64, u16, [u64; 4]);

#[derive(Default, Serialize, Deserialize)]
struct File {
    size: u64,
    changed: u64,
    read: u64,
    model: u16,
    rows: Vec<Row>,
}

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    version: u32,
    models: Vec<String>,
    files: HashMap<PathBuf, File>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Used {
    day: String,
    agent: &'static str,
    model: String,
    input: u64,
    output: u64,
    cached: u64,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Tokens {
    #[serde(deserialize_with = "count")]
    input_tokens: u64,
    #[serde(deserialize_with = "count")]
    output_tokens: u64,
    #[serde(deserialize_with = "count")]
    cache_creation_input_tokens: u64,
    #[serde(deserialize_with = "count")]
    cache_read_input_tokens: u64,
    #[serde(deserialize_with = "count")]
    cached_input_tokens: u64,
    iterations: Option<Vec<Tokens>>,
}

fn count<'de, D: serde::Deserializer<'de>>(value: D) -> Result<u64, D::Error> {
    Ok(Option::<u64>::deserialize(value)?.unwrap_or(0))
}

impl Tokens {
    fn claude(&self) -> [u64; 4] {
        let own = [self.input_tokens, self.output_tokens, self.cache_creation_input_tokens, self.cache_read_input_tokens];
        if own != [0; 4] {
            return own;
        }
        self.iterations.iter().flatten().fold(own, |sum, step| {
            let step = [step.input_tokens, step.output_tokens, step.cache_creation_input_tokens, step.cache_read_input_tokens];
            std::array::from_fn(|i| sum[i] + step[i])
        })
    }

    fn codex(&self) -> [u64; 4] {
        [self.input_tokens.saturating_sub(self.cached_input_tokens), self.output_tokens, 0, self.cached_input_tokens]
    }
}

#[derive(Deserialize)]
struct Claude {
    timestamp: String,
    message: ClaudeMessage,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<Tokens>,
}

#[derive(Deserialize)]
struct Codex {
    timestamp: String,
    payload: CodexPayload,
}

#[derive(Deserialize)]
struct CodexPayload {
    model: Option<String>,
    info: Option<CodexInfo>,
}

#[derive(Deserialize)]
struct CodexInfo {
    total_token_usage: Tokens,
    last_token_usage: Tokens,
}

fn id(text: &str) -> u64 {
    use sha2::{Digest, Sha256};
    u64::from_le_bytes(Sha256::digest(text)[..8].try_into().unwrap())
}

fn at(time: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(time).ok().map(|t| t.timestamp())
}

fn number(models: &mut Vec<String>, name: &str) -> u16 {
    let found = models.iter().position(|m| m == name).unwrap_or_else(|| {
        models.push(name.into());
        models.len() - 1
    });
    found.min(u16::MAX as usize) as u16
}

fn row(agent: Agent, line: &str, file: &mut File, models: &mut Vec<String>) -> Option<Row> {
    if agent == Agent::Claude {
        if !line.contains("\"usage\":") || !line.contains("\"type\":\"assistant\"") {
            return None;
        }
        let Claude { timestamp, message } = serde_json::from_str(line).ok()?;
        let tokens = message.usage?.claude();
        let key = message.id.map(|m| id(&m)).unwrap_or_else(|| id(line));
        return Some(Row(key, at(&timestamp)?, number(models, message.model.as_deref().unwrap_or("claude")), tokens));
    }
    let start = &line[..line.floor_char_boundary(300)];
    if start.contains("\"turn_context\"") {
        let Codex { payload, .. } = serde_json::from_str(line).ok()?;
        file.model = number(models, payload.model.as_deref()?);
        return None;
    }
    if !start.contains("\"token_count\"") {
        return None;
    }
    let Codex { timestamp, payload } = serde_json::from_str(line).ok()?;
    let info = payload.info?;
    let (total, last) = (info.total_token_usage.codex(), info.last_token_usage.codex());
    let first = if total == last { timestamp.as_str() } else { "" };
    if file.model == u16::MAX {
        file.model = number(models, "codex");
    }
    Some(Row(id(&format!("{total:?}{last:?}{first}")), at(&timestamp)?, file.model, last))
}

fn read(path: &Path, agent: Agent, file: &mut File, models: &mut Vec<String>, since: i64, go_on: &dyn Fn() -> bool) -> std::io::Result<bool> {
    let mut from = std::fs::File::open(path)?;
    from.seek(SeekFrom::Start(file.read))?;
    let mut from = BufReader::with_capacity(1 << 20, from);
    let mut known: HashMap<u64, usize> = file.rows.iter().enumerate().map(|(i, r)| (r.0, i)).collect();
    let mut line = Vec::new();
    while go_on() {
        line.clear();
        let bytes = from.by_ref().take(LINE).read_until(b'\n', &mut line)? as u64;
        if bytes == 0 || (line.last() != Some(&b'\n') && bytes < LINE) {
            return Ok(true);
        }
        file.read += bytes;
        let Some(row) = std::str::from_utf8(&line).ok().and_then(|text| row(agent, text, file, models)) else { continue };
        if row.1 < since || row.3 == [0; 4] {
            continue;
        }
        match known.get(&row.0) {
            Some(&i) => {
                let old = &mut file.rows[i];
                old.3 = std::array::from_fn(|n| old.3[n].max(row.3[n]));
            }
            None => {
                known.insert(row.0, file.rows.len());
                file.rows.push(row);
            }
        }
    }
    Ok(false)
}

fn logs(dir: &Path, since: i64, out: &mut Vec<(PathBuf, u64, u64)>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        if kind.is_dir() {
            logs(&path, since, out);
        } else if kind.is_file() && path.extension().is_some_and(|e| e == "jsonl") {
            let Ok(meta) = entry.metadata() else { continue };
            let changed = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).unwrap_or_default();
            if changed.as_secs() as i64 >= since {
                out.push((path, meta.len(), changed.as_nanos() as u64));
            }
        }
    }
}

fn scan(cache: &mut Cache, homes: &[(Agent, PathBuf)], since: i64, go_on: &dyn Fn() -> bool, progress: &dyn Fn(u64, u64)) -> Option<Vec<Used>> {
    let mut found = Vec::new();
    for (agent, dir) in homes {
        let mut files = Vec::new();
        logs(dir, since, &mut files);
        found.extend(files.into_iter().map(|file| (*agent, file)));
    }
    let current: HashSet<&PathBuf> = found.iter().map(|(_, (path, ..))| path).collect();
    cache.files.retain(|path, _| current.contains(path));
    for file in cache.files.values_mut() {
        file.rows.retain(|row| row.1 >= since);
    }
    let mut todo = Vec::new();
    for (agent, (path, size, changed)) in &found {
        let file = cache.files.entry(path.clone()).or_insert_with(|| File { model: u16::MAX, ..Default::default() });
        if (file.size, file.changed) == (*size, *changed) {
            continue;
        }
        if *size <= file.size {
            *file = File { model: u16::MAX, ..Default::default() };
        }
        todo.push((*agent, path, *size, *changed, size.saturating_sub(file.read)));
    }
    let total = todo.iter().map(|(.., left)| left).sum();
    let mut done = 0;
    for (agent, path, size, changed, left) in todo {
        progress(done, total);
        let Cache { models, files, .. } = &mut *cache;
        let file = files.get_mut(path)?;
        match read(path, agent, file, models, since, go_on) {
            Ok(true) => (file.size, file.changed) = (size, changed),
            Ok(false) => return None,
            Err(_) => {}
        }
        done += left;
    }
    let agents: HashMap<&PathBuf, Agent> = found.iter().map(|(agent, (path, ..))| (path, *agent)).collect();
    let mut once: HashMap<(bool, u64), (i64, u16, [u64; 4])> = HashMap::new();
    for (path, file) in &cache.files {
        let codex = agents.get(path) == Some(&Agent::Codex);
        for Row(key, at, model, tokens) in &file.rows {
            let known = once.entry((codex, *key)).or_insert((*at, *model, *tokens));
            known.0 = known.0.min(*at);
            known.2 = std::array::from_fn(|n| known.2[n].max(tokens[n]));
        }
    }
    let mut days: BTreeMap<(String, bool, u16), [u64; 4]> = BTreeMap::new();
    for ((codex, _), (at, model, tokens)) in once {
        let Some(time) = chrono::DateTime::from_timestamp(at, 0) else { continue };
        let day = time.with_timezone(&chrono::Local).date_naive().to_string();
        let sum = days.entry((day, codex, model)).or_default();
        *sum = std::array::from_fn(|n| sum[n] + tokens[n]);
    }
    Some(days.into_iter().map(|((day, codex, model), [input, output, written, cached])| Used {
        day,
        agent: if codex { "codex" } else { "claude" },
        model: cache.models.get(model as usize).cloned().unwrap_or_default(),
        input: input + written,
        output,
        cached,
    }).collect())
}

fn homes() -> Vec<(Agent, PathBuf)> {
    let home = PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default());
    let dir = |name: &str, folder: &str| std::env::var_os(name).filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(folder));
    let claude = std::iter::once(dir("CLAUDE_CONFIG_DIR", ".claude")).chain(crate::profiles::folders("claude"));
    let codex = std::iter::once(dir("CODEX_HOME", ".codex")).chain(crate::profiles::folders("codex"));
    let mut out: Vec<_> = claude.map(|dir| (Agent::Claude, dir.join("projects"))).collect();
    out.extend(codex.flat_map(|dir| [(Agent::Codex, dir.join("sessions")), (Agent::Codex, dir.join("archived_sessions"))]));
    out
}

fn history(run: u64, progress: &dyn Fn(u64, u64)) -> Result<Vec<Used>, String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let store = crate::data_dir().join("usage-history.json");
    let mut cache = std::fs::read(&store).ok().and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok()).filter(|c| c.version == VERSION).unwrap_or_default();
    cache.version = VERSION;
    let since = chrono::Utc::now().timestamp() - (DAYS + 1) * 24 * 60 * 60;
    let used = scan(&mut cache, &homes(), since, &|| RUN.load(Ordering::Relaxed) == run, progress);
    if let Ok(bytes) = serde_json::to_vec(&cache) {
        let _ = crate::replace_storage_file(&store, &bytes);
    }
    used.ok_or_else(|| "stopped".into())
}

#[tauri::command]
pub async fn usage_history(run: u64, progress: tauri::ipc::Channel<(u64, u64)>) -> Result<Vec<Used>, String> {
    RUN.fetch_max(run, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        history(run, &|done, total| {
            let _ = progress.send((done, total));
        })
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn usage_history_stop(run: u64) {
    RUN.fetch_max(run + 1, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn claude(id: &str, model: &str, usage: serde_json::Value) -> String {
        serde_json::json!({ "timestamp": "2026-03-04T12:00:00.000Z", "message": { "id": id, "model": model, "usage": usage, "content": [] } }).to_string()
            .replacen('{', "{\"type\":\"assistant\",", 1) + "\n"
    }

    fn codex(kind: &str, payload: serde_json::Value) -> String {
        let mut payload = payload;
        payload["type"] = kind.into();
        format!("{{\"timestamp\":\"2026-03-04T12:00:00.000Z\",\"type\":\"{}\",\"payload\":{payload}}}\n", if kind == "turn_context" { kind } else { "event_msg" })
    }

    fn sum(used: &[Used], model: &str) -> Vec<(u64, u64, u64)> {
        used.iter().filter(|u| u.model == model).map(|u| (u.input, u.output, u.cached)).collect()
    }

    fn run(cache: &mut Cache, homes: &[(Agent, PathBuf)]) -> Vec<Used> {
        scan(cache, homes, 0, &|| true, &|_, _| {}).unwrap()
    }

    #[test]
    fn repeated_messages_count_once_and_only_new_lines_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let homes = [(Agent::Claude, dir.path().to_path_buf())];
        let usage = |output: u64| serde_json::json!({ "input_tokens": 10, "output_tokens": output, "cache_creation_input_tokens": 5, "cache_read_input_tokens": 100, "service_tier": null });
        let first = claude("a", "opus", usage(1)) + &claude("a", "opus", usage(7)) + "not json \"usage\": \"type\":\"assistant\"\n"
            + &claude("empty", "opus", serde_json::json!({ "input_tokens": 0, "output_tokens": 0, "iterations": [{ "input_tokens": 2, "output_tokens": 3 }, { "input_tokens": null, "output_tokens": 1 }] }));
        std::fs::create_dir_all(dir.path().join("project")).unwrap();
        let log = dir.path().join("project/one.jsonl");
        std::fs::write(&log, &first).unwrap();
        std::fs::write(dir.path().join("project/fork.jsonl"), &first).unwrap();
        let mut cache = Cache::default();
        assert_eq!(sum(&run(&mut cache, &homes), "opus"), [(17, 11, 100)]);
        let half = claude("b", "sonnet", usage(2));
        let (start, end) = half.split_at(40);
        let mut file = std::fs::OpenOptions::new().append(true).open(&log).unwrap();
        file.write_all(start.as_bytes()).unwrap();
        assert!(sum(&run(&mut cache, &homes), "sonnet").is_empty());
        assert_eq!(cache.files[&log].read, first.len() as u64);
        file.write_all(end.as_bytes()).unwrap();
        let mut cache: Cache = serde_json::from_slice(&serde_json::to_vec(&cache).unwrap()).unwrap();
        let used = run(&mut cache, &homes);
        assert_eq!((sum(&used, "opus"), sum(&used, "sonnet")), (vec![(17, 11, 100)], vec![(15, 2, 100)]));
        std::fs::write(&log, claude("c", "haiku", usage(4))).unwrap();
        std::fs::remove_file(dir.path().join("project/fork.jsonl")).unwrap();
        let used = run(&mut cache, &homes);
        assert_eq!((used.len(), sum(&used, "haiku")), (1, vec![(15, 4, 100)]));
    }

    #[test]
    fn codex_counts_each_request_under_the_model_that_ran_it() {
        let dir = tempfile::tempdir().unwrap();
        let homes = [(Agent::Codex, dir.path().to_path_buf())];
        let info = |total: u64, last: u64| serde_json::json!({ "info": {
            "total_token_usage": { "input_tokens": total, "cached_input_tokens": 10, "output_tokens": 5 },
            "last_token_usage": { "input_tokens": last, "cached_input_tokens": 10, "output_tokens": 5 },
        } });
        let text = codex("turn_context", serde_json::json!({ "model": "large" })) + &codex("token_count", serde_json::json!({ "info": null }))
            + &codex("token_count", info(30, 30)) + &codex("token_count", info(80, 50)) + &codex("token_count", info(80, 50))
            + &codex("turn_context", serde_json::json!({ "model": "small" })) + &codex("token_count", info(100, 20));
        std::fs::write(dir.path().join("rollout-a.jsonl"), &text).unwrap();
        std::fs::write(dir.path().join("rollout-fork.jsonl"), text).unwrap();
        let used = run(&mut Cache::default(), &homes);
        assert_eq!((sum(&used, "large"), sum(&used, "small")), (vec![(60, 10, 20)], vec![(10, 5, 10)]));
        assert!(used.iter().all(|u| u.agent == "codex"));
    }

    #[test]
    fn a_stopped_count_goes_on_where_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let homes = [(Agent::Claude, dir.path().to_path_buf())];
        let text: String = (0..5).map(|i| claude(&i.to_string(), "opus", serde_json::json!({ "input_tokens": 1, "output_tokens": 1 }))).collect();
        std::fs::write(dir.path().join("one.jsonl"), text).unwrap();
        let mut cache = Cache::default();
        let left = std::cell::Cell::new(3);
        assert!(scan(&mut cache, &homes, 0, &|| left.replace(left.get() - 1) > 0, &|_, _| {}).is_none());
        assert_eq!(sum(&run(&mut cache, &homes), "opus"), [(5, 5, 0)]);
        assert!(scan(&mut cache, &homes, i64::MAX, &|| true, &|_, _| {}).unwrap().is_empty());
    }

    #[test]
    #[ignore]
    fn a_large_folder_is_counted_in_time() {
        let dir = PathBuf::from(std::env::var("ALTER_USAGE_LOGS").unwrap());
        let started = std::time::Instant::now();
        let mut cache = Cache::default();
        for _ in 0..2 {
            let used = scan(&mut cache, &[(Agent::Claude, dir.join("projects")), (Agent::Codex, dir.join("sessions"))], 0, &|| true, &|_, _| {}).unwrap();
            println!("{} rows, {} files, {} output, {} bytes, {:?}", used.len(), cache.files.len(), used.iter().map(|u| u.output).sum::<u64>(), serde_json::to_vec(&cache).unwrap().len(), started.elapsed());
        }
    }
}
