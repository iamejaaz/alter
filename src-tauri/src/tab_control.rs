use std::collections::{HashMap, VecDeque};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::Manager;

struct Hub {
    queue: Mutex<VecDeque<serde_json::Value>>,
    queued: Condvar,
    results: Mutex<HashMap<String, serde_json::Value>>,
    answered: Condvar,
    last_poll: Mutex<Option<Instant>>,
}

fn hub() -> &'static Hub {
    static HUB: OnceLock<Hub> = OnceLock::new();
    HUB.get_or_init(|| Hub {
        queue: Mutex::new(VecDeque::new()),
        queued: Condvar::new(),
        results: Mutex::new(HashMap::new()),
        answered: Condvar::new(),
        last_poll: Mutex::new(None),
    })
}

static ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
const TURNED_OFF: &str = "Your browser is turned off in Alter > Settings > General.";

#[tauri::command]
pub fn tab_control_enabled(on: bool) {
    ENABLED.store(on, std::sync::atomic::Ordering::Relaxed);
    if !on {
        hub().queue.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

const NOT_CONNECTED: &str = "The Alter extension in the user's browser did not answer. Ask the user to open Brave (or Chrome) and turn on the Alter extension: Alter > Settings > Browser shows whether it is connected.";

pub fn connected() -> bool {
    hub().last_poll.lock().unwrap_or_else(|e| e.into_inner()).map(|t| t.elapsed() < Duration::from_secs(45)).unwrap_or(false)
}

pub fn next_command() -> serde_json::Value {
    let h = hub();
    *h.last_poll.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    let mut q = h.queue.lock().unwrap_or_else(|e| e.into_inner());
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(cmd) = q.pop_front() {
            return cmd;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return serde_json::json!({ "id": null });
        }
        q = h.queued.wait_timeout(q, left).unwrap_or_else(|e| e.into_inner()).0;
    }
}

pub fn put_result(body: &str) -> (u16, String) {
    let v: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return (400, r#"{"error":"bad json"}"#.into()),
    };
    let Some(id) = v["id"].as_str().map(str::to_string) else { return (400, r#"{"error":"missing id"}"#.into()) };
    let h = hub();
    h.results.lock().unwrap_or_else(|e| e.into_inner()).insert(id, v);
    h.answered.notify_all();
    (200, r#"{"ok":true}"#.into())
}

fn call(tool: &str, args: serde_json::Value, wait: Duration) -> Result<serde_json::Value, String> {
    let h = hub();
    let id = crate::bridge::gen_token();
    {
        let mut q = h.queue.lock().unwrap_or_else(|e| e.into_inner());
        if !ENABLED.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(TURNED_OFF.into());
        }
        q.push_back(serde_json::json!({ "id": id, "tool": tool, "args": args }));
        h.queued.notify_all();
    }
    let deadline = Instant::now() + wait + if connected() { Duration::ZERO } else { Duration::from_secs(35) };
    let mut results = h.results.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        if let Some(r) = results.remove(&id) {
            return if r["ok"].as_bool().unwrap_or(false) { Ok(r["result"].clone()) } else { Err(r["error"].as_str().unwrap_or("The browser action failed.").to_string()) };
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            drop(results);
            h.queue.lock().unwrap_or_else(|e| e.into_inner()).retain(|c| c["id"].as_str() != Some(id.as_str()));
            return Err(if connected() { "The browser took too long to answer.".into() } else { NOT_CONNECTED.into() });
        }
        results = h.answered.wait_timeout(results, left).unwrap_or_else(|e| e.into_inner()).0;
    }
}

fn prop(kind: &str, desc: &str) -> serde_json::Value {
    serde_json::json!({ "type": kind, "description": desc })
}

fn tools() -> serde_json::Value {
    let tab = prop("number", "Tab id from tabs_list. Leave out to use the tab you used last.");
    let tool = |name: &str, desc: &str, props: serde_json::Value, required: &[&str]| {
        serde_json::json!({ "name": name, "description": desc, "inputSchema": { "type": "object", "properties": props, "required": required } })
    };
    serde_json::json!([
        tool("tabs_list", "List the tabs in the user's own browser that Alter may use: tabs in the Alter tab group, which the user shared or you opened. These tabs carry the user's real sign-ins. Call this first.", serde_json::json!({}), &[]),
        tool("tab_open", "Open a URL in a new tab in the user's own browser (inside the Alter tab group) and return the page snapshot. Use this for any site the user is signed in to.", serde_json::json!({ "url": prop("string", "Full URL") }), &["url"]),
        tool("navigate", "Go to a URL in a tab, or pass \"back\" or \"forward\". Returns the page snapshot.", serde_json::json!({ "url": prop("string", "Full URL, \"back\" or \"forward\""), "tab": tab }), &["url"]),
        tool("read_page", "Read the page as an accessibility snapshot: text plus interactive elements, each with a [ref] number to use with click and type. Read again after the page changes.", serde_json::json!({ "tab": tab }), &[]),
        tool("click", "Click an element by its [ref] from the latest read_page.", serde_json::json!({ "ref": prop("number", "Element ref"), "tab": tab }), &["ref"]),
        tool("type", "Type text into an input, text area or editor. Give ref to focus it first. clear replaces what is there. submit presses Enter afterwards.", serde_json::json!({ "ref": prop("number", "Element ref"), "text": prop("string", "Text to type"), "clear": prop("boolean", "Replace existing text"), "submit": prop("boolean", "Press Enter after typing"), "tab": tab }), &["text"]),
        tool("press_key", "Press a key in the focused element, such as Enter, Tab, Escape, ArrowDown or Backspace.", serde_json::json!({ "key": prop("string", "Key name"), "tab": tab }), &["key"]),
        tool("scroll", "Scroll the page up or down by about one screen.", serde_json::json!({ "direction": prop("string", "up or down"), "tab": tab }), &["direction"]),
        tool("screenshot", "Take a screenshot of the visible part of a tab.", serde_json::json!({ "tab": tab }), &[]),
        tool("wait", "Wait up to 10 seconds for the page to update, then return the snapshot.", serde_json::json!({ "seconds": prop("number", "Seconds, at most 10"), "tab": tab }), &[]),
    ])
}

fn tool_result(out: Result<serde_json::Value, String>) -> serde_json::Value {
    match out {
        Ok(v) => {
            let mut content = Vec::new();
            if let Some(text) = v["text"].as_str() {
                content.push(serde_json::json!({ "type": "text", "text": text }));
            }
            if let Some(img) = v["image"].as_str() {
                content.push(serde_json::json!({ "type": "image", "data": img, "mimeType": "image/jpeg" }));
            }
            if content.is_empty() {
                content.push(serde_json::json!({ "type": "text", "text": v.to_string() }));
            }
            serde_json::json!({ "content": content })
        }
        Err(e) => serde_json::json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
    }
}

pub fn mcp(body: &str) -> (u16, String) {
    let req: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return (400, r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}"#.into()),
    };
    let Some(id) = req.get("id").cloned() else { return (202, String::new()) };
    let method = req["method"].as_str().unwrap_or("");
    let result = match method {
        "initialize" => serde_json::json!({
            "protocolVersion": req["params"]["protocolVersion"].as_str().unwrap_or("2025-03-26"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "alter-tabs", "version": "1.0.0" },
            "instructions": "These tools drive tabs in the user's own browser, where they are signed in. Prefer them over any separate automated browser for sites that need the user's login. Never type passwords or payment details; ask the user to do that."
        }),
        "ping" => serde_json::json!({}),
        "tools/list" => serde_json::json!({ "tools": tools() }),
        "tools/call" => {
            let name = req["params"]["name"].as_str().unwrap_or("").to_string();
            let args = req["params"]["arguments"].clone();
            let wait = if name == "wait" { 15 } else { 45 };
            tool_result(call(&name, if args.is_null() { serde_json::json!({}) } else { args }, Duration::from_secs(wait)))
        }
        _ => return (200, serde_json::json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } }).to_string()),
    };
    (200, serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string())
}

