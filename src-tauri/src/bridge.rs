use std::io::Read;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

pub const BRIDGE_PORT: u16 = if cfg!(test) { 18765 } else if cfg!(feature = "remote-test") { 18766 } else { 8765 };

static TOKEN: Mutex<String> = Mutex::new(String::new());
static LISTENING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

const OLD_EXTENSION: &str = "Update the Alter extension: Alter, Settings, Browser extension.";
const MOST_DRAINED: usize = 1 << 30;
const OLD_ROUTES: [&str; 20] = [
    "/run", "/runs", "/dismiss", "/agent-poll", "/cancel", "/panel-run", "/cli-update", "/feedback", "/feedback-remove", "/ticket-context",
    "/review-requests", "/pr-reviewed", "/gh", "/fr-write", "/repro-info", "/support", "/agent-start", "/open-chat", "/assistant", "/gh-checks",
];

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

const PRIVATE_READS: &[&str] = &[
    "~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.netrc", "~/.npmrc", "~/.pypirc", "~/.docker/**",
    "~/.kube/**", "~/.codex/auth.json", "~/.claude/.credentials.json", "~/Library/Keychains/**",
    "**/site_config.json", "**/common_site_config.json",
    "**/.env", "**/.env.*", "**/bridge.token", "**/remote.json*", "**/*.pem", "**/id_rsa", "**/id_ed25519",
];

pub fn private_file(path: &std::path::Path, home: &std::path::Path) -> bool {
    let slashed = |path: &std::path::Path| path.to_string_lossy().replace('\\', "/").to_lowercase();
    let (full, home) = (slashed(path), slashed(home));
    let name = full.rsplit('/').next().unwrap_or_default();
    PRIVATE_READS.iter().any(|rule| {
        let rule = rule.to_lowercase();
        match (rule.strip_prefix('~'), rule.strip_prefix("**/")) {
            (Some(at), _) => match at.strip_suffix("**") {
                Some(dir) => full.starts_with(&format!("{home}{dir}")),
                None => full == format!("{home}{at}"),
            },
            (_, Some(file)) => match file.split_once('*') {
                Some((start, end)) => name.starts_with(start) && name.ends_with(end),
                None => name == file,
            },
            _ => false,
        }
    })
}

pub(crate) fn rule_path(path: &std::path::Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    match path.split_once(":/") {
        Some((drive, rest)) if drive.len() == 1 => format!("/{}/{rest}", drive.to_lowercase()),
        _ => path,
    }
}

fn closed(dir: &std::path::Path, open: &[std::path::PathBuf], out: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if open.contains(&path) || entry.file_name().to_string_lossy().contains(['(', ')']) {
            continue;
        }
        if open.iter().any(|kept| kept.starts_with(&path)) {
            closed(&path, open, out);
        } else {
            let path = rule_path(&path);
            out.extend([format!("Read(/{path})"), format!("Read(/{path}/**)")]);
        }
    }
}

