#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    use std::io::Read;
    if !std::fs::metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("Choose a regular file.".into());
    }
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(100_001).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() <= 100_000 {
        return String::from_utf8(bytes).map_err(|e| e.to_string());
    }
    bytes.truncate(100_000);
    if let Err(e) = std::str::from_utf8(&bytes) {
        if e.error_len().is_some() {
            return Err(e.to_string());
        }
        bytes.truncate(e.valid_up_to());
    }
    let mut text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    text.push_str("\n[truncated]");
    Ok(text)
}

pub const DISCLAIM_FLAG: &str = "--alter-run-disclaimed";

pub fn own_group(mut cmd: std::process::Command) -> std::process::Command {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0200);
    }
    cmd
}

pub fn data_dir() -> std::path::PathBuf {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    #[cfg(target_os = "macos")]
    let base = home.join("Library/Application Support");
    #[cfg(target_os = "linux")]
    let base = std::env::var("XDG_DATA_HOME").ok().filter(|d| !d.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".local/share"));
    #[cfg(windows)]
    let base = std::env::var("APPDATA").map(std::path::PathBuf::from).unwrap_or_else(|_| home.join("AppData/Roaming"));
    base.join("com.ejaaz.alter")
}

pub fn agent_cmd(bin: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[cfg(target_os = "macos")]
    if let Ok(exe) = std::env::current_exe() {
        let mut c = std::process::Command::new(exe);
        c.arg(DISCLAIM_FLAG).arg(bin);
        return c;
    }
    std::process::Command::new(bin)
}

#[tauri::command]
fn write_file(path: String, content: String) -> Result<String, String> {
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(format!("wrote {}", path))
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut names: Vec<String> = entries
        .filter_map(|e| e.ok())
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if e.path().is_dir() {
                format!("{}/", name)
            } else {
                name
            }
        })
        .collect();
    names.sort();
    Ok(names)
}

mod bridge;
mod local_cli;
mod browser;
mod agent_browser;
mod browser_pane;
#[cfg(unix)]
mod peers;
#[cfg(windows)]
#[path = "peers_windows.rs"]
mod peers;
mod updater;
#[cfg(unix)]
mod children;
#[cfg(windows)]
#[path = "children_windows.rs"]
mod children;

pub(crate) fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let bytes = html.as_bytes();
    let mut i = 0;
    let mut in_tag = false;
    let mut skip_until: Option<&[u8]> = None;
    let lower = html.to_lowercase();
    while i < bytes.len() {
        if let Some(close) = skip_until {
            if lower[i..].as_bytes().starts_with(close) {
                i += close.len();
                skip_until = None;
            } else {
                i += 1;
            }
            continue;
        }
        let c = bytes[i];
        if c == b'<' {
            if lower[i..].starts_with("<script") {
                skip_until = Some(b"</script>");
                i += 1;
                continue;
            }
            if lower[i..].starts_with("<style") {
                skip_until = Some(b"</style>");
                i += 1;
                continue;
            }
            in_tag = true;
        } else if c == b'>' {
            in_tag = false;
            out.push(' ');
        } else if !in_tag {
            out.push(c as char);
        }
        i += 1;
    }
    let mut text = String::new();
    let mut last_ws = true;
    for ch in out.chars() {
        if ch.is_whitespace() {
            if !last_ws {
                text.push(' ');
                last_ws = true;
            }
        } else {
            text.push(ch);
            last_ws = false;
        }
    }
    text.trim().to_string()
}

use std::collections::HashSet;
use std::sync::Mutex;

// Per-conversation cancellation: a set of conversation ids whose stream should stop.
// Keyed by id so stopping one chat never affects another running concurrently.
#[derive(Default)]
pub struct ChatCancel(pub Mutex<HashSet<String>>);

impl ChatCancel {
    fn request(&self, id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.insert(id.to_string());
        }
    }
    fn clear(&self, id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.remove(id);
        }
    }
    fn is_cancelled(&self, id: &str) -> bool {
        self.0.lock().map(|s| s.contains(id)).unwrap_or(false)
    }
}

#[derive(Default)]
pub struct ChatInterrupt(pub Mutex<std::collections::HashMap<String, String>>);

impl ChatInterrupt {
    fn request(&self, id: &str, run_id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.insert(id.to_string(), run_id.to_string());
        }
    }
    fn clear(&self, id: &str) {
        if let Ok(mut s) = self.0.lock() {
            s.remove(id);
        }
    }
    fn requested(&self, id: &str, run_id: &str) -> bool {
        self.0.lock().map(|s| s.get(id).is_some_and(|active| active == run_id)).unwrap_or(false)
    }
}

// One warm, long-lived Claude Code process per conversation, keyed by conv id.
// Kept alive between messages so follow-up turns skip the cold start + cache rebuild.
// Each conversation has its own slot lock, so two chats can stream at the same time
// without killing each other's process.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImageAttachment {
    media_type: String,
    data: String,
}

struct ClaudeProc {
    model: String,
    cwd: String,
    effort: String,
    perm: String,
    mcp: String,
    api_key: String,
    last_used: std::time::Instant,
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    rx: tokio::sync::mpsc::UnboundedReceiver<String>,
}
type ClaudeSlot = std::sync::Arc<tokio::sync::Mutex<Option<ClaudeProc>>>;
#[derive(Default)]
pub struct ClaudeState {
    slots: tokio::sync::Mutex<std::collections::HashMap<String, ClaudeSlot>>,
    interrupts: Mutex<HashSet<String>>,
}

#[derive(Default)]
pub struct AskReplies(Mutex<std::collections::HashMap<String, Vec<String>>>);

impl AskReplies {
    fn push(&self, conv_id: &str, line: String) {
        if let Ok(mut m) = self.0.lock() {
            m.entry(conv_id.to_string()).or_default().push(line);
        }
    }
    fn take(&self, conv_id: &str) -> Vec<String> {
        self.0.lock().ok().and_then(|mut m| m.remove(conv_id)).unwrap_or_default()
    }
}

// Upper bound on idle warm processes; the least recently used idle one is killed
// when a new conversation needs a slot beyond this.
const MAX_WARM_PROCS: usize = 4;

impl ClaudeState {
    async fn slot(&self, conv_id: &str) -> ClaudeSlot {
        let mut map = self.slots.lock().await;
        map.entry(conv_id.to_string()).or_default().clone()
    }

    fn request_interrupt(&self, conv_id: &str) {
        if let Ok(mut s) = self.interrupts.lock() {
            s.insert(conv_id.to_string());
        }
    }
    fn take_interrupt(&self, conv_id: &str) -> bool {
        self.interrupts.lock().map(|mut s| s.remove(conv_id)).unwrap_or(false)
    }

    // Kill the oldest idle process(es) so at most MAX_WARM_PROCS stay warm.
    // A slot mid-turn holds its own lock and is never touched here.
    async fn evict_idle(&self, keep: &str) {
        let map = self.slots.lock().await;
        let mut idle: Vec<(std::time::Instant, ClaudeSlot)> = Vec::new();
        let mut live = 0usize;
        for (id, slot) in map.iter() {
            if id == keep {
                live += 1;
                continue;
            }
            match slot.try_lock() {
                Ok(g) => {
                    if let Some(p) = g.as_ref() {
                        live += 1;
                        idle.push((p.last_used, slot.clone()));
                    }
                }
                Err(_) => live += 1,
            }
        }
        if live <= MAX_WARM_PROCS {
            return;
        }
        idle.sort_by_key(|(t, _)| *t);
        for (_, slot) in idle.into_iter().take(live - MAX_WARM_PROCS) {
            if let Ok(mut g) = slot.try_lock() {
                if let Some(mut p) = g.take() {
                    let _ = p.child.kill().await;
                }
            }
        }
    }

    async fn close(&self, conv_id: &str) {
        let slot = { self.slots.lock().await.remove(conv_id) };
        if let Some(slot) = slot {
            if let Some(mut p) = slot.lock().await.take() {
                let _ = p.child.kill().await;
            }
        }
    }
}

// Soft interrupt: ask the running turn to stop at the CLI's next boundary. The
// process and its session survive, so the next message continues with full context.
#[tauri::command]
fn agent_reply(replies: tauri::State<'_, AskReplies>, conv_id: String, message: serde_json::Value) {
    replies.push(&conv_id, message.to_string());
}

#[tauri::command]
fn claude_interrupt(procs: tauri::State<'_, ClaudeState>, conv_id: String) {
    procs.request_interrupt(&conv_id);
}

#[tauri::command]
async fn claude_close(
    cancel: tauri::State<'_, ChatCancel>,
    procs: tauri::State<'_, ClaudeState>,
    conv_id: String,
) -> Result<(), String> {
    cancel.request(&conv_id);
    procs.close(&conv_id).await;
    Ok(())
}

#[tauri::command]
fn cancel_chat(state: tauri::State<ChatCancel>, id: String) {
    state.request(&id);
}

#[tauri::command]
fn codex_interrupt(state: tauri::State<ChatInterrupt>, conv_id: String, run_id: String) {
    state.request(&conv_id, &run_id);
}

#[tauri::command]
async fn stream_chat(
    state: tauri::State<'_, ChatCancel>,
    id: String,
    url: String,
    api_key: String,
    body: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    use futures_util::StreamExt;
    state.clear(&id);
    let client = http_client()?;
    let request = async {
        let resp = client
            .post(&url)
            .bearer_auth(&api_key)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        if !status.is_success() {
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("HTTP {} — {}", status.as_u16(), text.chars().take(400).collect::<String>()));
        }
        Ok(resp)
    };
    let response = tokio::time::timeout(std::time::Duration::from_secs(120), request);
    tokio::pin!(response);
    let resp = loop {
        tokio::select! {
            result = &mut response => break result.map_err(|_| "Timed out waiting for the model to respond.")??,
            _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {
                if state.is_cancelled(&id) {
                    return Ok(());
                }
            }
        }
    };
    let mut stream = resp.bytes_stream();
    let mut buffer = Vec::<u8>::new();
    let mut last_event = std::time::Instant::now();
    loop {
        if state.is_cancelled(&id) {
            break;
        }
        if last_event.elapsed() > std::time::Duration::from_secs(180) {
            return Err("No response from the model (timed out after 180s without a data event).".into());
        }
        let next = match tokio::time::timeout(std::time::Duration::from_millis(100), stream.next()).await {
            Ok(c) => c,
            Err(_) => continue,
        };
        let chunk = match next {
            Some(c) => c,
            None => break,
        };
        let bytes = chunk.map_err(|e| e.to_string())?;
        let previous_len = buffer.len();
        buffer.extend_from_slice(&bytes);
        let mut start = 0;
        for (i, byte) in buffer.iter().enumerate().skip(previous_len) {
            if *byte == b'\n' {
                let line = String::from_utf8_lossy(&buffer[start..=i]).into_owned();
                let event = line.trim();
                let data = event.strip_prefix("data:").map(str::trim);
                if data.is_some_and(|d| !d.is_empty()) || event.starts_with('{') {
                    last_event = std::time::Instant::now();
                }
                let done = data == Some("[DONE]");
                let _ = on_chunk.send(line);
                if done {
                    return Ok(());
                }
                start = i + 1;
            }
        }
        buffer.drain(..start);
    }
    if !buffer.is_empty() {
        let _ = on_chunk.send(String::from_utf8_lossy(&buffer).into_owned());
    }
    Ok(())
}

// ---- Claude Code (local) mode ---------------------------------------------
// Drives the locally-installed `claude` CLI in headless mode so Alter can use
// the user's Claude Code subscription as a backend. Only ever runs the `claude`
// binary with fixed flags — never an arbitrary shell command.

