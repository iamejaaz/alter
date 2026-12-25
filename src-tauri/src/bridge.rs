// Local HTTP bridge: lets a browser extension (or any local tool) run the
// user's configured models without holding any keys. Alter stays the brain —
// connections live here, resolved per-request by connectionId.

use std::io::Read;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

pub const BRIDGE_PORT: u16 = 8765;

#[derive(Clone, serde::Deserialize)]
pub struct BridgeConn {
    pub id: String,
    pub name: String,
    #[serde(rename = "baseUrl")]
    pub base_url: String,
    #[serde(rename = "apiKey")]
    pub api_key: String,
    pub model: String,
}

impl BridgeConn {
    fn is_claude_code(&self) -> bool {
        self.base_url.starts_with("claude-code")
    }
    fn is_codex(&self) -> bool {
        self.base_url.starts_with("codex://")
    }
    fn is_agent(&self) -> bool {
        self.is_claude_code() || self.is_codex()
    }
}

#[derive(Default)]
pub struct BridgeState {
    pub conns: Mutex<Vec<BridgeConn>>,
    pub token: Mutex<String>,
    pub listening: std::sync::atomic::AtomicBool,
    // runId -> pid of the live `claude` process, so a Stop can kill it (and its
    // tool subprocesses) instead of leaving it running after the panel closes.
    pub running: Arc<Mutex<std::collections::HashMap<String, u32>>>,
    // runId -> live agent progress the panel polls for (steps + final answer),
    // so the extension gets Claude-Code-style activity without needing the
    // service worker to consume a stream (which MV3 buffers).
    pub progress: Arc<Mutex<std::collections::HashMap<String, AgentProgress>>>,
    // Folder of per-version repro benches (Alter → Settings → Repro benches),
    // exposed to agents as ALTER_REPRO_ROOT so they can reproduce a bug.
    pub repro_root: Mutex<String>,
    // Shell `export …` lines for the repro env vars, prepended to the fr-assistant
    // Terminal launch (a fresh login shell that doesn't inherit the app env).
    pub repro_env: Mutex<String>,
}

#[derive(Default, Clone, serde::Serialize)]
pub struct AgentProgress {
    steps: Vec<String>,
    text: String,
    done: bool,
    error: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(skip)]
    finished_at: Option<std::time::Instant>,
    #[serde(skip_serializing_if = "String::is_empty")]
    label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    kind: String,
    #[serde(rename = "startedAt")]
    started_at: u64,
}

fn tag_run(state: &BridgeState, run_id: &str, label: String, url: String, kind: String) {
    if let Some(p) = state.progress.lock().unwrap_or_else(|e| e.into_inner()).get_mut(run_id) {
        p.label = label;
        p.url = url;
        p.kind = kind;
        p.started_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
    }
}

pub fn repo_root() -> std::path::PathBuf {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    dir.parent().unwrap_or(dir).to_path_buf()
}

pub(crate) const CLI_SECS: u64 = 300;

fn git_out(root: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let o = crate::run_within(std::process::Command::new("git").arg("-C").arg(root).args(args), CLI_SECS)
        .map_err(|e| format!("can't run git: {e}"))?;
    let text = String::from_utf8_lossy(&o.stdout).trim().to_string();
    if o.status.success() {
        Ok(text)
    } else {
        Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
    }
}

const ALTER_REPO: &str = "https://github.com/iamejaaz/alter.git";
const ALTER_BRANCH: &str = "master";

pub fn self_update() -> serde_json::Value {
    let root = repo_root();
    let run = || -> Result<serde_json::Value, String> {
        if !root.join(".git").exists() {
            return Err(format!("{} is not a git checkout, so Alter can't update itself.", root.display()));
        }
        let before = git_out(&root, &["rev-parse", "HEAD"])?;
        let branch = git_out(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?;
        git_out(&root, &["fetch", "--quiet", ALTER_REPO, ALTER_BRANCH]).map_err(|e| format!("Couldn't fetch {ALTER_REPO}: {e}"))?;
        if branch != ALTER_BRANCH {
            if !git_out(&root, &["status", "--porcelain", "--untracked-files=no"])?.is_empty() {
                return Err(format!("You are on the branch {branch} with uncommitted changes. Commit or stash them, then update to switch back to {ALTER_BRANCH}."));
            }
            let has_local = git_out(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{ALTER_BRANCH}")]).is_ok();
            if has_local {
                git_out(&root, &["checkout", "--quiet", ALTER_BRANCH])?;
            } else {
                git_out(&root, &["checkout", "--quiet", "-b", ALTER_BRANCH, "FETCH_HEAD"])?;
            }
        }
        git_out(&root, &["merge", "--ff-only", "--quiet", "FETCH_HEAD"]).map_err(|e| {
            if e.contains("Not possible to fast-forward") || e.contains("diverge") {
                format!("Your local {ALTER_BRANCH} has commits that are not in {ALTER_REPO}, so it can't be fast forwarded. Pull it by hand.")
            } else if e.contains("would be overwritten") {
                "You have local changes to files the update touches. Commit or stash them, then update.".to_string()
            } else {
                e
            }
        })?;
        let after = git_out(&root, &["rev-parse", "HEAD"])?;
        let switched = (branch != ALTER_BRANCH).then_some(branch);
        if before == after {
            return Ok(serde_json::json!({ "ok": true, "updated": false, "head": &after[..7.min(after.len())], "switchedFrom": switched }));
        }
        let range = format!("{before}..{after}");
        let log = git_out(&root, &["log", "--format=%s", &range]).unwrap_or_default();
        let files = git_out(&root, &["diff", "--name-only", &range]).unwrap_or_default();
        let changed = |prefix: &str| files.lines().any(|f| f.starts_with(prefix));
        Ok(serde_json::json!({
            "ok": true,
            "updated": true,
            "head": &after[..7.min(after.len())],
            "switchedFrom": switched,
            "commits": log.lines().collect::<Vec<_>>(),
            "extension": changed("extension/"),
            "backend": changed("src-tauri/"),
            "frontend": changed("src/") || changed("package"),
            "skills": changed("skills/"),
        }))
    };
    run().unwrap_or_else(|e| serde_json::json!({ "ok": false, "error": e }))
}

pub fn dismiss_runs(state: &BridgeState, run_id: Option<&str>) {
    let mut map = state.progress.lock().unwrap_or_else(|e| e.into_inner());
    for (id, p) in map.iter_mut() {
        if p.done && run_id.map(|r| r == id).unwrap_or(true) {
            p.label.clear();
        }
    }
}

pub fn runs_snapshot(state: &BridgeState) -> Vec<serde_json::Value> {
    let mut map = state.progress.lock().unwrap_or_else(|e| e.into_inner());
    prune_progress(&mut map);
    let mut out: Vec<serde_json::Value> = map
        .iter()
        .filter(|(_, p)| !p.label.is_empty())
        .map(|(id, p)| {
            serde_json::json!({
                "runId": id,
                "label": p.label,
                "url": p.url,
                "kind": p.kind,
                "startedAt": p.started_at,
                "done": p.done,
                "error": p.error,
                "step": p.steps.last().cloned().unwrap_or_default(),
                "steps": p.steps.len(),
            })
        })
        .collect();
    out.sort_by(|a, b| b["startedAt"].as_u64().cmp(&a["startedAt"].as_u64()));
    out
}

fn prune_progress(map: &mut std::collections::HashMap<String, AgentProgress>) {
    let keep = std::time::Duration::from_secs(12 * 3600);
    map.retain(|_, p| !p.done || p.finished_at.map(|t| t.elapsed() < keep).unwrap_or(false));
}

#[derive(serde::Serialize)]
struct ConnInfo {
    id: String,
    name: String,
    #[serde(rename = "isClaudeCode")]
    is_claude_code: bool,
    #[serde(rename = "isAgent")]
    is_agent: bool,
}

#[derive(serde::Deserialize)]
struct RunReq {
    #[serde(rename = "connectionId")]
    connection_id: String,
    system: Option<String>,
    prompt: String,
    #[serde(rename = "includeMemory", default)]
    include_memory: bool,
    // Read-only agent mode: Claude Code runs with a fixed read-only tool
    // allowlist (see AGENT_ALLOWED_TOOLS) in the server-configured workdir. No
    // write tools, no arbitrary shell, no permission bypass.
    #[serde(default)]
    agent: bool,
    // Optional per-request model override (e.g. force Sonnet to conserve limits).
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    resume: Option<String>,
    // Client-supplied id so a Stop can target this exact run.
    #[serde(rename = "runId", default)]
    run_id: Option<String>,
    // Agent tool profile: "pr" = bounded write allowlist for creating a PR;
    // anything else = the read-only support/review allowlist.
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    label: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    kind: String,
}

// fr read subcommands the agent may run WITHOUT asking, and the write ones that
// are hard-denied. Claude Code matches Bash rules by literal prefix, so a global
// flag like `-s <profile>` injected before the subcommand (fr -s x doc get …)
// won't match `Bash(fr doc get:*)` — we emit each verb in the bare form and the
// site-flag forms the agent actually uses so reads never stall on approval.
const FR_READ_VERBS: &[&str] = &[
    "query", "guide", "doc get", "doc list", "doctype", "report run",
    "method search", "method list", "method show", "file download", "auth whoami", "auth list",
];
const FR_WRITE_VERBS: &[&str] = &[
    "doc create", "doc update", "doc delete", "doc submit", "doc cancel", "doc amend",
    "method call", "api", "file upload", "update", "assistant", "auth login", "auth logout",
    "auth default", "auth configure",
];
// The helpdesk site the support agent works against: Alter → Settings → Frappe
// credentials (exported as FRAPPE_SITE), falling back to support.frappe.io.
fn agent_site() -> String {
    let raw = std::env::var("FRAPPE_SITE").unwrap_or_default();
    let host = raw.trim().trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/');
    if host.is_empty() { "support.frappe.io".to_string() } else { host.to_string() }
}

fn fr_rules(verbs: &[&str]) -> Vec<String> {
    let site = agent_site();
    verbs
        .iter()
        .flat_map(|v| {
            [
                format!("Bash(fr {v}:*)"),
                format!("Bash(fr -s {site} {v}:*)"),
                format!("Bash(fr --site {site} {v}:*)"),
            ]
        })
        .collect()
}

const WEB_HOSTS: &[&str] = &[
    "github.com", "raw.githubusercontent.com", "docs.frappe.io", "frappe.io", "frappeframework.com", "docs.erpnext.com",
    "erpnext.com", "discuss.frappe.io", "pypi.org", "docs.python.org",
];

fn web_rules() -> Vec<String> {
    let site = agent_site();
    let site = site.split(['/', ':']).next().filter(|h| h.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')));
    WEB_HOSTS.iter().copied().chain(site).map(|host| format!("WebFetch(domain:{host})")).collect()
}

fn support_scripts(names: &[&str]) -> Vec<String> {
    let Some(dir) = skill_dir().map(|d| d.join("scripts")) else { return Vec::new() };
    names
        .iter()
        .flat_map(|name| {
            let path = dir.join(name).display().to_string();
            match *name {
                "repro.sh" => ["develop", "version-16", "version-15"].iter().map(|v| format!("Bash({path} {v}:*)")).collect(),
                "context.py" => vec![format!("Bash({path}:*)"), format!("Bash(python3 {path}:*)")],
                _ => vec![format!("Bash({path}:*)")],
            }
        })
        .collect()
}

fn review_scripts(names: &[&str]) -> Vec<String> {
    let Some(home) = std::env::var_os("HOME").filter(|_| crate::plugins::trusted("frappe-pr-review")) else { return Vec::new() };
    let dir = std::path::Path::new(&home).join(".claude/skills/frappe-pr-review/scripts");
    names.iter().map(|name| format!("Bash({}:*)", dir.join(name).display())).collect()
}

fn agent_allowed_tools(unattended: bool) -> String {
    let mut t: Vec<String> = ["Read", "Grep", "Glob", "Skill"].iter().map(|s| s.to_string()).collect();
    t.extend(web_rules());
    t.extend(fr_rules(FR_READ_VERBS));
    // `git -C <app> show …` is how the agent reads app repos (the bench root isn't
    // one), and a global flag before the subcommand can't match a `git show`
    // prefix rule — so allow git broadly and keep it read-only via the skill's
    // rules. The real boundary (no site mutation) is fr/network, gated separately.
    t.push("Bash(git:*)".to_string());
    for g in ["gh pr view", "gh pr list", "gh pr diff", "gh pr checks", "gh issue view", "gh issue list", "gh search"] {
        t.push(format!("Bash({g}:*)"));
    }
    // repro.sh runs a script in a bench console, which is Python with the
    // user's own access. Only a run the user started may call it. Scripts are
    // listed by absolute path (a `~` prefix is not matched by the permission rules).
    t.extend(support_scripts(&["across-versions.sh", "find-code.sh"]));
    if !unattended {
        t.extend(support_scripts(&["repro.sh", "context.py"]));
    }
    t.extend(review_scripts(&["pr-threads.sh", "where.sh"]));
    t.join(" ")
}

// `git:*` is allowed broadly (see above), so deny every subcommand that writes,
// pushes, or can execute code (`git -c alias…`, `git config`). Deny rules win.
fn git_write_denies() -> Vec<String> {
    [
        "git push", "git config", "git -c", "git reset", "git checkout", "git switch", "git clean",
        "git rebase", "git commit", "git merge", "git stash", "git branch -D", "git branch -d",
        "git branch -m", "git tag -d", "git remote", "git filter-branch", "git gc", "git worktree",
        "git am", "git apply", "git cherry-pick", "git revert", "git restore", "git rm", "git mv",
        "git add", "git submodule", "git update-ref", "git reflog expire", "git prune",
    ]
    .iter()
    .map(|g| format!("Bash({g}:*)"))
    .collect()
}

fn git_guard_settings(mode: &str) -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let quoted = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let command = format!("{} {} {}", quoted(exe.to_str()?), crate::git_guard::FLAG, quoted(mode));
    Some(serde_json::json!({"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": command}]}]}}).to_string())
}

const PRIVATE_READS: &[&str] = &[
    "~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.netrc", "~/.npmrc", "~/.pypirc", "~/.docker/**",
    "~/.kube/**", "~/.codex/auth.json", "~/.claude/.credentials.json", "~/Library/Keychains/**",
    "**/site_config.json", "**/common_site_config.json",
    "**/.env", "**/.env.*", "**/bridge.token", "**/*.pem", "**/id_rsa", "**/id_ed25519",
];

fn private_read_denies() -> Vec<String> {
    let dir = alter_support_dir();
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    let ours = dir.strip_prefix(&home).map(|d| format!("~/{}", d.display())).unwrap_or_else(|_| format!("/{}", dir.display()));
    let mut t: Vec<String> = PRIVATE_READS.iter().map(|p| format!("Read({p})")).collect();
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name != "skills" && !name.contains(['(', ')']) {
            t.push(format!("Read({ours}/{name})"));
            t.push(format!("Read({ours}/{name}/**)"));
        }
    }
    t
}

fn agent_disallowed_tools() -> String {
    let mut t = fr_rules(FR_WRITE_VERBS);
    t.extend(git_write_denies());
    t.extend(private_read_denies());
    t.join(" ")
}

// Allowlist for VERIFYING a PR on a throwaway repro bench: fetch + checkout the
// PR branch, run bench (migrate / tests / console), inspect with git/gh. No
// `git push` — verification only. Runs against a repro bench, not the user's work.
fn bench_rules() -> Vec<String> {
    ["bench", "/opt/homebrew/bin/bench", "/usr/local/bin/bench"].iter().map(|b| format!("Bash({b}:*)")).collect()
}

fn verify_allowed_tools() -> String {
    let mut t: Vec<String> = ["Read", "Grep", "Glob", "Bash(cd:*)", "Bash(pwd:*)", "Bash(ls:*)"].iter().map(|s| s.to_string()).collect();
    t.extend(web_rules());
    t.push("Bash(git:*)".to_string());
    t.extend(bench_rules());
    for g in ["gh pr view", "gh pr diff", "gh pr checkout", "gh pr checks", "gh pr list", "gh issue view"] {
        t.push(format!("Bash({g}:*)"));
    }
    t.extend(support_scripts(&["repro.sh", "across-versions.sh", "find-code.sh"]));
    t.extend(review_scripts(&["where.sh"]));
    t.join(" ")
}

