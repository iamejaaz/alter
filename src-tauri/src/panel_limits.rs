use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

const TOOLS: &str = "Read,Grep,Glob,Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,Skill,AskUserQuestion,ToolSearch";
const ASKS: [&str; 7] = ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "mcp__*"];
const PROFILE: &str = "alter_panel";
const NOT_LIMITED: &str = "This Codex cannot limit what a panel chat reads. Update Codex, or pick another model.";
const CANNOT_LIMIT: &str = "This Codex cannot limit what a panel chat reads. Update Codex to use it here.";
const ON_WINDOWS: &str = "Codex cannot be used in the panel on Windows yet.";
const NOT_INSTALLED: &str = "Codex isn't installed. Settings, Connections, Codex has an Install button.";

fn full(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.into())
}

pub(crate) fn plain(path: &Path) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").filter(|rest| rest.as_bytes().get(1) == Some(&b':')).map(str::to_string).unwrap_or(text)
}

fn plugin_skills(home: &Path) -> Vec<PathBuf> {
    let file = home.join(".claude/plugins/installed_plugins.json");
    let list: Value = std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    list["plugins"].as_object().into_iter().flatten()
        .flat_map(|(_, installs)| installs.as_array().into_iter().flatten())
        .filter_map(|install| install["installPath"].as_str().map(PathBuf::from))
        .filter(|dir| dir.is_absolute() && dir.join("skills").is_dir())
        .collect()
}

fn fits(dir: &Path, home: &Path, data: &Path) -> bool {
    let claude = home.join(".claude");
    ![home, data, &claude, &claude.join("skills"), &claude.join("plugins")].iter().any(|kept| kept.starts_with(dir) || full(kept).starts_with(dir))
        && (!dir.starts_with(full(data)) || dir.starts_with(full(&data.join("skills"))))
}

pub fn skill_folders(home: &Path, data: &Path, roots: &[&str]) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = roots.iter().flat_map(|root| crate::claude_skill_files(&home.join(root)))
        .filter(|(_, _, file)| file.ends_with("SKILL.md"))
        .filter_map(|(_, _, file)| file.parent().map(Path::to_path_buf))
        .collect();
    found.extend(plugin_skills(home));
    if data.join("skills").is_dir() {
        found.push(data.join("skills"));
    }
    keep(found, home, data)
}

fn keep(found: Vec<PathBuf>, home: &Path, data: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = found.iter().filter_map(|dir| dir.canonicalize().ok()).filter(|dir| dir.is_dir() && fits(dir, home, data)).collect();
    found.sort();
    found.dedup();
    found
}

fn links(root: &Path, kept: &[PathBuf]) -> Vec<PathBuf> {
    let own = full(&root.join("skills"));
    crate::claude_skill_files(root).into_iter()
        .filter(|(_, _, file)| file.ends_with("SKILL.md"))
        .filter_map(|(_, _, file)| file.parent().map(Path::to_path_buf))
        .filter(|dir| !kept.contains(dir) && dir.canonicalize().is_ok_and(|real| kept.contains(&real) || real.parent() == Some(own.as_path())))
        .collect()
}

fn places() -> (PathBuf, PathBuf) {
    (PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_default()), crate::data_dir())
}

pub fn all_skill_folders() -> Vec<PathBuf> {
    let (home, data) = places();
    skill_folders(&home, &data, &[".claude", ".agents", ".codex"])
}

#[derive(Debug, Clone, PartialEq)]
pub struct Claude {
    pub folder: PathBuf,
    folders: Vec<PathBuf>,
    deny: Vec<String>,
}

impl Claude {
    pub fn new(chat: &str, profile: Option<PathBuf>) -> Result<Self, String> {
        let folder = crate::panel_chat::folder(chat)?;
        let (home, data) = places();
        let mut folders = skill_folders(&home, &data, &[".claude"]);
        for root in std::iter::once(home.join(".claude")).chain(profile.clone()) {
            folders.extend(links(&root, &folders));
        }
        let open: Vec<PathBuf> = ["skills", "panel"].iter().map(|name| data.join(name)).chain(profile.map(|dir| dir.join("skills"))).collect();
        Ok(Claude { folder, folders, deny: crate::bridge::private_read_denies(&home, &data, &open) })
    }

    pub fn key(&self) -> String {
        format!("limited:{:?}{:?}", self.folder, self.folders)
    }