#[tauri::command]
async fn app_update() -> serde_json::Value {
    tokio::task::spawn_blocking(bridge::self_update).await.unwrap_or_else(|e| serde_json::json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
fn app_version_info() -> serde_json::Value {
    let root = bridge::repo_root();
    let releases = updater::use_releases();
    let head = if releases {
        String::new()
    } else {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["log", "-1", "--format=%h %cr"])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    };
    serde_json::json!({
        "root": if releases { String::new() } else { root.display().to_string() },
        "head": head,
        "version": env!("CARGO_PKG_VERSION"),
        "releases": releases,
    })
}

#[tauri::command]
fn claude_mcp_servers() -> Vec<serde_json::Value> {
    let Ok(home) = std::env::var("HOME") else { return Vec::new() };
    let Ok(raw) = std::fs::read_to_string(std::path::Path::new(&home).join(".claude.json")) else { return Vec::new() };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else { return Vec::new() };
    v["mcpServers"]
        .as_object()
        .map(|m| {
            m.iter()
                .map(|(name, s)| {
                    let what = s["url"]
                        .as_str()
                        .map(|u| u.to_string())
                        .or_else(|| s["command"].as_str().map(|c| c.rsplit('/').next().unwrap_or(c).to_string()))
                        .unwrap_or_default();
                    serde_json::json!({ "name": name, "what": what })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
#[link(name = "Speech", kind = "framework")]
extern "C" {}

#[cfg(target_os = "macos")]
fn speech_text(s: *mut objc2::runtime::AnyObject) -> String {
    use objc2::msg_send;
    if s.is_null() {
        return String::new();
    }
    unsafe {
        let p: *const std::os::raw::c_char = msg_send![s, UTF8String];
        if p.is_null() {
            String::new()
        } else {
            std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }
}

#[cfg(target_os = "macos")]
#[link(name = "AVFAudio", kind = "framework")]
extern "C" {}

#[cfg(target_os = "macos")]
struct Dictation {
    request: *mut objc2::runtime::AnyObject,
    task: *mut objc2::runtime::AnyObject,
    format: *mut objc2::runtime::AnyObject,
}
#[cfg(target_os = "macos")]
unsafe impl Send for Dictation {}

#[cfg(target_os = "macos")]
static DICTATION: std::sync::Mutex<Option<Dictation>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn speech_authorized() -> bool {
    use block2::RcBlock;
    use objc2::runtime::AnyClass;
    use objc2::{class, msg_send};
    let cls: &AnyClass = class!(SFSpeechRecognizer);
    unsafe {
        let status: isize = msg_send![cls, authorizationStatus];
        if status != 0 {
            return status == 3;
        }
        let (tx, rx) = std::sync::mpsc::channel::<isize>();
        let block = RcBlock::new(move |s: isize| {
            let _ = tx.send(s);
        });
        let _: () = msg_send![cls, requestAuthorization: &*block];
        rx.recv_timeout(std::time::Duration::from_secs(120)).unwrap_or(0) == 3
    }
}

#[tauri::command]
async fn dictation_start(app: tauri::AppHandle, sample_rate: f64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !tokio::task::spawn_blocking(speech_authorized).await.map_err(|e| e.to_string())? {
            return Err("SPEECH_DENIED".into());
        }
        use block2::RcBlock;
        use objc2::runtime::{AnyObject, Bool};
        use objc2::{class, msg_send};
        use tauri::Emitter;
        unsafe {
            if let Some(old) = DICTATION.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _: () = msg_send![old.task, cancel];
            }
            let recognizer: *mut AnyObject = msg_send![class!(SFSpeechRecognizer), new];
            if recognizer.is_null() {
                return Err("Speech recognition is not available for this Mac's language.".into());
            }
            let available: Bool = msg_send![recognizer, isAvailable];
            if !available.as_bool() {
                return Err("Speech recognition is not available right now. Check the internet connection, or turn on dictation in System Settings, Keyboard.".into());
            }
            let request: *mut AnyObject = msg_send![class!(SFSpeechAudioBufferRecognitionRequest), new];
            let _: () = msg_send![request, setShouldReportPartialResults: Bool::YES];
            let fmt_alloc: *mut AnyObject = msg_send![class!(AVAudioFormat), alloc];
            let format: *mut AnyObject = msg_send![fmt_alloc, initStandardFormatWithSampleRate: sample_rate, channels: 1u32];
            let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                if !result.is_null() {
                    let best: *mut AnyObject = msg_send![result, bestTranscription];
                    let text: *mut AnyObject = msg_send![best, formattedString];
                    let fin: Bool = msg_send![result, isFinal];
                    let _ = app.emit("alter://dictation", serde_json::json!({ "text": speech_text(text), "final": fin.as_bool() }));
                } else if !error.is_null() {
                    let desc: *mut AnyObject = msg_send![error, localizedDescription];
                    let _ = app.emit("alter://dictation", serde_json::json!({ "error": speech_text(desc), "final": true }));
                }
            });
            let task: *mut AnyObject = msg_send![recognizer, recognitionTaskWithRequest: request, resultHandler: &*handler];
            *DICTATION.lock().unwrap_or_else(|e| e.into_inner()) = Some(Dictation { request, task, format });
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, sample_rate);
        Err("Dictation is only available on macOS.".into())
    }
}

#[tauri::command]
fn dictation_feed(samples: Vec<f32>) {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let guard = DICTATION.lock().unwrap_or_else(|e| e.into_inner());
        let Some(d) = guard.as_ref() else { return };
        if samples.is_empty() {
            return;
        }
        let n = samples.len() as u32;
        let alloc: *mut AnyObject = msg_send![objc2::class!(AVAudioPCMBuffer), alloc];
        let buf: *mut AnyObject = msg_send![alloc, initWithPCMFormat: d.format, frameCapacity: n];
        if buf.is_null() {
            return;
        }
        let _: () = msg_send![buf, setFrameLength: n];
        let channels: *const *mut f32 = msg_send![buf, floatChannelData];
        if !channels.is_null() {
            std::ptr::copy_nonoverlapping(samples.as_ptr(), *channels, samples.len());
            let _: () = msg_send![d.request, appendAudioPCMBuffer: buf];
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = samples;
}

#[tauri::command]
fn dictation_stop(cancel: bool) {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::msg_send;
        if let Some(d) = DICTATION.lock().unwrap_or_else(|e| e.into_inner()).take() {
            if cancel {
                let _: () = msg_send![d.task, cancel];
            } else {
                let _: () = msg_send![d.request, endAudio];
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = cancel;
}

#[tauri::command]
fn open_privacy_settings(pane: String) -> Result<(), String> {
    let anchor = if pane == "speech" { "Privacy_SpeechRecognition" } else { "Privacy_Microphone" };
    std::process::Command::new("open")
        .arg(format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}
fn external_url(raw: &str) -> Result<reqwest::Url, String> {
    let invalid = "Only valid HTTP or HTTPS links can be opened.";
    if raw.chars().any(char::is_control) || raw.contains('\\') {
        return Err(invalid.into());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| invalid)?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() || !raw.contains("://")
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err(invalid.into());
    }
    Ok(url)
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let url = external_url(&url)?;
    #[cfg(unix)]
    std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" })
        .arg(url.as_str())
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let wide: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
        let result = unsafe { ShellExecuteW(null_mut(), null(), wide.as_ptr(), null(), null(), SW_SHOWNORMAL) };
        if result as isize <= 32 {
            return Err("Could not open the link in your default browser.".into());
        }
    }
    Ok(())
}

// If the working folder is a git repo with an open PR for the current branch,
// return its {number,title,url} JSON (empty string otherwise) via `gh`.
#[tauri::command]
async fn git_pr(cwd: String) -> Result<String, String> {
    use std::process::Command;
    if cwd.is_empty() {
        return Ok(String::new());
    }
    // `gh` is a network call. A sync command runs on the main thread, which
    // freezes the window until it answers, so the work goes to a blocking task.
    tauri::async_runtime::spawn_blocking(move || {
    let out = Command::new("gh")
        .args(["pr", "view", "--json", "number,title,url"])
        .current_dir(&cwd)
        .output();
    match out {
        Ok(o) if o.status.success() => Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()),
        _ => Ok(String::new()), // no PR, not a repo, or gh unavailable
    }
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

// Metadata for the PR chips above the composer: one `gh pr view` per ref
// ("owner/repo#123"), with the check rollup folded into a single word. A ref that
// gh can't read (deleted, no access, gh missing) is dropped, not reported.
#[tauri::command]
async fn pr_meta(refs: Vec<String>) -> Vec<serde_json::Value> {
    use std::process::Command;
    // Two `gh` calls per PR: off the main thread, or the window stops painting
    // for as long as GitHub takes to answer.
    tauri::async_runtime::spawn_blocking(move || {
    refs.iter()
        .take(12)
        .filter_map(|r| {
            let (repo, num) = r.split_once('#')?;
            let out = Command::new("gh")
                .args([
                    "pr",
                    "view",
                    num,
                    "-R",
                    repo,
                    "--json",
                    "number,title,headRefName,headRefOid,additions,deletions,state,isDraft,url,statusCheckRollup,reviewDecision",
                ])
                .output()
                .ok()?;
            if !out.status.success() {
                return None;
            }
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).ok()?;
            let (mut pass, mut fail, mut pend) = (0, 0, 0);
            if let Some(checks) = v["statusCheckRollup"].as_array() {
                for c in checks {
                    let verdict = c["conclusion"].as_str().or_else(|| c["state"].as_str()).unwrap_or("");
                    match verdict {
                        "SUCCESS" | "NEUTRAL" | "SKIPPED" => pass += 1,
                        "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" => fail += 1,
                        _ => pend += 1,
                    }
                }
            }
            // Unresolved review threads: the count that decides whether the chip
            // offers a fix. GraphQL is the only place they are exposed.
            let mut threads = 0;
            let (owner, name) = repo.split_once('/').unwrap_or(("", ""));
            if let Ok(t) = Command::new("gh")
                .args([
                    "api",
                    "graphql",
                    "-F",
                    &format!("o={owner}"),
                    "-F",
                    &format!("r={name}"),
                    "-F",
                    &format!("n={num}"),
                    "-f",
                    "query=query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ pullRequest(number:$n){ reviewThreads(first:100){ nodes{ isResolved isOutdated } } } } }",
                    "--jq",
                    "[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved == false and .isOutdated == false)] | length",
                ])
                .output()
            {
                if t.status.success() {
                    threads = String::from_utf8_lossy(&t.stdout).trim().parse::<u32>().unwrap_or(0);
                }
            }
            let ci = if fail > 0 {
                "failing"
            } else if pend > 0 {
                "pending"
            } else if pass > 0 {
                "passing"
            } else {
                "none"
            };
            Some(serde_json::json!({
                "key": r,
                "repo": repo,
                "number": v["number"],
                "title": v["title"],
                "branch": v["headRefName"],
                "headSha": v["headRefOid"],
                "reviewDecision": v["reviewDecision"],
                "additions": v["additions"],
                "deletions": v["deletions"],
                "state": v["state"],
                "isDraft": v["isDraft"],
                "url": v["url"],
                "ci": ci,
                "ciPassed": pass,
                "ciTotal": pass + fail + pend,
                "threads": threads,
            }))
        })
        .collect()
    })
    .await
    .unwrap_or_default()
}

// Turn GitHub's own auto-merge on or off for a PR. Merging stays GitHub's job:
// it waits for the checks and the approval, so Alter never has to poll to merge.
#[tauri::command]
async fn pr_auto_merge(pr: String, on: bool) -> Result<String, String> {
    use std::process::Command;
    tauri::async_runtime::spawn_blocking(move || {
    let (repo, num) = pr.split_once('#').ok_or("bad pr ref")?;
    let mut cmd = Command::new("gh");
    cmd.args(["pr", "merge", num, "-R", repo]);
    if on {
        cmd.args(["--auto", "--squash"]);
    } else {
        cmd.arg("--disable-auto");
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()))
}

#[tauri::command]
fn bridge_runs(state: tauri::State<'_, bridge::BridgeState>) -> Vec<serde_json::Value> {
    bridge::runs_snapshot(&state)
}

#[tauri::command]
fn bridge_run(state: tauri::State<'_, bridge::BridgeState>, run_id: String) -> Option<serde_json::Value> {
    bridge::run_detail(&state, &run_id)
}

#[tauri::command]
fn bridge_cancel(state: tauri::State<'_, bridge::BridgeState>, run_id: String) -> bool {
    bridge::cancel_run(&state, &run_id)
}

#[tauri::command]
fn bridge_dismiss(state: tauri::State<'_, bridge::BridgeState>, run_id: Option<String>) {
    bridge::dismiss_runs(&state, run_id.as_deref())
}

#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

// Generate a short chat title from the first message (HTTP providers).
#[tauri::command]
async fn quick_complete(url: String, api_key: String, model: String, prompt: String) -> Result<String, String> {
    let client = http_client()?;
    let base = url.trim_end_matches('/');
    let body = serde_json::json!({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": false
    });
    let resp = client
        .post(format!("{}/chat/completions", base))
        .bearer_auth(&api_key)
        .timeout(std::time::Duration::from_secs(20))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let text = resp.text().await.unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(v["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string())
}

async fn run_fr(profile: &str, args: &[&str]) -> Result<serde_json::Value, String> {
    let profile = profile.trim();
    if profile.is_empty() || !profile.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err("Connect the review server in Settings, Agents, PR review server.".into());
    }
    let mut cmd = tokio::process::Command::new(fr_bin()?);
    cmd.arg("-s").arg(profile).args(args);
    for k in ["FRAPPE_SITE", "FRAPPE_API_KEY", "FRAPPE_API_SECRET"] {
        cmd.env_remove(k);
    }
    let out = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.stdin(std::process::Stdio::null()).output())
        .await
        .map_err(|_| "frappectl took too long to answer.".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err
            .lines()
            .map(str::trim)
            .find(|l| l.starts_with("error:"))
            .or_else(|| err.lines().map(str::trim).rev().find(|l| !l.is_empty() && !l.contains("Deprecat") && !l.contains("_compat")))
            .unwrap_or("frappectl failed.");
        return Err(line.trim_start_matches("error:").trim().to_string());
    }
    if args.starts_with(&["file", "download"]) {
        return Ok(serde_json::Value::Null);
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str(stdout.trim()).map_err(|e| format!("frappectl returned something unexpected ({e})"))
}

#[tauri::command]
async fn review_runs(profile: String, name: Option<String>) -> Result<serde_json::Value, String> {
    match name {
        Some(n) => {
            let n: String = n.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
            run_fr(&profile, &["doc", "get", "PR Review Run", &n, "--json"]).await
        }
        None => {
            run_fr(
                &profile,
                &[
                    "doc",
                    "list",
                    "PR Review Run",
                    "--fields",
                    "name,repo,pr,title,url,head_sha,status,verdict,current_step,started,finished,posted,post_event,posted_url,post_error,cost_usd,modified,creation",
                    "--order-by",
                    "modified desc",
                    "--limit",
                    "30",
                    "--json",
                ],
            )
            .await
        }
    }
}

#[tauri::command]
async fn review_shots(app: tauri::AppHandle, profile: String, name: String) -> Result<serde_json::Value, String> {
    use sha2::{Digest, Sha256};
    if !storage_id(&name) {
        return Err("Invalid review name.".into());
    }
    let run = name;
    let dt = "attached_to_doctype=PR Review Run".to_string();
    let an = format!("attached_to_name={run}");
    let files = run_fr(&profile, &["doc", "list", "File", "-f", &dt, "-f", &an, "--fields", "name,file_name", "--limit", "10", "--json"]).await?;
    let root = storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("review-shots"))?;
    let dir = storage_dir(root.join(&run))?;
    let mut out = Vec::new();
    for f in files.as_array().cloned().unwrap_or_default() {
        let (Some(id), Some(file_name)) = (f["name"].as_str(), f["file_name"].as_str()) else { continue };
        let lower = file_name.to_lowercase();
        let mime = if lower.ends_with(".png") {
            "image/png"
        } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            "image/jpeg"
        } else {
            continue;
        };
        if !storage_id(id) || id.starts_with('-') {
            continue;
        }
        let key = Sha256::digest(format!("{profile}\0{id}"));
        let path = storage_file(dir.join(format!("{key:x}")))?;
        if !path.is_file() {
            let tmp = tempfile::tempdir_in(&dir).map_err(|e| e.to_string())?;
            let download = tmp.path().join("image");
            let target = download.to_string_lossy().to_string();
            if run_fr(&profile, &["file", "download", id, "-o", &target]).await.is_err()
                || !download.symlink_metadata().is_ok_and(|m| m.is_file())
                || std::fs::rename(download, &path).is_err()
            {
                continue;
            }
        }
        let Ok(bytes) = std::fs::read(&path) else { continue };
        out.push(serde_json::json!({ "name": file_name, "dataUrl": format!("data:{mime};base64,{}", bridge::base64_encode(&bytes)) }));
    }
    Ok(serde_json::Value::Array(out))
}

#[tauri::command]
async fn review_request(profile: String, repo: String, pr: u64) -> Result<serde_json::Value, String> {
    let repo = repo.trim().to_string();
    let ok = repo.split('/').count() == 2 && repo.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c));
    if !ok || pr == 0 {
        return Err("Give a PR number or a GitHub PR link.".into());
    }
    let num = pr.to_string();
    let rf = format!("repo={repo}");
    let pf = format!("pr={num}");
    let existing = run_fr(&profile, &["doc", "list", "PR Review Run", "-f", &rf, "-f", &pf, "--fields", "name,status", "--limit", "50", "--json"]).await?;
    if let Some(row) = existing.as_array().and_then(|a| a.iter().find(|r| matches!(r["status"].as_str(), Some("queued") | Some("running")))) {
        return Ok(serde_json::json!({ "name": row["name"], "existing": true, "status": row["status"] }));
    }
    let gh = tokio::process::Command::new("gh")
        .args(["pr", "view", &num, "-R", &repo, "--json", "title,url,state"])
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|e| format!("can't run gh: {e}"))?;
    if !gh.status.success() {
        return Err(format!("GitHub has no PR {repo}#{num}."));
    }
    let info: serde_json::Value = serde_json::from_slice(&gh.stdout).map_err(|e| e.to_string())?;
    if info["state"].as_str() != Some("OPEN") {
        return Err(format!("{repo}#{num} is {}, so there is nothing to review.", info["state"].as_str().unwrap_or("closed").to_lowercase()));
    }
    let title = format!("title={}", info["title"].as_str().unwrap_or(""));
    let url = format!("url={}", info["url"].as_str().unwrap_or(""));
    let created = run_fr(
        &profile,
        &["doc", "create", "PR Review Run", "--set", &format!("repo={repo}"), "--set", &pf, "--set", &title, "--set", &url, "--set", "status=queued"],
    )
    .await?;
    Ok(serde_json::json!({ "name": created["name"], "existing": false, "status": "queued" }))
}

fn storage_dir(dir: std::path::PathBuf) -> Result<std::path::PathBuf, String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !dir.symlink_metadata().map_err(|e| e.to_string())?.is_dir() {
        return Err("Invalid storage directory.".into());
    }
    Ok(dir)
}

fn chats_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("chats"))
}

