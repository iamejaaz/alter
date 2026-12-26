use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::{watch, Notify};

const EVENT: &str = "alter://app-signin";
const LIMIT: Duration = Duration::from_secs(5 * 60);
const ANSWER: Duration = Duration::from_secs(45);
const UNREACHABLE: &str = "The app did not answer. Check your internet connection and try again.";
const UNFINISHED: &str = "The sign in was not approved or did not finish. Try again and approve it in the browser.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Agent {
    Claude,
    Codex,
}

impl Agent {
    fn name(self) -> &'static str {
        match self {
            Agent::Claude => "Claude Code",
            Agent::Codex => "Codex",
        }
    }

    fn update(self) -> &'static str {
        match self {
            Agent::Claude => "run claude update in Terminal",
            Agent::Codex => "update Codex or the ChatGPT app",
        }
    }

    fn too_old(self) -> String {
        format!("This version of {} cannot sign in to apps. First {}, then try again.", self.name(), self.update())
    }

    fn silent(self) -> String {
        format!("{} did not answer. Check your internet connection and try again. If that does not help, {}.", self.name(), self.update())
    }

    fn closed(self) -> String {
        format!("{} stopped before it finished. Try again.", self.name())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub(crate) agent: Agent,
    pub(crate) alter_profile: crate::profiles::Profile,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Checking,
    Waiting,
    Connected,
    SignedOut,
    NotInstalled,
    Error,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSignin {
    app: String,
    #[serde(flatten)]
    login: Login,
    state: State,
    message: String,
    signed_in: bool,
}

struct Job {
    cancel: Arc<Notify>,
    done: watch::Receiver<()>,
}

struct Row {
    state: State,
    message: String,
    changes: u64,
    job: Option<Job>,
}

#[derive(Default)]
pub struct AppSignins {
    rows: Mutex<HashMap<(String, Login), Row>>,
    checks: Mutex<HashSet<(Login, String)>>,
}

impl AppSignins {
    fn with_row<T>(&self, app: &str, login: Login, change: impl FnOnce(&mut Row) -> T) -> T {
        let mut rows = self.rows.lock().unwrap_or_else(|e| e.into_inner());
        change(rows.entry((app.to_string(), login)).or_insert(Row { state: State::Checking, message: String::new(), changes: 0, job: None }))
    }
}

fn tell<R: Runtime>(app: &AppHandle<R>, name: &str, login: Login, state: State, message: String, signed_in: bool) {
    let _ = app.emit(EVENT, AppSignin { app: name.to_string(), login, state, message, signed_in });
}

fn set<R: Runtime>(app: &AppHandle<R>, name: &str, login: Login, state: State, message: String, signed_in: bool) {
    app.state::<AppSignins>().with_row(name, login, |row| {
        row.state = state;
        row.message = message.clone();
        row.changes += 1;
        row.job = None;
    });
    tell(app, name, login, state, message, signed_in);
}

fn only_app(mcp: &Value) -> Result<String, String> {
    let servers = mcp.as_object().filter(|servers| servers.len() == 1).ok_or("Choose one app.")?;
    let (name, server) = servers.iter().next().ok_or("Choose one app.")?;
    crate::external_url(server["url"].as_str().unwrap_or_default())?;
    Ok(name.clone())
}

struct Running {
    agent: Agent,
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    lines: tokio::sync::mpsc::UnboundedReceiver<String>,
    asked: u64,
}

#[derive(Debug, PartialEq)]
enum Reply {
    Done(Value),
    Refused(String),
    Unknown,
}

fn reply(agent: Agent, line: &Value, id: u64) -> Option<Reply> {
    let (error, result) = match agent {
        Agent::Claude => {
            let response = &line["response"];
            if line["type"] != "control_response" || response["request_id"] != id.to_string() {
                return None;
            }
            (if response["subtype"] == "error" { &response["error"] } else { &Value::Null }, &response["response"])
        }
        Agent::Codex => {
            if line.get("method").is_some() || line["id"] != id {
                return None;
            }
            (&line["error"]["message"], &line["result"])
        }
    };
    let Some(error) = error.as_str() else { return Some(Reply::Done(result.clone())) };
    let old = error.contains("Unsupported control request") || error.contains("unknown variant") || error.contains("ethod not found");
    Some(if old { Reply::Unknown } else { Reply::Refused(error.to_string()) })
}

fn claude_state(status: &Value, app: &str) -> Option<State> {
    let server = status["mcpServers"].as_array().into_iter().flatten().find(|server| server["name"] == app);
    match server.and_then(|server| server["status"].as_str()) {
        Some("pending") => None,
        Some("connected") => Some(State::Connected),
        Some("needs-auth") => Some(State::SignedOut),
        _ => Some(State::Error),
    }
}

fn codex_state(status: &Value, app: &str) -> State {
    let key = crate::agent_browser::codex_key(app);
    let server = status["data"].as_array().into_iter().flatten().find(|server| server["name"] == key.as_str());
    let Some(server) = server else { return State::Error };
    match server["authStatus"].as_str() {
        Some("notLoggedIn") => State::SignedOut,
        Some("oAuth" | "bearerToken") if server["toolsError"].is_null() => State::Connected,
        _ => State::Error,
    }
}

fn codex_refused(error: &str) -> String {
    if let Some(name) = error.split_once("not supported for stdio").and_then(|(_, rest)| rest.split('`').find_map(|part| part.strip_prefix("mcp_servers."))) {
        return format!("Codex already has its own server named {name}, so Codex chats cannot start. Click Disconnect for the app with that name, then connect it again.");
    }
    if error.contains("failed to load configuration") {
        return "Codex could not read its settings. Fix config.toml in the Codex folder, then try again.".into();
    }
    UNREACHABLE.into()
}

fn program(login: Login) -> Result<std::process::Command, String> {
    let kind = if login.agent == Agent::Codex { "codex" } else { "claude" };
    let bin = crate::local_cli::profile_binary(kind, true.into()).ok_or_else(|| format!("{} is not installed.", login.agent.name()))?;
    let mut cmd = crate::own_group(crate::agent_cmd(bin));
    crate::local_cli::apply_cli_profile(&mut cmd, kind, login.alter_profile)?;
    cmd.current_dir(crate::data_dir());
    Ok(cmd)
}

fn codex_servers(mcp: &Value) -> Vec<String> {
    crate::agent_browser::codex_overrides(&Some(mcp.clone())).into_iter().flat_map(|o| ["-c".into(), o]).collect()
}

fn spawn(mut cmd: tokio::process::Command, agent: Agent) -> Result<tokio::process::Child, String> {
    let child = cmd.kill_on_drop(true).spawn().map_err(|_| format!("Could not start {}.", agent.name()))?;
    if let Some(pid) = child.id() {
        crate::children::track(pid);
    }
    Ok(child)
}

impl Running {
    async fn start(login: Login, mcp: &Value) -> Result<Self, String> {
        let servers = mcp.clone();
        let cmd = tauri::async_runtime::spawn_blocking(move || {
            let mut cmd = program(login)?;
            if login.agent == Agent::Claude {
                cmd.args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
                    .args(["--setting-sources", "user", "--settings", r#"{"disableAllHooks":true,"fastMode":true}"#, "--strict-mcp-config"]);
                if servers.as_object().is_some_and(|servers| !servers.is_empty()) {
                    let config = crate::agent_browser::claude_config(&Some(servers)).ok_or("Could not prepare the sign in.")?;
                    cmd.arg("--mcp-config").arg(config);
                }
            } else {
                cmd.args(["app-server", "-c", "features.plugins=false", "-c", "features.apps=false"]).args(codex_servers(&servers));
            }
            Ok::<_, String>(cmd)
        }).await.map_err(|e| e.to_string())??;
        let mut cmd = tokio::process::Command::from(cmd);
        cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
        let mut child = spawn(cmd, login.agent)?;
        let stdin = child.stdin.take().ok_or_else(|| login.agent.closed())?;
        let lines = crate::read_lines(child.stdout.take().ok_or_else(|| login.agent.closed())?, Default::default());
        Ok(Self { agent: login.agent, child, stdin, lines, asked: 0 })
    }

    async fn send(&mut self, message: Value) -> Result<(), String> {
        crate::codex_send(&mut self.stdin, message).await.map_err(|_| self.agent.closed())
    }

    async fn next(&mut self) -> Result<Value, String> {
        loop {
            let line = self.lines.recv().await.ok_or_else(|| self.agent.closed())?;
            if let Ok(line) = serde_json::from_str(&line) {
                return Ok(line);
            }
        }
    }

    async fn ask(&mut self, method: &str, params: Value) -> Result<Result<Value, String>, String> {
        self.asked += 1;
        let id = self.asked;
        let message = match self.agent {
            Agent::Claude => {
                let mut request = params;
                request["subtype"] = method.into();
                json!({ "type": "control_request", "request_id": id.to_string(), "request": request })
            }
            Agent::Codex => json!({ "id": id, "method": method, "params": params }),
        };
        self.send(message).await?;
        let answer = async {
            loop {
                if let Some(reply) = reply(self.agent, &self.next().await?, id) {
                    return Ok(reply);
                }
            }
        };
        match tokio::time::timeout(ANSWER, answer).await {
            Ok(Ok(Reply::Done(result))) => Ok(Ok(result)),
            Ok(Ok(Reply::Refused(error))) => Ok(Err(error)),
            Ok(Ok(Reply::Unknown)) => Err(self.agent.too_old()),
            Err(_) => Err(self.agent.silent()),
            Ok(Err(closed)) => Err(closed),
        }
    }

    async fn greet(&mut self) -> Result<(), String> {
        if self.agent == Agent::Codex {
            let client = json!({ "clientInfo": { "name": "alter", "title": "Alter", "version": env!("CARGO_PKG_VERSION") } });
            self.ask("initialize", client).await?.map_err(|_| self.agent.closed())?;
            self.send(json!({ "method": "initialized" })).await?;
        }
        Ok(())
    }

    async fn states(&mut self, apps: &[String]) -> Result<Vec<State>, String> {
        self.greet().await?;
        if self.agent == Agent::Codex {
            let mut states = Vec::new();
            for app in apps {
                let one = json!({ "detail": "toolsAndAuthOnly", "serverName": crate::agent_browser::codex_key(app) });
                let status = self.ask("mcpServerStatus/list", one).await?.map_err(|error| codex_refused(&error))?;
                states.push(codex_state(&status, app));
            }
            return Ok(states);
        }
        let started = Instant::now();
        loop {
            let status = self.ask("mcp_status", json!({})).await?.map_err(|_| UNREACHABLE)?;
            let states: Vec<Option<State>> = apps.iter().map(|app| claude_state(&status, app)).collect();
            if states.iter().all(Option::is_some) || started.elapsed() > ANSWER {
                return Ok(states.into_iter().map(|state| state.unwrap_or(State::Error)).collect());
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }

    async fn sign_in(&mut self, app: &str, open: impl Fn(String) -> Result<(), String>) -> Result<(), String> {
        if self.states(&[app.to_string()]).await? == [State::Connected] {
            return Ok(());
        }
        if self.agent == Agent::Codex {
            let app = crate::agent_browser::codex_key(app);
            let login = json!({ "name": app, "timeoutSecs": LIMIT.as_secs() });
            let login = self.ask("mcpServer/oauth/login", login).await?.map_err(|error| codex_refused(&error))?;
            open(login["authorizationUrl"].as_str().ok_or(UNREACHABLE)?.to_string())?;
            loop {
                let line = self.next().await?;
                if line["method"] == "mcpServer/oauthLogin/completed" && line["params"]["name"] == app.as_str() {
                    return if line["params"]["success"] == true { Ok(()) } else { Err(UNFINISHED.into()) };
                }
            }
        }
        let login = self.ask("mcp_authenticate", json!({ "serverName": app })).await?.map_err(|_| UNREACHABLE)?;
        if let Some(url) = login["authUrl"].as_str() {
            open(url.to_string())?;
        }
        let mut ended: Option<Instant> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let status = self.ask("mcp_status", json!({})).await?.map_err(|_| UNREACHABLE)?;
            let state = claude_state(&status, app);
            if state == Some(State::Connected) {
                return Ok(());
            }
            if let Some(ended) = ended {
                let waited = ended.elapsed();
                if waited > ANSWER || (state.is_some() && waited > Duration::from_secs(3)) {
                    return Err(if state == Some(State::SignedOut) { UNFINISHED } else { UNREACHABLE }.into());
                }
            } else {
                let probe = json!({ "serverName": app, "callbackUrl": "http://localhost/" });
                if self.ask("mcp_oauth_callback_url", probe).await?.is_err_and(|error| error.contains("No active OAuth flow")) {
                    ended = Some(Instant::now());
                }
            }
        }
    }
}

pub(crate) async fn ask_once(login: Login, method: &str, params: Value) -> Result<Value, String> {
    let mut running = Running::start(login, &json!({})).await?;
    let answer = async {
        running.greet().await?;
        running.ask(method, params).await?
    }.await;
    crate::stop_group(&mut running.child).await;
    answer
}

async fn check<R: Runtime>(app: &AppHandle<R>, login: Login, mcp: &Value, seen: Vec<(String, u64)>) {
    let installed = tauri::async_runtime::spawn_blocking(move || program(login).is_ok()).await.unwrap_or(false);
    let names: Vec<String> = seen.iter().map(|(name, _)| name.clone()).collect();
    let found = if !installed {
        Ok(vec![State::NotInstalled; names.len()])
    } else {
        match Running::start(login, mcp).await {
            Ok(mut running) => {
                let found = running.states(&names).await;
                crate::stop_group(&mut running.child).await;
                found
            }
            Err(error) => Err(error),
        }
    };
    for (at, (name, changes)) in seen.into_iter().enumerate() {
        let (state, message) = match &found {
            Ok(states) if states[at] == State::Error => (State::Error, UNREACHABLE.to_string()),
            Ok(states) => (states[at], String::new()),
            Err(error) => (State::Error, error.clone()),
        };
        let current = app.state::<AppSignins>().with_row(&name, login, |row| {
            let current = row.changes == changes;
            if current {
                (row.state, row.message) = (state, message.clone());
            }
            current
        });
        if current {
            tell(app, &name, login, state, message, false);
        }
    }
}

fn states<R: Runtime>(app: &AppHandle<R>, mcp: Value, logins: Vec<Login>) -> Result<Vec<AppSignin>, String> {
    let servers = mcp.as_object().cloned().unwrap_or_default();
    for server in servers.values() {
        crate::external_url(server["url"].as_str().unwrap_or_default())?;
    }
    let signins = app.state::<AppSignins>();
    let mut out = Vec::new();
    for login in logins {
        let mut seen = Vec::new();
        for name in servers.keys() {
            let (state, message, changes) = signins.with_row(name, login, |row| (row.state, row.message.clone(), row.changes));
            out.push(AppSignin { app: name.clone(), login, state, message, signed_in: false });
            if state != State::Waiting {
                seen.push((name.clone(), changes));
            }
        }
        let key = (login, mcp.to_string());
        if seen.is_empty() || !signins.checks.lock().unwrap_or_else(|e| e.into_inner()).insert(key.clone()) {
            continue;
        }
        let (app, mcp) = (app.clone(), mcp.clone());
        tauri::async_runtime::spawn(async move {
            check(&app, login, &mcp, seen).await;
            app.state::<AppSignins>().checks.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
        });
    }
    Ok(out)
}

fn start<R: Runtime>(app: &AppHandle<R>, mcp: Value, login: Login, limit: Duration, open: fn(String) -> Result<(), String>) -> Result<(), String> {
    let name = only_app(&mcp)?;
    let cancel = Arc::new(Notify::new());
    let (running, done) = watch::channel(());
    let fresh = app.state::<AppSignins>().with_row(&name, login, |row| {
        if row.job.is_some() {
            return false;
        }
        row.state = State::Waiting;
        row.message.clear();
        row.changes += 1;
        row.job = Some(Job { cancel: cancel.clone(), done });
        true
    });
    if !fresh {
        return Ok(());
    }
    tell(app, &name, login, State::Waiting, String::new(), false);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _running = running;
        let ended = match Running::start(login, &mcp).await {
            Ok(mut agent) => {
                let ended = tokio::select! {
                    biased;
                    _ = cancel.notified() => None,
                    ended = tokio::time::timeout(limit, agent.sign_in(&name, open)) => {
                        Some(ended.unwrap_or_else(|_| Err("The sign in took too long and was stopped. Try again.".into())))
                    }
                };
                crate::stop_group(&mut agent.child).await;
                ended
            }
            Err(error) => Some(Err(error)),
        };
        match ended {
            Some(Ok(())) => {
                app.state::<crate::ClaudeState>().app_signins_changed(login.agent == Agent::Codex, login.alter_profile);
                set(&app, &name, login, State::Connected, String::new(), true);
            }
            Some(Err(error)) => set(&app, &name, login, State::Error, error, false),
            None => set(&app, &name, login, State::SignedOut, String::new(), false),
        }
    });
    Ok(())
}

async fn cancel<R: Runtime>(app: &AppHandle<R>, name: &str, login: Login) {
    let job = app.state::<AppSignins>().with_row(name, login, |row| row.job.as_ref().map(|job| (job.cancel.clone(), job.done.clone())));
    if let Some((cancel, mut done)) = job {
        cancel.notify_one();
        while done.changed().await.is_ok() {}
    }
}

async fn sign_out<R: Runtime>(app: &AppHandle<R>, mcp: Value, login: Login) -> Result<(), String> {
    let name = only_app(&mcp)?;
    cancel(app, &name, login).await;
    let failed = || format!("Could not sign out of this app in {}. Try again.", login.agent.name());
    if login.agent == Agent::Codex {
        let mut cmd = tauri::async_runtime::spawn_blocking(move || program(login)).await.map_err(|e| e.to_string())??;
        cmd.args(["mcp", "logout", &crate::agent_browser::codex_key(&name)]).args(codex_servers(&mcp));
        let mut cmd = tokio::process::Command::from(cmd);
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        let ended = crate::output_within(spawn(cmd, login.agent)?, ANSWER.as_secs()).await;
        ended.and_then(Result::ok).filter(|out| out.status.success()).ok_or_else(failed)?;
    } else {
        let mut running = Running::start(login, &mcp).await?;
        let cleared = running.ask("mcp_clear_auth", json!({ "serverName": name })).await;
        crate::stop_group(&mut running.child).await;
        cleared?.map_err(|_| failed())?;
    }
    app.state::<crate::ClaudeState>().app_signins_changed(login.agent == Agent::Codex, login.alter_profile);
    if app.state::<AppSignins>().with_row(&name, login, |row| row.job.is_none()) {
        set(app, &name, login, State::SignedOut, String::new(), false);
    }
    Ok(())
}

#[tauri::command]
pub fn codex_config_servers() -> Vec<Value> {
    let homes = std::iter::once(crate::codex_home(&std::process::Command::new("codex"))).chain(crate::profiles::folders("codex"));
    let configs = homes.filter_map(|home| std::fs::read_to_string(home.join("config.toml")).ok()?.parse::<toml::Table>().ok());
    configs.flat_map(|config| named_servers(&config)).collect()
}

fn named_servers(config: &toml::Table) -> Vec<Value> {
    let servers = config.get("mcp_servers").and_then(|servers| servers.as_table());
    servers.into_iter().flatten().map(|(name, server)| {
        let on = server.get("enabled").and_then(|on| on.as_bool()) != Some(false);
        json!({ "name": name, "url": server.get("url").and_then(|url| url.as_str()).filter(|_| on) })
    }).collect()
}

#[tauri::command]
pub fn app_signin_states(app: AppHandle, mcp: Value, logins: Vec<Login>) -> Result<Vec<AppSignin>, String> {
    states(&app, mcp, logins)
}

#[tauri::command]
pub fn app_signin_start(app: AppHandle, mcp: Value, login: Login) -> Result<(), String> {
    start(&app, mcp, login, LIMIT, crate::open_external)
}

#[tauri::command]
pub async fn app_signin_cancel(app: AppHandle, name: String, login: Login) {
    cancel(&app, &name, login).await;
}

#[tauri::command]
pub async fn app_signin_out(app: AppHandle, mcp: Value, login: Login) -> Result<(), String> {
    sign_out(&app, mcp, login).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replies_are_matched_and_old_programs_are_recognized() {
        let claude = |response: Value| reply(Agent::Claude, &json!({ "type": "control_response", "response": response }), 2);
        assert_eq!(claude(json!({ "request_id": "1", "subtype": "success" })), None);
        assert_eq!(claude(json!({ "request_id": "2", "subtype": "success", "response": { "a": 1 } })), Some(Reply::Done(json!({ "a": 1 }))));
        assert_eq!(claude(json!({ "request_id": "2", "subtype": "error", "error": "Server not found: x" })), Some(Reply::Refused("Server not found: x".into())));
        assert_eq!(claude(json!({ "request_id": "2", "subtype": "error", "error": "Unsupported control request subtype: mcp_authenticate" })), Some(Reply::Unknown));
        let codex = |line: Value| reply(Agent::Codex, &line, 2);
        assert_eq!(codex(json!({ "id": 2, "method": "item/tool/call" })), None);
        assert_eq!(codex(json!({ "id": 1, "result": {} })), None);
        assert_eq!(codex(json!({ "id": 2, "result": { "a": 1 } })), Some(Reply::Done(json!({ "a": 1 }))));
        assert_eq!(codex(json!({ "id": 2, "error": { "message": "HTTP 500" } })), Some(Reply::Refused("HTTP 500".into())));
        assert_eq!(codex(json!({ "id": 2, "error": { "message": "Invalid request: unknown variant `mcpServer/oauth/login`" } })), Some(Reply::Unknown));
    }

    #[test]
    fn only_a_working_sign_in_counts_as_connected() {
        for (status, state) in [("pending", None), ("connected", Some(State::Connected)), ("needs-auth", Some(State::SignedOut)), ("failed", Some(State::Error))] {
            assert_eq!(claude_state(&json!({ "mcpServers": [{ "name": "notion", "status": status }] }), "notion"), state);
        }
        assert_eq!(claude_state(&json!({ "mcpServers": [] }), "notion"), Some(State::Error));
        for (auth, error, state) in [
            ("oAuth", Value::Null, State::Connected),
            ("oAuth", json!("HTTP 500"), State::Error),
            ("notLoggedIn", json!("Auth required"), State::SignedOut),
            ("unknown", json!("HTTP request failed"), State::Error),
        ] {
            assert_eq!(codex_state(&json!({ "data": [{ "name": "notion", "authStatus": auth, "toolsError": error }] }), "notion"), state);
        }
    }

    #[test]
    fn a_name_that_codex_already_uses_is_found_and_explained() {
        let config = "[mcp_servers.linear]\ncommand = \"npx\"\n[mcp_servers.notion]\nurl = \"https://example.com/mcp\"\n[mcp_servers.off]\nurl = \"https://example.com/off\"\nenabled = false\n";
        assert_eq!(named_servers(&config.parse().unwrap()), [
            json!({ "name": "linear", "url": null }),
            json!({ "name": "notion", "url": "https://example.com/mcp" }),
            json!({ "name": "off", "url": null }),
        ]);
        assert!(codex_refused("failed to load configuration: url is not supported for stdio\nin `mcp_servers.linear`\n").contains("server named linear,"));
        assert!(codex_refused("failed to load configuration: expected a table").contains("config.toml"));
        assert_eq!(codex_refused("HTTP 500"), UNREACHABLE);
    }

    #[test]
    fn an_app_needs_one_web_address() {
        let app = |url: &str| only_app(&json!({ "notion": { "type": "http", "url": url } }));
        assert_eq!(app("https://example.com/mcp"), Ok("notion".into()));
        for bad in ["", "file:///tmp/a", "javascript:alert(1)", "https://user:pass@example.com/mcp"] {
            assert!(app(bad).is_err(), "{bad}");
        }
        assert!(only_app(&json!({})).is_err());
        assert!(only_app(&json!({ "a": { "url": "https://example.com" }, "b": { "url": "https://example.com" } })).is_err());
    }
}