    pub fn args(&self, perm: &str) -> Vec<String> {
        let mut args = vec!["--setting-sources".to_string(), "user".into()];
        if perm != "chat" {
            args.extend(["--tools".into(), if perm == "plan" { format!("{TOOLS},ExitPlanMode") } else { TOOLS.into() }]);
        }
        for dir in &self.folders {
            args.extend(["--add-dir".into(), plain(dir)]);
        }
        args
    }

    pub fn asks(perm: &str, other: Vec<String>) -> Vec<String> {
        if perm == "default" { ASKS.map(str::to_string).to_vec() } else { other }
    }

    pub fn settings(&self, settings: &mut Map<String, Value>) {
        settings.insert("sandbox".into(), json!({ "autoAllowBashIfSandboxed": false }));
        let permissions = settings.entry("permissions").or_insert_with(|| json!({}));
        permissions["deny"] = self.deny.clone().into();
        permissions["blockReadsOutsideWorkingDirectories"] = true.into();
        permissions["blockFileToolReadsOutsideWorkingDirectories"] = true.into();
    }
}

fn files(folders: &[PathBuf]) -> Value {
    let mut files = json!({ ":root": "deny", ":minimal": "read", ":slash_tmp": "deny", ":tmpdir": "deny", ":workspace_roots": { ".": "read" } });
    for dir in folders {
        files[dir.display().to_string()] = "read".into();
    }
    files
}

fn config_key(name: &str) -> String {
    if !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') { name.into() } else { json!(name).to_string() }
}

pub struct Codex {
    folders: Vec<PathBuf>,
}

impl Codex {
    pub fn new() -> Self {
        Codex { folders: all_skill_folders() }
    }

    pub fn key(&self) -> String {
        format!("limited:{:?}", self.folders)
    }

    pub fn thread(&self, dir: &str, policy: &str, mut config: Value, servers: &Value, skills: &Value, tabs: bool, auto: bool) -> Value {
        let (home, data) = places();
        let listed = skills.as_array().into_iter().flatten()
            .flat_map(|found| found["skills"].as_array().into_iter().flatten())
            .filter_map(|skill| Path::new(skill["path"].as_str()?).parent().map(Path::to_path_buf));
        let folders = keep(self.folders.iter().cloned().chain(listed).collect(), &home, &data);
        config["default_permissions"] = PROFILE.into();
        config[format!("permissions.{PROFILE}")] = json!({ "filesystem": files(&folders), "network": { "enabled": false } });
        config["shell_environment_policy.inherit"] = "core".into();
        config["web_search"] = "disabled".into();
        for feature in ["apps", "plugins", "memories", "view_image"] {
            config[format!("features.{feature}")] = false.into();
        }
        for (name, _) in servers.as_object().into_iter().flatten().filter(|(name, _)| !tabs || *name != "tabs") {
            config[format!("mcp_servers.{}.enabled", config_key(name))] = false.into();
        }
        if tabs && auto {
            config["mcp_servers.tabs.default_tools_approval_mode"] = "approve".into();
        }
        json!({ "cwd": dir, "approvalPolicy": policy, "config": config })
    }

    pub fn check(opened: &Value) -> Result<(), String> {
        if opened["activePermissionProfile"]["id"] == PROFILE { Ok(()) } else { Err(NOT_LIMITED.into()) }
    }
}

fn holds(bin: &Path, data: &Path) -> std::io::Result<bool> {
    let name = format!("check-{}", uuid::Uuid::new_v4());
    let (panel, other) = (data.join("panel").join(&name), data.join(&name));
    let word = uuid::Uuid::new_v4().to_string();
    let written = [&panel, &other].iter().all(|dir| std::fs::create_dir_all(dir).is_ok() && std::fs::write(dir.join("marker"), &word).is_ok());
    let profile = format!("permissions.{PROFILE}={{filesystem={{\":root\"=\"deny\",\":minimal\"=\"read\",\":slash_tmp\"=\"deny\",\":tmpdir\"=\"deny\",\":workspace_roots\"={{\".\"=\"read\"}}}},network={{enabled=false}}}}");
    let read = |file: &Path| {
        let mut cmd = crate::agent_cmd(bin);
        cmd.args(["sandbox", "-c", &profile, "-P", PROFILE, "-C"]).arg(&panel).args(["--", "/bin/cat"]).arg(file).current_dir(&panel);
        crate::run_within(&mut cmd, 20).map(|out| (out.status.success(), String::from_utf8_lossy(&out.stdout).contains(&word)))
    };
    let good = if written { read(&panel.join("marker")).and_then(|own| Ok(own == (true, true) && read(&other.join("marker"))? == (false, false))) } else { Err(std::io::ErrorKind::Other.into()) };
    for dir in [&panel, &other] {
        let _ = std::fs::remove_dir_all(dir);
    }
    good
}