fn storage_file(path: std::path::PathBuf) -> Result<std::path::PathBuf, String> {
    match path.symlink_metadata() {
        Ok(meta) if !meta.is_file() => Err("Expected a regular storage file.".into()),
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(path),
    }
}

fn replace_storage_file(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing storage directory")?)
        .map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn storage_id(id: &str) -> bool {
    if id.is_empty() || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return false;
    }
    let upper = id.to_ascii_uppercase();
    !matches!(upper.as_str(), "AUX" | "CON" | "NUL" | "PRN")
        && !matches!(upper.as_bytes(), [b'C', b'O', b'M', b'0'..=b'9'] | [b'L', b'P', b'T', b'0'..=b'9'])
}

fn chat_file(dir: &std::path::Path, id: &str) -> Result<std::path::PathBuf, String> {
    if id.eq_ignore_ascii_case("_order") || !storage_id(id) {
        return Err("bad chat id".into());
    }
    storage_file(dir.join(format!("{id}.json")))
}

#[tauri::command]
fn load_conversations(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = chats_dir(&app)?;
    read_chats(&dir)
}

fn read_chats(dir: &std::path::Path) -> Result<Option<String>, String> {
    let order = match std::fs::read_to_string(storage_file(dir.join("_order.json"))?) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let legacy = dir.parent().ok_or("Missing app data directory")?.join("conversations.json");
            return match std::fs::read_to_string(storage_file(legacy)?) {
                Ok(data) => Ok(Some(data)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(format!("Cannot read conversations.json: {e}")),
            };
        }
        Err(e) => return Err(format!("Cannot read the chat index: {e}")),
    };
    let ids: Vec<String> = serde_json::from_str(&order).map_err(|e| format!("Invalid chat index: {e}"))?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let path = chat_file(dir, &id)?;
        let data = std::fs::read_to_string(path).map_err(|e| format!("Cannot read {id}.json: {e}"))?;
        let chat: serde_json::Value = serde_json::from_str(&data).map_err(|e| format!("Invalid {id}.json: {e}"))?;
        if chat["id"].as_str() != Some(&id) || !chat["messages"].is_array() {
            return Err(format!("Invalid chat data in {id}.json"));
        }
        out.push(chat);
    }
    Ok(Some(serde_json::Value::Array(out).to_string()))
}

#[tauri::command]
async fn save_conversations(
    app: tauri::AppHandle,
    order: Vec<String>,
    changed: Vec<(String, String)>,
    removed: Option<Vec<String>>,
) -> Result<(), String> {
    let dir = chats_dir(&app)?;
    write_chats(&dir, order, changed, removed.unwrap_or_default())
}

