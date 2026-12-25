use crate::local_cli::{claude_bin, find, shell_path_arg};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::Manager;

#[derive(Debug, PartialEq)]
enum Origin {
    Cask(String),
    Formula(String),
    Npm(Option<PathBuf>),
    App(String),
    Own,
}

fn origin(bin: &Path) -> Origin {
    let real = bin.canonicalize().unwrap_or_else(|_| bin.to_path_buf());
    let parts: Vec<String> = real.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    let after = |name: &str| parts.iter().position(|p| p == name).and_then(|i| parts.get(i + 1)).cloned();
    if let Some(token) = after("Caskroom") {
        return Origin::Cask(token);
    }
    if let Some(token) = after("Cellar") {
        return Origin::Formula(token);
    }
    if parts.windows(2).any(|p| p[0] == "Claude" && p[1] == "claude-code") {
        return Origin::App("Claude".into());
    }
    if let Some(app) = parts.iter().find_map(|p| p.strip_suffix(".app")) {
        return Origin::App(app.into());
    }
    let packages = ["@openai/codex", "@anthropic-ai/claude-code"];
    if let Some(root) = real.ancestors().find(|d| d.ends_with("lib/node_modules") && packages.iter().any(|p| real.starts_with(d.join(p)))) {
        return Origin::Npm(root.ancestors().nth(2).map(Path::to_path_buf));
    }
    if cfg!(windows) && bin.parent().is_some_and(|d| packages.iter().any(|p| d.join("node_modules").join(p).is_dir())) {
        return Origin::Npm(None);
    }
    Origin::Own
}

fn target(name: &str) -> Option<PathBuf> {
    if name != "claude" {
        return find(name);
    }
    let used = claude_bin();
    if matches!(origin(&used), Origin::App(_)) {
        return find("claude").filter(|p| !matches!(origin(p), Origin::App(_))).or(Some(used));
    }
    used.is_file().then_some(used)
}

fn command(name: &str, bin: &Path, from: &Origin, tool: impl Fn(&str) -> Option<PathBuf>) -> Result<String, String> {
    let label = label(name);
    match from {
        Origin::Cask(token) | Origin::Formula(token) => {
            let brew = tool("brew").ok_or("Homebrew was not found.")?;
            let kind = if matches!(from, Origin::Cask(_)) { " --cask" } else { "" };
            Ok(format!("{} upgrade{kind} {token}", shell_path_arg(&brew)))
        }
        Origin::App(app) => Err(format!("This copy of {label} is part of the {app} app and updates with it.")),
        _ if name == "claude" => Ok(format!("{} update", shell_path_arg(bin))),
        Origin::Npm(prefix) => {
            let own = prefix.as_ref().map(|p| p.join("bin/npm")).filter(|p| p.is_file());
            let npm = own.or_else(|| tool("npm")).ok_or("npm was not found.")?;
            let place = prefix.as_ref().map(|p| format!(" --prefix {}", shell_path_arg(p))).unwrap_or_default();
            Ok(format!("{} install -g{place} @openai/codex@latest", shell_path_arg(&npm)))
        }
        Origin::Own if updates_itself(bin) => Ok(format!("{} update", shell_path_arg(bin))),
        Origin::Own => Err(format!("Alter can't tell how {label} was installed. Update it the way you installed it.")),
    }
}

fn updates_itself(bin: &Path) -> bool {
    crate::run_within(std::process::Command::new(bin).args(["update", "--help"]), 10)
        .is_ok_and(|out| out.status.success() && String::from_utf8_lossy(&out.stdout).contains("codex update"))
}

pub fn update_command(name: &str) -> Result<Option<String>, String> {
    target(name).map(|bin| command(name, &bin, &origin(&bin), find)).transpose()
}

fn label(name: &str) -> &'static str {
    if name == "claude" { "Claude Code" } else { "Codex" }
}

fn number(text: &str) -> Option<String> {
    text.split_whitespace().find_map(|word| {
        let word = word.trim_start_matches('v').split(['-', '+']).next()?;
        (word.split('.').count() == 3 && word.split('.').all(|part| part.parse::<u32>().is_ok())).then(|| word.to_string())
    })
}

fn newer(latest: &str, installed: &str) -> bool {
    let parts = |v: &str| v.split('.').map(|part| part.parse::<u32>().unwrap_or(0)).collect::<Vec<_>>();
    parts(latest) > parts(installed)
}