// Bounded write allowlist for PREPARING a diagnosed fix: edit files, branch,
// commit — and STOP. Deliberately NO `git push` and NO `gh pr create`: the fix
// lands on a local branch for the user to review; pushing/opening the PR is a
// separate, explicit step (pr_push_allowed_tools). No bypassPermissions, no rm.
fn pr_allowed_tools() -> String {
    let mut t: Vec<String> = ["Read", "Grep", "Glob", "Edit", "Write"].iter().map(|s| s.to_string()).collect();
    t.extend(web_rules());
    t.push("Bash(git:*)".to_string());
    t.extend(bench_rules());
    for g in ["gh issue view", "gh pr view", "gh search", "pre-commit"] {
        t.push(format!("Bash({g}:*)"));
    }
    t.extend(support_scripts(&["repro.sh", "across-versions.sh", "find-code.sh"]));
    t.extend(review_scripts(&["where.sh"]));
    t.join(" ")
}

fn pr_disallowed_tools() -> String {
    ["git push", "git remote", "git reset --hard", "git clean", "git rebase", "git merge", "git filter-branch", "git gc", "git worktree", "git branch -D", "git tag -d", "gh pr create", "gh pr merge"]
        .iter()
        .map(|g| format!("Bash({g}:*)"))
        .collect::<Vec<_>>()
        .join(" ")
}

// The explicit second step: push the already-prepared local branch to the fork
// and open the PR. Only the push + gh-pr verbs plus reads to compose the PR.
fn pr_push_allowed_tools() -> String {
    let mut t: Vec<String> = ["Read", "Grep", "Glob"].iter().map(|s| s.to_string()).collect();
    for g in [
        "git status", "git diff", "git log", "git show", "git branch", "git push", "git switch",
        "gh pr create", "gh pr view", "gh pr list", "gh repo view",
    ] {
        t.push(format!("Bash({g}:*)"));
    }
    t.join(" ")
}

// Where browser-triggered agents run: Alter → Settings → Agent working folder
// (exported as ALTER_AGENT_WORKDIR), else the home directory.
// Who posts the reviews, and where to look for replies. Both are settings, not
// constants: another user runs a different bot account on different repos, and
// an empty bot means this install only ever posts as the signed-in user.
fn pr_bot() -> String {
    std::env::var("ALTER_PR_BOT").unwrap_or_default().trim().to_string()
}

fn repo_bot(repo: &str) -> String {
    static READY: std::sync::OnceLock<Mutex<std::collections::HashMap<String, bool>>> = std::sync::OnceLock::new();
    let bot = pr_bot();
    if bot.is_empty() {
        return bot;
    }
    let cache = READY.get_or_init(Default::default);
    let known = cache.lock().unwrap_or_else(|e| e.into_inner()).get(repo).copied();
    let ready = known.unwrap_or_else(|| {
        let ok = crate::run_within(std::process::Command::new("gh").args(["api", &format!("repos/{repo}/actions/workflows/post-review.yml"), "--jq", ".state"]), CLI_SECS)
            .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "active")
            .unwrap_or(false);
        cache.lock().unwrap_or_else(|e| e.into_inner()).insert(repo.to_string(), ok);
        ok
    });
    if ready { bot } else { String::new() }
}

fn followup_repos() -> Vec<String> {
    std::env::var("ALTER_PR_REPOS")
        .unwrap_or_default()
        .split(',')
        .map(|r| r.trim().to_string())
        .filter(|r| r.contains('/'))
        .collect()
}

fn agent_workdir() -> String {
    std::env::var("ALTER_AGENT_WORKDIR")
        .ok()
        .filter(|d| !d.is_empty())
        .or_else(|| std::env::var("ALTER_REPRO_DEVELOP").ok().filter(|d| !d.is_empty()))
        .or_else(|| std::env::var("HOME").ok())
        .unwrap_or_default()
}

pub fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(TABLE[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub(crate) fn valid_pr(repo: &str, num: &str) -> bool {
    let name = |s: &str, extra: &[u8]| !s.starts_with('-') && !matches!(s, "" | "." | "..") && s.bytes().all(|b| b.is_ascii_alphanumeric() || extra.contains(&b));
    !num.is_empty() && num.len() < 10 && num.bytes().all(|b| b.is_ascii_digit()) && repo.split_once('/').is_some_and(|(owner, repo)| name(owner, b"-_") && name(repo, b"-._"))
}

fn bad_pr() -> (u16, String) {
    (400, "{\"error\":\"bad repo or number\"}".into())
}

fn push_target(verb: &str, issue: &str) -> Option<String> {
    let gh = |args: &[&str]| {
        crate::run_within(std::process::Command::new("gh").args(args), CLI_SECS)
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    };
    if verb == "prfix_push" {
        let (repo, num) = issue.split_once('#').filter(|(repo, num)| valid_pr(repo, num))?;
        gh(&["pr", "view", num, "-R", repo, "--json", "headRepositoryOwner,headRepository,headRefName", "--jq", "\"\\(.headRepositoryOwner.login)/\\(.headRepository.name):\\(.headRefName)\""])
    } else {
        gh(&["api", "user", "--jq", ".login"]).map(|login| format!("{login}/:"))
    }
}

fn pr_head(repo: &str, num: &str) -> Option<String> {
    let o = crate::run_within(std::process::Command::new("gh").args(["pr", "view", num, "-R", repo, "--json", "headRefOid", "--jq", ".headRefOid"]), CLI_SECS)
        .ok()?;
    let h = String::from_utf8_lossy(&o.stdout).trim().to_string();
    (o.status.success() && !h.is_empty()).then_some(h)
}

fn pr_moved(repo: &str, num: &str, head: &str) -> bool {
    !head.is_empty() && pr_head(repo, num).is_some_and(|h| h != head)
}

fn stale_review() -> (u16, String) {
    (
        409,
        serde_json::json!({
            "error": "The PR changed after this review was drafted, so its comments may point at old code. Re-run the review before posting.",
            "stale": true
        })
        .to_string(),
    )
}

fn diff_lines(repo: &str, num: &str) -> Option<std::collections::HashMap<String, std::collections::HashSet<u64>>> {
    let o = crate::run_within(std::process::Command::new("gh").args(["pr", "diff", num, "-R", repo]), CLI_SECS).ok()?;
    if !o.status.success() {
        return None;
    }
    let mut map: std::collections::HashMap<String, std::collections::HashSet<u64>> = Default::default();
    let mut path: Option<String> = None;
    let mut n = 0u64;
    for l in String::from_utf8_lossy(&o.stdout).lines() {
        if l.starts_with("diff --git") {
            path = None;
        } else if let Some(p) = l.strip_prefix("+++ ") {
            path = p.strip_prefix("b/").map(str::to_string);
        } else if l.starts_with("--- ") && path.is_none() {
        } else if let Some(rest) = l.strip_prefix("@@ ") {
            n = rest
                .split_whitespace()
                .find_map(|t| t.strip_prefix('+'))
                .and_then(|t| t.split(',').next())
                .and_then(|t| t.parse().ok())
                .unwrap_or(0);
        } else if let Some(p) = &path {
            if l.starts_with('+') || l.starts_with(' ') {
                map.entry(p.clone()).or_default().insert(n);
                n += 1;
            }
        }
    }
    Some(map)
}

pub fn base64_decode(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for &c in input.as_bytes() {
        if c == b'=' || c == b'\n' || c == b'\r' {
            continue;
        }
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn write_private(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    if let Err(e) = file.write_all(data) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(e);
    }
    Ok(())
}

#[derive(Default)]
struct Pasted(Vec<String>);

impl Drop for Pasted {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn delete_old_pasted() {
    crate::agent_browser::delete_old(&std::env::temp_dir(), std::time::Duration::from_secs(3600), |name| name.starts_with("alter-paste-"));
}

fn delete_if_answered(pasted: std::mem::ManuallyDrop<Pasted>, run: &AgentProgress) {
    if run.error.is_none() && !run.text.is_empty() {
        drop(std::mem::ManuallyDrop::into_inner(pasted));
    }
}

fn save_pasted_images(images: &[String]) -> Pasted {
    if !images.is_empty() {
        delete_old_pasted();
    }
    let mut paths = Vec::new();
    for data_url in images.iter().take(6) {
        let Some((head, body)) = data_url.split_once(",") else { continue };
        let ext = if head.contains("image/jpeg") { "jpg" } else if head.contains("image/webp") { "webp" } else if head.contains("image/gif") { "gif" } else { "png" };
        let Some(bytes) = base64_decode(body) else { continue };
        let path = std::env::temp_dir().join(format!("alter-paste-{}.{ext}", gen_token()));
        if write_private(&path, &bytes).is_ok() {
            paths.push(path.to_string_lossy().to_string());
        }
    }
    Pasted(paths)
}

#[test]
fn pasted_images_stay_until_their_run_answers() {
    let pasted = save_pasted_images(&["data:image/png;base64,aGk=".into()]);
    let path = std::path::PathBuf::from(&pasted.0[0]);
    assert_eq!(std::fs::read(&path).unwrap(), b"hi");
    let stopped = AgentProgress { text: "partial".into(), error: Some(STOPPED_NOTE.into()), ..Default::default() };
    delete_if_answered(std::mem::ManuallyDrop::new(Pasted(pasted.0.clone())), &stopped);
    delete_if_answered(std::mem::ManuallyDrop::new(Pasted(pasted.0.clone())), &AgentProgress::default());
    assert!(path.exists());
    let answered = AgentProgress { text: "done".into(), ..Default::default() };
    delete_if_answered(std::mem::ManuallyDrop::new(pasted), &answered);
    assert!(!path.exists());
}

fn without_section(md: &str, heading: &str) -> String {
    let mut out = String::new();
    let mut skipping = false;
    for line in md.lines() {
        if line.starts_with("## ") {
            skipping = line.starts_with(heading);
        }
        if !skipping {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

const PERSONAL_RULES: &str = ".claude/CLAUDE.md";

fn read_rules(path: &std::path::Path, max: usize) -> String {
    std::fs::read_to_string(path).unwrap_or_default().chars().take(max).collect()
}

fn shared_memory() -> String {
    std::env::var("HOME").map(|home| read_rules(&std::path::Path::new(&home).join(PERSONAL_RULES), 8000)).unwrap_or_default()
}

fn folder_rules(cwd: &std::path::Path, home: &std::path::Path, mut room: usize) -> String {
    let (Ok(cwd), Ok(home)) = (cwd.canonicalize(), home.canonicalize()) else { return String::new() };
    let personal = home.join(PERSONAL_RULES).canonicalize().ok();
    let levels = if cwd.starts_with(&home) { usize::MAX } else { 1 };
    let mut parts = Vec::new();
    for dir in cwd.ancestors().take_while(|dir| *dir != home).take(levels) {
        let listed = |name: &&str| {
            let path = dir.join(name);
            path.is_file() && path.canonicalize().ok() != personal
        };
        let mut names: Vec<&str> = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"].into_iter().filter(listed).collect();
        if names.is_empty() {
            names = ["AGENTS.md"].into_iter().filter(listed).collect();
        }
        let base = dir.ancestors().take_while(|up| *up != home).find(|up| up.join(".git").exists()).unwrap_or(dir);
        for name in names.into_iter().rev() {
            let path = dir.join(name);
            let import = |line: &str| {
                let target = path.with_file_name(line.trim().strip_prefix('@').filter(|to| to.ends_with(".md"))?).canonicalize().ok()?;
                (target.starts_with(base) && Some(&target) != personal.as_ref()).then(|| read_rules(&target, room))
            };
            let text = read_rules(&path, room).lines().map(|line| import(line).unwrap_or_else(|| line.to_string())).collect::<Vec<_>>().join("\n");
            let text: String = text.chars().take(room).collect();
            if text.trim().is_empty() {
                continue;
            }
            room -= text.chars().count();
            let cut = if room == 0 { "\n[The rest was cut]" } else { "" };
            parts.push(format!("From {}:\n{}{cut}", path.display(), text.trim()));
        }
    }
    parts.reverse();
    parts.join("\n\n")
}

#[tauri::command(async)]
pub fn project_rules(cwd: String) -> String {
    folder_rules(std::path::Path::new(&cwd), std::path::Path::new(&std::env::var("HOME").unwrap_or_default()), 32_768)
}

#[test]
fn project_rules_come_from_the_folder_up_to_home_without_the_personal_file() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    let app = home.join("work/repo/app");
    std::fs::create_dir_all(app.join(".claude")).unwrap();
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::create_dir_all(root.path().join("other")).unwrap();
    for dir in [".git", "sub", "docs"] {
        std::fs::create_dir_all(home.join("work/linked").join(dir)).unwrap();
    }
    for (path, text) in [
        ("home/.claude/CLAUDE.md", "personal"),
        ("home/CLAUDE.md", "home"),
        ("home/work/AGENTS.md", "outer agents"),
        ("home/work/repo/CLAUDE.md", "repo rules"),
        ("home/work/repo/AGENTS.md", "unused agents"),
        ("home/work/repo/app/.claude/CLAUDE.md", "app rules"),
        ("home/work/repo/app/CLAUDE.local.md", "local rules é"),
        ("CLAUDE.md", "outside"),
        ("home/work/linked/CLAUDE.md", "@AGENTS.md\nand @AGENTS.md inline"),
        ("home/work/linked/AGENTS.md", "agents text"),
        ("home/work/linked/sub/CLAUDE.md", "@../docs/AGENTS.md\n@../../AGENTS.md\n@~/.claude/CLAUDE.md\n@../../../.claude/CLAUDE.md"),
        ("home/work/linked/docs/AGENTS.md", "docs text\n@../AGENTS.md"),
        ("other/AGENTS.md", "other rules"),
    ] {
        std::fs::write(root.path().join(path), text).unwrap();
    }
    let bodies = |cwd: &std::path::Path, room| {
        folder_rules(cwd, &home, room).split("\n\n").filter_map(|part| part.split_once('\n')).map(|(_, text)| text.to_string()).collect::<Vec<_>>()
    };
    assert_eq!(bodies(&app, 1000), ["outer agents", "repo rules", "app rules", "local rules é"]);
    assert_eq!(bodies(&app, 26), ["repo\n[The rest was cut]", "app rules", "local rules é"]);
    assert_eq!(bodies(&app, 5), ["local\n[The rest was cut]"]);
    assert_eq!(bodies(&root.path().join("other"), 1000), ["other rules"]);
    assert_eq!(bodies(&home.join("work/linked/sub"), 1000), [
        "outer agents",
        "agents text\nand @AGENTS.md inline",
        "docs text\n@../AGENTS.md\n@../../AGENTS.md\n@~/.claude/CLAUDE.md\n@../../../.claude/CLAUDE.md",
    ]);
    for cwd in [home.clone(), home.join(".claude"), home.join("missing")] {
        assert_eq!(folder_rules(&cwd, &home, 1000), "");
    }
}

// Fold in the user's ~/.claude/CLAUDE.md so models get the same standing
// preferences Claude Code already loads on its own.
fn build_system(include_memory: bool, system: Option<&str>) -> String {
    let base = system.unwrap_or("");
    if !include_memory {
        return base.to_string();
    }
    let mem = shared_memory();
    if mem.is_empty() {
        base.to_string()
    } else {
        format!("User's standing preferences (from ~/.claude/CLAUDE.md — authoritative):\n{mem}\n\n{base}")
    }
}

fn completion_text(req: &RunReq) -> (String, String) {
    let system = build_system(req.include_memory, req.system.as_deref());
    if !req.agent {
        return (system, req.prompt.clone());
    }
    let skill = skill_dir().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
    let benches = repro_benches_block();
    let system = system.replace("{skill}", &skill).replace("{benches}", &benches);
    let prompt = req.prompt.replace("{skill}", &skill).replace("{benches}", &benches);
    let system = if req.resume.is_some() { system } else { with_lessons(system, &prompt) };
    (system, prompt)
}

fn spawn_browser_agent(cmd: std::process::Command) -> std::io::Result<std::process::Child> {
    let child = crate::own_group(cmd).spawn()?;
    crate::children::track(child.id());
    Ok(child)
}

fn spawn_with_prompt(mut cmd: std::process::Command, prompt: String) -> std::io::Result<std::process::Child> {
    cmd.stdin(std::process::Stdio::piped());
    let mut child = spawn_browser_agent(cmd)?;
    if let Some(mut stdin) = child.stdin.take() {
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = stdin.write_all(prompt.as_bytes());
        });
    }
    Ok(child)
}

fn wrap_up(session_id: &str, model: Option<&str>, running: &Mutex<std::collections::HashMap<String, u32>>, run_id: &str) -> Result<String, String> {
    let mut cmd = crate::agent_cmd(crate::local_cli::claude_bin());
    cmd.arg("-p")
        .arg("Your tool budget is exhausted. Do NOT call any tool. Write the final answer now, in the required format, from what you already found — say plainly which parts are unverified.")
        .arg("--resume")
        .arg(session_id)
        .arg("--max-turns")
        .arg("1")
        .arg("--effort")
        .arg("medium")
        .arg("--output-format")
        .arg("json")
        .arg("--permission-mode")
        .arg("default")
        .arg("--allowedTools")
        .arg("");
    if let Some(m) = model {
        cmd.arg("--model").arg(m);
    }
    let dir = agent_workdir();
    if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
        cmd.current_dir(&dir);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let child = spawn_browser_agent(cmd).map_err(|e| e.to_string())?;
    let agent = running.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.to_string(), child.id());
    let out = child.wait_with_output();
    if let Some(agent) = agent {
        running.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.to_string(), agent);
    }
    let v: serde_json::Value = serde_json::from_slice(&out.map_err(|e| e.to_string())?.stdout).map_err(|e| e.to_string())?;
    Ok(v["result"].as_str().unwrap_or("").to_string())
}

static STOPPED: Mutex<std::collections::BTreeMap<String, std::time::Instant>> = Mutex::new(std::collections::BTreeMap::new());
const STOPPED_NOTE: &str = "The run was stopped before it finished.";

fn remember_stop(run_id: &str) {
    let mut stopped = STOPPED.lock().unwrap_or_else(|e| e.into_inner());
    stopped.retain(|_, at| at.elapsed().as_secs() < 3600);
    stopped.insert(run_id.to_string(), std::time::Instant::now());
}

fn was_stopped(run_id: &str) -> bool {
    STOPPED.lock().unwrap_or_else(|e| e.into_inner()).contains_key(run_id)
}

fn push_step(progress: &Mutex<std::collections::HashMap<String, AgentProgress>>, rid: &str, s: String) {
    if let Some(p) = progress.lock().unwrap_or_else(|e| e.into_inner()).get_mut(rid) {
        if !p.done {
            p.steps.push(s);
        }
    }
}

fn finish_progress(
    progress: &Mutex<std::collections::HashMap<String, AgentProgress>>,
    rid: &str,
    text: Option<String>,
    err: Option<String>,
) {
    let mut map = progress.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(p) = map.get_mut(rid) {
        if p.done {
            return;
        }
        if let Some(t) = text {
            // The final answer is usually the last narration step too — drop the dup.
            if p.steps.last().map(|s| s.as_str()) == Some(t.as_str()) {
                p.steps.pop();
            }
            p.text = t;
        }
        if let Some(e) = err {
            p.error = Some(e);
        }
        p.done = true;
        p.finished_at = Some(std::time::Instant::now());
    }
}

// Spawn a Claude Code agent run in the background, parsing its stream-json into a
// per-run progress record the panel polls. Reads run auto (allowlist); the run
// lives in its own process group so Stop can kill it.
fn spawn_agent_run(
    mut conn: BridgeConn,
    system: String,
    prompt: String,
    run_id: String,
    mode: Option<String>,
    repro_root: String,
    running: Arc<Mutex<std::collections::HashMap<String, u32>>>,
    progress: Arc<Mutex<std::collections::HashMap<String, AgentProgress>>>,
    max_turns: Option<u32>,
    resume: Option<String>,
    push_to: Option<String>,
    pasted: Pasted,
) {
    let unattended = mode.as_deref() == Some("auto");
    let prompt = if unattended {
        format!("{prompt}\n\nNobody started this run by hand, so the repro helper is not available. Do not call it. Say the reproduction was not run.")
    } else {
        prompt
    };
    if conn.is_codex() {
        return spawn_codex_run(conn, system, prompt, run_id, mode, repro_root, running, progress, resume, push_to, pasted);
    }
    let is_pr = mode.as_deref() == Some("pr");
    let is_pr_push = mode.as_deref() == Some("pr-push");
    let is_verify = mode.as_deref() == Some("verify");
    progress.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), AgentProgress::default());
    let session_id = if resume.as_ref().map(|s| !s.is_empty()).unwrap_or(false) { None } else { Some(gen_uuid()) };
    let scratch = session_id.as_deref().and_then(agent_scratchpad);
    let prompt = match &scratch {
        Some(dir) => format!("{prompt}\n\nSCRATCHPAD: write any script or temp file ONLY under `{}` — it is the one writable place; /tmp, the bench and your memory folder are not.", dir.display()),
        None => prompt,
    };
    let full = format!("{}{}", if system.is_empty() { prompt } else { format!("{system}\n\n{prompt}") }, alter_skills_index());
    let mut cmd = crate::agent_cmd(crate::local_cli::claude_bin());
    cmd.arg("-p");
    if let Some(sid) = &session_id {
        cmd.arg("--session-id").arg(sid);
    }
    cmd
        .arg("--output-format")
        .arg("stream-json")
        .arg("--verbose");
    let model = if conn.model.is_empty() || conn.model == "claude-code" { None } else { Some(std::mem::take(&mut conn.model)) };
    if let Some(m) = &model {
        cmd.arg("--model").arg(m);
    }
    cmd.arg("--effort").arg("medium");
    cmd.env("CLAUDE_CODE_ENTRYPOINT", "claude-desktop");
    let repro = repro_benches().into_iter().map(|(_, d)| d).find(|d| std::path::Path::new(d).is_dir());
    let dir = if is_verify { repro.unwrap_or_else(agent_workdir) } else { agent_workdir() };
    if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
        cmd.current_dir(&dir);
    }
    if let Some(sid) = resume.as_ref().filter(|s| !s.is_empty()) {
        cmd.arg("--resume").arg(sid);
    }
    if is_pr || is_verify {
        cmd.arg("--allowedTools").arg(if is_pr { pr_allowed_tools() } else { verify_allowed_tools() });
        let denied = if is_pr { pr_disallowed_tools() } else { "Bash(git push:*) Bash(git config:*) Bash(git -c:*)".to_string() };
        cmd.arg("--disallowedTools").arg(format!("{denied} {}", private_read_denies().join(" ")));
        if let Some(settings) = git_guard_settings("work") {
            cmd.arg("--settings").arg(settings);
        }
    } else if is_pr_push {
        cmd.arg("--allowedTools").arg(pr_push_allowed_tools());
        match git_guard_settings(&push_to.map(|to| format!("push={to}")).unwrap_or_else(|| "push".into())) {
            Some(settings) => {
                cmd.arg("--settings").arg(settings);
            }
            None => {
                cmd.arg("--disallowedTools").arg("Bash(git push:*)");
            }
        }
    } else {
        cmd.arg("--allowedTools").arg(agent_allowed_tools(unattended));
        cmd.arg("--disallowedTools").arg(agent_disallowed_tools());
        match git_guard_settings("") {
            Some(settings) => {
                cmd.arg("--settings").arg(settings);
            }
            None => {
                cmd.arg("--disallowedTools").arg("Bash(git:*)");
            }
        }
    }
    cmd.arg("--permission-mode").arg("default");
    if !is_pr_push {
        cmd.env("GIT_CONFIG_COUNT", "1");
        cmd.env("GIT_CONFIG_KEY_0", "url.blocked://alter-no-push/.pushInsteadOf");
        cmd.env("GIT_CONFIG_VALUE_0", "");
    }
    // Safety net only: the prompt's tool budget is the real limit. A run that
    // hits this ends with what it has instead of looping.
    if let Some(n) = max_turns {
        cmd.arg("--max-turns").arg(n.to_string());
    }
    if !repro_root.is_empty() {
        cmd.env("ALTER_REPRO_ROOT", &repro_root);
    }
    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    std::thread::spawn(move || {
        let pasted = std::mem::ManuallyDrop::new(pasted);
        if was_stopped(&run_id) {
            return finish_progress(&progress, &run_id, None, Some(STOPPED_NOTE.into()));
        }
        let mut child = match spawn_with_prompt(cmd, full) {
            Ok(c) => c,
            Err(e) => {
                finish_progress(&progress, &run_id, None, Some(format!("can't run claude: {e}")));
                return;
            }
        };
        let _awake = crate::awake::job();
        running.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), child.id());
        if was_stopped(&run_id) {
            kill_group(child.id());
        }
        // Drain stderr on its own thread so a full pipe can't deadlock stdout.
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let sb = stderr_buf.clone();
            std::thread::spawn(move || {
                let mut s = String::new();
                let _ = err.read_to_string(&mut s);
                *sb.lock().unwrap_or_else(|e| e.into_inner()) = s;
            });
        }
        if let Some(out) = child.stdout.take() {
            use std::io::BufRead;
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                let v: serde_json::Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => {
                        // Claude Code prints its auth failures as plain text and then
                        // exits 0 with no result event, which would otherwise show up
                        // as a mystery empty reply.
                        let l = line.to_lowercase();
                        if l.contains("failed to authenticate") || l.contains("oauth session expired") || l.contains("please run /login") {
                            finish_progress(
                                &progress,
                                &run_id,
                                None,
                                Some("Claude Code is signed out — run `claude` in a terminal and sign in, then try again.".to_string()),
                            );
                            break;
                        }
                        continue;
                    }
                };
                if let Some(sid) = v["session_id"].as_str() {
                    let mut map = progress.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(p) = map.get_mut(&run_id) {
                        if p.session_id.is_none() {
                            p.session_id = Some(sid.to_string());
                        }
                    }
                }
                match v["type"].as_str().unwrap_or("") {
                    "assistant" => {
                        if let Some(content) = v["message"]["content"].as_array() {
                            for item in content {
                                match item["type"].as_str().unwrap_or("") {
                                    "text" => {
                                        let txt = item["text"].as_str().unwrap_or("");
                                        if !txt.trim().is_empty() {
                                            push_step(&progress, &run_id, txt.trim().to_string());
                                        }
                                    }
                                    "tool_use" => {
                                        let label = tool_label(item["name"].as_str().unwrap_or("tool"), &item["input"]);
                                        push_step(&progress, &run_id, format!("\u{25B8} {label}"));
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    "user" => {
                        if let Some(content) = v["message"]["content"].as_array() {
                            for item in content {
                                if item["type"].as_str() == Some("tool_result") {
                                    push_step(&progress, &run_id, format!("\u{21B3} {}", result_label(item)));
                                }
                            }
                        }
                    }
                    "result" => {
                        let is_err = v["is_error"].as_bool().unwrap_or(false);
                        let r = v["result"].as_str().unwrap_or("").to_string();
                        let capped = v["subtype"].as_str() == Some("error_max_turns");
                        let sid = progress.lock().unwrap_or_else(|e| e.into_inner()).get(&run_id).and_then(|p| p.session_id.clone());
                        if capped && sid.is_some() {
                            push_step(&progress, &run_id, "Budget reached — writing the verdict from what it has".to_string());
                            match wrap_up(sid.as_deref().unwrap_or(""), model.as_deref(), &running, &run_id) {
                                Ok(text) if !text.trim().is_empty() => finish_progress(&progress, &run_id, Some(text), None),
                                _ => finish_progress(&progress, &run_id, None, Some("ran out of steps before reaching a verdict — try again".to_string())),
                            }
                        } else if is_err {
                            let msg = if r.is_empty() { "the agent hit an error".to_string() } else { r };
                            finish_progress(&progress, &run_id, None, Some(msg));
                        } else {
                            finish_progress(&progress, &run_id, Some(r), None);
                        }
                    }
                    _ => {}
                }
            }
        }
        let _ = child.wait();
        running.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
        // No result event (killed, crashed, limit): close out sensibly.
        let mut map = progress.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = map.get_mut(&run_id) {
            if !p.done {
                let err = stderr_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
                if was_stopped(&run_id) {
                    p.error = Some(STOPPED_NOTE.into());
                } else if !err.trim().is_empty() {
                    p.error = Some(err.trim().to_string());
                } else {
                    p.error = Some("The agent stopped without an answer (it may have been stopped or hit the session limit).".to_string());
                }
                p.done = true;
                p.finished_at = Some(std::time::Instant::now());
            }
            delete_if_answered(pasted, p);
        }
    });
}