fn write_chats(
    dir: &std::path::Path,
    order: Vec<String>,
    changed: Vec<(String, String)>,
    removed: Vec<String>,
) -> Result<(), String> {
    if order.iter().any(|id| id.eq_ignore_ascii_case("_order") || !storage_id(id)) {
        return Err("bad chat id".into());
    }
    for (id, json) in changed {
        let p = chat_file(dir, &id)?;
        replace_storage_file(&p, json.as_bytes())?;
    }
    replace_storage_file(&dir.join("_order.json"), &serde_json::to_vec(&order).map_err(|e| e.to_string())?)?;
    for id in removed {
        if !order.contains(&id) {
            let path = chat_file(dir, &id)?;
            if let Err(e) = std::fs::remove_file(path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!("Cannot delete {id}.json: {e}"));
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod local_boundary_tests {
    use super::*;
    use std::fs;

    #[test]
    fn external_links_only_accept_web_urls_without_credentials() {
        for raw in ["file:///tmp/example", "javascript:alert(1)", "https://", "https://a@b.example", "https://a.example/\na", "https://a.example\\b"] {
            assert!(external_url(raw).is_err(), "{raw}");
        }
        let link = "https://example.com/search?q=two%20words&lang=en#results";
        assert_eq!(external_url(link).unwrap().as_str(), link);
    }

    #[test]
    fn invalid_ids_cannot_replace_the_chat_index() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("_order.json"), "[]").unwrap();
        for id in ["_ORDER", "../chat", "..\\chat", "/tmp/chat", "NUL", "com1", "x:y", ""] {
            assert!(chat_file(dir.path(), id).is_err());
            assert!(write_chats(dir.path(), vec![id.into()], vec![], vec![]).is_err());
        }
        assert_eq!(fs::read_to_string(dir.path().join("_order.json")).unwrap(), "[]");
        assert!(storage_id("chat-12_A"));
    }

    #[test]
    fn temporary_images_are_unique_and_removed_on_drop() {
        let image = |mime: &str| ImageAttachment { media_type: mime.into(), data: "YWJj".into() };
        assert!(codex_image(&image("image/..\\test")).is_err());
        let a = codex_image(&image("image/png")).unwrap();
        let b = codex_image(&image("image/png")).unwrap();
        let path = a.path().to_owned();
        assert_ne!(path, b.path());
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        drop(a);
        assert!(!path.exists());
    }

    #[test]
    fn routine_state_replaces_existing_files_privately() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        fs::write(&file, b"old").unwrap();
        replace_storage_file(&file, br#"{"routines":[]}"#).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"routines":[]}"#);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn text_reads_end_at_a_complete_character() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sample.txt");
        let prefix = "a".repeat(99_999);
        fs::write(&file, format!("{prefix}💻more")).unwrap();
        assert_eq!(read_file(file.display().to_string()).unwrap(), format!("{prefix}\n[truncated]"));
    }

    #[cfg(unix)]
    #[test]
    fn local_storage_and_recursive_search_skip_symlinks() {
        use std::os::unix::fs::symlink;
        let base = tempfile::tempdir().unwrap();
        let inside = storage_dir(base.path().join("inside")).unwrap();
        let outside = base.path().join("outside.txt");
        fs::write(&outside, "marker").unwrap();
        symlink(&outside, inside.join("chat.json")).unwrap();
        symlink(base.path(), inside.join("loop")).unwrap();
        symlink(&outside, inside.join("_order.json.tmp")).unwrap();
        assert!(chat_file(&inside, "chat").is_err());
        assert!(storage_dir(inside.join("loop")).is_err());
        assert!(search_files(inside.display().to_string(), "marker".into()).unwrap().starts_with("No matches"));
        write_chats(&inside, vec![], vec![], vec![]).unwrap();
        assert_eq!(fs::read_to_string(outside).unwrap(), "marker");
    }
}

#[cfg(test)]
mod chat_storage_tests {
    use super::{read_chats, write_chats};
    use std::fs;

    #[test]
    fn history_survives_failed_reads_and_explicit_deletions() {
        let base = std::env::temp_dir().join(format!("alter-chats-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let dir = base.join("chats");
        fs::create_dir(&dir).unwrap();
        let legacy = r#"[{"id":"old","messages":[]}]"#;
        fs::write(base.join("conversations.json"), legacy).unwrap();
        assert_eq!(read_chats(&dir).unwrap().as_deref(), Some(legacy));
        let save = || write_chats(&dir, vec!["new".into()], vec![("new".into(), r#"{"id":"new","messages":[]}"#.into())], vec![]);
        save().unwrap();
        fs::write(dir.join("unlisted.json"), "preserved").unwrap();
        fs::write(dir.join("_order.json"), "[").unwrap();
        assert!(read_chats(&dir).is_err());
        save().unwrap();
        fs::write(dir.join("new.json"), "{").unwrap();
        assert!(read_chats(&dir).is_err());
        save().unwrap();
        assert!(read_chats(&dir).unwrap().unwrap().contains("new"));
        write_chats(&dir, vec![], vec![], vec!["new".into()]).unwrap();
        assert_eq!(read_chats(&dir).unwrap().as_deref(), Some("[]"));
        assert!(!dir.join("new.json").exists());
        assert_eq!(fs::read_to_string(dir.join("unlisted.json")).unwrap(), "preserved");
        fs::remove_dir_all(base).unwrap();
    }
}

static AWAKE: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);

#[tauri::command]
fn keep_awake(on: bool) {
    updater::BUSY.store(on, std::sync::atomic::Ordering::SeqCst);
    let mut slot = AWAKE.lock().unwrap_or_else(|e| e.into_inner());
    if on {
        if slot.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None))) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            *slot = std::process::Command::new("/usr/bin/caffeinate")
                .args(["-i", "-w", &std::process::id().to_string()])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .ok();
        }
    } else if let Some(mut c) = slot.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn fr_bin() -> Result<std::path::PathBuf, String> {
    local_cli::find("fr").or_else(|| local_cli::find("frappectl")).ok_or_else(|| "frappectl (fr) is not installed.".to_string())
}

#[tauri::command]
async fn fr_profiles() -> Result<serde_json::Value, String> {
    let out = tokio::process::Command::new(fr_bin()?)
        .args(["auth", "list", "--json"])
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(serde_json::from_str(text.trim()).unwrap_or_else(|_| serde_json::json!([])))
}

#[tauri::command]
fn fr_login_terminal(site: String, name: String) -> Result<(), String> {
    let site = site.trim().trim_end_matches('/').to_string();
    if !site.starts_with("https://") || site.contains(['\'', '"', ' ', '\\']) || external_url(&site).is_err() {
        return Err("The site URL must start with https://".into());
    }
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err("Use letters, numbers, dots, dashes or underscores for the profile name.".into());
    }
    let script = format!(
        "clear\necho 'Connecting Alter to {site}. Your browser opens to log in; come back to Alter when it says Login complete.'\necho\n{} auth login '{site}' --oauth --read-only --name '{name}' --description 'PR review server for Alter'\n",
        local_cli::shell_path_arg(&fr_bin()?)
    );
    local_cli::run_in_terminal(&script)
}

// Generate a short chat title via a cheap Claude Code (haiku) call.
#[tauri::command]
async fn claude_title(text: String) -> Result<String, String> {
    let snippet: String = text.chars().take(500).collect();
    let prompt = format!(
        "Generate a 3-6 word title in Title Case (no quotes, no trailing punctuation) for a chat that starts with this message. Reply with ONLY the title.\n\nMessage: {snippet}"
    );
    let out = tokio::process::Command::from(agent_cmd(crate::local_cli::claude_bin()))
        .arg("-p")
        .arg(&prompt)
        .arg("--model")
        .arg("haiku")
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

// One-shot, non-streaming completion on a given connection — used to turn a
// natural-language routine description into structured JSON. Claude Code runs
// `claude -p`; everything else is an OpenAI-compatible call.
#[tauri::command]
async fn complete_once(
    base_url: String,
    api_key: String,
    model: String,
    system: String,
    prompt: String,
) -> Result<String, String> {
    if base_url.starts_with("claude-code") {
        let full = if system.is_empty() { prompt } else { format!("{system}\n\n{prompt}") };
        let mut cmd = tokio::process::Command::from(own_group(agent_cmd(crate::local_cli::claude_bin())));
        cmd.kill_on_drop(true).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        if !api_key.is_empty() {
            cmd.env("ANTHROPIC_API_KEY", &api_key);
        }
        cmd.arg("-p").arg(&full);
        if !model.is_empty() && model != "claude-code" {
            cmd.arg("--model").arg(&model);
        }
        let child = cmd.spawn().map_err(|e| e.to_string())?;
        if let Some(pid) = child.id() {
            children::track(pid);
        }
        let out = tokio::time::timeout(std::time::Duration::from_secs(300), child.wait_with_output())
            .await
            .map_err(|_| "Claude Code timed out after five minutes.")?
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    } else {
        let client = http_client()?;
        let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
        let body = serde_json::json!({
            "model": model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}],
            "stream": false
        });
        let resp = client.post(&url).bearer_auth(&api_key).json(&body).timeout(std::time::Duration::from_secs(120)).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let v: serde_json::Value = resp.json().await.map_err(|e| format!("HTTP {status}: {e}"))?;
        if !status.is_success() {
            return Err(format!("HTTP {status}: {}", v["error"]["message"].as_str().unwrap_or("Request failed.")));
        }
        v["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| v["error"]["message"].as_str().unwrap_or("no response").to_string())
    }
}

#[derive(serde::Serialize)]
struct FrappeCreds {
    site: String,
    api_key: String,
    api_secret: String,
}

#[tauri::command]
fn import_frappe_credentials(profile: Option<String>) -> Result<FrappeCreds, String> {
    use std::process::Command;

    let base = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config")
        });
    let raw = std::fs::read_to_string(base.join("frappe").join("config.json"))
        .map_err(|_| "No frappectl config found — run `fr auth login <url>` first.".to_string())?;
    let cfg: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("Couldn't parse frappectl config: {e}"))?;

    let name = match profile {
        Some(p) if !p.is_empty() => p,
        _ => cfg
            .get("default")
            .and_then(|v| v.as_str())
            .ok_or("No default frappectl profile set.")?
            .to_string(),
    };
    let entry = cfg
        .get("profiles")
        .and_then(|p| p.get(&name))
        .ok_or_else(|| format!("Profile '{name}' not found in frappectl config."))?;
    if entry.get("auth").and_then(|v| v.as_str()) == Some("oauth") {
        return Err(format!(
            "Profile '{name}' uses OAuth, not an API key — paste the key/secret manually."
        ));
    }
    let site = entry
        .get("site")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    let read_secret = |service: &str| -> Option<String> {
        let out = Command::new("security")
            .args(["find-generic-password", "-w", "-s", service, "-a", &name])
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !s.is_empty()).then_some(s)
    };
    let secret = read_secret("frappectl")
        .or_else(|| read_secret("frappe-cli"))
        .ok_or("Couldn't read the credential from the macOS keychain (prompt cancelled?).")?;

    let (api_key, api_secret) = secret
        .split_once(':')
        .ok_or("Stored credential isn't in key:secret form.")?;
    Ok(FrappeCreds {
        site,
        api_key: api_key.to_string(),
        api_secret: api_secret.to_string(),
    })
}

type CodexLines = tokio::io::Lines<tokio::io::BufReader<tokio::process::ChildStdout>>;

async fn codex_send(stdin: &mut tokio::process::ChildStdin, msg: serde_json::Value) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let mut line = msg.to_string();
    line.push('\n');
    stdin.write_all(line.as_bytes()).await.map_err(|_| "Codex closed unexpectedly.".to_string())?;
    stdin.flush().await.map_err(|_| "Codex closed unexpectedly.".to_string())
}

async fn codex_result(lines: &mut CodexLines, id: u64, cancel: &ChatCancel, conv_id: &str) -> Result<serde_json::Value, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        if cancel.is_cancelled(conv_id) {
            return Err("cancelled".into());
        }
        if std::time::Instant::now() > deadline {
            return Err("Codex didn't start within a minute.".into());
        }
        match tokio::time::timeout(std::time::Duration::from_millis(100), lines.next_line()).await {
            Ok(Ok(Some(line))) => {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                if v.get("method").is_some() || v.get("id").and_then(|x| x.as_u64()) != Some(id) {
                    continue;
                }
                if let Some(e) = v.get("error") {
                    return Err(e.get("message").and_then(|m| m.as_str()).unwrap_or("Codex refused the request.").to_string());
                }
                return Ok(v.get("result").cloned().unwrap_or_default());
            }
            Ok(Ok(None)) => return Err("Codex closed unexpectedly.".into()),
            Ok(Err(e)) => return Err(e.to_string()),
            Err(_) => continue,
        }
    }
}

fn codex_turn_matches(event: &serde_json::Value, thread: &str, turn: Option<&str>) -> bool {
    let params = &event["params"];
    if params["threadId"].as_str().is_some_and(|id| id != thread) {
        return false;
    }
    let id = params["turn"]["id"].as_str().or_else(|| params["turnId"].as_str());
    !matches!((turn, id), (Some(expected), Some(actual)) if expected != actual)
}

fn codex_image(img: &ImageAttachment) -> Result<tempfile::NamedTempFile, String> {
    use std::io::Write;
    let ext = match img.media_type.as_str() {
        "image/png" => ".png",
        "image/jpeg" | "image/jpg" => ".jpg",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        _ => return Err("Attach a PNG, JPEG, WebP or GIF image to Codex.".into()),
    };
    let bytes = bridge::base64_decode(&img.data).filter(|b| !b.is_empty()).ok_or("Could not decode the attached image. Please attach it again.")?;
    let mut file = tempfile::Builder::new().prefix("alter-codex-").suffix(ext).tempfile().map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| format!("Could not prepare the attached image: {e}"))?;
    Ok(file)
}