fn installed(name: &str) -> Option<String> {
    let bin = if name == "claude" { claude_bin() } else { find(name)? };
    let out = crate::run_within(std::process::Command::new(bin).arg("--version"), 10).ok()?;
    number(&String::from_utf8_lossy(&out.stdout))
}

fn source(name: &str, from: &Origin) -> String {
    match from {
        Origin::Cask(token) => format!("https://formulae.brew.sh/api/cask/{token}.json"),
        Origin::Formula(token) => format!("https://formulae.brew.sh/api/formula/{token}.json"),
        _ if name == "claude" => {
            let settings = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default().join(".claude/settings.json");
            let stable = std::fs::read_to_string(settings).ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .is_some_and(|v| v["autoUpdatesChannel"] == "stable");
            format!("https://registry.npmjs.org/@anthropic-ai%2Fclaude-code/{}", if stable { "stable" } else { "latest" })
        }
        _ => "https://registry.npmjs.org/@openai%2Fcodex/latest".into(),
    }
}

static LATEST: Mutex<Option<HashMap<String, (SystemTime, String)>>> = Mutex::new(None);

async fn latest(url: String) -> Option<String> {
    let known = LATEST.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|all| all.get(&url).cloned());
    if let Some((at, version)) = known {
        if at.elapsed().is_ok_and(|age| age < Duration::from_secs(86_400)) {
            return Some(version);
        }
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().ok()?;
    let body: serde_json::Value = client.get(&url).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
    let version = number(body["version"].as_str().or_else(|| body["versions"]["stable"].as_str())?)?;
    LATEST.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().insert(url, (SystemTime::now(), version.clone()));
    Some(version)
}

static UPDATING: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

pub fn updating(name: &str) -> bool {
    UPDATING.lock().unwrap_or_else(|e| e.into_inner()).contains(&name)
}

struct Hold(&'static str);

impl Hold {
    fn take(name: &'static str) -> Option<Self> {
        let mut all = UPDATING.lock().unwrap_or_else(|e| e.into_inner());
        (!all.contains(&name)).then(|| {
            all.push(name);
            Self(name)
        })
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        UPDATING.lock().unwrap_or_else(|e| e.into_inner()).retain(|name| *name != self.0);
    }
}

fn known(kind: &str) -> Result<&'static str, String> {
    match kind {
        "claude" => Ok("claude"),
        "codex" => Ok("codex"),
        _ => Err("Unknown agent.".into()),
    }
}

#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliVersion {
    installed: String,
    latest: Option<String>,
    outdated: bool,
    command: Option<String>,
    note: Option<String>,
    updating: bool,
}

#[tauri::command]
pub async fn cli_version(kind: String) -> Result<Option<CliVersion>, String> {
    let name = known(&kind)?;
    let local = tauri::async_runtime::spawn_blocking(move || {
        let bin = target(name)?;
        let from = origin(&bin);
        let plan = command(name, &bin, &from, find);
        Some((installed(name)?, source(name, &from), plan))
    }).await.map_err(|e| e.to_string())?;
    let Some((installed, url, plan)) = local else { return Ok(None) };
    let latest = latest(url).await;
    let (command, note) = match plan {
        Ok(command) => (Some(command), None),
        Err(note) => (None, Some(note)),
    };
    Ok(Some(CliVersion {
        outdated: latest.as_deref().is_some_and(|v| newer(v, &installed)),
        updating: updating(name),
        installed, latest, command, note,
    }))
}

#[derive(serde::Serialize)]
pub struct Outcome {
    state: &'static str,
    detail: String,
}

fn last_words(out: &std::process::Output) -> String {
    let text = [&out.stderr, &out.stdout].map(|b| String::from_utf8_lossy(b).trim().to_string()).into_iter().find(|t| !t.is_empty()).unwrap_or_default();
    let line = text.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    line.chars().take(300).collect()
}