pub fn private_read_denies(home: &std::path::Path, data: &std::path::Path, open: &[std::path::PathBuf]) -> Vec<String> {
    let mut out = Vec::new();
    let mut bases = vec![home.to_path_buf()];
    bases.extend(home.canonicalize().ok().filter(|real| real != home));
    for base in &bases {
        let base_text = rule_path(base);
        for rule in PRIVATE_READS {
            match rule.strip_prefix('~') {
                Some(rest) => out.push(format!("Read(/{base_text}{rest})")),
                None => out.push(format!("Read(//{rule})")),
            }
        }
        let moved = |path: &std::path::Path| path.strip_prefix(home).map(|rest| base.join(rest)).unwrap_or_else(|_| path.into());
        closed(&moved(data), &open.iter().map(|path| moved(path)).collect::<Vec<_>>(), &mut out);
    }
    out.sort();
    out.dedup();
    out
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

const PERSONAL_RULES: &str = ".claude/CLAUDE.md";

fn read_rules(path: &std::path::Path, max: usize) -> String {
    std::fs::read_to_string(path).unwrap_or_default().chars().take(max).collect()
}

fn folder_rules(cwd: &std::path::Path, home: &std::path::Path, mut room: usize) -> String {
    let (Ok(cwd), Ok(home)) = (cwd.canonicalize(), home.canonicalize()) else { return String::new() };
    let personal = home.join(PERSONAL_RULES).canonicalize().ok();
    let levels = if cwd.starts_with(&home) { usize::MAX } else { 1 };
    let mut parts = Vec::new();
    for dir in cwd.ancestors().take_while(|dir| *dir != home).take(levels) {
        let base = dir.ancestors().take_while(|up| *up != home).find(|up| up.join(".git").exists()).unwrap_or(dir);
        let open = |path: &std::path::Path| {
            let target = path.canonicalize().ok()?;
            (target.is_file() && Some(&target) != personal.as_ref() && !private_file(&target, &home)).then_some(target)
        };
        let listed = |name: &str| {
            let path = dir.join(name);
            let target = open(&path).filter(|target| target.starts_with(base) || target.extension().is_some_and(|ext| ext == "md"))?;
            Some((path, target))
        };
        let mut files: Vec<_> = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"].into_iter().filter_map(listed).collect();
        if files.is_empty() {
            files.extend(listed("AGENTS.md"));
        }
        for (path, target) in files.into_iter().rev() {
            let import = |line: &str| {
                let target = open(&path.with_file_name(line.trim().strip_prefix('@').filter(|to| to.ends_with(".md"))?))?;
                target.starts_with(base).then(|| read_rules(&target, room))
            };
            let text = read_rules(&target, room).lines().map(|line| import(line).unwrap_or_else(|| line.to_string())).collect::<Vec<_>>().join("\n");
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
    #[cfg(unix)]
    {
        let links = home.join("work/links");
        for dir in [links.join(".git"), home.join(".aws"), home.join("dotfiles")] {
            std::fs::create_dir_all(dir).unwrap();
        }
        for (path, text) in [(".aws/credentials", "placeholder"), ("notes.txt", "placeholder"), ("dotfiles/rules.md", "shared rules"), ("work/links/.env", "placeholder"), ("work/links/.cursorrules", "in the repository"), ("work/links/AGENTS.md", "agents text")] {
            std::fs::write(home.join(path), text).unwrap();
        }
        let rules = links.join("CLAUDE.md");
        for (to, text) in [
            ("../../.aws/credentials", "agents text"), ("../../notes.txt", "agents text"), (".env", "agents text"), ("../../.claude/CLAUDE.md", "agents text"),
            ("AGENTS.md", "agents text"), (".cursorrules", "in the repository"), ("../../dotfiles/rules.md", "shared rules"),
        ] {
            std::os::unix::fs::symlink(to, &rules).unwrap();
            assert_eq!(bodies(&links, 1000), ["outer agents", text], "{to}");
            std::fs::remove_file(&rules).unwrap();
        }
        std::fs::remove_file(links.join("AGENTS.md")).unwrap();
        std::os::unix::fs::symlink("../../.aws/credentials", links.join("AGENTS.md")).unwrap();
        assert_eq!(bodies(&links, 1000), ["outer agents"]);
    }
}

#[tauri::command]
pub fn bridge_info() -> serde_json::Value {
    serde_json::json!({ "port": BRIDGE_PORT, "token": token() })
}

#[derive(serde::Deserialize)]
pub struct AlterSkill {
    name: String,
    #[serde(default)]
    description: String,
    instructions: String,
}

fn skill_slug(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")
}

#[derive(serde::Serialize)]
pub struct SkillFile {
    name: String,
    description: String,
    file: String,
}

#[tauri::command]
pub fn bridge_set_skills(skills: Vec<AlterSkill>) -> Result<Vec<SkillFile>, String> {
    let dir = alter_skills_dir();
    let _ = std::fs::remove_dir_all(&dir);
    let mut written = Vec::new();
    for s in skills {
        let slug = skill_slug(&s.name);
        if slug.is_empty() || s.instructions.trim().is_empty() {
            continue;
        }
        let d = dir.join(&slug);
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        let desc = s.description.replace('\n', " ").replace('"', "'");
        let file = d.join("SKILL.md");
        std::fs::write(&file, format!("---\nname: {slug}\ndescription: \"{desc}\"\n---\n\n{}\n", s.instructions.trim())).map_err(|e| e.to_string())?;
        written.push(SkillFile { name: s.name, description: desc, file: file.display().to_string() });
    }
    Ok(written)
}

#[tauri::command]
pub async fn plugin_values_set(plugins: crate::plugin_page::Values, earlier: std::collections::BTreeMap<String, String>) -> Result<Vec<String>, String> {
    Ok(crate::plugin_page::set(crate::plugin_page::turn(), crate::plugins::pages(), plugins, crate::plugin_page::earlier(earlier)).await)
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
    use std::os::unix::fs::PermissionsExt;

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

    fn server() -> std::net::SocketAddr {
        static AT: std::sync::OnceLock<std::net::SocketAddr> = std::sync::OnceLock::new();
        *AT.get_or_init(|| {
            *TOKEN.lock().unwrap() = "test-token".into();
            LISTENING.store(true, std::sync::atomic::Ordering::Release);
            let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
            let at = server.server_addr().to_ip().unwrap();
            std::thread::spawn(move || {
                for req in server.incoming_requests() {
                    std::thread::spawn(move || serve(req, None));
                }
            });
            at
        })
    }

    fn send(method: &str, path: &str, headers: &[(&str, String)], body: &str, length: usize) -> (u16, String, bool) {
        use std::io::Write;
        let mut stream = std::net::TcpStream::connect(server()).unwrap();
        stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        let headers: String = headers.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
        write!(stream, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: {length}\r\n{headers}\r\n{body}").unwrap();
        let mut answer = Vec::new();
        let mut part = [0; 4096];
        while let Ok(len @ 1..) = stream.read(&mut part) {
            answer.extend_from_slice(&part[..len]);
            if length > body.len() && answer.windows(4).any(|end| end == b"\r\n\r\n") {
                break;
            }
        }
        let answer = String::from_utf8_lossy(&answer).into_owned();
        let (head, body) = answer.split_once("\r\n\r\n").unwrap_or_default();
        (head.split(' ').nth(1).and_then(|code| code.parse().ok()).unwrap_or(0), body.to_string(), head.to_lowercase().contains("x-alter-proof"))
    }

    fn signed(method: &str, path: &str, body: &str, more: &[(&'static str, &str)]) -> (u16, String, bool) {
        server();
        let (nonce, time) = (gen_token(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis().to_string());
        let sign = hmac_hex("test-token", &[method, path, &nonce, &time, body]);
        let mut headers = vec![("X-Alter-Nonce", nonce), ("X-Alter-Time", time), ("X-Alter-Sign", sign)];
        headers.extend(more.iter().map(|(name, value)| (*name, value.to_string())));
        send(method, path, &headers, body, body.len())
    }

    const EXTENSION: (&str, &str) = ("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop");

    #[test]
    fn a_chat_key_opens_only_its_own_tools() {
        server();
        let list = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let with = |method: &str, path: &str, key: &str| send(method, path, &[("Authorization", format!("Bearer {key}"))], list, list.len());
        let key = chat_key("chat-1");
        assert!(with("POST", "/mcp/chat-1", &key).1.contains("tabs_list"));
        assert_eq!(with("GET", "/mcp/chat-1", &key).0, 405);
        for (path, key) in [
            ("/mcp/chat-2", key.as_str()), ("/mcp", &key), ("/mcp/", &key), ("/mcp/chat-1/x", &key), ("/browser/next", &key), ("/browser/result", &key), ("/chat/do", &key), ("/panels", &key),
            ("/mcp/chat-1", "test-token"), ("/mcp", "test-token"), ("/browser/next", "test-token"), ("/browser/result", "test-token"), ("/chat/do", "test-token"), ("/panels", "test-token"), ("/mcp/chat-1", ""),
        ] {
            let (status, body, proof) = with("POST", path, key);
            assert_eq!((status, body.as_str(), proof), (401, r#"{"error":"unauthorized"}"#, false), "{path}");
        }
        assert_eq!(signed("POST", "/mcp/chat-1", list, &[]).0, 401);
    }

    #[test]
    fn chat_routes_answer_only_the_extension() {
        let hello = serde_json::json!({ "do": "hello", "id": uuid::Uuid::new_v4() }).to_string();
        for origin in [None, Some("https://example.com"), Some("null"), Some("https://chrome-extension://x")] {
            let more: Vec<_> = origin.into_iter().map(|origin| ("Origin", origin)).collect();
            for path in ["/chat/do", "/chat/watch"] {
                let (status, _, proof) = signed("POST", path, &hello, &more);
                assert_eq!((status, proof), (401, false), "{origin:?} {path}");
            }
        }
        let (status, body, proof) = signed("POST", "/chat/do", &hello, &[EXTENSION]);
        assert_eq!((status, proof), (200, true));
        assert!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["boot"].as_str().unwrap().len() > 20);
        let (status, body, proof) = signed("POST", "/chat/do", r#"{"do":"hello","id":"3f0c1c1e-6d5b-4b46-9c51-6c2a5e5a0a11","mode":"auto"}"#, &[EXTENSION]);
        assert!(status == 400 && proof && body.contains("bad_request"), "{status} {body}");
    }

    #[test]
    fn a_long_body_is_refused_before_it_is_read() {
        let headers = || vec![("X-Alter-Sign", "x".to_string()), ("Origin", EXTENSION.1.to_string())];
        for (path, most) in [("/chat/do", 256 * 1024), ("/chat/watch", 4096), ("/browser/next", 4096), ("/browser/result", 32 << 20), ("/panels", 64 * 1024), ("/update", 64 * 1024)] {
            let (status, body, proof) = send("POST", path, &headers(), "{", most + 1);
            assert_eq!((status, body.contains("too_big") || body.is_empty(), proof), (413, true, false), "{path}");
            assert_eq!(send("POST", path, &headers(), &"a".repeat(most.min(300_000)), most.min(300_000)).0, 401, "{path}");
        }
        let key = vec![("Authorization", format!("Bearer {}", chat_key("chat-1")))];
        assert_eq!(send("POST", "/mcp/chat-1", &key, "{", (4 << 20) + 1).0, 413);
        for (method, path) in [("POST", "/chat/do"), ("POST", "/nothing"), ("OPTIONS", "/chat/do"), ("GET", "/panels")] {
            assert_eq!(send(method, path, &[], "{", 1 << 60).0, 413, "{method} {path}");
        }
        let chunked: Vec<_> = headers().into_iter().chain([("Transfer-Encoding", "chunked".to_string())]).collect();
        let body = format!("1388\r\n{}\r\n0\r\n\r\n", "a".repeat(5000));
        assert_eq!(send("POST", "/chat/watch", &chunked, &body, body.len()).0, 400);
        assert_eq!(signed("GET", "/connections", "", &[]).0, 200);
    }

    #[test]
    fn old_routes_say_what_to_do() {
        assert_eq!(signed("GET", "/connections", "", &[]), (200, "[]".into(), true));
        for path in OLD_ROUTES {
            let (status, body, proof) = signed("POST", path, "{}", &[]);
            assert!(status == 410 && proof && body.contains(OLD_EXTENSION), "{path} {status}");
        }
        assert_eq!(signed("GET", "/nothing", "", &[]), (404, r#"{"error":"not found"}"#.into(), true));
    }

    #[test]
    fn private_places_are_closed_by_their_full_path() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        let data = home.join("Library/App Support/alter");
        for file in ["bridge.token", "chats/a.json", "skills/one/SKILL.md", "panel/a/x", "claude-profile/.credentials.json", "claude-profile/skills/one/SKILL.md"] {
            std::fs::create_dir_all(data.join(file).parent().unwrap()).unwrap();
            std::fs::write(data.join(file), "x").unwrap();
        }
        let denies = private_read_denies(&home, &data, &[data.join("skills"), data.join("panel"), data.join("claude-profile/skills")]);
        assert!(denies.iter().all(|rule| rule.starts_with("Read(//") && !rule.contains('~')), "{denies:?}");
        for place in ["/.ssh/**", "/Library/App Support/alter/bridge.token", "/Library/App Support/alter/chats/**", "/Library/App Support/alter/claude-profile/.credentials.json"] {
            assert!(denies.contains(&format!("Read(/{}{place})", home.display())), "{place} {denies:?}");
        }
        assert!(denies.contains(&"Read(//**/bridge.token)".to_string()));
        assert_eq!(rule_path(std::path::Path::new(r"C:\Users\example\alter\skills")), "/c/Users/example/alter/skills");
        assert!(!denies.iter().any(|rule| rule.contains("alter/skills") || rule.contains("alter/panel") || rule.contains("claude-profile/skills")), "{denies:?}");
    }
}

pub fn start(app: AppHandle) {
    let token = (|| {
        let dir = app.path().app_data_dir().ok()?;
        let _ = std::fs::create_dir_all(&dir);
        pairing_token(&dir.join("bridge.token")).ok()
    })()
    .unwrap_or_else(gen_token);
    *TOKEN.lock().unwrap_or_else(|e| e.into_inner()) = token;

    let server = match tiny_http::Server::http(("127.0.0.1", BRIDGE_PORT)) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("bridge: failed to bind 127.0.0.1:{BRIDGE_PORT}: {e}");
            return;
        }
    };
    LISTENING.store(true, std::sync::atomic::Ordering::Release);
    let page = app.clone();
    crate::panel_chat::start(crate::panel_chat::Who::Panel, move || {
        let _ = page.emit("alter://panel-chat", ());
    });
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let app = app.clone();
            std::thread::spawn(move || serve(req, Some(&app)));
        }
    });
}

fn token() -> String {
    TOKEN.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn listening() -> bool {
    LISTENING.load(std::sync::atomic::Ordering::Acquire)
}

fn unauthorized() -> (u16, String) {
    (401, "{\"error\":\"unauthorized\"}".into())
}

pub fn chat_key(chat: &str) -> String {
    let token = token();
    if token.is_empty() || !listening() { String::new() } else { hmac_hex(&token, &["mcp", chat]) }
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |all, (a, b)| all | (a ^ b)) == 0
}

fn most(path: &str) -> usize {
    match path {
        "/chat/do" => 256 * 1024,
        "/chat/watch" | "/browser/next" => 4 * 1024,
        "/browser/result" => 32 * 1024 * 1024,
        _ if path.starts_with("/mcp/") => 4 * 1024 * 1024,
        _ => 64 * 1024,
    }
}

fn read_body(req: &mut tiny_http::Request, most: usize) -> Option<String> {
    if req.body_length().is_some_and(|len| len > most) {
        return None;
    }
    let mut body = Vec::new();
    let _ = req.as_reader().take(most as u64 + 1).read_to_end(&mut body);
    (body.len() <= most).then(|| String::from_utf8(body).unwrap_or_default())
}

fn too_long() -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    json_response(413, serde_json::json!({ "error": "This message is too long.", "code": "too_big" }).to_string())
}

fn serve(mut req: tiny_http::Request, app: Option<&AppHandle>) {
    let method = req.method().clone();
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("").to_string();

    if req.body_length().is_some_and(|len| len > MOST_DRAINED) {
        std::mem::forget(req.upgrade("close", too_long()));
        return;
    }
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
    let nonce = header("X-Alter-Nonce");
    let time = header("X-Alter-Time");
    let sign = header("X-Alter-Sign");
    let origin = header("Origin");
    let expected = token();
    let pairs = method == tiny_http::Method::Post && (path == "/pair" || path == "/pair/status");
    let chat = path.strip_prefix("/mcp/");
    let known = match chat {
        Some(chat) => {
            let key = chat_key(chat);
            crate::storage_id(chat) && !key.is_empty() && same(&header("Authorization"), &format!("Bearer {key}"))
        }
        None => pairs || !(expected.is_empty() || sign.is_empty() || (path.starts_with("/chat/") && !origin.starts_with("chrome-extension://"))),
    };
    if !known {
        let (status, out) = unauthorized();
        let _ = req.respond(json_response(status, out));
        return;
    }
    let body = if method == tiny_http::Method::Get { Some(String::new()) } else { read_body(&mut req, most(&path)) };
    let Some(body) = body else {
        let _ = req.respond(too_long());
        return;
    };
    if pairs || chat.is_some() {
        let (status, out) = match chat {
            Some(chat) if method == tiny_http::Method::Post => crate::tab_control::mcp(app, chat, &body),
            Some(_) => (405, String::new()),
            None => app.map_or_else(unauthorized, |app| crate::extension::pair(app, &path, &origin, &body, &expected)),
        };
        let _ = req.respond(json_response(status, out));
        return;
    }
    if !signed_request(&expected, method.as_str(), &url, &nonce, &time, &body, &sign) {
        let (status, out) = unauthorized();
        let _ = req.respond(json_response(status, out));
        return;
    }

    let response = handle(app, &method, &path, &body);
    let proof = hmac_hex(&expected, &[&nonce, &response.0.to_string(), &response.1]);
    let mut out = json_response(response.0, response.1);
    if let Ok(h) = tiny_http::Header::from_bytes("X-Alter-Proof".as_bytes(), proof.as_bytes()) {
        out.add_header(h);
    }
    let _ = req.respond(out);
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

fn cors_empty(status: u16) -> tiny_http::Response<std::io::Empty> {
    tiny_http::Response::empty(status)
}

pub(crate) fn join_lines(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(" "),
        serde_json::Value::String(s) => s.clone(),
        _ => String::new(),
    }
}

fn handle(app: Option<&AppHandle>, method: &tiny_http::Method, path: &str, body: &str) -> (u16, String) {
    match (method, path) {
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
        (tiny_http::Method::Get, "/connections") => (200, "[]".into()),
        (tiny_http::Method::Get | tiny_http::Method::Post, "/browser/next") => (200, crate::tab_control::next_command(body).to_string()),
        (tiny_http::Method::Post, "/browser/result") => crate::tab_control::put_result(body),
        (tiny_http::Method::Post, "/chat/do") => {
            let running = app.and_then(|app| app.try_state::<crate::local_runs::Registry>()).map(|runs| runs.running_chats()).unwrap_or_default();
            crate::panel_chat::do_request(body, &running, &|| app.into_iter().for_each(crate::window::show))
        }
        (tiny_http::Method::Post, "/chat/watch") => crate::panel_chat::watch(body),
        (tiny_http::Method::Get, "/ext-version") => {
            let v = git_out(&repo_root(), &["log", "-1", "--format=%h", "--", "extension/"]).unwrap_or_default();
            (200, serde_json::json!({ "version": v }).to_string())
        }
        (tiny_http::Method::Get, "/panels") => (200, crate::panels::all().to_string()),
        (_, path) if OLD_ROUTES.contains(&path) => (410, serde_json::json!({ "error": OLD_EXTENSION }).to_string()),
        _ => (404, "{\"error\":\"not found\"}".into()),
    }
}

pub fn alter_skills_dir() -> std::path::PathBuf {
    crate::data_dir().join("skills")
}