#[tauri::command]
async fn codex_chat(
    app: tauri::AppHandle,
    cancel: tauri::State<'_, ChatCancel>,
    interrupt: tauri::State<'_, ChatInterrupt>,
    replies: tauri::State<'_, AskReplies>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    run_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    cancel.clear(&conv_id);
    interrupt.clear(&conv_id);
    replies.take(&conv_id);
    let bin = local_cli::find("codex").ok_or("Codex isn't installed. Settings, Connections, Codex has an Install button.")?;
    let dir = cwd
        .filter(|d| std::path::Path::new(d).is_dir())
        .unwrap_or_else(|| std::env::var("HOME").unwrap_or_else(|_| "/".into()));
    let mcp = if permission_mode.as_deref() == Some("chat") { None } else { mcp };
    let (policy, sandbox) = match permission_mode.as_deref() {
        Some("auto") => ("never", "danger-full-access"),
        Some("ask") => ("untrusted", "workspace-write"),
        _ => ("never", "read-only"),
    };
    let model = model.filter(|m| !m.is_empty() && m != "codex");
    let effort = effort.filter(|e| !e.is_empty()).map(|e| match e.as_str() {
        "low" => "low",
        "medium" => "medium",
        "xhigh" => "xhigh",
        "max" => "max",
        _ => "high",
    });

    let mut input = vec![serde_json::json!({ "type": "text", "text": prompt })];
    let mut temp_images = Vec::new();
    for img in images.unwrap_or_default() {
        let file = codex_image(&img)?;
        input.push(serde_json::json!({ "type": "localImage", "path": file.path().display().to_string() }));
        temp_images.push(file);
    }

    if agent_browser::needs_browser(&mcp) {
        let a = app.clone();
        let _ = tokio::task::spawn_blocking(move || agent_browser::ensure(&a, false)).await;
    }
    let mut overrides: Vec<String> = Vec::new();
    for o in agent_browser::codex_overrides(&mcp) {
        overrides.push("-c".into());
        overrides.push(o);
    }
    let mut child = tokio::process::Command::from(own_group(agent_cmd(&bin)))
        .args(["app-server", "--enable", "default_mode_request_user_input"])
        .args(&overrides)
        .current_dir(&dir)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start Codex ({e})"))?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    let mut stdin = child.stdin.take().ok_or("Codex gave no input stream")?;
    let stdout = child.stdout.take().ok_or("Codex gave no output stream")?;
    if let Some(e) = child.stderr.take() {
        tokio::spawn(async move {
            let mut lines = BufReader::new(e).lines();
            while let Ok(Some(_)) = lines.next_line().await {}
        });
    }
    let mut lines = BufReader::new(stdout).lines();

    let outcome: Result<bool, String> = async {
        codex_send(
            &mut stdin,
            serde_json::json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "alter", "title": "Alter", "version": env!("CARGO_PKG_VERSION") } } }),
        )
        .await?;
        codex_result(&mut lines, 1, &cancel, &conv_id).await?;
        codex_send(&mut stdin, serde_json::json!({ "method": "initialized" })).await?;

        let mut thread = serde_json::json!({ "cwd": dir, "approvalPolicy": policy, "sandbox": sandbox });
        if let Some(id) = identity.as_deref().filter(|i| !i.is_empty()) {
            thread["developerInstructions"] = serde_json::Value::String(id.to_string());
        }
        if let Some(m) = &model {
            thread["model"] = serde_json::Value::String(m.clone());
        }
        let mut opened = None;
        if let Some(sid) = session_id.as_deref().filter(|s| !s.is_empty()) {
            let mut params = thread.clone();
            params["threadId"] = serde_json::Value::String(sid.to_string());
            codex_send(&mut stdin, serde_json::json!({ "id": 2, "method": "thread/resume", "params": params })).await?;
            match codex_result(&mut lines, 2, &cancel, &conv_id).await {
                Ok(r) => opened = Some(r),
                Err(e) => return Err(format!("Could not resume this Codex chat. Retry, or use /compact to start from a summary. {e}")),
            }
        }
        let opened = match opened {
            Some(r) => r,
            None => {
                codex_send(&mut stdin, serde_json::json!({ "id": 3, "method": "thread/start", "params": thread })).await?;
                codex_result(&mut lines, 3, &cancel, &conv_id).await?
            }
        };
        let thread_id = opened["thread"]["id"].as_str().ok_or("Codex didn't open a session.")?.to_string();
        let _ = on_chunk.send(serde_json::json!({ "type": "alter_thread", "thread_id": thread_id }).to_string());

        let mut turn = serde_json::json!({ "threadId": thread_id, "input": input });
        if let Some(e) = effort {
            turn["effort"] = serde_json::Value::String(e.to_string());
        }
        if let Some(m) = &model {
            turn["model"] = serde_json::Value::String(m.clone());
        }
        codex_send(&mut stdin, serde_json::json!({ "id": 4, "method": "turn/start", "params": turn })).await?;

        let mut turn_id: Option<String> = None;
        let mut interrupt_sent: Option<std::time::Instant> = None;
        let requested_at = std::time::Instant::now();
        loop {
            if cancel.is_cancelled(&conv_id) {
                return Ok(false);
            }
            if interrupt_sent.is_some_and(|t| t.elapsed().as_secs() >= 10) {
                return Ok(false);
            }
            if turn_id.is_none() && requested_at.elapsed().as_secs() >= 60 {
                return Err("Codex did not acknowledge the turn within a minute.".into());
            }
            if interrupt_sent.is_none() && interrupt.requested(&conv_id, &run_id) {
                if let Some(id) = turn_id.as_ref() {
                    codex_send(
                        &mut stdin,
                        serde_json::json!({ "id": 5, "method": "turn/interrupt", "params": { "threadId": thread_id, "turnId": id } }),
                    )
                    .await?;
                    interrupt_sent = Some(std::time::Instant::now());
                }
            }
            for reply in replies.take(&conv_id) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&reply) {
                    codex_send(&mut stdin, v).await?;
                }
            }
            let line = match tokio::time::timeout(std::time::Duration::from_millis(100), lines.next_line()).await {
                Ok(Ok(Some(l))) => l,
                Ok(Ok(None)) => return Err("Codex stopped without an answer.".into()),
                Ok(Err(e)) => return Err(e.to_string()),
                Err(_) => continue,
            };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
            if matches!(method, "turn/started" | "turn/completed")
                && !codex_turn_matches(&v, &thread_id, turn_id.as_deref())
            {
                continue;
            }
            if method == "turn/started" {
                if let Some(id) = v["params"]["turn"]["id"].as_str() {
                    turn_id = Some(id.to_string());
                }
                continue;
            }
            if method.is_empty() {
                let reply_id = v.get("id").and_then(|x| x.as_u64());
                if reply_id == Some(5) {
                    if v.get("error").is_some() {
                        return Ok(false);
                    }
                    continue;
                }
                if reply_id == Some(4) {
                    if let Some(e) = v.get("error") {
                        return Err(e.get("message").and_then(|m| m.as_str()).unwrap_or("Codex refused the request.").to_string());
                    }
                    if let Some(id) = v["result"]["turn"]["id"].as_str() {
                        turn_id = Some(id.to_string());
                    }
                }
                continue;
            }
            if method.ends_with("outputDelta") || method.starts_with("item/reasoning") || method.starts_with("mcpServer/") || method.starts_with("account/") {
                continue;
            }
            let _ = on_chunk.send(line);
            if method == "turn/completed" {
                let turn = &v["params"]["turn"];
                return match turn["status"].as_str() {
                    Some("failed") => Err(turn["error"]["message"].as_str().unwrap_or("Codex failed.").to_string()),
                    _ => Ok(true),
                };
            }
        }
    }
    .await;

    let _ = child.kill().await;
    drop(temp_images);
    match outcome {
        Ok(false) => {
            let _ = on_chunk.send(r#"{"type":"alter_interrupted"}"#.to_string());
            Ok(())
        }
        Ok(true) => Ok(()),
        Err(_) if cancel.is_cancelled(&conv_id) => Ok(()),
        Err(msg) => Err(local_cli::signin_hint(&msg).unwrap_or(msg)),
    }
}


#[tauri::command]
async fn codex_models() -> Result<Vec<serde_json::Value>, String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let bin = local_cli::find("codex").ok_or("Codex isn't installed.")?;
    let mut child = tokio::process::Command::from(own_group(agent_cmd(&bin)))
        .args(["app-server"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start Codex ({e})"))?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    let outcome = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        let mut stdin = child.stdin.take().ok_or("Codex gave no input stream")?;
        let stdout = child.stdout.take().ok_or("Codex gave no output stream")?;
        let mut lines = BufReader::new(stdout).lines();
        let cancel = ChatCancel::default();
        codex_send(
            &mut stdin,
            serde_json::json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "alter", "title": "Alter", "version": env!("CARGO_PKG_VERSION") } } }),
        )
        .await?;
        codex_result(&mut lines, 1, &cancel, "models").await?;
        codex_send(&mut stdin, serde_json::json!({ "method": "initialized" })).await?;
        codex_send(
            &mut stdin,
            serde_json::json!({ "id": 2, "method": "model/list", "params": { "limit": 100, "includeHidden": false } }),
        )
        .await?;
        let result = codex_result(&mut lines, 2, &cancel, "models").await?;
        Ok(result["data"].as_array().cloned().unwrap_or_default())
    })
    .await
    .unwrap_or_else(|_| Err("Codex model list timed out.".to_string()));
    let _ = child.kill().await;
    outcome
}

#[derive(Default)]
struct ClaudeTurn {
    background: HashSet<String>,
    unnamed: usize,
    result_seen: bool,
    awaiting: HashSet<String>,
}

impl ClaudeTurn {
    fn settled(&self) -> bool {
        self.result_seen && self.background.is_empty() && self.unnamed == 0 && self.awaiting.is_empty()
    }

    fn event(&mut self, line: &str) -> bool {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return false };
        let kind = v["type"].as_str().unwrap_or_default();
        let subtype = v["subtype"].as_str().unwrap_or_default();
        let task_id = v["task_id"].as_str();
        match (kind, subtype) {
            ("result", _) => {
                self.result_seen = true;
                self.awaiting.clear();
                return self.settled() || v["is_error"] == true || subtype.starts_with("error");
            }
            ("system", "background_tasks_changed") => {
                if let Some(tasks) = v["tasks"].as_array() {
                    self.background.clear();
                    self.unnamed = 0;
                    for task in tasks {
                        if let Some(id) = task.as_str().or_else(|| task["id"].as_str()).or_else(|| task["task_id"].as_str()) {
                            self.background.insert(id.to_string());
                        } else {
                            self.unnamed += 1;
                        }
                    }
                }
            }
            ("system", "task_notification") => {
                if let Some(id) = task_id {
                    self.background.remove(id);
                }
            }
            ("control_request", _) if v["request"]["subtype"] == "can_use_tool" => {
                self.result_seen = false;
                if let Some(id) = v["request_id"].as_str() {
                    self.awaiting.insert(id.to_string());
                }
            }
            ("control_cancel_request", _) => {
                if let Some(id) = v["request_id"].as_str() {
                    self.awaiting.remove(id);
                }
            }
            ("assistant" | "user" | "stream_event", _) if v["parent_tool_use_id"].is_null() => {
                self.result_seen = false;
            }
            _ => {}
        }
        false
    }
}

#[cfg(test)]
mod local_turn_tests {
    use super::*;