fn resolve_conn(state: &BridgeState, id: &str, needs_agent: bool) -> Result<BridgeConn, (u16, String)> {
    let conns = state.conns.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = conns.iter().find(|c| c.id == id) {
        return Ok(c.clone());
    }
    if needs_agent {
        if let Some(c) = conns.iter().find(|c| c.is_claude_code()).or_else(|| conns.iter().find(|c| c.is_codex())) {
            return Ok(c.clone());
        }
    }
    let msg = if conns.is_empty() {
        "Alter hasn't loaded its models yet. Open the Alter window, then try again."
    } else if needs_agent {
        "This action needs Claude Code or Codex, and Alter has neither. Add one in Alter under Settings, Connections."
    } else {
        "The model picked for this action was removed from Alter. Open the Alter extension settings and pick a model again."
    };
    Err((404, serde_json::json!({ "error": msg, "code": "unknown_connection" }).to_string()))
}

#[tauri::command]
pub fn bridge_info(state: State<BridgeState>) -> serde_json::Value {
    serde_json::json!({ "port": BRIDGE_PORT, "token": *state.token.lock().unwrap_or_else(|e| e.into_inner()) })
}

#[tauri::command]
pub fn bridge_sync(state: State<BridgeState>, connections: Vec<BridgeConn>) {
    *state.conns.lock().unwrap_or_else(|e| e.into_inner()) = connections;
}

#[derive(serde::Deserialize)]
pub struct AlterSkill {
    name: String,
    #[serde(default)]
    description: String,
    instructions: String,
}

fn skill_slug(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")
}

#[tauri::command]
pub fn bridge_set_skills(skills: Vec<AlterSkill>) -> Result<(), String> {
    let dir = alter_skills_dir();
    let _ = std::fs::remove_dir_all(&dir);
    for s in skills {
        let slug = skill_slug(&s.name);
        if slug.is_empty() || s.instructions.trim().is_empty() {
            continue;
        }
        let d = dir.join(&slug);
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        let desc = s.description.replace('\n', " ").replace('"', "'");
        std::fs::write(d.join("SKILL.md"), format!("---\nname: {slug}\ndescription: \"{desc}\"\n---\n\n{}\n", s.instructions.trim())).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn alter_skills_index() -> String {
    let Ok(rd) = std::fs::read_dir(alter_skills_dir()) else { return String::new() };
    let mut lines: Vec<String> = rd
        .flatten()
        .filter_map(|e| {
            let f = e.path().join("SKILL.md");
            let raw = std::fs::read_to_string(&f).ok()?;
            let desc = raw.lines().find_map(|l| l.strip_prefix("description: ")).unwrap_or("").trim_matches('"').to_string();
            Some(format!("- {}: {desc} (read {} when it applies)", e.file_name().to_string_lossy(), f.display()))
        })
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    lines.sort();
    format!("\n\nSkills added in Alter:\n{}", lines.join("\n"))
}

#[tauri::command]
pub fn bridge_set_repro_root(
    state: State<BridgeState>,
    root: String,
    benches: std::collections::HashMap<String, String>,
    #[allow(non_snake_case)] mariadbPassword: String,
    #[allow(non_snake_case)] frappeSite: String,
    #[allow(non_snake_case)] frappeApiKey: String,
    #[allow(non_snake_case)] frappeApiSecret: String,
    #[allow(non_snake_case)] agentWorkdir: String,
    #[allow(non_snake_case)] prBot: String,
    #[allow(non_snake_case)] prRepos: String,
) {
    // Set every repro var on the whole process env so in-process spawns (Alter
    // chat's claude_code, the bridge's agents) inherit them for free. The
    // fr-assistant Terminal launch (a fresh login shell) exports them from the
    // `repro_env` string below.
    let mut exports = String::new();
    static BEFORE: Mutex<std::collections::BTreeMap<String, Option<std::ffi::OsString>>> = Mutex::new(std::collections::BTreeMap::new());
    let mut before = BEFORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut set = |k: &str, v: &str| {
        if v.is_empty() {
            match before.remove(k) {
                Some(Some(old)) => std::env::set_var(k, old),
                Some(None) => std::env::remove_var(k),
                None => {}
            }
        } else {
            before.entry(k.to_string()).or_insert_with(|| std::env::var_os(k));
            std::env::set_var(k, v);
            exports.push_str(&format!("export {}='{}'\n", k, v.replace('\'', "'\\''")));
        }
    };
    set("ALTER_REPRO_ROOT", &root);
    for ver in ["develop", "version-16", "version-15"] {
        if !benches.contains_key(ver) {
            set(&format!("ALTER_REPRO_{}", ver.to_uppercase().replace('-', "_")), "");
        }
    }
    for (ver, path) in &benches {
        if !ver.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
            continue;
        }
        let key = format!("ALTER_REPRO_{}", ver.to_uppercase().replace('-', "_"));
        set(&key, path);
    }
    set("MYSQL_ROOT_PASSWORD", &mariadbPassword);
    set("FRAPPE_SITE", &frappeSite);
    set("FRAPPE_API_KEY", &frappeApiKey);
    set("FRAPPE_API_SECRET", &frappeApiSecret);
    set("ALTER_PR_BOT", prBot.trim());
    set("ALTER_PR_REPOS", prRepos.trim());
    if agentWorkdir.trim().is_empty() {
        std::env::remove_var("ALTER_AGENT_WORKDIR");
    } else {
        set("ALTER_AGENT_WORKDIR", agentWorkdir.trim());
    }
    *state.repro_root.lock().unwrap_or_else(|e| e.into_inner()) = root;
    *state.repro_env.lock().unwrap_or_else(|e| e.into_inner()) = exports;
}

// Reasoning models (e.g. laguna) wrap their thinking in <think>…</think>; the
// answer is whatever follows the final closing tag.
fn strip_think(s: &str) -> String {
    let tail = match s.rfind("</think>") {
        Some(i) => &s[i + "</think>".len()..],
        None => s,
    };
    tail.replace("<think>", "").trim().to_string()
}

fn gen_uuid() -> String {
    let t = gen_token();
    format!("{}-{}-4{}-a{}-{}", &t[0..8], &t[8..12], &t[13..16], &t[17..20], &t[20..32])
}

#[cfg(not(unix))]
fn agent_scratchpad(_session_id: &str) -> Option<std::path::PathBuf> {
    None
}

#[cfg(unix)]
fn agent_scratchpad(session_id: &str) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let uid = unsafe { libc::geteuid() };
    let top = std::path::PathBuf::from(format!("/private/tmp/claude-{uid}"));
    let _ = std::fs::DirBuilder::new().mode(0o700).create(&top);
    let meta = std::fs::symlink_metadata(&top).ok()?;
    if !meta.is_dir() || meta.uid() != uid {
        return None;
    }
    std::fs::set_permissions(&top, std::fs::Permissions::from_mode(0o700)).ok()?;
    let slug = agent_workdir().replace('/', "-");
    let dir = top.join(slug).join(session_id).join("scratchpad");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

pub fn gen_token() -> String {
    let mut buf = [0u8; 16];
    let ok = std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut buf))
        .is_ok();
    if !ok || buf.iter().all(|b| *b == 0) {
        // Fallback entropy: std's RandomState is seeded from the OS per instance.
        use std::hash::{BuildHasher, Hasher};
        for chunk in buf.chunks_mut(8) {
            let mut h = std::collections::hash_map::RandomState::new().build_hasher();
            h.write_u128(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0),
            );
            h.write_u32(std::process::id());
            let bytes = h.finish().to_le_bytes();
            chunk.copy_from_slice(&bytes[..chunk.len()]);
        }
    }
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