#[tauri::command]
pub fn tab_control_mcp(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let token = app.try_state::<crate::bridge::BridgeState>().filter(|s| s.listening.load(std::sync::atomic::Ordering::Acquire)).map(|s| s.token.lock().unwrap_or_else(|e| e.into_inner()).clone()).unwrap_or_default();
    if token.is_empty() {
        return Err("The Alter bridge is not running.".into());
    }
    Ok(serde_json::json!({
        "type": "http",
        "url": format!("http://127.0.0.1:{}/mcp", crate::bridge::BRIDGE_PORT),
        "headers": { "Authorization": format!("Bearer {token}") },
    }))
}

#[tauri::command]
pub fn tab_control_status() -> serde_json::Value {
    serde_json::json!({ "connected": connected() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notifications_get_no_body_and_tools_are_listed() {
        assert_eq!(mcp(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, 202);
        let (code, body) = mcp(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
        assert_eq!(code, 200);
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert!(v["result"]["tools"].as_array().unwrap().iter().any(|t| t["name"] == "read_page"));
    }

    #[test]
    fn a_command_reaches_the_extension_and_its_answer_returns() {
        let worker = std::thread::spawn(|| {
            let cmd = next_command();
            assert_eq!(cmd["tool"], "tabs_list");
            put_result(&serde_json::json!({ "id": cmd["id"], "ok": true, "result": { "text": "1 tab" } }).to_string());
        });
        let out = call("tabs_list", serde_json::json!({}), Duration::from_secs(5)).unwrap();
        worker.join().unwrap();
        assert_eq!(out["text"], "1 tab");
        tab_control_enabled(false);
        assert_eq!(call("tabs_list", serde_json::json!({}), Duration::from_secs(5)).unwrap_err(), TURNED_OFF);
        assert!(hub().queue.lock().unwrap().is_empty());
        tab_control_enabled(true);
    }
}