    const ACTIVE: &str = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"id":"a"},{"id":"b"}]}"#;
    const FIRST: &str = r#"{"type":"system","subtype":"task_notification","task_id":"a"}"#;
    const SECOND: &str = r#"{"type":"system","subtype":"task_notification","task_id":"b"}"#;
    const RESULT: &str = r#"{"type": "result", "subtype": "success"}"#;

    #[test]
    fn claude_waits_for_both_agents_but_accepts_a_single_final_answer() {
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, FIRST, FIRST, RESULT] {
            assert!(!turn.event(line));
        }
        assert!(!turn.settled());
        assert!(!turn.event(SECOND));
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_does_not_end_during_a_quiet_followup() {
        let mut turn = ClaudeTurn::default();
        for line in [ACTIVE, RESULT, FIRST, SECOND] {
            assert!(!turn.event(line));
        }
        assert!(turn.settled());
        assert!(!turn.event(r#"{"type":"stream_event","event":{"type":"message_start"}}"#));
        assert!(!turn.settled());
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_only_counts_top_level_events() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(r#"{"type":"assistant","input":{"type":"result"}}"#));
        assert!(!turn.settled());
        assert!(!turn.event(r#"{"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool"}}"#));
        assert!(!turn.event(r#"{"type":"control_cancel_request","request_id":"b"}"#));
        assert!(turn.awaiting.contains("a"));
        assert!(!turn.event(r#"{"type":"control_cancel_request","request_id":"a"}"#));
        assert!(turn.awaiting.is_empty());
        assert!(turn.event(RESULT));
    }

    #[test]
    fn claude_result_releases_a_prompt_even_if_cancel_was_lost() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(r#"{"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool"}}"#));
        assert!(turn.event(RESULT));
        assert!(turn.awaiting.is_empty());
    }

    #[test]
    fn claude_terminal_error_does_not_wait_for_jobs() {
        let mut turn = ClaudeTurn::default();
        assert!(!turn.event(ACTIVE));
        assert!(turn.event(r#"{"type":"result","is_error":true}"#));
    }

    #[test]
    fn codex_ignores_other_thread_and_previous_turn_completions() {
        let event = serde_json::json!({"params":{"threadId":"main","turn":{"id":"active"}}});
        assert!(!codex_turn_matches(&event, "child", Some("active")));
        assert!(!codex_turn_matches(&event, "main", Some("previous")));
        assert!(codex_turn_matches(&event, "main", Some("active")));
    }
}

#[tauri::command]
async fn claude_code(
    app: tauri::AppHandle,
    cancel: tauri::State<'_, ChatCancel>,
    procs: tauri::State<'_, ClaudeState>,
    replies: tauri::State<'_, AskReplies>,
    prompt: String,
    cwd: Option<String>,
    conv_id: String,
    session_id: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
    images: Option<Vec<ImageAttachment>>,
    identity: Option<String>,
    mcp: Option<serde_json::Value>,
    api_key: Option<String>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::process::Command;
    cancel.clear(&conv_id);
    procs.take_interrupt(&conv_id);
    replies.take(&conv_id);

    let model = model.unwrap_or_default();
    let cwd = cwd.unwrap_or_default();
    let effort = effort.unwrap_or_default();
    let perm = match permission_mode.as_deref() {
        Some(m @ ("default" | "acceptEdits" | "bypassPermissions" | "plan" | "chat")) => m.to_string(),
        None => "bypassPermissions".to_string(),
        Some(_) => return Err("Unknown Claude permission mode.".into()),
    };
    let mcp = if perm == "chat" { None } else { mcp };
    let mcp_key = mcp.as_ref().map(|m| m.to_string()).unwrap_or_default();
    let api_key = api_key.map(|k| k.trim().to_string()).unwrap_or_default();
    let slot = procs.slot(&conv_id).await;
    let mut guard = slot.lock().await;

    // Reuse this conversation's warm process only if model, folder, effort and permission
    // mode all match and it hasn't died — otherwise spawn a fresh one.
    let reuse = match guard.as_mut() {
        Some(p) => {
            let alive = matches!(p.child.try_wait(), Ok(None));
            alive && p.model == model && p.cwd == cwd && p.effort == effort && p.perm == perm && p.mcp == mcp_key && p.api_key == api_key
        }
        None => false,
    };

    if !reuse {
        if let Some(mut old) = guard.take() {
            let _ = old.child.kill().await;
        }
        procs.evict_idle(&conv_id).await;
        let mut cmd = Command::from(own_group(agent_cmd(crate::local_cli::claude_bin())));
        cmd.arg("-p")
            .arg("--input-format").arg("stream-json")
            .arg("--output-format").arg("stream-json")
            .arg("--verbose")
            .arg("--include-partial-messages") // stream tokens as they arrive
            .arg("--permission-prompt-tool").arg("stdio");
        if perm == "chat" {
            cmd.args(["--permission-mode", "default", "--tools", "", "--strict-mcp-config"]);
        } else {
            cmd.arg("--permission-mode").arg(&perm);
        }
        if let Some(id) = identity.as_deref().filter(|i| !i.is_empty()) {
            cmd.arg("--append-system-prompt").arg(id);
        }
        if agent_browser::needs_browser(&mcp) {
            let a = app.clone();
            let _ = tokio::task::spawn_blocking(move || agent_browser::ensure(&a, false)).await;
        }
        if let Some(path) = agent_browser::claude_config(&mcp) {
            cmd.arg("--mcp-config").arg(path);
        }
        if !api_key.is_empty() {
            cmd.env("ANTHROPIC_API_KEY", &api_key);
        }
        if !model.is_empty() && model != "claude-code" {
            cmd.arg("--model").arg(&model);
        }
        if matches!(effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
            cmd.arg("--effort").arg(&effort);
        }
        // Resume prior context when respawning (model switch / returning to a chat).
        if let Some(sid) = session_id.as_ref().filter(|s| !s.is_empty()) {
            cmd.arg("--resume").arg(sid);
        }
        if !cwd.is_empty() {
            cmd.current_dir(&cwd);
        }
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn().map_err(|e| {
            format!("Couldn't start Claude Code — is the `claude` CLI installed and on your PATH? ({e})")
        })?;
        if let Some(pid) = child.id() {
            children::track(pid);
        }
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                if tx.send(l).is_err() {
                    break;
                }
            }
        });
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                eprintln!("[claude stderr] {l}");
            }
        });
        *guard = Some(ClaudeProc {
            model: model.clone(),
            cwd: cwd.clone(),
            effort: effort.clone(),
            perm: perm.clone(),
            mcp: mcp_key.clone(),
            api_key: api_key.clone(),
            last_used: std::time::Instant::now(),
            child,
            stdin,
            rx,
        });
    }

    // Send this turn's user message on the (possibly warm) process's stdin.
    {
        let p = guard.as_mut().unwrap();
        let mut content = vec![serde_json::json!({ "type": "text", "text": prompt })];
        for img in images.unwrap_or_default() {
            content.push(serde_json::json!({
                "type": "image",
                "source": { "type": "base64", "media_type": img.media_type, "data": img.data }
            }));
        }
        let mut msg = serde_json::json!({
            "type": "user",
            "message": { "role": "user", "content": content }
        })
        .to_string();
        msg.push('\n');
        if p.stdin.write_all(msg.as_bytes()).await.is_err() || p.stdin.flush().await.is_err() {
            let _ = guard.take();
            return Err("Claude Code process closed — try again.".to_string());
        }
    }

    // Forward events as they arrive, until this turn's `result` event.
    const STALL_SECS: u64 = 120;
    const INTERRUPT_GRACE_SECS: u64 = 8;
    let mut last_output = std::time::Instant::now();
    let mut warned_at: u64 = 0;
    let mut interrupted_at: Option<std::time::Instant> = None;
    let mut turn = ClaudeTurn::default();
    loop {
        if cancel.is_cancelled(&conv_id) {
            if let Some(mut old) = guard.take() {
                let _ = old.child.kill().await;
            }
            break;
        }
        if interrupted_at.is_none() && procs.take_interrupt(&conv_id) {
            let p = guard.as_mut().unwrap();
            let req = format!(
                "{{\"type\":\"control_request\",\"request_id\":\"alter-{}\",\"request\":{{\"subtype\":\"interrupt\"}}}}\n",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            );
            let _ = p.stdin.write_all(req.as_bytes()).await;
            let _ = p.stdin.flush().await;
            interrupted_at = Some(std::time::Instant::now());
            let _ = on_chunk.send("{\"type\":\"alter_interrupted\"}".to_string());
        }
        // If the CLI doesn't honour the interrupt in time, fall back to killing it;
        // the session is still resumable on the next turn.
        if interrupted_at.is_some_and(|t| t.elapsed().as_secs() >= INTERRUPT_GRACE_SECS) {
            if let Some(mut old) = guard.take() {
                let _ = old.child.kill().await;
            }
            break;
        }
        let p = guard.as_mut().unwrap();
        for mut reply in replies.take(&conv_id) {
            reply.push('\n');
            if p.stdin.write_all(reply.as_bytes()).await.is_err() || p.stdin.flush().await.is_err() {
                let _ = guard.take();
                return Err("Claude Code closed before receiving your answer. Please retry.".into());
            }
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&reply) {
                if let Some(id) = v["response"]["request_id"].as_str() {
                    turn.awaiting.remove(id);
                }
            }
            last_output = std::time::Instant::now();
        }
        match tokio::time::timeout(std::time::Duration::from_millis(100), p.rx.recv()).await {
            Ok(Some(line)) => {
                last_output = std::time::Instant::now();
                warned_at = 0;
                let done = turn.event(&line);
                if !line.trim().is_empty() {
                    let _ = on_chunk.send(line);
                }
                if done {
                    p.last_used = std::time::Instant::now();
                    break;
                }
            }
            Ok(None) => {
                let _ = guard.take();
                return Err(
                    "Claude Code stopped unexpectedly — check `claude` in a terminal (login / usage limits)."
                        .to_string(),
                );
            }
            Err(_) => {
                // 100ms tick — re-check cancel, and surface (never kill) a long silence.
                if !turn.awaiting.is_empty() {
                    last_output = std::time::Instant::now();
                    continue;
                }
                let idle = last_output.elapsed().as_secs();
                if turn.settled() && idle >= 20 {
                    p.last_used = std::time::Instant::now();
                    break;
                }
                let window = idle / STALL_SECS;
                if idle >= STALL_SECS && window > warned_at {
                    warned_at = window;
                    let _ = on_chunk.send(format!("{{\"type\":\"alter_stalled\",\"idle_secs\":{idle}}}"));
                }
                continue;
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn test_connection(url: String, api_key: String, model: String) -> Result<String, String> {
    let client = http_client()?;
    let base = url.trim_end_matches('/');

    // If a model is set, actually try a tiny chat completion — this catches
    // models that list fine but 404 / are unavailable on real requests.
    if !model.trim().is_empty() {
        let body = serde_json::json!({
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": false
        });
        let resp = client
            .post(format!("{}/chat/completions", base))
            .bearer_auth(&api_key)
            .timeout(std::time::Duration::from_secs(25))
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(format!("HTTP {} — {}", status.as_u16(), text.chars().take(400).collect::<String>()));
        }
        if text.contains("\"error\"") && !text.contains("\"choices\"") {
            return Err(text.chars().take(400).collect::<String>());
        }
        return Ok(format!("Connected — \"{}\" responded.", model));
    }

    // No model set: just verify the endpoint lists models.
    let models_url = format!("{}/models", base);
    let resp = client
        .get(&models_url)
        .bearer_auth(&api_key)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("HTTP {} — {}", status.as_u16(), text.chars().take(300).collect::<String>()));
    }
    let json: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::json!({}));
    let models: Vec<String> = json["data"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(String::from)).collect())
        .unwrap_or_default();
    if models.is_empty() {
        Ok("Connected. (No model list returned.)".into())
    } else {
        Ok(format!("Connected. {} models: {}", models.len(), models.join(", ")))
    }
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
}

fn slice_between<'a>(s: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = s.find(start)? + start.len();
    let rest = &s[i..];
    let j = rest.find(end)?;
    Some(&rest[..j])
}

#[tauri::command]
async fn fetch_url(url: String) -> Result<String, String> {
    let client = http_client()?;
    let resp = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let mut text = html_to_text(&body);
    if text.len() > 12_000 {
        text.truncate(12_000);
        text.push_str("\n[truncated]");
    }
    Ok(format!("HTTP {} — {}\n\n{}", status.as_u16(), url, text))
}

fn ddg_real_url(href: &str) -> String {
    let cleaned = href.replace("&amp;", "&");
    if let Some(start) = cleaned.find("uddg=") {
        let rest = &cleaned[start + 5..];
        let enc = rest.split('&').next().unwrap_or(rest);
        return urlencoding::decode(enc).map(|s| s.into_owned()).unwrap_or_else(|_| enc.to_string());
    }
    if cleaned.starts_with("//") {
        format!("https:{}", cleaned)
    } else {
        cleaned
    }
}

#[tauri::command]
async fn web_search(query: String) -> Result<String, String> {
    let client = http_client()?;
    let resp = client
        .get("https://html.duckduckgo.com/html/")
        .query(&[("q", &query)])
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let html = resp.text().await.map_err(|e| e.to_string())?;

    let mut results = Vec::new();
    let mut idx = 0;
    while let Some(pos) = html[idx..].find("class=\"result__a\"") {
        let base = idx + pos;
        idx = base + 17;
        let block = &html[base..(base + 3000).min(html.len())];
        let href = slice_between(block, "href=\"", "\"").unwrap_or("");
        let url = ddg_real_url(href);
        if url.is_empty() || url.contains("duckduckgo.com") {
            continue;
        }
        let title = slice_between(block, ">", "</a>")
            .map(|t| decode_entities(&html_to_text(t)))
            .unwrap_or_default();
        let snippet = slice_between(&html[base..], "class=\"result__snippet\"", "</a>")
            .and_then(|s| s.find('>').map(|p| &s[p + 1..]))
            .map(|t| decode_entities(&html_to_text(t)))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let mut entry = format!("{}\n{}", title, url);
        if !snippet.is_empty() {
            entry.push_str(&format!("\n{}", snippet.chars().take(300).collect::<String>()));
        }
        results.push(entry);
        if results.len() >= 6 {
            break;
        }
    }

    if results.is_empty() {
        Ok(format!("No results for \"{}\".", query))
    } else {
        Ok(results.join("\n\n"))
    }
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Claude Code's own skills and commands (global + attached folder), so the app's
// slash menu can offer them; the CLI resolves them itself when the text is sent.
#[derive(serde::Serialize)]
struct SkillEntry {
    name: String,
    description: String,
}

fn read_frontmatter(path: &std::path::Path) -> (Option<String>, String) {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut name = None;
    let mut desc = String::new();
    if text.starts_with("---") {
        for line in text.lines().skip(1) {
            if line.trim() == "---" {
                break;
            }
            if let Some(v) = line.strip_prefix("name:") {
                name = Some(v.trim().to_string());
            } else if let Some(v) = line.strip_prefix("description:") {
                desc = v.trim().trim_matches('"').to_string();
            }
        }
    }
    (name, desc)
}

#[tauri::command]
fn read_claude_skill(name: String) -> Result<String, String> {
    if name.is_empty() || name == "." || name.contains(['/', '\\', ':']) || name.contains("..") {
        return Err("bad skill name".into());
    }
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let dir = std::path::Path::new(&home).join(".claude/skills").join(&name);
    let raw = std::fs::read_to_string(dir.join("SKILL.md")).map_err(|_| format!("no skill named {name}"))?;
    let body = raw
        .strip_prefix("---\n")
        .and_then(|r| r.find("\n---").map(|i| r[i + 4..].trim_start().to_string()))
        .unwrap_or(raw);
    Ok(format!("This skill's folder: {}\n\n{}", dir.display(), body))
}

#[tauri::command]
fn claude_models() -> Vec<String> {
    fn walk(v: &serde_json::Value, out: &mut std::collections::BTreeSet<String>) {
        match v {
            serde_json::Value::Object(m) => {
                for (k, x) in m {
                    if let (true, Some(s)) = (k == "model", x.as_str()) {
                        if s.starts_with("claude-") && s.chars().any(|c| c.is_ascii_digit()) {
                            out.insert(s.to_string());
                        }
                    }
                    walk(x, out);
                }
            }
            serde_json::Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            _ => {}
        }
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let mut out = std::collections::BTreeSet::new();
    for f in [".claude.json", ".claude/settings.json"] {
        if let Ok(v) = std::fs::read_to_string(std::path::Path::new(&home).join(f)).map(|t| serde_json::from_str::<serde_json::Value>(&t).unwrap_or_default()) {
            walk(&v, &mut out);
        }
    }
    out.into_iter().collect()
}

#[tauri::command]
fn list_claude_skills(cwd: Option<String>) -> Vec<SkillEntry> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(h) = std::env::var("HOME") {
        roots.push(std::path::PathBuf::from(h).join(".claude"));
    }
    if let Some(c) = cwd.filter(|c| !c.is_empty()) {
        roots.push(std::path::PathBuf::from(c).join(".claude"));
    }
    let mut out: Vec<SkillEntry> = Vec::new();
    for root in roots {
        if let Ok(rd) = std::fs::read_dir(root.join("skills")) {
            for e in rd.flatten() {
                let p = e.path().join("SKILL.md");
                if !p.is_file() {
                    continue;
                }
                let (name, description) = read_frontmatter(&p);
                let name = name.unwrap_or_else(|| e.file_name().to_string_lossy().to_string());
                if !out.iter().any(|s| s.name == name) {
                    out.push(SkillEntry { name, description });
                }
            }
        }
        if let Ok(rd) = std::fs::read_dir(root.join("commands")) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().map_or(true, |x| x != "md") {
                    continue;
                }
                let (_, description) = read_frontmatter(&p);
                let name = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                if !name.is_empty() && !out.iter().any(|s| s.name == name) {
                    out.push(SkillEntry { name, description });
                }
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

// Attached images live on disk (localStorage can't hold them), keyed by attachment id.
fn attachment_path(app: &tauri::AppHandle, id: &str) -> Result<std::path::PathBuf, String> {
    if !storage_id(id) {
        return Err("bad attachment id".into());
    }
    let dir = storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("attachments"))?;
    storage_file(dir.join(id))
}

#[tauri::command]
fn save_attachment(app: tauri::AppHandle, id: String, data_url: String) -> Result<(), String> {
    replace_storage_file(&attachment_path(&app, &id)?, data_url.as_bytes())
}

#[tauri::command]
fn load_attachment(app: tauri::AppHandle, id: String) -> Result<String, String> {
    std::fs::read_to_string(attachment_path(&app, &id)?).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_attachments(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    for id in ids {
        if let Ok(p) = attachment_path(&app, &id) {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(())
}

#[tauri::command]
fn save_routine_state(app: tauri::AppHandle, state: String) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    replace_storage_file(&dir.join("state.json"), state.as_bytes())
}

static ROUTINE_RESULTS: Mutex<()> = Mutex::new(());

#[tauri::command]
fn take_routine_results(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _lock = ROUTINE_RESULTS.lock().unwrap_or_else(|e| e.into_inner());
    let path = storage_file(dir.join("results.json"))?;
    let content = match std::fs::read_to_string(&path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok("[]".into()),
        Err(e) => return Err(e.to_string()),
    };
    if content != "[]" {
        replace_storage_file(&path, b"[]")?;
    }
    Ok(content)
}

async fn run_due_routines(dir: &std::path::Path) {
    let Ok(state_path) = storage_file(dir.join("state.json")) else { return };
    let Ok(runs_path) = storage_file(dir.join("runs.json")) else { return };
    let state_raw = match std::fs::read_to_string(state_path) {
        Ok(s) => s,
        Err(_) => return,
    };
    let state: serde_json::Value = match serde_json::from_str(&state_raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let settings = &state["settings"];
    let connections = settings["connections"].as_array().cloned().unwrap_or_default();
    let memory_facts: Vec<String> = state["memories"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["text"].as_str().map(|s| format!("- {}", s))).collect())
        .unwrap_or_default();
    let system = if memory_facts.is_empty() {
        "You are Alter, running a scheduled routine. Answer concisely.".to_string()
    } else {
        format!(
            "You are Alter, running a scheduled routine. Answer concisely.\n\nWhat you know about the user:\n{}",
            memory_facts.join("\n")
        )
    };

    let runs_raw = std::fs::read_to_string(&runs_path).unwrap_or_else(|_| "{}".into());
    let mut runs: serde_json::Value = serde_json::from_str(&runs_raw).unwrap_or(serde_json::json!({}));
    let now = now_millis();

    let routines = match state["routines"].as_array() {
        Some(r) => r.clone(),
        None => return,
    };
    for r in routines {
        if !r["enabled"].as_bool().unwrap_or(false) {
            continue;
        }
        let id = r["id"].as_str().unwrap_or("");
        let name = r["name"].as_str().unwrap_or("Routine");
        let prompt = r["prompt"].as_str().unwrap_or("");

        let connection = match r["connectionId"].as_str().filter(|id| !id.is_empty()) {
            Some(cid) => {
                let Some(conn) = connections.iter().find(|c| c["id"].as_str() == Some(cid)) else { continue };
                conn
            }
            None => settings,
        };
        let base_url = connection["baseUrl"].as_str().unwrap_or("");
        let api_key = connection["apiKey"].as_str().unwrap_or("");
        let model = r["model"].as_str().filter(|m| !m.is_empty()).or_else(|| connection["model"].as_str()).unwrap_or("");
        if base_url.is_empty() || base_url.starts_with("codex://") || (!base_url.starts_with("claude-code") && api_key.is_empty()) {
            continue;
        }

        let last = runs[id].as_u64().unwrap_or(0);
        if !routine_due(&r["schedule"], r["everyMinutes"].as_u64().unwrap_or(60), last, now) {
            continue;
        }

        let content = match complete_once(base_url.into(), api_key.into(), model.into(), system.clone(), prompt.into()).await {
            Ok(text) if !text.trim().is_empty() => text,
            Ok(_) => "(routine error: the model returned an empty response)".to_string(),
            Err(e) => format!("(routine error: {e})"),
        };
        let _lock = ROUTINE_RESULTS.lock().unwrap_or_else(|e| e.into_inner());
        runs[id] = serde_json::json!(now);

        let Ok(results_path) = storage_file(dir.join("results.json")) else { return };
        let results_raw = std::fs::read_to_string(&results_path).unwrap_or_else(|_| "[]".into());
        let mut results: serde_json::Value = serde_json::from_str(&results_raw).unwrap_or(serde_json::json!([]));
        if let Some(arr) = results.as_array_mut() {
            arr.push(serde_json::json!({
                "routineId": id, "name": name, "prompt": prompt, "content": content, "at": now
            }));
        }
        let _ = replace_storage_file(&results_path, results.to_string().as_bytes());
        let _ = replace_storage_file(&runs_path, runs.to_string().as_bytes());
    }
}

// Is a routine due now? interval → elapsed since last; daily/weekly → local
// wall-clock time reached today and not already run since today's target.
fn routine_due(sched: &serde_json::Value, every_minutes: u64, last: u64, now: u64) -> bool {
    use chrono::{Datelike, Local, TimeZone};
    let kind = sched.get("kind").and_then(|k| k.as_str()).unwrap_or("");
    if kind == "daily" || kind == "weekly" {
        let Some((h, m)) = sched["time"].as_str().and_then(|time| time.split_once(':')) else { return false };
        let (Ok(hh), Ok(mm)) = (h.parse::<u32>(), m.parse::<u32>()) else { return false };
        let now_dt = match Local.timestamp_millis_opt(now as i64).single() {
            Some(d) => d,
            None => return false,
        };
        if kind == "weekly" {
            let wd = now_dt.weekday().num_days_from_sunday() as u64; // 0=Sun
            let ok = sched
                .get("days")
                .and_then(|d| d.as_array())
                .map(|arr| arr.iter().any(|x| x.as_u64() == Some(wd)))
                .unwrap_or(false);
            if !ok {
                return false;
            }
        }
        let target = match now_dt.date_naive().and_hms_opt(hh, mm, 0) {
            Some(naive) => match Local.from_local_datetime(&naive).single() {
                Some(t) => t.timestamp_millis() as u64,
                None => return false,
            },
            None => return false,
        };
        now >= target && last < target
    } else {
        let every = if kind == "interval" {
            sched.get("everyMinutes").and_then(|e| e.as_u64()).unwrap_or(every_minutes)
        } else {
            every_minutes
        }
        .max(1);
        now.saturating_sub(last) >= every.saturating_mul(60_000)
    }
}

fn walk(dir: &std::path::Path, prefix: &str, depth: usize, out: &mut Vec<String>) {
    if depth == 0 || out.len() > 2000 {
        return;
    }
    let mut entries: Vec<_> = match std::fs::read_dir(dir) {
        Ok(e) => e.filter_map(|x| x.ok()).collect(),
        Err(_) => return,
    };
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        if out.len() >= 2000 {
            break;
        }
        let is_dir = e.file_type().is_ok_and(|t| t.is_dir());
        out.push(format!("{}{}{}", prefix, name, if is_dir { "/" } else { "" }));
        if is_dir {
            walk(&e.path(), &format!("{}  ", prefix), depth - 1, out);
        }
    }
}

#[derive(Default)]
struct CommandTail {
    bytes: Vec<u8>,
    total: usize,
}

impl CommandTail {
    fn push(&mut self, data: &[u8]) {
        self.total += data.len();
        self.bytes.extend_from_slice(data);
        if self.bytes.len() > 65536 {
            self.bytes.drain(..self.bytes.len() - 48000);
        }
    }

    fn text(&self) -> String {
        let output = String::from_utf8_lossy(&self.bytes);
        let text = output.trim_end();
        if let Some((i, _)) = text.char_indices().rev().nth(11999) {
            if i > 0 || self.total > self.bytes.len() {
                return format!("…(earlier output cut)\n{}", &text[i..]);
            }
        }
        text.to_string()
    }
}

async fn collect_command(
    mut child: tokio::process::Child,
    limit: std::time::Duration,
    cancelled: impl Fn() -> bool,
    progress: impl Fn(usize),
) -> Result<String, String> {
    use tokio::io::AsyncReadExt;
    let mut out = child.stdout.take().ok_or("No command stdout")?;
    let mut err = child.stderr.take().ok_or("No command stderr")?;
    let mut stdout = CommandTail::default();
    let mut stderr = CommandTail::default();
    let (mut a, mut b) = ([0; 8192], [0; 8192]);
    let (mut out_open, mut err_open) = (true, true);
    let started = tokio::time::Instant::now();
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(150));
    let mut reported = started;
    let mut last_bytes = 0;
    let mut finished = None;
    let mut head = String::new();
    loop {
        tokio::select! {
            count = out.read(&mut a), if out_open => {
                let n = count.map_err(|e| e.to_string())?;
                out_open = n != 0;
                stdout.push(&a[..n]);
            }
            count = err.read(&mut b), if err_open => {
                let n = count.map_err(|e| e.to_string())?;
                err_open = n != 0;
                stderr.push(&b[..n]);
            }
            status = child.wait(), if finished.is_none() => {
                let status = status.map_err(|e| e.to_string())?;
                head = format!("exit code {}", status.code().unwrap_or(-1));
                finished = Some(tokio::time::Instant::now());
            }
            _ = tick.tick() => {
                if let Some(at) = finished {
                    if at.elapsed().as_secs() >= 1 {
                        break;
                    }
                    continue;
                }
                let stop = cancelled();
                if stop || started.elapsed() >= limit {
                    if let Some(pid) = child.id() {
                        #[cfg(unix)]
                        unsafe { libc::kill(-(pid as i32), libc::SIGKILL); }
                        #[cfg(windows)]
                        let _ = tokio::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status().await;
                    }
                    let _ = child.kill().await;
                    head = if stop { "stopped by user".into() } else { format!("timed out after {} seconds", limit.as_secs()) };
                    break;
                }
                let bytes = stdout.total + stderr.total;
                if bytes != last_bytes && reported.elapsed().as_secs() >= 2 {
                    progress(bytes);
                    last_bytes = bytes;
                    reported = tokio::time::Instant::now();
                }
            }
        }
        if finished.is_some() && !out_open && !err_open {
            break;
        }
    }
    let err = stderr.text();
    Ok(format!("{head}\n{}{}", stdout.text(), if err.is_empty() { String::new() } else { format!("\n[stderr]\n{err}") }))
}

#[tauri::command]
async fn run_command(
    state: tauri::State<'_, ChatCancel>,
    command: String,
    cwd: Option<String>,
    command_id: Option<String>,
    timeout_seconds: Option<u64>,
    on_progress: tauri::ipc::Channel<usize>,
) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    let mut cmd = own_group(agent_cmd("/bin/zsh"));
    #[cfg(target_os = "linux")]
    let mut cmd = own_group(agent_cmd("/bin/bash"));
    #[cfg(unix)]
    cmd.arg("-lc").arg(&command);
    #[cfg(windows)]
    let mut cmd = own_group(agent_cmd("powershell"));
    #[cfg(windows)]
    cmd.args(["-NoProfile", "-Command", &command]);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    if let Some(d) = cwd.filter(|d| !d.is_empty()) {
        cmd.current_dir(d);
    }
    let watch = command.split_whitespace().any(|part| part == "--watch")
        || command.contains("gh run watch ");
    let seconds = timeout_seconds.unwrap_or(if watch { 3600 } else { 300 }).clamp(1, 3600);
    let child = tokio::process::Command::from(cmd).kill_on_drop(true).spawn().map_err(|e| e.to_string())?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    let result = collect_command(child, std::time::Duration::from_secs(seconds),
        || command_id.as_ref().is_some_and(|id| state.is_cancelled(id)),
        |bytes| {
            let _ = on_progress.send(bytes);
        },
    ).await;
    if let Some(id) = command_id {
        state.clear(&id);
    }
    result
}

#[cfg(all(test, unix))]
mod command_tests {
    use super::*;
    use std::time::Duration;
    fn shell(script: &str) -> tokio::process::Child {
        let mut cmd = own_group(std::process::Command::new("/bin/sh"));
        cmd.args(["-c", script]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        tokio::process::Command::from(cmd).kill_on_drop(true).spawn().unwrap()
    }

    #[tokio::test]
    async fn cancels_and_reaps_an_active_command() {
        let result = collect_command(shell("sleep 10"), Duration::from_secs(30), || true, |_| {}).await.unwrap();
        assert!(result.starts_with("stopped by user"));
    }

    #[tokio::test]
    async fn returns_when_a_descendant_holds_a_pipe() {
        let run = collect_command(shell("sleep 3 & echo ready; echo error >&2"), Duration::from_secs(30), || false, |_| {});
        let result = tokio::time::timeout(Duration::from_secs(2), run).await.unwrap().unwrap();
        assert_eq!(result, "exit code 0\nready\n[stderr]\nerror");
    }

    #[test]
    fn bounds_large_command_output() {
        let mut tail = CommandTail::default();
        for _ in 0..200 {
            tail.push(&[b'x'; 8192]);
        }
        tail.push("finished ✓".as_bytes());
        assert!(tail.bytes.len() <= 65536);
        assert!(tail.text().ends_with("finished ✓"));
    }
}

#[tauri::command]
fn which_command(name: String) -> Result<String, String> {
    if name.is_empty() || name.contains('/') || name.contains(char::is_whitespace) {
        return Err("Pass a plain command name (no slashes or spaces).".into());
    }
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()));
    }
    for common in [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        dirs.push(std::path::PathBuf::from(common));
    }
    if let Ok(home) = std::env::var("HOME") {
        for extra in [".local/bin", "bin", ".cargo/bin", ".pyenv/shims", ".volta/bin", "go/bin"] {
            dirs.push(std::path::Path::new(&home).join(extra));
        }
    }
    let mut seen = std::collections::HashSet::new();
    for dir in dirs {
        if !seen.insert(dir.clone()) {
            continue;
        }
        if let Some(candidate) = local_cli::exe_names(&name).into_iter().map(|n| dir.join(n)).find(|c| c.is_file()) {
            return Ok(format!("{} is installed at {}", name, candidate.display()));
        }
    }
    Ok(format!(
        "{} was not found on PATH or common bin directories. (Note: tools inside an unactivated virtualenv or a shell alias won't be detected this way.)",
        name
    ))
}