// Resolve a connection to a completion. HTTP → OpenAI-compatible call; Claude
// Code → one-shot `claude -p` (headless), so the extension gets your local
// subscription with no key.
async fn run_completion(
    conn: &BridgeConn,
    system: Option<&str>,
    prompt: &str,
    agent: bool,
    reg: Option<(&Mutex<std::collections::HashMap<String, u32>>, &str)>,
) -> Result<String, String> {
    let _awake = crate::awake::job();
    if conn.is_claude_code() {
        let full = match system {
            Some(s) if !s.is_empty() => format!("{s}\n\n{prompt}"),
            _ => prompt.to_string(),
        };
        let mut cmd = crate::agent_cmd(crate::local_cli::claude_bin());
        cmd.arg("-p").env("CLAUDE_CODE_SKIP_PROMPT_HISTORY", "1");
        if !conn.model.is_empty() && conn.model != "claude-code" {
            cmd.arg("--model").arg(&conn.model);
        }
        if agent {
            let dir = agent_workdir();
            if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
                cmd.current_dir(&dir);
            }
            cmd.arg("--allowedTools").arg(agent_allowed_tools(false));
            cmd.arg("--disallowedTools").arg(agent_disallowed_tools());
            cmd.arg("--permission-mode").arg("default");
        } else {
            cmd.args(["--tools", "", "--strict-mcp-config"]);
        }
        // Spawn in its own process group so Stop can signal the whole tree
        // (claude + any tool subprocess), and register the pid for /cancel.
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        let child = spawn_with_prompt(cmd, full).map_err(|e| e.to_string())?;
        if let Some((map, id)) = reg {
            map.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), child.id());
        }
        let waited = child.wait_with_output();
        if let Some((map, id)) = reg {
            map.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        }
        let out = waited.map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
        } else {
            // Claude prints limit/auth errors to stdout on some failures, so fall
            // back to stdout when stderr is empty — otherwise the caller only sees
            // a bare non-zero exit ("Bridge error 502").
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Err(if err.is_empty() { stdout } else { err })
        }
    } else if conn.is_codex() {
        let full = match system {
            Some(s) if !s.is_empty() => format!("{s}\n\n{prompt}"),
            _ => prompt.to_string(),
        };
        let bin = crate::local_cli::find("codex").ok_or("Codex is not installed. Install it in Alter, Settings, Connections, Codex.")?;
        if !agent && !codex_runs_without_tools(&bin) {
            return Err("This action runs without tools, and the installed Codex cannot do that. Update Codex, or pick another model for this action in the Alter extension settings.".into());
        }
        let home = if agent {
            codex_home("agent", &codex_rules(&agent_allowed_tools(false), &agent_disallowed_tools(), true), true)
        } else {
            codex_home("plain", "", false)
        }
        .map_err(|e| format!("can't prepare the Codex folder: {e}"))?;
        let mut cmd = crate::agent_cmd(&bin);
        cmd.args(["exec", "--json", "--skip-git-repo-check", "--ephemeral"]);
        cmd.args(["-c", "sandbox_mode=\"read-only\"", "-c", "approval_policy=\"never\""]);
        if !agent {
            cmd.args(["-c", "features.shell_tool=false", "-c", "web_search=\"disabled\""]);
        }
        if !conn.model.is_empty() && conn.model != "codex" {
            cmd.arg("-m").arg(&conn.model);
        }
        cmd.arg("-");
        cmd.env("CODEX_HOME", &home);
        let dir = if agent { agent_workdir() } else { home.join("empty").to_string_lossy().into_owned() };
        if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
            cmd.current_dir(&dir);
        }
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        let child = spawn_with_prompt(cmd, full).map_err(|e| e.to_string())?;
        if let Some((map, id)) = reg {
            map.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), child.id());
        }
        let waited = child.wait_with_output();
        if let Some((map, id)) = reg {
            map.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        }
        let out = waited.map_err(|e| e.to_string())?;
        let (mut text, mut error) = (String::new(), String::new());
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
            match (v["type"].as_str().unwrap_or(""), v["item"]["type"].as_str().unwrap_or("")) {
                ("item.completed", "agent_message") => text = v["item"]["text"].as_str().unwrap_or("").trim().to_string(),
                ("item.completed", "error") => error = v["item"]["message"].as_str().unwrap_or("").to_string(),
                ("turn.failed", _) | ("error", _) => {
                    error = v["error"]["message"].as_str().or(v["message"].as_str()).unwrap_or("Codex stopped with an error").to_string()
                }
                _ => {}
            }
        }
        if !text.is_empty() {
            Ok(text)
        } else if !error.is_empty() {
            Err(error)
        } else {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            Err(if err.is_empty() { "Codex returned no answer".into() } else { err })
        }
    } else {
        let base = conn.base_url.trim_end_matches('/');
        let (client, api_key) = crate::credentials::provider(conn.api_key.clone(), base).await?;
        let mut messages = Vec::new();
        if let Some(s) = system {
            if !s.is_empty() {
                messages.push(serde_json::json!({ "role": "system", "content": s }));
            }
        }
        messages.push(serde_json::json!({ "role": "user", "content": prompt }));
        let body = serde_json::json!({ "model": conn.model, "messages": messages, "stream": false });
        let resp = client
            .post(format!("{}/chat/completions", base))
            .timeout(std::time::Duration::from_secs(120))
            .bearer_auth(&api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let text = resp.text().await.unwrap_or_default();
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if let Some(c) = v["choices"][0]["message"]["content"].as_str() {
            Ok(c.trim().to_string())
        } else {
            Err(v["error"]["message"].as_str().unwrap_or("no response").to_string())
        }
    }
}

fn json_response(status: u16, body: String) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let mut r = tiny_http::Response::from_string(body).with_status_code(status);
    for (k, v) in [
        ("Content-Type", "application/json"),
    ] {
        if let Ok(h) = tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()) {
            r.add_header(h);
        }
    }
    r
}

fn pairing_token(path: &std::path::Path) -> std::io::Result<String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    let mut token = String::new();
    file.read_to_string(&mut token)?;
    if !token.trim().is_empty() {
        return Ok(token.trim().to_string());
    }
    let token = gen_token();
    file.write_all(token.as_bytes())?;
    Ok(token)
}

#[cfg(all(test, unix))]
mod bridge_file_tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn ordinary_page_text_is_not_an_agent_template() {
        let req: RunReq = serde_json::from_value(serde_json::json!({
            "connectionId": "sample",
            "system": "Fix grammar",
            "prompt": "Check {skill} and {benches}."
        })).unwrap();
        let (system, prompt) = completion_text(&req);
        assert_eq!(system, "Fix grammar");
        assert_eq!(prompt, req.prompt);
    }

    #[test]
    fn codex_runs_keep_the_model_settings_and_drop_the_connectors() {
        let raw = "model = \"m\"\nnotify = [\n  \"say\",\n]\nmodel_provider = \"p\"\nmcp_servers.a.command = \"x\"\ndeveloper_instructions = \"\"\"\n[mcp_servers.b]\n\"\"\"\n[mcp_servers.c]\nargs = [\n  \"y\",\n]\n[mcp_servers.c.env]\nK = \"v\"\n[model_providers.p]\nbase_url = \"u\"\n[\"plugins\".\"d@e\"]\nenabled = true\n[features]\napps = true\n[tui]\nz = 1\n";
        let kept: toml::Table = toml::from_str("model = \"m\"\nmodel_provider = \"p\"\ndeveloper_instructions = \"[mcp_servers.b]\\n\"\n[model_providers.p]\nbase_url = \"u\"\n[tui]\nz = 1\n[features]\napps = false\n").unwrap();
        let read = |raw: &str| toml::from_str::<toml::Table>(&codex_config(raw, &["apps"]).unwrap()).unwrap();
        assert_eq!(read(raw), kept);
        let odd = "notify = [\n\"say\",\n]\n  mcp_servers.x.command = \"y\"\n  plugins = { a = 1 }\n  model = \"m\"\n[ mcp_servers . z ] # note\ncommand = \"c\"\n[[hooks.Stop]]\nb = 2\n";
        assert_eq!(read(odd), toml::from_str("model = \"m\"\nfeatures.apps = false").unwrap());
        assert_eq!(read(""), toml::from_str("features.apps = false").unwrap());
        assert!(codex_config("notify = [", &["apps"]).is_err());
    }

    #[test]
    fn a_mirrored_skill_is_updated_in_place() {
        let base = std::env::temp_dir().join(format!("alter-mirror-test-{}", gen_token()));
        let (src, dst) = (base.join("src"), base.join("dst"));
        std::fs::create_dir_all(src.join("scripts")).unwrap();
        std::fs::write(src.join("SKILL.md"), "one").unwrap();
        std::fs::write(src.join("old.md"), "old").unwrap();
        mirror_skill(&src, &dst).unwrap();
        let written = || std::fs::metadata(dst.join("SKILL.md")).unwrap().modified().unwrap();
        let first = written();
        std::fs::remove_file(src.join("old.md")).unwrap();
        mirror_skill(&src, &dst).unwrap();
        assert!(written() == first && dst.join("scripts").is_dir() && std::fs::symlink_metadata(dst.join("old.md")).is_err());
        std::fs::write(src.join("SKILL.md"), "two").unwrap();
        mirror_skill(&src, &dst).unwrap();
        assert_eq!(std::fs::read_to_string(dst.join("SKILL.md")).unwrap(), "two");
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_feedback_file_that_does_not_parse_is_left_alone() {
        let path = std::env::temp_dir().join(format!("alter-feedback-test-{}", gen_token())).join("pr.json");
        change_feedback(Some(path.clone()), |items| items.push(serde_json::json!({"id": "a"}))).unwrap();
        assert_eq!(read_feedback(&path).unwrap().len(), 1);
        std::fs::write(&path, "[{\"id\": \"a\"},]").unwrap();
        assert!(change_feedback(Some(path.clone()), |items| items.clear()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[{\"id\": \"a\"},]");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn pull_request_references_name_a_github_repository() {
        assert!(valid_pr("frappe/frappe", "123") && valid_pr("some-org/.github", "7") && valid_pr("octocat_acme/repo", "1"));
        for (repo, num) in [("git@example.com:x/y", "1"), ("frappe/frappe", "1; ls"), ("-R/x", "1"), ("https://example.com/x/y", "1"), ("frappe", "1"), ("a/b/c", "1"), ("frappe/..", "1")] {
            assert!(!valid_pr(repo, num), "{repo} {num}");
        }
    }

    #[test]
    fn token_permissions_are_repaired_without_changing_pairing() {
        let path = std::env::temp_dir().join(format!("alter-token-test-{}", gen_token()));
        let token = pairing_token(&path).unwrap();
        assert_eq!(token.len(), 32);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(pairing_token(&path).unwrap(), token);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn signed_requests_match_the_token_and_are_accepted_once() {
        assert_eq!(hmac_hex("Jefe", &["what do ya want for nothing?"]), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        let (time, old, nonce) = (now.to_string(), (now - 120_000).to_string(), gen_token());
        let sign = hmac_hex("token", &["POST", "/cancel", &nonce, &time, "{}"]);
        assert!(!signed_request("other", "POST", "/cancel", &nonce, &time, "{}", &sign));
        assert!(!signed_request("token", "POST", "/cancel", &nonce, &time, "{\"runId\":\"x\"}", &sign));
        assert!(signed_request("token", "POST", "/cancel", &nonce, &time, "{}", &sign));
        assert!(!signed_request("token", "POST", "/cancel", &nonce, &time, "{}", &sign));
        let nonce = gen_token();
        let sign = hmac_hex("token", &["GET", "/runs", &nonce, &old, ""]);
        assert!(!signed_request("token", "GET", "/runs", &nonce, &old, "", &sign));
    }

    #[test]
    fn private_files_never_overwrite_existing_files_or_follow_symlinks() {
        let path = std::env::temp_dir().join(format!("alter-private-test-{}", gen_token()));
        let link = path.with_extension("link");
        write_private(&path, b"fixture").unwrap();
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        symlink(&path, &link).unwrap();
        assert!(pairing_token(&link).is_err());
        assert!(write_private(&link, b"replaced").is_err());
        assert!(write_private(&path, b"replaced").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "fixture");
        std::fs::remove_file(link).unwrap();
        std::fs::remove_file(path).unwrap();
    }
}

pub fn start(app: AppHandle) {
    std::thread::spawn(delete_old_pasted);
    // Load or mint the pairing token, persisted in the app data dir.
    let token = (|| {
        let dir = app.path().app_data_dir().ok()?;
        let _ = std::fs::create_dir_all(&dir);
        pairing_token(&dir.join("bridge.token")).ok()
    })()
    .unwrap_or_else(gen_token);

    if let Some(state) = app.try_state::<BridgeState>() {
        *state.token.lock().unwrap_or_else(|e| e.into_inner()) = token.clone();
    }

    let server = match tiny_http::Server::http(("127.0.0.1", BRIDGE_PORT)) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("bridge: failed to bind 127.0.0.1:{BRIDGE_PORT}: {e}");
            return;
        }
    };
    if let Some(state) = app.try_state::<BridgeState>() {
        state.listening.store(true, std::sync::atomic::Ordering::Release);
    }
    std::thread::spawn(move || {
        // One thread per request: a long streaming response must not block the
        // rest (posting, follow-ups, /connections) while it runs.
        for req in server.incoming_requests() {
            let app = app.clone();
            std::thread::spawn(move || serve(req, app));
        }
    });
}

fn serve(mut req: tiny_http::Request, app: AppHandle) {
    let method = req.method().clone();
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("").to_string();

    if method == tiny_http::Method::Options {
        let _ = req.respond(cors_empty(204));
        return;
    }

    let header = |name: &'static str| {
        req.headers()
            .iter()
            .find(|h| h.field.equiv(name))
            .map(|h| h.value.as_str().to_string())
            .unwrap_or_default()
    };
    let auth = header("Authorization");
    let nonce = header("X-Alter-Nonce");
    let time = header("X-Alter-Time");
    let sign = header("X-Alter-Sign");
    let expected = app
        .try_state::<BridgeState>()
        .map(|s| s.token.lock().unwrap_or_else(|e| e.into_inner()).clone())
        .unwrap_or_default();
    let bearer = !expected.is_empty() && auth == format!("Bearer {expected}");
    if !bearer && (expected.is_empty() || sign.is_empty()) {
        let _ = req.respond(json_response(401, "{\"error\":\"unauthorized\"}".into()));
        return;
    }

    let body = if method == tiny_http::Method::Get {
        String::new()
    } else {
        let mut b = String::new();
        let _ = req.as_reader().read_to_string(&mut b);
        b
    };

    if !bearer && !signed_request(&expected, method.as_str(), &url, &nonce, &time, &body, &sign) {
        let _ = req.respond(json_response(401, "{\"error\":\"unauthorized\"}".into()));
        return;
    }

    let response = handle(&app, &method, &path, &body);
    let proof = (!bearer).then(|| hmac_hex(&expected, &[&nonce, &response.0.to_string(), &response.1]));
    let mut out = json_response(response.0, response.1);
    if let Some(h) = proof.and_then(|p| tiny_http::Header::from_bytes("X-Alter-Proof".as_bytes(), p.as_bytes()).ok()) {
        out.add_header(h);
    }
    let _ = req.respond(out);
}

fn trusted_association(association: &str) -> bool {
    matches!(association, "OWNER" | "MEMBER" | "COLLABORATOR")
}

fn hmac_hex(key: &str, parts: &[&str]) -> String {
    use sha2::{Digest, Sha256};
    let mut block = [0u8; 64];
    let raw = key.as_bytes();
    if raw.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(raw));
    } else {
        block[..raw.len()].copy_from_slice(raw);
    }
    let inner = Sha256::new().chain_update(block.map(|b| b ^ 0x36)).chain_update(parts.join("\n").as_bytes()).finalize();
    let outer = Sha256::new().chain_update(block.map(|b| b ^ 0x5c)).chain_update(inner).finalize();
    outer.iter().map(|b| format!("{b:02x}")).collect()
}

fn signed_request(token: &str, method: &str, url: &str, nonce: &str, time: &str, body: &str, sign: &str) -> bool {
    static SEEN: std::sync::OnceLock<Mutex<std::collections::HashMap<String, std::time::Instant>>> = std::sync::OnceLock::new();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i128).unwrap_or(0);
    let fresh = time.parse::<i128>().map(|t| (now - t).abs() < 60_000).unwrap_or(false);
    let want = hmac_hex(token, &[method, url, nonce, time, body]);
    let same = want.len() == sign.len() && want.bytes().zip(sign.bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0;
    if !fresh || !same || nonce.len() < 16 || nonce.len() > 64 {
        return false;
    }
    let mut seen = SEEN.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    seen.retain(|_, at| at.elapsed() < std::time::Duration::from_secs(120));
    seen.insert(nonce.to_string(), std::time::Instant::now()).is_none()
}

// One line of what a tool actually returned, so the feed shows execution and not
// just intent. Long output stays on the agent's side: the panel gets the first
// line and a count, never the whole blob.
fn result_label(item: &serde_json::Value) -> String {
    let raw = match &item["content"] {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(a) => a
            .iter()
            .filter_map(|x| x["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    let lines: Vec<&str> = raw.lines().map(|l| l.trim_end()).filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return "no output".to_string();
    }
    let head: String = lines[0].chars().take(120).collect();
    let more = lines.len() - 1;
    let tail = if more > 0 { format!(" (+{more} lines)") } else { String::new() };
    let prefix = if item["is_error"].as_bool().unwrap_or(false) { "error: " } else { "" };
    format!("{prefix}{head}{tail}")
}

fn tool_label(name: &str, input: &serde_json::Value) -> String {
    let arg = input["command"]
        .as_str()
        .or_else(|| input["file_path"].as_str())
        .or_else(|| input["pattern"].as_str())
        .or_else(|| input["url"].as_str())
        .or_else(|| input["query"].as_str())
        .unwrap_or("");
    let arg: String = arg.chars().take(80).collect();
    if arg.is_empty() {
        name.to_string()
    } else {
        format!("{name}: {arg}")
    }
}

fn cors_empty(status: u16) -> tiny_http::Response<std::io::Empty> {
    tiny_http::Response::empty(status)
}

const NOT_OFFICIAL: &str = "The installed frappe-support-diagnosis skill comes from another plugin. Remove that plugin, then install Frappe Support in Alter, Settings, Customize, Plugins.";

// ---- Support prompts live in the skill (prompts.json); the bridge renders them
// so every surface (helpdesk panel, Alter chat, terminal) uses the same text.
fn skill_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").filter(|_| crate::plugins::trusted("frappe-support-diagnosis")).map(|h| std::path::Path::new(&h).join(".claude/skills/frappe-support-diagnosis"))
}

// Literal per-version repro bench paths for the verify prompt. The agent can't
// expand $ALTER_REPRO_* itself (Claude Code denies any command with shell
// expansion), so the bridge resolves the paths and injects them as {benches}.
fn repro_benches() -> Vec<(&'static str, String)> {
    ["develop", "version-16", "version-15"]
        .into_iter()
        .filter_map(|v| {
            let path = std::env::var(format!("ALTER_REPRO_{}", v.to_uppercase().replace('-', "_"))).ok()?;
            (!path.is_empty()).then_some((v, path))
        })
        .collect()
}

fn repro_benches_block() -> String {
    let lines: Vec<String> = repro_benches().into_iter().map(|(v, path)| format!("{v} → {path}")).collect();
    if lines.is_empty() {
        "(no repro benches configured. Tell the user to set them in Alter, Settings, Support agent, Repro benches, then stop)".to_string()
    } else {
        lines.join("; ")
    }
}

fn reply_voice(fallback: &str) -> String {
    let body = skill_dir()
        .and_then(|d| std::fs::read_to_string(d.with_file_name("plain-writing").join("SKILL.md")).ok())
        .map(|raw| raw.splitn(3, "---").nth(2).unwrap_or(&raw).trim().to_string())
        .unwrap_or_default();
    if body.is_empty() {
        return fallback.to_string();
    }
    format!("HOW TO WRITE IT, follow this exactly:\n\n{body}\n\n{fallback}")
}

fn load_prompts() -> Result<serde_json::Value, String> {
    let p = skill_dir().ok_or(NOT_OFFICIAL)?.join("prompts.json");
    let raw = std::fs::read_to_string(&p).map_err(|_| "prompts.json not installed — install the support skill".to_string())?;
    serde_json::from_str(&raw).map_err(|e| format!("prompts.json invalid: {e}"))
}

fn join_lines(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "),
        serde_json::Value::String(s) => s.clone(),
        _ => String::new(),
    }
}

fn fill(t: &str, vars: &[(&str, &str)]) -> String {
    let mut out = t.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("{{{k}}}"), v);
    }
    out
}