type Checked = (PathBuf, Option<SystemTime>, bool);
static CHECKED: Mutex<Option<Checked>> = Mutex::new(None);

pub fn codex_off(bin: Option<PathBuf>, data: &Path) -> &'static str {
    if cfg!(windows) {
        return ON_WINDOWS;
    }
    let Some(bin) = bin else { return NOT_INSTALLED };
    let changed = bin.metadata().and_then(|file| file.modified()).ok();
    let mut checked = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
    let good = match checked.as_ref() {
        Some((file, at, good)) if *file == bin && *at == changed => *good,
        _ => {
            let found = holds(&bin, data);
            *checked = found.as_ref().ok().map(|good| (bin, changed, *good));
            found.unwrap_or(false)
        }
    };
    if good { "" } else { CANNOT_LIMIT }
}

#[tauri::command]
pub async fn panel_codex() -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(|| codex_off(crate::local_cli::find("codex"), &crate::data_dir())).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> Claude {
        Claude { folder: "/data/panel/a".into(), folders: vec!["/skills/one".into(), "/skills/two words".into()], deny: vec!["Read(//home/me/.ssh/**)".into()] }
    }

    #[test]
    fn claude_gets_its_limits_inside_permissions() {
        let limits = limits();
        let read = |perm: &str| -> Value {
            let asks = Claude::asks(perm, vec!["mcp__tabs__run_script".into()]);
            serde_json::from_str(&crate::skills_off::claude_settings(false, &asks, Some(&limits)).unwrap()).unwrap()
        };
        assert_eq!(read("default"), json!({
            "sandbox": { "autoAllowBashIfSandboxed": false },
            "permissions": {
                "ask": ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "mcp__*"], "deny": ["Read(//home/me/.ssh/**)"],
                "blockReadsOutsideWorkingDirectories": true, "blockFileToolReadsOutsideWorkingDirectories": true,
            },
        }));
        let other = read("bypassPermissions");
        assert_eq!((&other["permissions"]["ask"], &other["permissions"]["blockReadsOutsideWorkingDirectories"]), (&json!(["mcp__tabs__run_script"]), &json!(true)));
        let args = limits.args("default");
        assert_eq!(args[..4], ["--setting-sources", "user", "--tools", TOOLS]);
        assert_eq!(args[4..], ["--add-dir", "/skills/one", "--add-dir", "/skills/two words"]);
        assert!(!args.contains(&"--allowedTools".to_string()));
        assert_eq!([r"\\?\C:\skills\one", r"\\?\UNC\host\one", "/skills/one"].map(|dir| plain(Path::new(dir))), [r"C:\skills\one", r"\\?\UNC\host\one", "/skills/one"]);
    }

    #[test]
    fn a_codex_thread_has_its_own_profile_and_no_other() {
        let servers = json!({ "tabs": {}, "mine": {}, "my.server \"x\"": {} });
        let limits = Codex { folders: Vec::new() };
        let thread = limits.thread("/data/panel/a", "untrusted", json!({ "skills.config": [] }), &servers, &Value::Null, true, false);
        assert!(thread.get("sandbox").is_none());
        let config = &thread["config"];
        assert_eq!((&config["default_permissions"], &config["shell_environment_policy.inherit"], &config["web_search"]), (&json!("alter_panel"), &json!("core"), &json!("disabled")));
        assert_eq!(config["permissions.alter_panel"]["filesystem"], json!({ ":root": "deny", ":minimal": "read", ":slash_tmp": "deny", ":tmpdir": "deny", ":workspace_roots": { ".": "read" } }));
        assert_eq!(config["permissions.alter_panel"]["network"]["enabled"], false);
        assert_eq!((&config["mcp_servers.mine.enabled"], &config["mcp_servers.\"my.server \\\"x\\\"\".enabled"]), (&json!(false), &json!(false)));
        assert!(config.get("mcp_servers.tabs.enabled").is_none() && config["skills.config"].is_array());
        assert!(config.get("mcp_servers.tabs.default_tools_approval_mode").is_none());
        assert_eq!(limits.thread("/a", "never", json!({}), &servers, &Value::Null, true, true)["config"]["mcp_servers.tabs.default_tools_approval_mode"], "approve");
        assert_eq!(limits.thread("/a", "never", json!({}), &servers, &Value::Null, false, true)["config"]["mcp_servers.tabs.enabled"], false);
        assert!(["apps", "plugins", "memories", "view_image"].iter().all(|name| config[format!("features.{name}")] == false));
        assert!(Codex::check(&json!({ "activePermissionProfile": { "id": "alter_panel" } })).is_ok());
        for opened in [json!({}), json!({ "activePermissionProfile": null }), json!({ "activePermissionProfile": { "id": "workspace" } })] {
            assert_eq!(Codex::check(&opened).unwrap_err(), NOT_LIMITED);
        }
    }

    #[cfg(unix)]
    #[test]
    fn only_skill_folders_are_opened() {
        let base = tempfile::tempdir().unwrap();
        let home = base.path().canonicalize().unwrap();
        let data = home.join("Library/alter");
        for file in [".claude/skills/one/SKILL.md", ".claude/commands/two.md", "elsewhere/three/SKILL.md", "data-skills/x", "Library/alter/skills/four/SKILL.md", ".claude/plugins/cache/p/1/skills/five/SKILL.md", ".claude/plugins/cache/q/1/readme", "SKILL.md", ".codex/skills/six/SKILL.md"] {
            std::fs::create_dir_all(home.join(file).parent().unwrap()).unwrap();
            std::fs::write(home.join(file), "x").unwrap();
        }
        std::os::unix::fs::symlink(home.join("elsewhere/three"), home.join(".claude/skills/three")).unwrap();
        std::os::unix::fs::symlink(&home, home.join(".claude/skills/all")).unwrap();
        let place = |path: &str| json!([{ "installPath": home.join(path) }]);
        let list = json!({ "version": 2, "plugins": { "p@m": place(".claude/plugins/cache/p/1"), "q@m": place(".claude/plugins/cache/q/1"), "r@m": place(".claude"), "s@m": [{ "installPath": "relative" }] } });
        std::fs::write(home.join(".claude/plugins/installed_plugins.json"), list.to_string()).unwrap();
        let at = |paths: &[&str]| paths.iter().map(|path| home.join(path)).collect::<Vec<_>>();
        assert_eq!(skill_folders(&home, &data, &[".claude"]), at(&[".claude/plugins/cache/p/1", ".claude/skills/one", "Library/alter/skills", "elsewhere/three"]));
        assert_eq!(links(&home.join(".claude"), &skill_folders(&home, &data, &[".claude"])), at(&[".claude/skills/three"]));
        let profile = data.join("claude-profile");
        std::fs::create_dir_all(profile.join("skills/own")).unwrap();
        std::fs::write(profile.join("skills/own/SKILL.md"), "x").unwrap();
        std::os::unix::fs::symlink(home.join(".claude/skills/one"), profile.join("skills/one")).unwrap();
        std::os::unix::fs::symlink(&home, profile.join("skills/all")).unwrap();
        let mut found = links(&profile, &skill_folders(&home, &data, &[".claude"]));
        found.sort();
        assert_eq!(found, [profile.join("skills/one"), profile.join("skills/own")]);
        assert!(skill_folders(&home, &data, &[".codex"]).contains(&home.join(".codex/skills/six")));
    }

    #[cfg(unix)]
    #[test]
    fn a_codex_that_does_not_limit_reading_is_off() {
        use std::os::unix::fs::PermissionsExt;
        let data = tempfile::tempdir().unwrap();
        let program = |name: &str, text: &str| {
            let file = data.path().join(name);
            std::fs::write(&file, format!("#!/bin/sh\n{text}\n")).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            file
        };
        let last = "for file; do :; done";
        assert_eq!(codex_off(Some(program("good", &format!("{last}; case \"$file\" in */panel/*) cat \"$file\";; *) exit 1;; esac"))), data.path()), "");
        assert_eq!(codex_off(Some(program("open", &format!("{last}; cat \"$file\""))), data.path()), CANNOT_LIMIT);
        assert_eq!(codex_off(Some(program("old", "exit 2")), data.path()), CANNOT_LIMIT);
        assert_eq!(codex_off(None, data.path()), NOT_INSTALLED);
        let good = program("later", &format!("{last}; case \"$file\" in */panel/*) cat \"$file\";; *) exit 1;; esac"));
        assert_eq!(codex_off(Some(good.clone()), &good), CANNOT_LIMIT);
        assert_eq!(codex_off(Some(good), data.path()), "");
        assert!(std::fs::read_dir(data.path().join("panel")).unwrap().next().is_none());
    }
}