#[tauri::command]
fn list_tree(path: String, depth: Option<usize>) -> Result<String, String> {
    let root = std::path::Path::new(&path);
    if !root.is_dir() {
        return Err(format!("{} is not a directory", path));
    }
    let mut out = Vec::new();
    walk(root, "", depth.unwrap_or(3).min(64), &mut out);
    Ok(out.join("\n"))
}

#[tauri::command]
fn search_files(path: String, query: String) -> Result<String, String> {
    let root = std::path::Path::new(&path);
    let mut hits = Vec::new();
    let needle = query.to_lowercase();
    let mut stack = vec![root.to_path_buf()];
    'search: while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.filter_map(|x| x.ok()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            let p = entry.path();
            if kind.is_dir() {
                stack.push(p);
            } else if kind.is_file() {
                let Ok(content) = std::fs::read_to_string(&p) else { continue };
                for (i, line) in content.lines().enumerate() {
                    if line.to_lowercase().contains(&needle) {
                        let excerpt: String = line.trim().chars().take(1000).collect();
                        hits.push(format!("{}:{}: {}", p.display(), i + 1, excerpt));
                        if hits.len() >= 200 {
                            break 'search;
                        }
                    }
                }
            }
        }
    }
    if hits.is_empty() {
        Ok(format!("No matches for \"{}\".", query))
    } else {
        Ok(hits.join("\n"))
    }
}

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
// Ship Alter's skills with the app: install them into ~/.claude/skills on first
// run so the headless `claude` the bridge drives (and any Claude Code session on
// this machine) can use them. Idempotent — never clobbers a user-edited copy.
// Install or refresh the bundled support skill in ~/.claude/skills. Each file is
// rewritten only when the bundled copy differs, so a user's own edits to other
// files survive and a newer app build ships newer prompts/scripts.
pub fn install_bundled_skills() {
    let home = match std::env::var("HOME") {
        Ok(h) => h,
        Err(_) => return,
    };
    let root = std::path::Path::new(&home).join(".claude/skills");
    let managed: &[(&str, &str, &str, bool)] = &[
        ("plain-writing", "SKILL.md", include_str!("../../skills/plain-writing/SKILL.md"), false),
        ("frappe-debugging", "SKILL.md", include_str!("../../skills/frappe-debugging/SKILL.md"), false),
        ("frappe-support-diagnosis", "SKILL.md", include_str!("../../skills/frappe-support-diagnosis/SKILL.md"), false),
        ("frappe-support-diagnosis", "prompts.json", include_str!("../../skills/frappe-support-diagnosis/prompts.json"), false),
        ("frappe-support-diagnosis", "scripts/context.py", include_str!("../../skills/frappe-support-diagnosis/scripts/context.py"), true),
        ("frappe-support-diagnosis", "scripts/find-code.sh", include_str!("../../skills/frappe-support-diagnosis/scripts/find-code.sh"), true),
        ("frappe-support-diagnosis", "scripts/across-versions.sh", include_str!("../../skills/frappe-support-diagnosis/scripts/across-versions.sh"), true),
        ("frappe-support-diagnosis", "scripts/repro.sh", include_str!("../../skills/frappe-support-diagnosis/scripts/repro.sh"), true),
        ("frappe-support-diagnosis", "scripts/repro-setup.sh", include_str!("../../skills/frappe-support-diagnosis/scripts/repro-setup.sh"), true),
        ("frappe-pr-review", "SKILL.md", include_str!("../../skills/frappe-pr-review/SKILL.md"), false),
        ("frappe-pr-review", "scripts/pr-threads.sh", include_str!("../../skills/frappe-pr-review/scripts/pr-threads.sh"), true),
        ("frappe-pr-review", "scripts/where.sh", include_str!("../../skills/frappe-pr-review/scripts/where.sh"), true),
    ];
    let starter: &[(&str, &str, &str, bool)] = &[
        ("frappectl", "SKILL.md", include_str!("../../skills/frappectl/SKILL.md"), false),
        ("frappe-pr-deep-review", "SKILL.md", include_str!("../../skills/frappe-pr-deep-review/SKILL.md"), false),
        ("fix-issue", "SKILL.md", include_str!("../../skills/fix-issue/SKILL.md"), false),
        ("pr-description", "SKILL.md", include_str!("../../skills/pr-description/SKILL.md"), false),
        ("demo-video", "SKILL.md", include_str!("../../skills/demo-video/SKILL.md"), false),
        ("demo-video", "README.md", include_str!("../../skills/demo-video/README.md"), false),
        ("demo-video", "capture_template.py", include_str!("../../skills/demo-video/capture_template.py"), false),
        ("demo-video", "compositor.py", include_str!("../../skills/demo-video/compositor.py"), false),
        ("demo-video", "example-multicase.py", include_str!("../../skills/demo-video/example-multicase.py"), false),
    ];
    let repo = bridge::repo_root().join("skills");
    let write = |skill: &str, rel: &str, body: &str, exec: bool| {
        let path = root.join(skill).join(rel);
        let disk = std::fs::read_to_string(repo.join(skill).join(rel)).ok();
        let body = disk.as_deref().unwrap_or(body);
        if std::fs::read_to_string(&path).map(|cur| cur == body).unwrap_or(false) {
            return;
        }
        if let Some(parent) = path.parent() {
            if std::fs::create_dir_all(parent).is_err() {
                return;
            }
        }
        if std::fs::write(&path, body).is_err() {
            return;
        }
        #[cfg(unix)]
        if exec {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&path) {
                let mut perm = meta.permissions();
                perm.set_mode(0o755);
                let _ = std::fs::set_permissions(&path, perm);
            }
        }
    };
    let frappe = frappe_tools_on();
    let wanted = |skill: &str| frappe || !(skill.starts_with("frappe") || skill == "frappectl");
    for (skill, rel, body, exec) in managed {
        if wanted(skill) {
            write(skill, rel, body, *exec);
        }
    }
    let mut fresh: Vec<&str> = Vec::new();
    for (skill, _, _, _) in starter {
        if wanted(skill) && !fresh.contains(skill) && !root.join(skill).join("SKILL.md").exists() {
            fresh.push(skill);
        }
    }
    for (skill, rel, body, exec) in starter {
        if fresh.contains(skill) {
            write(skill, rel, body, *exec);
        }
    }
}