#[tauri::command]
pub async fn cli_update(app: tauri::AppHandle, kind: String) -> Result<Outcome, String> {
    let name = known(&kind)?;
    let done = |state, detail: String| Ok(Outcome { state, detail });
    let Some(_hold) = Hold::take(name) else { return done("busy", format!("{} is already being updated.", label(name))) };
    let working = app.state::<crate::local_runs::Registry>().provider_running(name)
        || !app.state::<crate::bridge::BridgeState>().running.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
        || !app.state::<crate::ClaudeState>().close_idle(name == "codex").await;
    if working {
        return done("busy", format!("{} is working right now. Update it when that finishes.", label(name)));
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || crate::local_cli::install_in_terminal(kind, Some(true))).await.map_err(|e| e.to_string())??;
        done("terminal", String::new())
    }
    #[cfg(unix)]
    {
        let before = tauri::async_runtime::spawn_blocking(move || {
            update_command(name).and_then(|c| c.ok_or(format!("{} is not installed.", label(name)))).map(|c| (c, installed(name)))
        }).await.map_err(|e| e.to_string())?;
        let (command, before) = match before {
            Ok(found) => found,
            Err(reason) => return done("failed", reason),
        };
        let _awake = crate::awake::job();
        let mut shell = std::process::Command::new("/bin/sh");
        shell.args(["-c", &command]).env("NONINTERACTIVE", "1")
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        let child = tokio::process::Command::from(crate::own_group(shell)).kill_on_drop(true).spawn().map_err(|e| e.to_string())?;
        if let Some(pid) = child.id() {
            crate::children::track(pid);
        }
        let out = match crate::output_within(child, 900).await {
            Some(out) => out.map_err(|e| e.to_string())?,
            None => return done("failed", "It took longer than 15 minutes.".into()),
        };
        crate::local_cli::forget_claude();
        if !out.status.success() {
            return done("failed", last_words(&out));
        }
        let after = tauri::async_runtime::spawn_blocking(move || installed(name)).await.map_err(|e| e.to_string())?;
        done(if after == before { "same" } else { "updated" }, after.unwrap_or_default())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn place(root: &Path, path: &str) -> PathBuf {
        let file = root.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "#!/bin/sh\nexit 1\n").unwrap();
        file
    }

    #[test]
    fn an_update_uses_the_tool_that_installed_the_agent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let tool = |name: &str| Some(PathBuf::from("/tools").join(name));
        let run = |name: &str, bin: &Path| command(name, bin, &origin(bin), tool);

        let cask = place(&root, "Caskroom/claude-code@latest/2.1.0/claude");
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::os::unix::fs::symlink(&cask, root.join("bin/claude")).unwrap();
        assert_eq!(run("claude", &root.join("bin/claude")).unwrap(), "'/tools/brew' upgrade --cask claude-code@latest");
        assert_eq!(run("codex", &place(&root, "Cellar/codex/1.0.0/bin/codex")).unwrap(), "'/tools/brew' upgrade codex");

        let native = place(&root, "share/claude/versions/2.1.0");
        assert_eq!(run("claude", &native).unwrap(), format!("'{}' update", native.display()));

        let npm = place(&root, "node/lib/node_modules/@openai/codex/bin/codex.js");
        let prefix = root.join("node");
        assert_eq!(run("codex", &npm).unwrap(), format!("'/tools/npm' install -g --prefix '{}' @openai/codex@latest", prefix.display()));
        let own = place(&root, "node/bin/npm");
        assert!(run("codex", &npm).unwrap().starts_with(&format!("'{}' install", own.display())));

        assert!(run("codex", &place(&root, "Applications/Codex.app/Contents/Resources/codex")).unwrap_err().contains("Codex app"));
        assert!(run("claude", &place(&root, "Claude/claude-code/2.1.0/x/claude.app/Contents/MacOS/claude")).unwrap_err().contains("Claude app"));
        assert!(run("codex", &place(&root, "somewhere/codex")).unwrap_err().contains("the way you installed it"));
    }

    #[test]
    fn versions_are_read_and_compared_as_numbers() {
        assert_eq!(number("2.1.331 (Claude Code)").as_deref(), Some("2.1.331"));
        assert_eq!(number("codex-cli 0.180.0-alpha.2").as_deref(), Some("0.180.0"));
        assert_eq!(number("not a version"), None);
        assert!(newer("2.1.100", "2.1.99"));
        assert!(!newer("2.1.99", "2.1.99"));
        assert!(!newer("0.9.0", "0.10.0"));
    }

    #[test]
    fn one_update_at_a_time_for_each_agent() {
        let first = Hold::take("claude").unwrap();
        assert!(updating("claude") && !updating("codex"));
        assert!(Hold::take("claude").is_none());
        drop(first);
        assert!(!updating("claude"));
    }
}