// context.py output, kept just long enough that the panel card and the agent
// start share one run instead of hitting the helpdesk twice.
static CTX_CACHE: std::sync::OnceLock<Mutex<std::collections::HashMap<String, (std::time::Instant, String)>>> = std::sync::OnceLock::new();
const CTX_TTL_SECS: u64 = 60;

fn ticket_context(ticket: &str, fresh: bool) -> Result<String, String> {
    let cache = CTX_CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    if let Some((at, json)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(ticket) {
        if !fresh && at.elapsed().as_secs() < CTX_TTL_SECS {
            return Ok(json.clone());
        }
    }
    let script = skill_dir().ok_or(NOT_OFFICIAL)?.join("scripts/context.py");
    if !script.is_file() {
        return Err("context script not installed".into());
    }
    let out = crate::run_within(std::process::Command::new("python3").arg(&script).arg(ticket).arg("--json").current_dir(agent_workdir()), CLI_SECS)
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stdout).chars().take(300).collect());
    }
    let json = String::from_utf8_lossy(&out.stdout).to_string();
    cache.lock().unwrap_or_else(|e| e.into_inner()).insert(ticket.to_string(), (std::time::Instant::now(), json.clone()));
    Ok(json)
}

fn handle(app: &AppHandle, method: &tiny_http::Method, path: &str, body: &str) -> (u16, String) {
    let state = match app.try_state::<BridgeState>() {
        Some(s) => s,
        None => return (500, "{\"error\":\"no state\"}".into()),
    };

    match (method, path) {
        (tiny_http::Method::Get, "/runs") => (200, serde_json::Value::Array(runs_snapshot(&state)).to_string()),
        (tiny_http::Method::Post, "/update") => {
            let v = if repo_root().join(".git").exists() {
                self_update()
            } else {
                serde_json::json!({
                    "ok": false,
                    "error": "Download the newest Alter from GitHub, replace the extension folder with the new one and reload it.",
                    "url": "https://github.com/iamejaaz/alter/archive/refs/heads/master.zip"
                })
            };
            (if v["ok"].as_bool() == Some(true) { 200 } else { 409 }, v.to_string())
        }
        (tiny_http::Method::Post, "/feedback") => {
            let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
            let area = v["area"].as_str().unwrap_or("");
            let text = v["text"].as_str().unwrap_or("").trim().chars().take(1000).collect::<String>();
            if feedback_path(area).is_none() || text.is_empty() {
                return (400, "{\"error\":\"area and text are required\"}".into());
            }
            let id = gen_token();
            let item = serde_json::json!({
                "id": id,
                "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
                "ref": v["ref"].as_str().unwrap_or("").chars().take(200).collect::<String>(),
                "text": text,
            });
            match change_feedback(feedback_path(area), |items| items.push(item)) {
                Ok(()) => (200, serde_json::json!({ "ok": true, "id": id }).to_string()),
                Err(e) => (500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/feedback-remove") => {
            let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
            let area = v["area"].as_str().unwrap_or("");
            let id = v["id"].as_str().unwrap_or("");
            match change_feedback(feedback_path(area), |items| items.retain(|x| x["id"].as_str() != Some(id))) {
                Ok(()) => (200, "{\"ok\":true}".into()),
                Err(e) => (500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/dismiss") => {
            let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
            dismiss_runs(&state, v["runId"].as_str());
            (200, "{\"ok\":true}".into())
        }
        (tiny_http::Method::Get, "/connections") => {
            let list: Vec<ConnInfo> = state
                .conns
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .map(|c| ConnInfo {
                    id: c.id.clone(),
                    name: if c.is_claude_code() { "Claude Code".into() } else { c.name.clone() },
                    is_claude_code: c.is_claude_code(),
                    is_agent: c.is_agent(),
                })
                .collect();
            (200, serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()))
        }
        (tiny_http::Method::Post, "/cli-update") => {
            let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
            let kind = v["kind"].as_str().unwrap_or("claude").to_string();
            match crate::local_cli::install_in_terminal(kind, Some(true)) {
                Ok(cmd) => (200, serde_json::json!({ "ok": true, "command": cmd }).to_string()),
                Err(e) => (500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Get, "/browser/next") => (200, crate::tab_control::next_command().to_string()),
        (tiny_http::Method::Post, "/browser/result") => crate::tab_control::put_result(body),
        (tiny_http::Method::Post, "/mcp") => crate::tab_control::mcp(body),
        (tiny_http::Method::Get, "/mcp") => (405, String::new()),
        (tiny_http::Method::Get, "/ext-version") => {
            let v = git_out(&repo_root(), &["log", "-1", "--format=%h", "--", "extension/"]).unwrap_or_default();
            (200, serde_json::json!({ "version": v }).to_string())
        }
        (tiny_http::Method::Get, "/repro-info") => {
            // Which repro benches are configured (so the extension can gate the
            // Verify-on-bench action). Read the same env the agents get.
            let versions: Vec<&str> = repro_benches().into_iter().map(|(v, _)| v).collect();
            let has_root = std::env::var("ALTER_REPRO_ROOT").map(|s| !s.is_empty()).unwrap_or(false);
            let configured = has_root || !versions.is_empty();
            let skills = std::env::var_os("HOME").map(|home| std::path::Path::new(&home).join(".claude/skills")).unwrap_or_default();
            (200, serde_json::json!({
                "configured": configured, "versions": versions, "bot": pr_bot(),
                "support": skill_dir().is_some_and(|d| d.join("prompts.json").is_file()),
                "review": skills.join("frappe-pr-review/SKILL.md").is_file(),
            }).to_string())
        }
        (tiny_http::Method::Post, "/ticket-context") => {
            #[derive(serde::Deserialize)]
            struct C {
                ticket: String,
            }
            let req: C = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            let ticket = req.ticket.trim().to_string();
            if ticket.is_empty() || !ticket.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return (400, "{\"error\":\"bad ticket id\"}".into());
            }
            match ticket_context(&ticket, true) {
                Ok(json) => (200, json),
                Err(e) => (500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/support") => {
            // Thin surface API: {ticket, verb, connectionId, ...}. The bridge renders
            // the skill's prompts, attaches the context bundle, and starts the run.
            // render_only returns the text instead (handoff into a chat/terminal).
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct S {
                ticket: String,
                verb: String,
                #[serde(default)]
                connection_id: String,
                #[serde(default)]
                site: String,
                #[serde(default)]
                voice: String,
                #[serde(default)]
                transcript: String,
                #[serde(default)]
                question: String,
                #[serde(default)]
                resume: Option<String>,
                #[serde(default)]
                images: Vec<String>,
                #[serde(default)]
                issue: String,
                #[serde(default)]
                model: Option<String>,
                #[serde(default)]
                run_id: Option<String>,
                #[serde(default)]
                include_memory: bool,
                #[serde(default)]
                render_only: bool,
                #[serde(default)]
                url: String,
            }
            let req: S = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            let ticket = req.ticket.trim().to_string();
            if ticket.is_empty() || !ticket.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return (400, "{\"error\":\"bad ticket id\"}".into());
            }
            let prompts = match load_prompts() {
                Ok(p) => p,
                Err(e) => return (500, serde_json::json!({ "error": e }).to_string()),
            };
            let site = if req.site.is_empty() { agent_site() } else { req.site.clone() };
            let resuming = req.resume.as_deref().map(|s| !s.is_empty()).unwrap_or(false) && matches!(req.verb.as_str(), "followup" | "deepen");
            let transcript = if resuming { "" } else { req.transcript.as_str() };
            let skill = skill_dir().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
            let voice = if req.voice.is_empty() { String::new() } else { reply_voice(&req.voice) };
            let vars: Vec<(&str, &str)> = vec![("ticket", &ticket), ("site", &site), ("voice", &voice), ("transcript", transcript), ("question", &req.question), ("skill", &skill), ("issue", &req.issue)];
            let (system, mut prompt, mode): (String, String, Option<String>) = match req.verb.as_str() {
                "summarize" | "diagnose" | "draft" | "deepen" | "followup" | "pr_reply" => (
                    fill(&join_lines(&prompts["system"]), &vars),
                    fill(prompts["verbs"][req.verb.as_str()].as_str().unwrap_or(""), &vars),
                    None,
                ),
                "pr" => (fill(&join_lines(&prompts["pr"]["system"]), &vars), fill(prompts["pr"]["prompt"].as_str().unwrap_or(""), &vars), Some("pr".into())),
                "pr_push" => (fill(&join_lines(&prompts["pr_push"]["system"]), &vars), fill(prompts["pr_push"]["prompt"].as_str().unwrap_or(""), &vars), Some("pr-push".into())),
                "issue" => (fill(&join_lines(&prompts["issue"]["system"]), &vars), fill(prompts["issue"]["prompt"].as_str().unwrap_or(""), &vars), Some("pr".into())),
                "issue_push" => (fill(&join_lines(&prompts["pr_push"]["system"]), &vars), fill(prompts["issue"]["push_prompt"].as_str().unwrap_or(""), &vars), Some("pr-push".into())),
                "prfix" => (fill(&join_lines(&prompts["prfix"]["system"]), &vars), fill(prompts["prfix"]["prompt"].as_str().unwrap_or(""), &vars), Some("pr".into())),
                "prfix_push" => (fill(&join_lines(&prompts["prfix"]["push_system"]), &vars), fill(prompts["prfix"]["push_prompt"].as_str().unwrap_or(""), &vars), Some("pr-push".into())),
                "handoff" => {
                    let key = if req.transcript.trim().is_empty() { "fresh" } else { "continue" };
                    (String::new(), fill(prompts["handoff"][key].as_str().unwrap_or(""), &vars), None)
                }
                _ => return (400, "{\"error\":\"unknown verb\"}".into()),
            };
            if prompt.is_empty() {
                return (500, "{\"error\":\"prompt missing in prompts.json\"}".into());
            }
            // Attach the context bundle to the read verbs (deepen/pr carry the transcript instead).
            let pasted = save_pasted_images(&req.images);
            if !pasted.0.is_empty() {
                prompt.push_str("\n\nATTACHED SCREENSHOTS (pasted by the user just now — Read each path to see it before answering):");
                for path in &pasted.0 {
                    prompt.push_str(&format!("\n- Read `{path}`"));
                }
            }
            if !resuming && matches!(req.verb.as_str(), "summarize" | "diagnose" | "draft" | "deepen" | "followup" | "pr_reply") {
                if let Ok(json) = ticket_context(&ticket, false) {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) {
                        if let Some(md) = v["markdown"].as_str() {
                            let header = prompts["context_header"].as_str().unwrap_or("TICKET CONTEXT:\n");
                            let md = if req.verb == "diagnose" { without_section(md, "## Bot output") } else { md.to_string() };
                            prompt = format!("{prompt}\n\n{header}{md}");
                        }
                    }
                }
            }
            if req.render_only {
                return (200, serde_json::json!({ "system": system, "prompt": prompt }).to_string());
            }
            let mut conn = match resolve_conn(&state, &req.connection_id, true) {
                Ok(c) => c,
                Err(e) => return e,
            };
            if !conn.is_agent() {
                return (400, "{\"error\":\"this action needs an agent connection (Claude Code or Codex) because it uses tools\"}".into());
            }
            if let Some(m) = req.model.as_deref().filter(|m| !m.is_empty() && conn.is_claude_code()) {
                conn.model = m.to_string();
            }
            let system = if resuming { String::new() } else { with_lessons(build_system(req.include_memory, Some(&system)), &prompt) };
            let run_id = req.run_id.clone().unwrap_or_else(gen_token);
            prune_progress(&mut state.progress.lock().unwrap_or_else(|e| e.into_inner()));
            let repro_root = state.repro_root.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let max_turns = prompts["budgets"][req.verb.as_str()].as_u64().map(|n| n as u32);
            let push_to = if mode.as_deref() == Some("pr-push") {
                match push_target(&req.verb, &req.issue) {
                    Some(to) => Some(to),
                    None => return (502, "{\"error\":\"GitHub did not say where this push should go. Check that gh is signed in with gh auth status, then try again.\"}".into()),
                }
            } else {
                None
            };
            spawn_agent_run(conn, system, prompt, run_id.clone(), mode, repro_root, state.running.clone(), state.progress.clone(), max_turns, if resuming { req.resume.clone() } else { None }, push_to, pasted);
            let verb = match req.verb.as_str() {
                "summarize" | "summary" => "Summarize",
                "diagnose" => "Diagnose",
                "draft" | "reply" => "Draft reply",
                "deepen" => "Dig deeper",
                "followup" | "ask" => "Follow-up",
                "handoff" => "Handoff",
                "pr" => "Create PR",
                "issue" => "Fix issue",
                "prfix" => "Fix PR",
                "issue_push" | "prfix_push" => "Push",
                other => other,
            };
            let label = if req.site == "github.com" { format!("{verb} {}", req.issue) } else { format!("Ticket {} · {}", req.ticket, verb) };
            tag_run(&state, &run_id, label, req.url.clone(), "support".into());
            (200, serde_json::json!({ "ok": true, "runId": run_id }).to_string())
        }
        (tiny_http::Method::Post, "/run") => {
            let req: RunReq = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            let mut conn = match resolve_conn(&state, &req.connection_id, false) {
                Ok(c) => c,
                Err(e) => return e,
            };
            if conn.is_claude_code() {
                if let Some(m) = req.model.as_deref() {
                    if !m.is_empty() {
                        conn.model = m.to_string();
                    }
                }
            }
            let (system, prompt) = completion_text(&req);
            let reg = req.run_id.as_deref().map(|id| (&*state.running, id));
            let result = tauri::async_runtime::block_on(run_completion(&conn, Some(&system), &prompt, req.agent, reg));
            match result {
                Ok(content) => (200, serde_json::json!({ "content": strip_think(&content) }).to_string()),
                Err(e) => (502, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Get, "/review-requests") => {
            let out = crate::run_within(std::process::Command::new("gh").args(["api", "notifications?all=true&participating=true&per_page=50", "--jq", "[.[] | select(.subject.type == \"PullRequest\" and (.reason == \"review_requested\" or .reason == \"assign\")) | {url: .subject.url, reason: .reason, title: .subject.title, updated: .updated_at}]"]), CLI_SECS);
            match out {
                Ok(o) if o.status.success() => {
                    let items: Vec<serde_json::Value> = serde_json::from_slice(&o.stdout).unwrap_or_default();
                    let list: Vec<serde_json::Value> = items
                        .into_iter()
                        .filter_map(|it| {
                            let api = it.get("url")?.as_str()?.to_string();
                            let mut segs = api.trim_start_matches("https://api.github.com/repos/").split('/');
                            let owner = segs.next()?.to_string();
                            let repo = segs.next()?.to_string();
                            segs.next()?;
                            let num: u64 = segs.next()?.parse().ok()?;
                            Some(serde_json::json!({ "owner": owner, "repo": repo, "num": num, "reason": it.get("reason").and_then(|a| a.as_str()).unwrap_or(""), "title": it.get("title").and_then(|a| a.as_str()).unwrap_or(""), "updated": it.get("updated").and_then(|a| a.as_str()).unwrap_or(""), "url": format!("https://github.com/{owner}/{repo}/pull/{num}") }))
                        })
                        .collect();
                    (200, serde_json::json!(list).to_string())
                }
                Ok(o) => (502, serde_json::json!({ "error": String::from_utf8_lossy(&o.stderr).trim() }).to_string()),
                Err(e) => (500, serde_json::json!({ "error": format!("can't run gh: {e}") }).to_string()),
            }
        }
        (tiny_http::Method::Get, "/bot-replies") => {
            // Threads on open PRs the review bot reviewed, where the last word is a
            // human's, not the bot's or mine: each is a reply the bot still owes.
            // The search spans every repo the bot reviewed unless Settings names some.
            let bot = pr_bot();
            if bot.is_empty() {
                return (200, "[]".into());
            }
            let me = crate::run_within(std::process::Command::new("gh").args(["api", "user", "--jq", ".login"]), CLI_SECS)
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            let mut args: Vec<String> = ["search", "prs"].iter().map(|s| s.to_string()).collect();
            for repo in followup_repos() {
                args.push("--repo".into());
                args.push(repo);
            }
            for a in ["--state", "open", "--reviewed-by", &bot, "--limit", "50", "--json", "number,title,url,repository", "--jq", ".[]"] {
                args.push(a.to_string());
            }
            let prs = crate::run_within(std::process::Command::new("gh").args(&args), CLI_SECS)
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                .unwrap_or_default();
            let query = "query($o:String!,$r:String!,$n:Int!){ repository(owner:$o,name:$r){ pullRequest(number:$n){ reviewThreads(first:100){ nodes{ isResolved path line originalLine comments(first:100){ nodes{ databaseId author{login} authorAssociation createdAt url } } } } } } }";
            let mut out = Vec::new();
            for line in prs.lines() {
                let pr: serde_json::Value = match serde_json::from_str(line) { Ok(v) => v, Err(_) => continue };
                let num = match pr.get("number").and_then(|n| n.as_u64()) { Some(n) => n, None => continue };
                let full = pr.pointer("/repository/nameWithOwner").and_then(|r| r.as_str()).unwrap_or("").to_string();
                let (owner, name) = match full.split_once('/') { Some(p) => p, None => continue };
                let res = crate::run_within(std::process::Command::new("gh").args(["api", "graphql", "-f", &format!("o={owner}"), "-f", &format!("r={name}"), "-F", &format!("n={num}"), "-f", &format!("query={query}"), "--jq", ".data.repository.pullRequest.reviewThreads.nodes"]), CLI_SECS);
                let threads: Vec<serde_json::Value> = res.ok().and_then(|o| serde_json::from_slice(&o.stdout).ok()).unwrap_or_default();
                let mut pending = Vec::new();
                for t in threads {
                    if t.get("isResolved").and_then(|x| x.as_bool()).unwrap_or(false) {
                        continue;
                    }
                    let comments = t.get("comments").and_then(|c| c.get("nodes")).and_then(|n| n.as_array()).cloned().unwrap_or_default();
                    let bot_in = comments.iter().any(|c| c.pointer("/author/login").and_then(|a| a.as_str()) == Some(bot.as_str()));
                    let last = match comments.last() { Some(c) => c, None => continue };
                    let last_author = last.pointer("/author/login").and_then(|a| a.as_str()).unwrap_or("");
                    if !bot_in || last_author == bot || last_author == me || last_author.ends_with("[bot]") || last_author == "greptile-apps" {
                        continue;
                    }
                    pending.push(serde_json::json!({
                        "commentId": last.get("databaseId"),
                        "author": last_author,
                        "trusted": trusted_association(last.get("authorAssociation").and_then(|a| a.as_str()).unwrap_or("")),
                        "at": last.get("createdAt"),
                        "url": last.get("url"),
                        "path": t.get("path"),
                        "line": t.get("line").filter(|l| !l.is_null()).or_else(|| t.get("originalLine")),
                    }));
                }
                // Pushback also arrives as a plain conversation comment that @-mentions
                // the bot; those have no review thread, so collect them separately.
                let convo = crate::run_within(std::process::Command::new("gh").args(["api", &format!("repos/{full}/issues/{num}/comments"), "--paginate", "--jq", ".[] | {id, author: .user.login, association: .author_association, at: .created_at, url: .html_url, body}"]), CLI_SECS)
                    .ok()
                    .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                    .unwrap_or_default();
                let convo: Vec<serde_json::Value> = convo.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
                let bot_last = convo
                    .iter()
                    .filter(|c| c.get("author").and_then(|a| a.as_str()) == Some(bot.as_str()))
                    .filter_map(|c| c.get("at").and_then(|a| a.as_str()))
                    .max()
                    .unwrap_or("")
                    .to_string();
                let mention = format!("@{bot}");
                for c in &convo {
                    let author = c.get("author").and_then(|a| a.as_str()).unwrap_or("");
                    let at = c.get("at").and_then(|a| a.as_str()).unwrap_or("");
                    let body = c.get("body").and_then(|b| b.as_str()).unwrap_or("");
                    if author == bot || author == me || author.ends_with("[bot]") || author == "greptile-apps" {
                        continue;
                    }
                    if !body.contains(&mention) || at <= bot_last.as_str() {
                        continue;
                    }
                    pending.push(serde_json::json!({
                        "commentId": c.get("id"),
                        "author": author,
                        "trusted": trusted_association(c.get("association").and_then(|a| a.as_str()).unwrap_or("")),
                        "at": at,
                        "url": c.get("url"),
                        "kind": "conversation",
                    }));
                }
                if !pending.is_empty() {
                    out.push(serde_json::json!({ "repo": full, "num": num, "title": pr.get("title"), "url": pr.get("url"), "threads": pending }));
                }
            }
            (200, serde_json::json!(out).to_string())
        }
        (tiny_http::Method::Post, "/pr-reviewed") => {
            #[derive(serde::Deserialize)]
            struct Q {
                repo: String,
                num: String,
            }
            let req: Q = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            if !valid_pr(&req.repo, &req.num) {
                return bad_pr();
            }
            let me = crate::run_within(std::process::Command::new("gh").args(["api", "user", "--jq", ".login"]), CLI_SECS)
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            let out = crate::run_within(std::process::Command::new("gh").args(["pr", "view", &req.num, "-R", &req.repo, "--json", "reviews,commits,author,state,headRefOid", "--jq", "{author: .author.login, state: .state, head: .headRefOid, last: (.commits | last | .committedDate), reviews: [.reviews[] | {a: .author.login, at: .submittedAt}]}"]), CLI_SECS);
            match out {
                Ok(o) if o.status.success() => {
                    let v: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap_or_default();
                    let last = v.get("last").and_then(|x| x.as_str()).unwrap_or("");
                    let author = v.get("author").and_then(|x| x.as_str()).unwrap_or("");
                    let open = v.get("state").and_then(|x| x.as_str()) == Some("OPEN");
                    let last_review = v
                        .get("reviews")
                        .and_then(|r| r.as_array())
                        .map(|rs| {
                            rs.iter()
                                .filter(|r| {
                                    let a = r.get("a").and_then(|x| x.as_str()).unwrap_or("");
                                    a == me || (!pr_bot().is_empty() && a == pr_bot())
                                })
                                .filter_map(|r| r.get("at").and_then(|x| x.as_str()).map(str::to_string))
                                .max()
                                .unwrap_or_default()
                        })
                        .unwrap_or_default();
                    // The trigger is an explicit request or assignment aimed at me, not a push:
                    // a new commit alone never re-reviews; the author re-requesting does.
                    let events = crate::run_within(std::process::Command::new("gh").args(["api", &format!("repos/{}/issues/{}/events", req.repo, req.num), "--paginate", "--jq", "[.[] | select(.event == \"review_requested\" or .event == \"assigned\") | {e: .event, at: .created_at, who: (.requested_reviewer.login // .assignee.login)}]"]), CLI_SECS)
                        .ok()
                        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
                        .unwrap_or_default();
                    let last_request = events
                        .lines()
                        .filter_map(|l| serde_json::from_str::<Vec<serde_json::Value>>(l).ok())
                        .flatten()
                        .filter(|e| e.get("who").and_then(|w| w.as_str()) == Some(me.as_str()))
                        .filter_map(|e| e.get("at").and_then(|x| x.as_str()).map(str::to_string))
                        .max()
                        .unwrap_or_default();
                    let association = crate::run_within(std::process::Command::new("gh").args(["api", &format!("repos/{}/pulls/{}", req.repo, req.num), "--jq", ".author_association"]), CLI_SECS)
                        .ok()
                        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                        .unwrap_or_default();
                    let author_trusted = trusted_association(&association);
                    let reviewed = if last_request.is_empty() { !last_review.is_empty() && last_review.as_str() >= last } else { last_review >= last_request };
                    (200, serde_json::json!({ "reviewed": reviewed, "own": !me.is_empty() && author == me, "open": open, "author": author, "head": v.get("head").and_then(|x| x.as_str()).unwrap_or(""), "bot": repo_bot(&req.repo), "lastRequest": last_request, "lastReview": last_review, "authorTrusted": author_trusted }).to_string())
                }
                Ok(o) => (502, serde_json::json!({ "error": String::from_utf8_lossy(&o.stderr).trim() }).to_string()),
                Err(e) => (500, serde_json::json!({ "error": format!("can't run gh: {e}") }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/pr-threads") => {
            #[derive(serde::Deserialize)]
            struct T {
                repo: String,
                num: String,
            }
            let req: T = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            if !valid_pr(&req.repo, &req.num) {
                return bad_pr();
            }
            let (owner, name) = req.repo.split_once('/').unwrap_or_default();
            let query = "query($o:String!,$r:String!,$n:Int!,$endCursor:String){ repository(owner:$o,name:$r){ pullRequest(number:$n){ reviewThreads(first:100,after:$endCursor){ pageInfo{ hasNextPage endCursor } nodes{ id path line originalLine comments(first:1){ nodes{ databaseId bodyText } } } } } } }";
            let jq = ".data.repository.pullRequest.reviewThreads.nodes[] | {id, path, line: (.line // .originalLine), comment: .comments.nodes[0].databaseId, text: ((.comments.nodes[0].bodyText // \"\") | gsub(\"\\\\s+\"; \" \") | .[0:160])}";
            let out = crate::run_within(std::process::Command::new("gh").args(["api", "graphql", "--paginate", "-f", &format!("o={owner}"), "-f", &format!("r={name}"), "-F", &format!("n={}", req.num), "-f", &format!("query={query}"), "--jq", jq]), CLI_SECS);
            match out {
                Ok(o) if o.status.success() => {
                    let threads: Vec<serde_json::Value> = String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
                    (200, serde_json::json!(threads).to_string())
                }
                Ok(o) => (502, serde_json::json!({ "error": String::from_utf8_lossy(&o.stderr).trim() }).to_string()),
                Err(e) => (502, serde_json::json!({ "error": format!("can't run gh: {e}") }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/gh-checks") => {
            #[derive(serde::Deserialize)]
            struct C {
                repo: String,
                num: String,
            }
            let req: C = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            if !valid_pr(&req.repo, &req.num) {
                return bad_pr();
            }
            // `gh pr checks` exits non-zero when checks fail/pending — capture stdout regardless.
            match crate::run_within(std::process::Command::new("gh").args(["pr", "checks", &req.num, "-R", &req.repo]), CLI_SECS)
            {
                Ok(out) => {
                    let text = String::from_utf8_lossy(&out.stdout);
                    (200, serde_json::json!({ "output": text.trim() }).to_string())
                }
                Err(_) => (200, serde_json::json!({ "output": "" }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/gh") => {
            #[derive(serde::Deserialize, Clone)]
            struct InlineComment {
                path: String,
                line: u64,
                body: String,
            }
            #[derive(serde::Deserialize)]
            struct GhReq {
                repo: String,
                num: String,
                body: String,
                event: String,
                #[serde(default)]
                comments: Vec<InlineComment>,
                #[serde(default)]
                head: String,
            }
            let req: GhReq = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            if !valid_pr(&req.repo, &req.num) {
                return bad_pr();
            }
            if pr_moved(&req.repo, &req.num, &req.head) {
                return stale_review();
            }
            let api_event = match req.event.as_str() {
                "comment" => "COMMENT",
                "request_changes" => "REQUEST_CHANGES",
                "approve" => "APPROVE",
                _ => return (400, "{\"error\":\"bad event\"}".into()),
            };
            let run_gh = |args: &[String], stdin: Option<&str>| -> Result<String, String> {
                let mut cmd = crate::own_group(std::process::Command::new("gh"));
                cmd.args(args);
                cmd.stdin(if stdin.is_some() { std::process::Stdio::piped() } else { std::process::Stdio::null() });
                cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
                let mut child = cmd.spawn().map_err(|e| format!("can't run gh: {e}"))?;
                if let Some(input) = stdin {
                    use std::io::Write;
                    if let Some(mut si) = child.stdin.take() {
                        let _ = si.write_all(input.as_bytes());
                    }
                }
                let out = crate::wait_within(child, CLI_SECS).map_err(|e| e.to_string())?;
                if out.status.success() {
                    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
                } else {
                    Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
                }
            };
            // Inline asks go through the reviews API so each lands on its diff line.
            if !req.comments.is_empty() {
                let endpoint = format!("repos/{}/pulls/{}/reviews", req.repo, req.num);
                let args: Vec<String> = vec!["api".into(), "-X".into(), "POST".into(), endpoint, "--input".into(), "-".into()];
                let payload = serde_json::json!({
                    "body": req.body,
                    "event": api_event,
                    "comments": req.comments.iter().map(|c| serde_json::json!({ "path": c.path, "line": c.line, "side": "RIGHT", "body": c.body })).collect::<Vec<_>>(),
                });
                match run_gh(&args, Some(&payload.to_string())) {
                    Ok(_) => return (200, serde_json::json!({ "ok": true }).to_string()),
                    Err(e) if e.contains("422") || e.contains("Unprocessable") || e.contains("line") => {
                        // A line outside the diff: fold the asks into the body instead of losing the review.
                        let mut folded = String::new();
                        for c in &req.comments {
                            folded.push_str(&format!("`{}:{}` {}\n\n", c.path, c.line, c.body));
                        }
                        folded.push_str(&req.body);
                        let payload = serde_json::json!({ "body": folded.trim(), "event": api_event });
                        return match run_gh(&args, Some(&payload.to_string())) {
                            Ok(_) => (200, serde_json::json!({ "ok": true, "note": "Some lines are not in the diff, so the asks went into the review body." }).to_string()),
                            Err(e2) => (502, serde_json::json!({ "error": e2 }).to_string()),
                        };
                    }
                    Err(e) => return (502, serde_json::json!({ "error": e }).to_string()),
                }
            }
            // Post via the user's own `gh` auth — no GitHub token in the browser.
            let args: Vec<String> = match req.event.as_str() {
                "comment" => vec!["pr".into(), "comment".into(), req.num, "-R".into(), req.repo, "--body".into(), req.body],
                "request_changes" => vec!["pr".into(), "review".into(), req.num, "-R".into(), req.repo, "--request-changes".into(), "--body".into(), req.body],
                _ => vec!["pr".into(), "review".into(), req.num, "-R".into(), req.repo, "--approve".into(), "--body".into(), req.body],
            };
            match run_gh(&args, None) {
                Ok(output) => (200, serde_json::json!({ "ok": true, "output": output }).to_string()),
                Err(e) => (502, serde_json::json!({ "error": e }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/gh-bot") => {
            #[derive(serde::Deserialize)]
            struct B {
                repo: String,
                num: String,
                review_b64: String,
                #[serde(default)]
                head: String,
            }
            let req: B = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            if !valid_pr(&req.repo, &req.num) {
                return bad_pr();
            }
            if pr_bot().is_empty() {
                return (400, "{\"error\":\"no review bot configured — set one in Alter → Settings → Agents\"}".into());
            }
            if pr_moved(&req.repo, &req.num, &req.head) {
                return stale_review();
            }
            let mut review_b64 = req.review_b64.clone();
            let mut note = String::new();
            let parsed = base64_decode(&req.review_b64).and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
            if let Some(mut review) = parsed {
                let comments = review.get("comments").and_then(|c| c.as_array()).cloned().unwrap_or_default();
                if !comments.is_empty() {
                    if let Some(lines) = diff_lines(&req.repo, &req.num) {
                        let fits = |c: &serde_json::Value| {
                            let path = c.get("path").and_then(|x| x.as_str()).unwrap_or("");
                            let line = c.get("line").and_then(|x| x.as_u64()).unwrap_or(0);
                            lines.get(path).is_some_and(|set| set.contains(&line))
                        };
                        let (keep, off): (Vec<_>, Vec<_>) = comments.into_iter().partition(|c| fits(c));
                        if !off.is_empty() {
                            let mut folded = String::new();
                            for c in &off {
                                folded.push_str(&format!(
                                    "`{}:{}` {}\n\n",
                                    c.get("path").and_then(|x| x.as_str()).unwrap_or(""),
                                    c.get("line").and_then(|x| x.as_u64()).unwrap_or(0),
                                    c.get("body").and_then(|x| x.as_str()).unwrap_or("")
                                ));
                            }
                            folded.push_str(review.get("body").and_then(|x| x.as_str()).unwrap_or(""));
                            review["body"] = serde_json::Value::String(folded.trim().to_string());
                            review["comments"] = serde_json::Value::Array(keep);
                            review_b64 = base64_encode(review.to_string().as_bytes());
                            note = format!(
                                "{} comment{} pointed at lines outside the diff, so they went into the review body.",
                                off.len(),
                                if off.len() == 1 { "" } else { "s" }
                            );
                        }
                    }
                }
            }
            if review_b64.len() > 60_000 {
                return (400, "{\"error\":\"review too large for workflow_dispatch; shorten it\"}".into());
            }
            let out = crate::run_within(std::process::Command::new("gh").args(["workflow", "run", "post-review.yml", "-R", &req.repo, "-f", &format!("pr={}", req.num), "-f", &format!("review={}", review_b64)]), CLI_SECS);
            match out {
                Ok(o) if o.status.success() => (200, serde_json::json!({ "ok": true, "note": note }).to_string()),
                Ok(o) => (502, serde_json::json!({ "error": String::from_utf8_lossy(&o.stderr).trim() }).to_string()),
                Err(e) => (502, serde_json::json!({ "error": format!("can't run gh: {e}") }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/agent-start") => {
            let req: RunReq = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            let mut conn = match resolve_conn(&state, &req.connection_id, true) {
                Ok(c) => c,
                Err(e) => return e,
            };
            if !conn.is_agent() {
                return (400, "{\"error\":\"this action needs an agent connection (Claude Code or Codex) because it uses tools\"}".into());
            }
            if let Some(m) = req.model.as_deref().filter(|m| !m.is_empty() && conn.is_claude_code()) {
                conn.model = m.to_string();
            }
            let skill = skill_dir().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
            let benches = repro_benches_block();
            let system = build_system(req.include_memory, req.system.as_deref()).replace("{skill}", &skill).replace("{benches}", &benches);
            let prompt = req.prompt.replace("{skill}", &skill).replace("{benches}", &benches);
            let system = if req.resume.is_some() { system } else { with_lessons(system, &prompt) };
            let run_id = req.run_id.clone().unwrap_or_else(gen_token);
            prune_progress(&mut state.progress.lock().unwrap_or_else(|e| e.into_inner()));
            let repro_root = state.repro_root.lock().unwrap_or_else(|e| e.into_inner()).clone();
            spawn_agent_run(conn, system, prompt, run_id.clone(), req.mode, repro_root, state.running.clone(), state.progress.clone(), None, req.resume.filter(|s| !s.is_empty()), None, Pasted::default());
            if !req.label.is_empty() {
                tag_run(&state, &run_id, req.label.clone(), req.url.clone(), req.kind.clone());
            }
            (200, serde_json::json!({ "ok": true, "runId": run_id }).to_string())
        }
        (tiny_http::Method::Post, "/agent-poll") => {
            #[derive(serde::Deserialize)]
            struct P {
                #[serde(rename = "runId")]
                run_id: String,
            }
            let req: P = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            let snap = state.progress.lock().unwrap_or_else(|e| e.into_inner()).get(&req.run_id).cloned();
            match snap {
                Some(p) => (200, serde_json::to_string(&p).unwrap_or_else(|_| "{}".into())),
                None => (200, serde_json::json!({ "steps": [], "text": "", "done": true, "error": "run not found" }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/cancel") => {
            #[derive(serde::Deserialize)]
            struct C {
                #[serde(rename = "runId")]
                run_id: String,
            }
            let req: C = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(_) => return (400, "{\"error\":\"bad request\"}".into()),
            };
            remember_stop(&req.run_id);
            let pid = state.running.lock().unwrap_or_else(|e| e.into_inner()).get(&req.run_id).copied();
            match pid {
                Some(pid) => {
                    kill_group(pid);
                    (200, "{\"ok\":true}".into())
                }
                None => (200, "{\"ok\":true,\"note\":\"already finished\"}".into()),
            }
        }
        (tiny_http::Method::Post, "/fr-write") => {
            #[derive(serde::Deserialize)]
            struct Set {
                field: String,
                value: String,
            }
            #[derive(serde::Deserialize)]
            struct W {
                verb: String,
                doctype: String,
                name: String,
                #[serde(default)]
                sets: Vec<Set>,
            }
            let req: W = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            // Fixed command shapes only — the caller fills slots, never a free
            // command string. This is the human-approved write the agent proposed.
            // `-s` is required: fr refuses to pick a profile non-interactively.
            let mut args: Vec<String> = match req.verb.as_str() {
                "update" => {
                    if req.sets.is_empty() {
                        return (400, "{\"error\":\"update needs at least one field\"}".into());
                    }
                    vec!["-s".into(), agent_site(), "doc".into(), "update".into(), req.doctype, req.name]
                }
                "submit" | "cancel" | "delete" => {
                    vec!["-s".into(), agent_site(), "doc".into(), req.verb.clone(), req.doctype, req.name]
                }
                _ => return (400, "{\"error\":\"unsupported verb\"}".into()),
            };
            if req.verb == "update" {
                for s in &req.sets {
                    args.push("--set".into());
                    args.push(format!("{}={}", s.field, s.value));
                }
            }
            let mut c = std::process::Command::new("fr");
            c.args(&args);
            let dir = agent_workdir();
            if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
                c.current_dir(&dir);
            }
            let ran = crate::run_within(&mut c, CLI_SECS);
            if let Some(cache) = CTX_CACHE.get() {
                cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
            }
            match ran {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if out.status.success() {
                        (200, serde_json::json!({ "ok": true, "output": stdout }).to_string())
                    } else {
                        let err = if !stderr.is_empty() { stderr } else { stdout };
                        (502, serde_json::json!({ "error": err }).to_string())
                    }
                }
                Err(e) => (500, serde_json::json!({ "error": format!("can't run fr: {e}") }).to_string()),
            }
        }
        (tiny_http::Method::Post, "/open-chat") => {
            #[derive(serde::Deserialize)]
            struct O {
                prompt: String,
                #[serde(default)]
                title: Option<String>,
                #[serde(rename = "connectionId", default)]
                connection_id: Option<String>,
                #[serde(default)]
                model: Option<String>,
            }
            let req: O = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            use tauri::Emitter;
            let _ = app.emit(
                "alter://open-chat",
                serde_json::json!({ "prompt": req.prompt, "title": req.title, "connectionId": req.connection_id, "model": req.model }),
            );
            if let Some(w) = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().into_values().next())
            {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            (200, "{\"ok\":true}".into())
        }
        (tiny_http::Method::Post, "/assistant") => {
            #[derive(serde::Deserialize)]
            struct A {
                task: String,
            }
            let req: A = match serde_json::from_str(body) {
                Ok(r) => r,
                Err(e) => return (400, format!("{{\"error\":\"bad request: {e}\"}}")),
            };
            let task = req.task.trim();
            if task.is_empty() {
                return (400, "{\"error\":\"empty task\"}".into());
            }
            let repro_env = state.repro_env.lock().unwrap_or_else(|e| e.into_inner()).clone();
            match launch_fr_assistant(task, &repro_env) {
                Ok(_) => (200, "{\"ok\":true}".into()),
                Err(e) => (500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        _ => (404, "{\"error\":\"not found\"}".into()),
    }
}

// Open a Terminal running `fr assistant claude` seeded with `task` — a full,
// interactive (permission-prompting) Frappe agent the user drives, distinct from
// the scoped headless agent. macOS only for now.
#[cfg(target_os = "macos")]
fn launch_fr_assistant(task: &str, repro_env: &str) -> Result<(), String> {
    let dir = agent_workdir();
    let esc_sh = |s: &str| s.replace('\'', "'\\''");
    let script = format!(
        "#!/bin/sh\n/bin/rm -f -- \"$0\" || exit 1\n{}cd '{}' 2>/dev/null || exit 1\nexec fr assistant claude -- '{}'\n",
        repro_env,
        esc_sh(&dir),
        esc_sh(task)
    );
    let path = std::env::temp_dir().join(format!("alter-handoff-{}.sh", gen_token()));
    write_private(&path, script.as_bytes()).map_err(|e| e.to_string())?;
    let osa = "on run argv\ntell application \"Terminal\"\nactivate\ndo script \"/bin/sh \" & quoted form of (item 1 of argv)\nend tell\nend run";
    let launch = crate::run_within(std::process::Command::new("osascript").arg("-e").arg(osa).arg(&path), CLI_SECS);
    if !matches!(launch, Ok(ref out) if out.status.success()) {
        let _ = std::fs::remove_file(path);
        return Err("Could not open Terminal for the assistant.".into());
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let _ = std::fs::remove_file(path);
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn launch_fr_assistant(_task: &str, _repro_env: &str) -> Result<(), String> {
    Err("fr assistant handoff is only wired for macOS right now".into())
}

// Signal-terminate the process group led by `pid` (negative pid = the group), so
// the claude run and any tool it spawned all stop.
// Agents run in their own process group so a Stop can take their whole tool tree
// with them. The cost is that they do NOT die when the app does, so they would
// keep working with nothing able to poll or cancel them. Reap them on the way out.
pub fn kill_all_agents(app: &AppHandle) {
    let Some(state) = app.try_state::<BridgeState>() else { return };
    let pids: Vec<u32> = state
        .running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .copied()
        .collect();
    for pid in pids {
        kill_group(pid);
    }
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    std::thread::spawn(move || crate::children::stop(pid));
    #[cfg(not(unix))]
    {
        let _ = crate::own_group(std::process::Command::new("taskkill"))
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
}


fn alter_support_dir() -> std::path::PathBuf {
    crate::data_dir()
}

fn feedback_path(area: &str) -> Option<std::path::PathBuf> {
    matches!(area, "pr" | "support").then(|| alter_support_dir().join("feedback").join(format!("{area}.json")))
}

fn read_feedback(path: &std::path::Path) -> Result<Vec<serde_json::Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| format!("{} is not valid JSON ({e}). Fix the file, then try again.", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

fn change_feedback(path: Option<std::path::PathBuf>, change: impl FnOnce(&mut Vec<serde_json::Value>)) -> Result<(), String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = path.ok_or("unknown area")?;
    let mut items = read_feedback(&path)?;
    change(&mut items);
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    put(&path, &serde_json::to_string_pretty(&items).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn with_lessons(system: String, prompt: &str) -> String {
    let area = if system.contains("frappe-pr-review") || prompt.contains("frappe-pr-review") {
        "pr"
    } else if system.contains("frappe-support-diagnosis") || prompt.contains("frappe-support-diagnosis") {
        "support"
    } else {
        return system;
    };
    let items = feedback_path(area).and_then(|p| read_feedback(&p).ok()).unwrap_or_default();
    if items.is_empty() {
        return system;
    }
    let lines: Vec<String> = items
        .iter()
        .rev()
        .take(20)
        .filter_map(|v| Some(format!("- ({}) {}", v["ref"].as_str().unwrap_or(""), v["text"].as_str()?)))
        .collect();
    format!(
        "{system}\n\nCorrections the maintainer gave on earlier runs. Each one is about a specific case: take the general lesson behind it and apply it wherever it fits. Do not mention these notes in your answer.\n{}",
        lines.join("\n")
    )
}

pub fn alter_skills_dir() -> std::path::PathBuf {
    alter_support_dir().join("skills")
}

fn rule_patterns(list: &str) -> Vec<Vec<String>> {
    list.split("Bash(")
        .skip(1)
        .filter_map(|rest| rest.split_once(":*)").map(|(p, _)| p.split_whitespace().map(str::to_string).collect::<Vec<_>>()))
        .filter(|p| !p.is_empty())
        .collect()
}

fn starlark_str(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

fn codex_rules(allow: &str, deny: &str, sandboxed_git: bool) -> String {
    let line = |p: &[String], decision: &str| {
        format!("prefix_rule(pattern=[{}], decision=\"{decision}\")\n", p.iter().map(|t| starlark_str(t)).collect::<Vec<_>>().join(", "))
    };
    let mut out = String::new();
    for p in rule_patterns(allow) {
        if sandboxed_git && p[0] == "git" {
            continue;
        }
        out.push_str(&line(&p, "allow"));
    }
    let mut denies = rule_patterns(deny);
    for sub in ["push", "config", "-c", "--config-env"] {
        denies.push(vec!["git".into(), sub.into()]);
    }
    for p in denies {
        out.push_str(&line(&p, "forbidden"));
    }
    out
}

fn codex_push_rules(push_to: Option<&str>) -> String {
    let rules = codex_rules(&pr_push_allowed_tools(), "", false).replace("prefix_rule(pattern=[\"git\", \"push\"], decision=\"forbidden\")\n", "");
    let Some((repo, branch)) = push_to.and_then(|to| to.split_once(':')).filter(|(_, branch)| !branch.is_empty()) else { return rules };
    let exact = ["git".into(), "push".into(), format!("https://github.com/{repo}.git"), format!("HEAD:{branch}")].map(|t: String| starlark_str(&t)).join(", ");
    rules.replace("pattern=[\"git\", \"push\"]", &format!("pattern=[{exact}]"))
}

#[cfg(unix)]
fn link(target: &std::path::Path, at: &std::path::Path) {
    if std::fs::read_link(at).is_ok_and(|now| now == target) {
        return;
    }
    let tmp = at.with_extension("alter-tmp");
    let _ = std::fs::remove_file(&tmp);
    if std::os::unix::fs::symlink(target, &tmp).and_then(|()| std::fs::rename(&tmp, at)).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

#[cfg(not(unix))]
fn link(target: &std::path::Path, at: &std::path::Path) {
    if target.is_dir() {
        let _ = crate::plugins::copy(target, at);
    } else if std::fs::copy(target, at).is_err() {
        let _ = std::fs::remove_file(at);
    }
}

static CODEX_HOMES: Mutex<()> = Mutex::new(());

fn put(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) && std::fs::read_to_string(path).is_ok_and(|now| now == text) {
        return Ok(());
    }
    let tmp = path.with_extension("alter-tmp");
    let _ = std::fs::remove_file(&tmp);
    write_private(&tmp, text.as_bytes())?;
    std::fs::rename(&tmp, path)
}

fn keep_only(dir: &std::path::Path, names: &std::collections::HashSet<std::ffi::OsString>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name();
        if names.contains(&name) || name.to_string_lossy().starts_with('.') {
            continue;
        }
        let _ = if e.file_type().is_ok_and(|t| t.is_dir()) { std::fs::remove_dir_all(e.path()) } else { std::fs::remove_file(e.path()) };
    }
}

fn sync_codex_auth(home: &std::path::Path, real: &std::path::Path) {
    let ours = home.join("auth.json");
    let is_link = std::fs::symlink_metadata(&ours).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    if !is_link && ours.is_file() {
        let newer = |p: &std::path::Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
        if newer(&real.join("auth.json")).is_some_and(|theirs| newer(&ours) > Some(theirs)) {
            let tmp = real.join("auth.json.alter-tmp");
            if std::fs::copy(&ours, &tmp).is_ok() {
                let _ = std::fs::rename(&tmp, real.join("auth.json"));
            }
        }
    }
    link(&real.join("auth.json"), &ours);
}

fn codex_runs_without_tools(bin: &std::path::Path) -> bool {
    crate::run_within(crate::agent_cmd(bin).args(["features", "list"]), CLI_SECS)
        .is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).lines().any(|l| l.split_whitespace().next() == Some("shell_tool")))
}

fn codex_config(raw: &str, off: &[&str]) -> std::io::Result<String> {
    let bad = |what: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, format!("your Codex config.toml is not valid: {what}"));
    let mut config: toml::Table = toml::from_str(raw).map_err(|e| bad(e.message()))?;
    config.retain(|key, _| !["mcp_servers", "plugins", "marketplaces", "apps", "hooks", "notify", "projects"].contains(&key));
    config.insert("features".into(), toml::Table::from_iter(off.iter().map(|f| (f.to_string(), false.into()))).into());
    toml::to_string(&config).map_err(|e| bad(&e.to_string()))
}

fn codex_home(mode: &str, rules: &str, with_skills: bool) -> std::io::Result<std::path::PathBuf> {
    let user_home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let real = std::env::var_os("CODEX_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| user_home.join(".codex"));
    let home = alter_support_dir().join("codex").join(mode);
    let _lock = CODEX_HOMES.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::create_dir_all(home.join("rules"))?;
    put(&home.join("rules/alter.rules"), rules)?;
    #[cfg(unix)]
    if mode == "auto" {
        let sessions = home.with_file_name("agent").join("sessions");
        std::fs::create_dir_all(&sessions)?;
        link(&sessions, &home.join("sessions"));
    }
    sync_codex_auth(&home, &real);
    let off: &[&str] = if with_skills { &["apps", "plugins"] } else { &["apps", "plugins", "view_image", "image_generation"] };
    let config = codex_config(&std::fs::read_to_string(real.join("config.toml")).unwrap_or_default(), off)?;
    put(&home.join("config.toml"), &config)?;
    let skills = home.join("skills");
    std::fs::create_dir_all(&skills)?;
    let mut kept = std::collections::HashSet::new();
    if !with_skills {
        keep_only(&skills, &kept);
        std::fs::create_dir_all(home.join("empty"))?;
        return Ok(home);
    }
    for src in [user_home.join(".claude/skills"), real.join("skills"), alter_skills_dir()] {
        if let Ok(rd) = std::fs::read_dir(&src) {
            for e in rd.flatten() {
                let name = e.file_name();
                let path = e.path();
                if name.to_string_lossy().starts_with('.') || !path.join("SKILL.md").is_file() || kept.contains(&name) {
                    continue;
                }
                let _ = mirror_skill(&path, &skills.join(&name));
                kept.insert(name);
            }
        }
    }
    keep_only(&skills, &kept);
    Ok(home)
}

fn quote_frontmatter(raw: &str) -> String {
    let Some(rest) = raw.strip_prefix("---\n") else { return raw.to_string() };
    let Some(end) = rest.find("\n---") else { return raw.to_string() };
    let fm: Vec<String> = rest[..end]
        .lines()
        .map(|l| match l.split_once(": ") {
            Some((k @ ("name" | "description"), v)) if !v.starts_with(['"', '\'', '>', '|']) => format!("{k}: {}", serde_json::Value::String(v.trim().to_string())),
            _ => l.to_string(),
        })
        .collect();
    format!("---\n{}{}", fm.join("\n"), &rest[end..])
}

fn mirror_skill(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    let mut kept = std::collections::HashSet::new();
    for e in std::fs::read_dir(src)?.flatten() {
        let name = e.file_name();
        if name == "SKILL.md" {
            put(&dst.join("SKILL.md"), &quote_frontmatter(&std::fs::read_to_string(e.path())?))?;
        } else {
            link(&e.path(), &dst.join(&name));
        }
        kept.insert(name);
    }
    keep_only(dst, &kept);
    Ok(())
}

fn shell_unwrap(cmd: &str) -> String {
    for pre in ["/bin/zsh -lc ", "/bin/bash -lc ", "bash -lc ", "zsh -lc "] {
        if let Some(rest) = cmd.strip_prefix(pre) {
            let r = rest.trim();
            if r.len() >= 2 && ((r.starts_with('\'') && r.ends_with('\'')) || (r.starts_with('"') && r.ends_with('"'))) {
                return r[1..r.len() - 1].to_string();
            }
            return r.to_string();
        }
    }
    cmd.to_string()
}

fn output_label(out: &str, failed: bool) -> String {
    let lines: Vec<&str> = out.lines().map(|l| l.trim_end()).filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return if failed { "error: no output".into() } else { "no output".into() };
    }
    let head: String = lines[0].chars().take(120).collect();
    let more = lines.len() - 1;
    format!("{}{head}{}", if failed { "error: " } else { "" }, if more > 0 { format!(" (+{more} lines)") } else { String::new() })
}

#[allow(clippy::too_many_arguments)]
fn spawn_codex_run(
    conn: BridgeConn,
    system: String,
    prompt: String,
    run_id: String,
    mode: Option<String>,
    repro_root: String,
    running: Arc<Mutex<std::collections::HashMap<String, u32>>>,
    progress: Arc<Mutex<std::collections::HashMap<String, AgentProgress>>>,
    resume: Option<String>,
    push_to: Option<String>,
    pasted: Pasted,
) {
    progress.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), AgentProgress::default());
    let mode_name = match mode.as_deref() {
        Some("pr") => "pr",
        Some("pr-push") => "pr-push",
        Some("verify") => "verify",
        Some("auto") => "auto",
        _ => "agent",
    };
    let (rules, sandbox) = match mode_name {
        "pr" => (codex_rules(&pr_allowed_tools(), &pr_disallowed_tools(), false), "workspace-write"),
        "pr-push" => (codex_push_rules(push_to.as_deref()), "read-only"),
        "verify" => (codex_rules(&verify_allowed_tools(), "", false), "read-only"),
        _ => (codex_rules(&agent_allowed_tools(mode_name == "auto"), &agent_disallowed_tools(), true), "read-only"),
    };
    let home = match codex_home(mode_name, &rules, true) {
        Ok(h) => h,
        Err(e) => return finish_progress(&progress, &run_id, None, Some(format!("can't prepare the Codex folder: {e}"))),
    };
    let Some(bin) = crate::local_cli::find("codex") else {
        return finish_progress(&progress, &run_id, None, Some("Codex is not installed. Install it in Alter, Settings, Connections, Codex.".into()));
    };
    let resuming = resume.as_ref().filter(|s| !s.is_empty()).cloned();
    let note = if mode_name == "auto" {
        "\n\nYou cannot create or edit files in this run."
    } else if sandbox == "read-only" {
        "\n\nYou cannot create or edit files in this run. Pipe any script to the repro helper on stdin with `-` instead of writing a file."
    } else {
        ""
    };
    let full = if system.is_empty() { format!("{prompt}{note}") } else { format!("{system}\n\n{prompt}{note}") };
    let repro = repro_benches().into_iter().map(|(_, d)| d).find(|d| std::path::Path::new(d).is_dir());
    let dir = if mode_name == "verify" { repro.unwrap_or_else(agent_workdir) } else { agent_workdir() };

    let mut cmd = crate::agent_cmd(&bin);
    cmd.arg("exec");
    if let Some(sid) = &resuming {
        cmd.arg("resume").arg(sid);
    }
    cmd.arg("--json").arg("--skip-git-repo-check");
    if resuming.is_none() && !dir.is_empty() {
        cmd.arg("-C").arg(&dir);
    }
    cmd.arg("-c").arg(format!("sandbox_mode=\"{sandbox}\""));
    cmd.arg("-c").arg("approval_policy=\"never\"");
    cmd.arg("-c").arg("model_reasoning_effort=\"medium\"");
    if mode_name != "pr-push" {
        cmd.arg("-c").arg("shell_environment_policy.set={GIT_CONFIG_COUNT=\"1\",GIT_CONFIG_KEY_0=\"url.blocked://alter-no-push/.pushInsteadOf\",GIT_CONFIG_VALUE_0=\"\"}");
    }
    if !conn.model.is_empty() && conn.model != "codex" {
        cmd.arg("-m").arg(&conn.model);
    }
    cmd.arg("-");
    cmd.env("CODEX_HOME", &home);
    if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
        cmd.current_dir(&dir);
    }
    if !repro_root.is_empty() {
        cmd.env("ALTER_REPRO_ROOT", &repro_root);
    }
    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    std::thread::spawn(move || {
        let pasted = std::mem::ManuallyDrop::new(pasted);
        if was_stopped(&run_id) {
            return finish_progress(&progress, &run_id, None, Some(STOPPED_NOTE.into()));
        }
        let mut child = match spawn_with_prompt(cmd, full) {
            Ok(c) => c,
            Err(e) => {
                finish_progress(&progress, &run_id, None, Some(format!("can't run codex: {e}")));
                return;
            }
        };
        let _awake = crate::awake::job();
        running.lock().unwrap_or_else(|e| e.into_inner()).insert(run_id.clone(), child.id());
        if was_stopped(&run_id) {
            kill_group(child.id());
        }
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let sb = stderr_buf.clone();
            std::thread::spawn(move || {
                let mut s = String::new();
                let _ = err.read_to_string(&mut s);
                *sb.lock().unwrap_or_else(|e| e.into_inner()) = s;
            });
        }
        let mut final_text = String::new();
        let mut last_error = String::new();
        if let Some(out) = child.stdout.take() {
            use std::io::BufRead;
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                let item = &v["item"];
                match v["type"].as_str().unwrap_or("") {
                    "thread.started" => {
                        if let Some(sid) = v["thread_id"].as_str() {
                            if let Some(p) = progress.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&run_id) {
                                p.session_id.get_or_insert_with(|| sid.to_string());
                            }
                        }
                    }
                    "item.started" if item["type"] == "command_execution" => {
                        let c: String = shell_unwrap(item["command"].as_str().unwrap_or("")).chars().take(160).collect();
                        push_step(&progress, &run_id, format!("\u{25B8} Bash: {c}"));
                    }
                    "item.completed" => match item["type"].as_str().unwrap_or("") {
                        "command_execution" => {
                            let failed = item["status"] == "failed" || item["exit_code"].as_i64().map(|c| c != 0).unwrap_or(false);
                            push_step(&progress, &run_id, format!("\u{21B3} {}", output_label(item["aggregated_output"].as_str().unwrap_or(""), failed)));
                        }
                        "agent_message" => {
                            let t = item["text"].as_str().unwrap_or("").trim().to_string();
                            if !t.is_empty() {
                                push_step(&progress, &run_id, t.clone());
                                final_text = t;
                            }
                        }
                        "file_change" => {
                            let files: Vec<String> = item["changes"]
                                .as_array()
                                .map(|a| a.iter().filter_map(|c| c["path"].as_str().map(|p| p.rsplit('/').next().unwrap_or(p).to_string())).collect())
                                .unwrap_or_default();
                            push_step(&progress, &run_id, format!("\u{25B8} Edit: {}", files.join(", ")));
                        }
                        "mcp_tool_call" => {
                            push_step(&progress, &run_id, format!("\u{25B8} {}: {}", item["server"].as_str().unwrap_or("tool"), item["tool"].as_str().unwrap_or("")));
                        }
                        "web_search" => {
                            push_step(&progress, &run_id, format!("\u{25B8} Search: {}", item["query"].as_str().unwrap_or("")));
                        }
                        "error" => {
                            last_error = item["message"].as_str().unwrap_or("").to_string();
                        }
                        _ => {}
                    },
                    "turn.completed" => {
                        finish_progress(&progress, &run_id, Some(final_text.clone()), None);
                    }
                    "turn.failed" => {
                        let m = v["error"]["message"].as_str().unwrap_or("Codex stopped with an error").to_string();
                        finish_progress(&progress, &run_id, None, Some(crate::local_cli::signin_hint(&m).unwrap_or(m)));
                    }
                    "error" => {
                        last_error = v["message"].as_str().unwrap_or("").to_string();
                    }
                    _ => {}
                }
            }
        }
        let _ = child.wait();
        running.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
        let user_home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
        let real = std::env::var_os("CODEX_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| user_home.join(".codex"));
        let lock = CODEX_HOMES.lock().unwrap_or_else(|e| e.into_inner());
        sync_codex_auth(&home, &real);
        drop(lock);
        let mut map = progress.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = map.get_mut(&run_id) {
            if !p.done {
                let err = stderr_buf.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let tail = err.lines().filter(|l| !l.contains("models_manager") && !l.trim().is_empty() && !l.starts_with("Reading additional input")).last().unwrap_or("").to_string();
                if was_stopped(&run_id) {
                    p.error = Some(STOPPED_NOTE.into());
                } else {
                    let m = [last_error, tail].into_iter().find(|s| !s.trim().is_empty()).unwrap_or_else(|| "Codex stopped without an answer (it may have been stopped).".into());
                    p.error = Some(crate::local_cli::signin_hint(&m).unwrap_or(m));
                }
                p.done = true;
                p.finished_at = Some(std::time::Instant::now());
            }
            delete_if_answered(pasted, p);
        }
    });
}