fn frappe_tools_flag() -> std::path::PathBuf {
    bridge::alter_skills_dir().with_file_name("frappe-tools")
}

fn frappe_tools_on() -> bool {
    frappe_tools_flag().exists()
}

#[tauri::command]
fn set_frappe_tools(on: bool) {
    if on == frappe_tools_on() {
        return;
    }
    let flag = frappe_tools_flag();
    if on {
        if let Some(dir) = flag.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if std::fs::write(&flag, "").is_ok() {
            install_bundled_skills();
        }
    } else {
        let _ = std::fs::remove_file(&flag);
    }
}

pub fn run() {
    #[cfg(windows)]
    if std::env::var_os("HOME").is_none() {
        if let Some(p) = std::env::var_os("USERPROFILE") {
            std::env::set_var("HOME", p);
        }
    }
    local_cli::fix_path();
    install_bundled_skills();
    tauri::Builder::default()
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .manage(browser::BrowserState::default())
        .manage(ChatCancel::default())
        .manage(ChatInterrupt::default())
        .manage(ClaudeState::default())
        .manage(AskReplies::default())
        .manage(browser_pane::PaneState::default())
        .manage(bridge::BridgeState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            peers::peers_list,
            peers::peer_send,
            read_file,
            write_file,
            notify,
            codex_chat,
            codex_models,
            codex_interrupt,
            local_cli::cli_status,
            local_cli::cli_login,
            local_cli::cli_login_terminal,
            local_cli::cli_install_terminal,
            local_cli::cli_set_path,
            local_cli::codex_check,
            bridge_runs,
            bridge_cancel,
            bridge_dismiss,
            bridge_run,
            save_attachment,
            load_attachment,
            list_claude_skills,
            set_frappe_tools,
            claude_models,
            read_claude_skill,
            delete_attachments,
            list_dir,
            list_tree,
            search_files,
            which_command,
            run_command,
            fetch_url,
            web_search,
            save_routine_state,
            take_routine_results,
            stream_chat,
            cancel_chat,
            test_connection,
            claude_code,
            claude_close,
            claude_interrupt,
            agent_reply,
            import_frappe_credentials,
            open_external,
            dictation_start,
            dictation_feed,
            dictation_stop,
            open_privacy_settings,
            quick_complete,
            claude_title,
            review_runs,
            keep_awake,
            updater::update_now,
            updater::update_status,
            load_conversations,
            save_conversations,
            review_request,
            review_shots,
            fr_profiles,
            fr_login_terminal,
            complete_once,
            git_pr,
            pr_meta,
            pr_auto_merge,
            bridge::bridge_info,
            bridge::bridge_sync,
            bridge::bridge_set_skills,
            bridge::bridge_set_repro_root,
            browser::browser_open,
            browser::browser_read,
            browser::browser_click,
            browser::browser_type,
            browser::browser_screenshot,
            browser::browser_close,
            agent_browser::agent_browser_open,
            claude_mcp_servers,
            app_update,
            app_version_info,
            agent_browser::media_allow,
            agent_browser::media_reveal,
            browser_pane::pane_snapshot,
            browser_pane::pane_click,
            browser_pane::pane_type,
            browser_pane::pane_key,
            browser_pane::pane_scroll,
            browser_pane::pane_navigate,
            agent_browser::agent_browser_status,
            agent_browser::agent_browser_mcp
        ])
        .setup(|app| {
            children::sweep();
            #[cfg(unix)]
            tauri::async_runtime::spawn(async {
                use tokio::signal::unix::{signal, SignalKind};
                let (Ok(mut int), Ok(mut term), Ok(mut hup)) =
                    (signal(SignalKind::interrupt()), signal(SignalKind::terminate()), signal(SignalKind::hangup()))
                else {
                    return;
                };
                tokio::select! {
                    _ = int.recv() => {}
                    _ = term.recv() => {}
                    _ = hup.recv() => {}
                }
                agent_browser::stop_headless();
                children::kill_all();
                std::process::exit(0);
            });
            if !std::env::args().any(|a| a == "--background") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                }
            }
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                tauri::async_runtime::spawn(async move {
                    loop {
                        run_due_routines(&dir).await;
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    }
                });
            }
            let ticker = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                    let _ = ticker.emit("alter://tick", ());
                }
            });
            bridge::start(app.handle().clone());
            peers::start(app.handle().clone());
            updater::start(app.handle().clone());
            agent_browser::start_reaper(app.handle().clone());

            let show = MenuItem::with_id(app, "show", "Show Alter", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Alter — running in background")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // Global hotkey (⌘⇧Space) toggles Alter from anywhere.
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
            let toggle = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::Space);
            let registered = app.global_shortcut().on_shortcut(toggle, |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(w) = app.get_webview_window("main") {
                        let up = w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false);
                        if up {
                            let _ = w.hide();
                        } else {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                }
            });
            #[cfg(target_os = "macos")]
            let () = registered?;
            #[cfg(not(target_os = "macos"))]
            let _ = registered;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Warm chat processes die with the app through kill_on_drop, but bridge
            // agents are spawned into their own process group, so they outlive it
            // unless we take them down here.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                bridge::kill_all_agents(app);
                peers::stop();
                agent_browser::stop_headless();
                children::kill_all();
                updater::install_on_exit();
            }
        });
}
