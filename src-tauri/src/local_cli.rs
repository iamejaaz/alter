use std::path::PathBuf;
use std::process::{Command, Stdio};

fn home() -> PathBuf {
    std::env::var("HOME").map(PathBuf::from).unwrap_or_default()
}

fn shell_path(track: bool) -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
    printed_path(&mut crate::own_group(Command::new(&shell)), track).filter(|path| !path.is_empty())
}

fn printed_path(shell: &mut Command, track: bool) -> Option<String> {
    let mut child = shell
        .args(["-ilc", "printf '__ALTER_PATH__%s__ALTER_PATH__' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    if track {
        crate::children::track(child.id());
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut pipe = child.stdout.take()?;
    let (found, path) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let (mut out, mut chunk) = (Vec::new(), [0; 4096]);
        while let Ok(n @ 1..) = pipe.read(&mut chunk) {
            out.extend_from_slice(&chunk[..n]);
            let text = String::from_utf8_lossy(&out);
            let mut parts = text.split("__ALTER_PATH__");
            if let (Some(_), Some(path), Some(_)) = (parts.next(), parts.next(), parts.next()) {
                let _ = found.send(path.to_string());
                return;
            }
        }
    });
    let path = path.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())).ok();
    while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    path
}

#[cfg(target_os = "macos")]
#[test]
fn shell_path_does_not_wait_for_a_background_job() {
    let home = tempfile::tempdir().unwrap();
    std::fs::write(home.path().join(".zshrc"), "sleep 8 &\n").unwrap();
    let started = std::time::Instant::now();
    let path = printed_path(Command::new("/bin/zsh").env("ZDOTDIR", home.path()), false);
    assert!(path.is_some_and(|path| path.contains("/bin")));
    assert!(started.elapsed() < std::time::Duration::from_secs(4));
}

#[cfg(unix)]
fn versioned_bins(dir: PathBuf, suffix: &str) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map(|rd| rd.flatten().map(|e| e.path().join(suffix)).filter(|p| p.is_dir()).collect())
        .unwrap_or_default();
    v.sort();
    v.reverse();
    v
}

#[cfg(windows)]
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        dirs.push(PathBuf::from(profile).join(".local/bin"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    if let Some(programs) = std::env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(programs).join("nodejs"));
    }
    dirs
}

#[cfg(unix)]
fn extra_dirs() -> Vec<PathBuf> {
    let h = home();
    let mut dirs: Vec<PathBuf> = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/opt/local/bin"].iter().map(PathBuf::from).collect();
    for d in [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin", "Library/pnpm", ".yarn/bin", ".asdf/shims", ".local/share/mise/shims", ".cargo/bin", "bin"] {
        dirs.push(h.join(d));
    }
    dirs.extend(versioned_bins(h.join(".nvm/versions/node"), "bin"));
    dirs.extend(versioned_bins(h.join("Library/Application Support/fnm/node-versions"), "installation/bin"));
    dirs.extend(versioned_bins(h.join(".local/share/fnm/node-versions"), "installation/bin"));
    dirs.push(PathBuf::from("/usr/bin"));
    dirs.push(PathBuf::from("/bin"));
    dirs
}

fn path_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| !d.as_os_str().is_empty()).collect()).unwrap_or_default()
}

pub fn exe_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        ["exe", "cmd", "bat"].iter().map(|e| format!("{name}.{e}")).collect()
    } else {
        vec![name.to_string()]
    }
}

fn saved_path_file() -> PathBuf {
    crate::data_dir().join("shell-path")
}

fn save_path(file: &std::path::Path, path: &str) {
    let _ = file.parent().map(std::fs::create_dir_all);
    let _ = crate::replace_storage_file(file, path.as_bytes());
}

fn first_path(file: &std::path::Path, ask: impl FnOnce() -> Option<String>) -> Option<String> {
    if let Some(path) = std::fs::read_to_string(file).ok().filter(|path| !path.is_empty()) {
        return Some(path);
    }
    let path = ask()?;
    save_path(file, &path);
    Some(path)
}

fn apply_path(shell: Option<&str>) {
    let mut parts: Vec<String> = Vec::new();
    let mut add = |p: &str| {
        if !p.is_empty() && !parts.iter().any(|x| x == p) {
            parts.push(p.to_string());
        }
    };
    if let Some(sp) = shell {
        sp.split(':').for_each(&mut add);
    }
    std::env::var("PATH").unwrap_or_default().split(':').for_each(&mut add);
    for d in extra_dirs().into_iter().filter(|d| d.is_dir()) {
        add(&d.display().to_string());
    }
    std::env::set_var("PATH", parts.join(":"));
}

pub fn fix_path() {
    if cfg!(windows) {
        return;
    }
    apply_path(first_path(&saved_path_file(), || shell_path(false)).as_deref());
}

pub fn refresh_path() {
    if cfg!(windows) {
        return;
    }
    std::thread::spawn(|| {
        let Some(path) = shell_path(true) else { return };
        let file = saved_path_file();
        if std::fs::read_to_string(&file).ok().as_deref() == Some(&path) {
            return;
        }
        save_path(&file, &path);
        if cfg!(target_os = "macos") {
            apply_path(Some(&path));
        }
    });
}

#[test]
fn a_saved_shell_path_starts_without_asking_the_shell() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("data/shell-path");
    assert_eq!(first_path(&file, || None), None);
    assert_eq!(first_path(&file, || Some("/a:/b".into())).as_deref(), Some("/a:/b"));
    assert_eq!(first_path(&file, || panic!("the shell was asked again")).as_deref(), Some("/a:/b"));
}

fn overrides_file() -> PathBuf {
    crate::data_dir().join("cli-paths.json")
}

fn override_for(name: &str) -> Option<PathBuf> {
    if cfg!(test) && std::env::var_os("ALTER_CHECK_AGENT").is_some() {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(overrides_file()).ok()?).ok()?;
    let p = PathBuf::from(v[name].as_str()?);
    p.is_file().then_some(p)
}

#[cfg(unix)]
fn is_exec(p: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

#[cfg(windows)]
fn is_exec(p: &std::path::Path) -> bool {
    p.is_file()
}

fn search_bundle(dir: &std::path::Path, name: &str, depth: u8) -> Option<PathBuf> {
    let entries: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).collect();
    if let Some(p) = entries.iter().find(|p| p.file_name().map(|n| n == name).unwrap_or(false) && is_exec(p)) {
        return Some(p.clone());
    }
    if depth == 0 {
        return None;
    }
    let skip = ["node_modules", "Frameworks", "MacOS", "_CodeSignature"];
    let mut subdirs: Vec<PathBuf> = entries
        .into_iter()
        .filter(|p| p.is_dir() && !skip.iter().any(|s| p.file_name().map(|n| n == *s).unwrap_or(false)))
        .collect();
    subdirs.sort();
    subdirs.iter().find_map(|d| search_bundle(d, name, depth - 1))
}

fn find_in_apps(name: &str, keys: &[&str]) -> Option<PathBuf> {
    let h = home();
    for root in [PathBuf::from("/Applications"), h.join("Applications")] {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        let mut apps: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
                n.ends_with(".app") && keys.iter().any(|k| n.contains(k))
            })
            .collect();
        apps.sort();
        if let Some(p) = apps.iter().find_map(|a| search_bundle(&a.join("Contents"), name, 4)) {
            return Some(p);
        }
    }
    None
}

fn version_of(p: &std::path::Path) -> Option<Vec<u32>> {
    let out = crate::own_group(Command::new(p)).arg("--version").output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let v = text.split_whitespace().next()?;
    let parts: Vec<u32> = v.split('.').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    (!parts.is_empty()).then_some(parts)
}

fn claude_candidates() -> Vec<PathBuf> {
    let mut c: Vec<PathBuf> = path_dirs()
        .into_iter()
        .chain(extra_dirs())
        .flat_map(|d| exe_names("claude").into_iter().map(move |n| d.join(n)))
        .filter(|p| is_exec(p))
        .collect();
    if let Some(home) = std::env::var_os("HOME") {
        let root = std::path::Path::new(&home).join("Library/Application Support/Claude/claude-code");
        for v in std::fs::read_dir(root).into_iter().flatten().flatten() {
            for h in std::fs::read_dir(v.path()).into_iter().flatten().flatten() {
                let bin = h.path().join("claude.app/Contents/MacOS/claude");
                if is_exec(&bin) {
                    c.push(bin);
                }
            }
        }
    }
    c.dedup();
    c
}

static NEWEST_CLAUDE: std::sync::Mutex<Option<(std::time::Instant, PathBuf)>> = std::sync::Mutex::new(None);

pub fn forget_claude() {
    *NEWEST_CLAUDE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub fn claude_bin() -> PathBuf {
    if let Some(p) = override_for("claude") {
        return p;
    }
    let mut cache = NEWEST_CLAUDE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, p)) = cache.as_ref() {
        if at.elapsed() < std::time::Duration::from_secs(600) && p.is_file() {
            return p.clone();
        }
    }
    let best = claude_candidates()
        .into_iter()
        .filter_map(|p| version_of(&p).map(|v| (v, p)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, p)| p)
        .unwrap_or_else(|| PathBuf::from("claude"));
    *cache = Some((std::time::Instant::now(), best.clone()));
    best
}

pub fn find(name: &str) -> Option<PathBuf> {
    if let Some(p) = override_for(name) {
        return Some(p);
    }
    let dirs: Vec<PathBuf> = path_dirs().into_iter().chain(extra_dirs()).collect();
    if let Some(p) = dirs.iter().flat_map(|d| exe_names(name).into_iter().map(move |n| d.join(n))).find(|p| p.is_file()) {
        return Some(p);
    }
    if cfg!(windows) { return None; }
    match name {
        "codex" => find_in_apps("codex", &["codex", "chatgpt"]),
        "claude" => find_in_apps("claude", &["claude"]),
        _ => None,
    }
}

#[tauri::command]
pub async fn cli_set_path(kind: String, path: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || set_path(kind, path)).await.map_err(|e| e.to_string())?
}

fn set_path(kind: String, path: Option<String>) -> Result<String, String> {
    let name = if kind == "codex" { "codex" } else { "claude" };
    let file = overrides_file();
    let mut v: serde_json::Value = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| serde_json::json!({}));
    match path.filter(|p| !p.trim().is_empty()) {
        None => {
            v.as_object_mut().map(|o| o.remove(name));
        }
        Some(p) => {
            let p = PathBuf::from(p.trim());
            let p = if p.extension().map(|e| e == "app").unwrap_or(false) {
                search_bundle(&p.join("Contents"), name, 4).ok_or(format!("No {name} program inside {}.", p.display()))?
            } else {
                p
            };
            if !is_exec(&p) {
                return Err(format!("{} is not a program Alter can run.", p.display()));
            }
            let ok = crate::run_within(Command::new(&p).arg("--version"), 5).map(|o| o.status.success()).unwrap_or(false);
            if !ok {
                return Err(format!("{} did not answer --version, so it does not look like the {name} CLI.", p.display()));
            }
            v[name] = serde_json::Value::String(p.display().to_string());
        }
    }
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(&file, v.to_string()).map_err(|e| e.to_string())?;
    Ok(find(name).map(|p| p.display().to_string()).unwrap_or_default())
}

fn configure_profile(cmd: &mut Command, dir: &std::path::Path) {
    for key in [
        "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS",
        "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
        "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_GATEWAY",
    ] {
        cmd.env_remove(key);
    }
    cmd.env("CLAUDE_CONFIG_DIR", dir);
}

pub fn apply_profile(cmd: &mut Command, alter_profile: crate::profiles::Profile, api_key: &str) -> Result<(), String> {
    let env = |cmd: &mut Command| crate::agent_env::apply(cmd, false, alter_profile, !api_key.is_empty());
    if !alter_profile.own() {
        return env(cmd);
    }
    if !api_key.is_empty() {
        return Err("Choose either a Claude sign-in or an API key.".into());
    }
    let dir = alter_profile.folder("claude");
    if !dir.is_absolute() {
        return Err("Cannot find the Alter profile folder.".into());
    }
    let dir = crate::storage_dir(dir)?;
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let user = PathBuf::from(home).join(".claude");
        share_setup(&user, &dir);
        cmd.env("CLAUDE_CODE_REMOTE_MEMORY_DIR", user);
    }
    configure_profile(cmd, &dir);
    env(cmd)
}

fn remove_dangling(path: &std::path::Path) {
    if path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) && !path.exists() {
        let _ = std::fs::remove_file(path);
        #[cfg(windows)]
        let _ = std::fs::remove_dir(path);
    }
}

#[cfg(any(windows, test))]
fn sync_copy(from: &std::path::Path, to: &std::path::Path) {
    use sha2::{Digest, Sha256};
    let hash = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));
    let mut record = to.as_os_str().to_owned();
    record.push(".alter-copy");
    let copied = std::fs::read_to_string(&record).ok();
    let current = match std::fs::read(to) {
        Ok(bytes) => Some(hash(&bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return,
    };
    if current.is_some() && current != copied {
        return;
    }
    match std::fs::read(from) {
        Ok(bytes) if current.as_ref() != Some(&hash(&bytes)) => {
            if std::fs::write(to, &bytes).is_ok() {
                let _ = std::fs::write(record, hash(&bytes));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && copied.is_some() => {
            let _ = std::fs::remove_file(to);
            let _ = std::fs::remove_file(record);
        }
        _ => {}
    }
}

fn link(from: &std::path::Path, to: &std::path::Path) {
    remove_dangling(to);
    #[cfg(windows)]
    if !from.is_dir() && to.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return sync_copy(from, to);
    }
    if !from.exists() || to.symlink_metadata().is_ok() {
        return;
    }
    #[cfg(unix)]
    let _ = std::os::unix::fs::symlink(from, to);
    #[cfg(windows)]
    link_without_privilege(from, to);
}

#[cfg(windows)]
fn link_without_privilege(from: &std::path::Path, to: &std::path::Path) {
    use std::os::windows::process::CommandExt;
    if !from.is_dir() {
        if std::os::windows::fs::symlink_file(from, to).is_err() {
            sync_copy(from, to);
        }
    } else if std::os::windows::fs::symlink_dir(from, to).is_err() {
        let mut cmd = crate::own_group(Command::new("cmd"));
        cmd.raw_arg(format!("/C mklink /J \"{}\" \"{}\"", to.display(), from.display()));
        let _ = crate::run_within(&mut cmd, 10);
    }
}

fn share_setup(user: &std::path::Path, profile: &std::path::Path) {
    for name in ["CLAUDE.md", "commands", "agents"] {
        link(&user.join(name), &profile.join(name));
    }
    let skills = profile.join("skills");
    let _ = std::fs::create_dir_all(&skills);
    for entry in std::fs::read_dir(&skills).into_iter().flatten().flatten() {
        remove_dangling(&entry.path());
    }
    for entry in std::fs::read_dir(user.join("skills")).into_iter().flatten().flatten() {
        link(&entry.path(), &skills.join(entry.file_name()));
    }
    share_memory(&user.join("projects"), &profile.join("projects"), "memory");
    share_memory(&user.join("agent-memory"), &profile.join("agent-memory"), "");
}

fn share_memory(user: &std::path::Path, profile: &std::path::Path, folder: &str) {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    for entry in std::fs::read_dir(profile).into_iter().flatten().flatten() {
        let (from, to) = (entry.path().join(folder), user.join(entry.file_name()).join(folder));
        if !std::fs::read_dir(&from).is_ok_and(|mut notes| notes.next().is_some()) || std::fs::create_dir_all(&to).is_err() {
            continue;
        }
        if let (Ok(real), Ok(shared)) = (from.canonicalize(), to.canonicalize()) {
            if real != shared {
                let _ = move_notes(&from, &to);
            }
        }
    }
}

fn notes_in(dir: &std::path::Path, above: &str, found: &mut Vec<(String, String)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if entry.file_type()?.is_dir() {
            notes_in(&entry.path(), &format!("{above}{name}/"), found)?;
        } else if entry.path().is_file() {
            found.push((above.to_string(), name));
        }
    }
    Ok(())
}

fn move_notes(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    const INDEX: &str = "MEMORY.md";
    let text = |path: std::path::PathBuf| match std::fs::read_to_string(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        other => other,
    };
    let mut index = text(from.join(INDEX))?;
    text(to.join(INDEX))?;
    let (mut notes, mut moved) = (Vec::new(), Vec::new());
    notes_in(from, "", &mut notes)?;
    for (above, name) in notes {
        if above.is_empty() && name == INDEX {
            continue;
        }
        let path = from.join(&above).join(&name);
        let note = std::fs::read(&path)?;
        std::fs::create_dir_all(to.join(&above))?;
        for n in 0.. {
            let kept = if n == 0 { format!("{above}{name}") } else { format!("{above}alter-{n}-{name}") };
            match std::fs::read(to.join(&kept)) {
                Ok(other) if other != note => continue,
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    crate::replace_storage_file(&to.join(&kept), &note).map_err(std::io::Error::other)?;
                }
                Err(e) => return Err(e),
            }
            index = index.replace(&format!("({above}{name})"), &format!("({kept})"));
            break;
        }
        moved.push(path);
    }
    let before = text(to.join(INDEX))?;
    let mut kept = before.clone();
    for line in index.lines().filter(|line| !line.trim().is_empty()) {
        if !kept.lines().any(|known| known == line) {
            if !kept.is_empty() && !kept.ends_with('\n') {
                kept.push('\n');
            }
            kept.push_str(line);
            kept.push('\n');
        }
    }
    if kept != before {
        crate::replace_storage_file(&to.join(INDEX), kept.as_bytes()).map_err(std::io::Error::other)?;
    }
    match std::fs::remove_file(from.join(INDEX)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    for path in moved {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[test]
fn a_profile_shares_memory_and_keeps_the_notes_it_had() {
    let (user, profile) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let write = |dir: &std::path::Path, file: &str, text: &[u8]| {
        std::fs::create_dir_all(dir.join("memory")).unwrap();
        std::fs::write(dir.join("memory").join(file), text).unwrap();
    };
    let read = |dir: &std::path::Path, file: &str| std::fs::read_to_string(dir.join("memory").join(file)).unwrap();
    let (both, mine, own) = (user.path().join("both"), user.path().join("mine"), profile.path().join("both"));
    write(&both, "MEMORY.md", b"# Memory Index\n- [A](a.md)");
    write(&both, "a.md", b"user a");
    write(&profile.path().join("mine"), "MEMORY.md", b"- [C](c.md)\n");
    std::fs::create_dir_all(profile.path().join("empty/memory")).unwrap();
    for _ in 0..2 {
        write(&own, "MEMORY.md", b"# Memory Index\n- [A2](a.md)\n- [B](b.md)\n");
        write(&own, "a.md", b"alter a");
        write(&own, "b.md", b"alter b");
        std::fs::create_dir_all(own.join("memory/sub")).unwrap();
        write(&own, "sub/a.md", b"deep a");
        share_memory(user.path(), profile.path(), "memory");
        assert_eq!(read(&both, "MEMORY.md"), "# Memory Index\n- [A](a.md)\n- [A2](alter-1-a.md)\n- [B](b.md)\n");
        assert_eq!((read(&both, "a.md"), read(&both, "alter-1-a.md"), read(&both, "b.md")), ("user a".into(), "alter a".into(), "alter b".into()));
        assert_eq!(read(&both, "sub/a.md"), "deep a");
        let mut left = Vec::new();
        notes_in(&own.join("memory"), "", &mut left).unwrap();
        assert!(left.is_empty());
        assert_eq!(std::fs::read_dir(both.join("memory")).unwrap().count(), 5);
        assert_eq!(read(&mine, "MEMORY.md"), "- [C](c.md)\n");
        assert!(!user.path().join("empty").exists());
    }
    write(&own, "MEMORY.md", b"caf\xe9");
    write(&own, "d.md", b"d");
    share_memory(user.path(), profile.path(), "memory");
    assert!(own.join("memory/MEMORY.md").exists() && own.join("memory/d.md").exists());
    share_memory(user.path(), user.path(), "memory");
    assert_eq!(read(&both, "a.md"), "user a");
}

#[test]
fn profile_sees_the_users_skills_and_rules() {
    let user = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(user.path().join("skills/review")).unwrap();
    std::fs::write(user.path().join("skills/review/SKILL.md"), "x").unwrap();
    std::fs::write(user.path().join("CLAUDE.md"), "rules").unwrap();
    std::fs::create_dir_all(profile.path().join("skills/own")).unwrap();
    share_setup(user.path(), profile.path());
    share_setup(user.path(), profile.path());
    assert_eq!(std::fs::read_to_string(profile.path().join("skills/review/SKILL.md")).unwrap(), "x");
    assert_eq!(std::fs::read_to_string(profile.path().join("CLAUDE.md")).unwrap(), "rules");
    assert!(profile.path().join("skills/own").is_dir());
    std::fs::remove_dir_all(user.path().join("skills/review")).unwrap();
    share_setup(user.path(), profile.path());
    assert!(profile.path().join("skills/review").symlink_metadata().is_err());
}

#[test]
fn a_copied_file_follows_its_source_until_it_is_edited() {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("source.md"), dir.path().join("CLAUDE.md"));
    let text = || std::fs::read_to_string(&to).ok();
    std::fs::write(&from, "one").unwrap();
    sync_copy(&from, &to);
    assert_eq!(text().as_deref(), Some("one"));
    std::fs::write(&from, "two").unwrap();
    sync_copy(&from, &to);
    assert_eq!(text().as_deref(), Some("two"));
    std::fs::remove_file(&from).unwrap();
    sync_copy(&from, &to);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    std::fs::write(&to, "own").unwrap();
    std::fs::write(&from, "three").unwrap();
    sync_copy(&from, &to);
    assert_eq!(text().as_deref(), Some("own"));
    std::fs::remove_file(&to).unwrap();
    sync_copy(&from, &to);
    std::fs::write(&to, "edited").unwrap();
    std::fs::write(&from, "four").unwrap();
    sync_copy(&from, &to);
    std::fs::remove_file(&from).unwrap();
    sync_copy(&from, &to);
    assert_eq!(text().as_deref(), Some("edited"));
}

pub(crate) fn profile_binary(name: &str, alter_profile: crate::profiles::Profile) -> Option<PathBuf> {
    if alter_profile.own() && name == "claude" {
        let path = claude_bin();
        return path.is_file().then_some(path);
    }
    find(name)
}

#[test]
fn isolated_claude_profile_is_process_local() {
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = Command::new("claude");
    cmd.env("ANTHROPIC_BASE_URL", "fixture").env("CLAUDE_CONFIG_DIR", "original");
    apply_profile(&mut cmd, Default::default(), "").unwrap();
    assert!(cmd.get_envs().any(|(key, value)| key == "CLAUDE_CONFIG_DIR" && value == Some("original".as_ref())));
    assert!(apply_profile(&mut cmd, serde_json::from_str("2").unwrap(), "fixture").is_err());
    configure_profile(&mut cmd, dir.path());
    assert!(cmd.get_envs().any(|(key, value)| key == "CLAUDE_CONFIG_DIR" && value == Some(dir.path().as_os_str())));
    assert!(cmd.get_envs().filter(|(key, _)| *key != "CLAUDE_CONFIG_DIR").all(|(_, value)| value.is_none()));
}

fn configure_codex_profile(cmd: &mut Command, dir: &std::path::Path) {
    for key in ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_THREAD_ID"] {
        cmd.env_remove(key);
    }
    cmd.env("CODEX_HOME", dir).args(["-c", "mcp_oauth_credentials_store=\"file\""]);
}

pub fn apply_cli_profile(cmd: &mut Command, name: &str, alter_profile: crate::profiles::Profile) -> Result<(), String> {
    if name != "codex" {
        return apply_profile(cmd, alter_profile, "");
    }
    let mut dirs = path_dirs();
    if let Some(dir) = std::path::Path::new(cmd.get_program()).parent().filter(|dir| dir.is_absolute() && !dirs.iter().any(|d| d == dir)) {
        dirs.push(dir.to_path_buf());
        if let Ok(path) = std::env::join_paths(dirs) {
            cmd.env("PATH", path);
        }
    }
    if alter_profile.own() {
        let dir = alter_profile.folder("codex");
        if !dir.is_absolute() {
            return Err("Cannot find the Alter profile folder.".into());
        }
        configure_codex_profile(cmd, &crate::storage_dir(dir)?);
    }
    crate::agent_env::apply(cmd, true, alter_profile, false)
}

#[test]
fn isolated_codex_profile_is_process_local() {
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = Command::new("codex");
    cmd.env("OPENAI_BASE_URL", "fixture").env("CODEX_HOME", "original");
    apply_cli_profile(&mut cmd, "codex", Default::default()).unwrap();
    assert!(cmd.get_envs().any(|(key, value)| key == "CODEX_HOME" && value == Some("original".as_ref())));
    assert_eq!(cmd.get_args().count(), 0);
    configure_codex_profile(&mut cmd, dir.path());
    assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["-c", "mcp_oauth_credentials_store=\"file\""]);
    assert!(cmd.get_envs().any(|(key, value)| key == "CODEX_HOME" && value == Some(dir.path().as_os_str())));
    assert!(cmd.get_envs().filter(|(key, _)| *key != "CODEX_HOME").all(|(_, value)| value.is_none()));
}

fn profile_output(name: &str, bin: &PathBuf, args: &[&str], alter_profile: crate::profiles::Profile) -> Option<(String, String)> {
    let mut cmd = crate::own_group(Command::new(bin));
    apply_cli_profile(&mut cmd, name, alter_profile).ok()?;
    let o = cmd.args(args).stdin(Stdio::null()).output().ok()?;
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_string();
    Some((text(&o.stdout), text(&o.stderr)))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    kind: String,
    installed: bool,
    path: String,
    version: String,
    signed_in: Option<bool>,
    account: String,
    login_command: String,
}

#[tauri::command]
pub async fn cli_status(kind: String, alter_profile: Option<crate::profiles::Profile>, skip_version: Option<bool>) -> Result<CliStatus, String> {
    tauri::async_runtime::spawn_blocking(move || read_cli_status(kind, alter_profile, skip_version.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())
}

fn read_cli_status(kind: String, alter_profile: Option<crate::profiles::Profile>, skip_version: bool) -> CliStatus {
    let name = if kind == "codex" { "codex" } else { "claude" };
    let alter_profile = alter_profile.unwrap_or_default();
    let Some(bin) = profile_binary(name, alter_profile) else {
        return CliStatus {
            kind,
            installed: false,
            path: String::new(),
            version: String::new(),
            signed_in: None,
            account: String::new(),
            login_command: String::new(),
        };
    };
    let version = if skip_version {
        String::new()
    } else {
        profile_output(name, &bin, &["--version"], alter_profile).map(|(out, _)| out.lines().next().unwrap_or("").to_string()).unwrap_or_default()
    };
    let (signed_in, account, login) = if name == "claude" {
        let v = profile_output(name, &bin, &["auth", "status", "--json"], alter_profile)
            .and_then(|(out, _)| serde_json::from_str::<serde_json::Value>(&out).ok());
        let signed = v.as_ref().and_then(|v| v.get("loggedIn")).and_then(|x| x.as_bool());
        let who = v
            .as_ref()
            .and_then(|v| v.get("email").or_else(|| v.get("authMethod")))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        (signed, who, "auth login")
    } else {
        let t = profile_output(name, &bin, &["login", "status"], alter_profile).map(|(out, err)| format!("{out}\n{err}")).unwrap_or_default();
        let lower = t.to_lowercase();
        let key = lower.contains("api key configured");
        let signed = (key || lower.contains("logged in")).then(|| key || !lower.contains("not logged in"));
        let who = if key { Some("Logged in using an API key") } else { t.lines().find(|l| l.to_lowercase().contains("logged in")) }.unwrap_or("").to_string();
        (signed, who, "login")
    };
    CliStatus {
        kind,
        installed: true,
        login_command: if alter_profile.own() { String::new() } else { format!("{} {}", shell_path_arg(&bin), login) },
        path: bin.display().to_string(),
        version,
        signed_in,
        account,
    }
}

pub fn shell_path_arg(path: &std::path::Path) -> String {
    if cfg!(windows) {
        return format!("& '{}'", path.display().to_string().replace('\'', "''"));
    }
    format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
}

const INSTALL_DONE: &str = "Done. Go back to Alter and run it again.";
const INSTALL_FAILED: &str = "This did not finish. Read the error above, then try again in Alter.";
#[cfg(unix)]
const CLAUDE_INSTALL: &str = "curl -fsSL https://claude.ai/install.sh | bash";

#[cfg(unix)]
fn install_command(name: &str) -> Result<String, String> {
    if name == "claude" {
        return Ok(CLAUDE_INSTALL.into());
    }
    if let Some(npm) = find("npm") {
        let npm = shell_path_arg(&npm);
        return Ok(format!("{npm} install -g @openai/codex || {npm} install -g --prefix \"$HOME/.npm-global\" @openai/codex"));
    }
    if let Some(brew) = find("brew") {
        return Ok(format!("{} install codex", shell_path_arg(&brew)));
    }
    let app = if cfg!(target_os = "macos") { ", or the Codex app from openai.com/codex" } else { "" };
    Err(format!("Installing the Codex CLI needs Node (npm) or Homebrew, and neither was found. Install Node from nodejs.org{app}, then come back."))
}

#[cfg(unix)]
fn update_command(name: &str) -> Result<String, String> {
    match crate::cli_updates::update_command(name)? {
        Some(command) => Ok(command),
        None => install_command(name),
    }
}

#[cfg(unix)]
fn terminal_script(body: &str) -> Result<tempfile::NamedTempFile, String> {
    use std::io::Write;
    let mut file = tempfile::Builder::new().prefix("alter-terminal-").suffix(".sh").tempfile().map_err(|e| e.to_string())?;
    writeln!(file, "#!/bin/sh\nrm -f -- \"$0\"\n{body}").map_err(|e| e.to_string())?;
    Ok(file)
}

#[cfg(unix)]
const NO_TERMINAL: &str = "No terminal app was found.";

#[cfg(unix)]
fn run_in_terminal(body: &str, command: &str) -> Result<(), String> {
    let file = terminal_script(body)?;
    open_terminal(file.path()).map_err(|e| if e == NO_TERMINAL { format!("{e} Run this in a terminal: {command}") } else { e })?;
    file.keep().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(unix)]
fn open_terminal(script: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let osa = r#"on run argv
            set cmd to "sh " & quoted form of (item 1 of argv)
            tell application "Terminal"
                activate
                do script cmd
            end tell
        end run"#;
        let out = Command::new("osascript").arg("-e").arg(osa).arg(script).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let run = "sh \"$0\"; printf 'Press Enter to close. '; read x";
        for (term, flag) in [("x-terminal-emulator", "-e"), ("gnome-terminal", "--"), ("konsole", "-e"), ("xfce4-terminal", "-x"), ("xterm", "-e")] {
            if let Some(t) = find(term) {
                Command::new(t).arg(flag).args(["sh", "-c", run]).arg(script).spawn().map_err(|e| e.to_string())?;
                return Ok(());
            }
        }
        Err(NO_TERMINAL.into())
    }
}

#[cfg(any(windows, test))]
mod powershell {
    use super::*;

    const CLAUDE_INSTALL: &str = "irm https://claude.ai/install.ps1 | iex";

    pub enum Action {
        Install,
        Update,
        Login,
    }

    fn outcome() -> String {
        format!("if ($LASTEXITCODE -eq 0) {{ Write-Host '{INSTALL_DONE}' }} else {{ Write-Host '{INSTALL_FAILED}' }}; ")
    }

    fn command(kind: &str, action: Action, lookup: impl Fn(&str) -> Option<PathBuf>) -> Result<(Command, String), String> {
        let login = matches!(action, Action::Login);
        let (program, args) = match (kind, action) {
            ("claude", Action::Install) => (None, CLAUDE_INSTALL),
            ("claude", Action::Update) => match lookup("claude") {
                Some(bin) => (Some(bin), "update"),
                None => (None, CLAUDE_INSTALL),
            },
            ("codex", action @ (Action::Install | Action::Update)) => {
                let npm = lookup("npm").ok_or("Installing Codex needs Node.js. Install it from nodejs.org, then come back and choose Install again.")?;
                let args = if matches!(action, Action::Update) { "install -g '@openai/codex@latest'" } else { "install -g '@openai/codex'" };
                (Some(npm), args)
            }
            ("claude" | "codex", Action::Login) => {
                let bin = lookup(kind).ok_or_else(|| format!("The {kind} CLI isn't installed."))?;
                (Some(bin), if kind == "claude" { "auth login" } else { "login" })
            }
            _ => return Err("Unknown CLI.".into()),
        };
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut cmd = Command::new(PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
        cmd.args(["-NoLogo", "-NoProfile", "-Command"]);
        let (script, display) = if let Some(bin) = program {
            cmd.env("ALTER_CLI_PROGRAM", &bin);
            (format!("& $env:ALTER_CLI_PROGRAM {args}"), format!("{} {args}", shell_path_arg(&bin)))
        } else {
            (format!(r"& $PSHOME\powershell.exe -NoLogo -NoProfile -Command '{args}'"), args.to_string())
        };
        let ending = if login { String::new() } else { outcome() };
        cmd.arg(format!("{script}; {ending}Read-Host 'Press Enter to return to Alter'"));
        Ok((cmd, display))
    }

    #[cfg(windows)]
    pub fn launch(kind: &str, action: Action) -> Result<String, String> {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;

        if let Some(node) = find("node").and_then(|node| Some(node.parent()?.to_path_buf())).filter(|dir| !path_dirs().contains(dir)) {
            if let Ok(path) = std::env::join_paths(path_dirs().into_iter().chain([node])) {
                std::env::set_var("PATH", path);
            }
        }
        let (cmd, display) = command(kind, action, find)?;
        let child = crate::own_group(cmd).creation_flags(CREATE_NEW_CONSOLE).spawn()
            .map_err(|e| format!("Couldn't open Windows PowerShell ({e})"))?;
        crate::children::track(child.id());
        Ok(display)
    }

    #[test]
    fn terminal_actions_keep_paths_out_of_powershell_code() {
        let path = PathBuf::from(r"C:\User's files\$test; (example)\cli.cmd");
        for (kind, action, tool, args) in [
            ("claude", Action::Login, "claude", "auth login"),
            ("codex", Action::Login, "codex", "login"),
            ("claude", Action::Update, "claude", "update"),
            ("codex", Action::Install, "npm", "install -g '@openai/codex'"),
            ("codex", Action::Update, "npm", "install -g '@openai/codex@latest'"),
        ] {
            let ending = if matches!(action, Action::Login) { String::new() } else { outcome() };
            let (cmd, _) = command(kind, action, |name| (name == tool).then(|| path.clone())).unwrap();
            assert!(cmd.get_envs().any(|(k, v)| k == "ALTER_CLI_PROGRAM" && v == Some(path.as_os_str())));
            let expected = format!("& $env:ALTER_CLI_PROGRAM {args}; {ending}Read-Host 'Press Enter to return to Alter'");
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["-NoLogo", "-NoProfile", "-Command", expected.as_str()]);
        }
    }

    #[test]
    fn terminal_actions_reject_unknown_tools_and_missing_programs() {
        assert!(command("other", Action::Install, |_| None).is_err());
        assert!(command("codex", Action::Install, |_| None).is_err());
        assert!(command("claude", Action::Login, |_| None).is_err());
        for action in [Action::Install, Action::Update] {
            let (_, display) = command("claude", action, |_| None).unwrap();
            assert_eq!(display, "irm https://claude.ai/install.ps1 | iex");
        }
    }
}

#[tauri::command]
pub async fn cli_install_terminal(kind: String, update: Option<bool>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || install_in_terminal(kind, update)).await.map_err(|e| e.to_string())?
}

pub fn install_in_terminal(kind: String, update: Option<bool>) -> Result<String, String> {
    #[cfg(windows)]
    {
        use powershell::Action;
        powershell::launch(&kind, if update.unwrap_or(false) { Action::Update } else { Action::Install })
    }
    #[cfg(unix)]
    install_terminal(&kind, update)
}

#[cfg(unix)]
fn install_terminal(kind: &str, update: Option<bool>) -> Result<String, String> {
    let name = if kind == "codex" { "codex" } else { "claude" };
    let updating = update.unwrap_or(false);
    let cmd = if updating { update_command(name)? } else { install_command(name)? };
    let label = if name == "claude" { "Claude Code" } else { "Codex" };
    let verb = if updating { "Updating" } else { "Installing" };
    let run = if cmd == CLAUDE_INSTALL { format!("bash -o pipefail -c '{cmd}'") } else { cmd.clone() };
    let script = format!(
        "clear\necho '{verb} the {label} CLI for Alter:'\necho '  {}'\necho\nif {run}; then\necho\necho '{INSTALL_DONE}'\nelse\necho\necho '{INSTALL_FAILED}'\nfi\n",
        cmd.replace('\'', "")
    );
    run_in_terminal(&script, &cmd)?;
    Ok(cmd)
}

#[tauri::command]
pub async fn cli_login_terminal(kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || login_in_terminal(kind)).await.map_err(|e| e.to_string())?
}

fn login_in_terminal(kind: String) -> Result<(), String> {
    #[cfg(windows)]
    { powershell::launch(&kind, powershell::Action::Login).map(|_| ()) }
    #[cfg(unix)]
    login_terminal(&kind)
}

#[cfg(unix)]
fn login_terminal(kind: &str) -> Result<(), String> {
    let name = if kind == "codex" { "codex" } else { "claude" };
    let bin = find(name).ok_or_else(|| format!("The {name} CLI isn't installed."))?;
    let sub = if name == "claude" { "auth login" } else { "login" };
    let cmd = format!("{} {sub}", shell_path_arg(&bin));
    let script = format!("clear\necho 'Signing {name} in for Alter. Follow the prompts, then come back to Alter.'\n{cmd}\n");
    run_in_terminal(&script, &cmd)
}

type Login = (&'static str, crate::profiles::Profile, std::sync::Arc<tokio::sync::Notify>);
static LOGINS: std::sync::Mutex<Vec<Login>> = std::sync::Mutex::new(Vec::new());

fn stop_login(name: &str, alter_profile: crate::profiles::Profile, next: Option<Login>) {
    let mut logins = LOGINS.lock().unwrap_or_else(|e| e.into_inner());
    logins.retain(|(kind, profile, stop)| {
        let same = *kind == name && *profile == alter_profile;
        if same {
            stop.notify_one();
        }
        !same
    });
    logins.extend(next);
}

#[tauri::command]
pub fn cli_login_cancel(kind: String, alter_profile: Option<crate::profiles::Profile>) {
    stop_login(if kind == "codex" { "codex" } else { "claude" }, alter_profile.unwrap_or_default(), None);
}

#[cfg(not(target_os = "linux"))]
use crate::stop_group as end_login;

#[cfg(target_os = "linux")]
async fn end_login(child: &mut tokio::process::Child) {
    let Some(pid) = child.id() else { return };
    unsafe { libc::kill(pid as i32, libc::SIGTERM); }
    if tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
    crate::children::forget_alone(pid);
}

#[tauri::command]
pub async fn cli_login<R: tauri::Runtime>(app: tauri::AppHandle<R>, kind: String, alter_profile: Option<crate::profiles::Profile>) -> Result<bool, String> {
    use tauri::Emitter;
    use tokio::io::{AsyncBufReadExt, BufReader};
    let name = if kind == "codex" { "codex" } else { "claude" };
    let alter_profile = alter_profile.unwrap_or_default();
    let bin = profile_binary(name, alter_profile).ok_or_else(|| format!("The {name} CLI isn't installed."))?;
    let args: &[&str] = if name == "claude" { &["auth", "login", "--claudeai"] } else { &["login"] };
    let stop = std::sync::Arc::new(tokio::sync::Notify::new());
    stop_login(name, alter_profile, Some((name, alter_profile, stop.clone())));
    let mut cmd = Command::new(&bin);
    apply_cli_profile(&mut cmd, name, alter_profile)?;
    let mut child = tokio::process::Command::from(crate::own_group(cmd))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start the {name} login ({e})"))?;
    #[cfg(target_os = "linux")]
    if let Some(pid) = child.id() { crate::children::track_alone(pid); }
    #[cfg(not(target_os = "linux"))]
    if let Some(pid) = child.id() { crate::children::track(pid); }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let mut out = BufReader::new(child.stdout.take().ok_or("no output")?).lines();
    let mut err = BufReader::new(child.stderr.take().ok_or("no output")?).lines();
    let tx2 = tx.clone();
    tokio::spawn(async move {
        while let Ok(Some(l)) = out.next_line().await {
            let _ = tx.send(l);
        }
    });
    tokio::spawn(async move {
        while let Ok(Some(l)) = err.next_line().await {
            let _ = tx2.send(l);
        }
    });
    let mut tail = String::new();
    let mut sent_url = false;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(300);
    loop {
        let line = tokio::select! {
            _ = stop.notified() => {
                end_login(&mut child).await;
                return Ok(false);
            }
            line = tokio::time::timeout_at(deadline, rx.recv()) => line,
        };
        match line {
            Err(_) => {
                end_login(&mut child).await;
                return Err("Sign in timed out after 5 minutes. Try again.".into());
            }
            Ok(None) => break,
            Ok(Some(line)) => {
                if !sent_url {
                    if let Some(url) = line.split_whitespace().find(|w| w.starts_with("https://")) {
                        sent_url = true;
                        let _ = app.emit("alter://cli-login-url", serde_json::json!({ "kind": kind, "url": url, "alterProfile": alter_profile }));
                    }
                }
                if !line.trim().is_empty() {
                    tail = line;
                }
            }
        }
    }
    #[cfg(target_os = "linux")]
    let pid = child.id();
    let status = child.wait().await.map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    if let Some(pid) = pid { crate::children::forget_alone(pid); }
    if status.success() {
        Ok(true)
    } else {
        Err(login_failure(name, tail))
    }
}

fn login_failure(name: &str, tail: String) -> String {
    if name == "claude" && (tail.contains("unknown option") || tail.contains("unknown command")) {
        "This version of Claude Code is too old for Alter. Run claude update in Terminal, then try again.".into()
    } else if tail.is_empty() {
        "Sign in didn't finish.".into()
    } else {
        tail
    }
}

pub fn signin_hint(msg: &str) -> Option<String> {
    let m = msg.to_lowercase();
    if m.contains("not supported when using codex with a chatgpt account") || m.contains("do not have access to it") {
        return Some("This ChatGPT account can't use Codex. Codex needs a ChatGPT Plus, Pro, Team or Enterprise plan, or sign in with a different account.".into());
    }
    (m.contains("sign in") || m.contains("log in") || m.contains("logged in") || m.contains("401") || m.contains("unauthorized") || m.contains("access token"))
        .then(|| "Codex isn't signed in, or its login expired. Sign in to continue.".to_string())
}

#[tauri::command]
pub async fn codex_check(alter_profile: Option<crate::profiles::Profile>) -> Result<String, String> {
    let bin = find("codex").ok_or("Codex isn't installed. Install the Codex app or the codex CLI first.")?;
    crate::agent_env::ready(true, alter_profile.unwrap_or_default(), false).await?;
    let mut cmd = Command::new(&bin);
    apply_cli_profile(&mut cmd, "codex", alter_profile.unwrap_or_default())?;
    let child = tokio::process::Command::from(crate::own_group(cmd)).kill_on_drop(true)
        .args(["exec", "--json", "--skip-git-repo-check", "--ephemeral", "-c", "sandbox_mode=\"read-only\"", "Reply with the single word ok."])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(pid) = child.id() { crate::children::track(pid); }
    let out = crate::output_within(child, 90)
        .await
        .ok_or_else(|| "Codex didn't answer within 90 seconds.".to_string())?
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if kind == "turn.failed" || (kind == "error" && !v.get("message").and_then(|x| x.as_str()).unwrap_or("").starts_with("Reconnecting")) {
            let msg = v
                .get("message")
                .or_else(|| v.get("error").and_then(|e| e.get("message")))
                .and_then(|x| x.as_str())
                .unwrap_or("Codex failed.")
                .to_string();
            return Err(signin_hint(&msg).unwrap_or(msg));
        }
        if kind == "turn.completed" {
            let version = profile_output("codex", &bin, &["--version"], alter_profile.unwrap_or_default()).map(|(out, _)| out).unwrap_or_default();
            return Ok(format!("Codex ready · {version} · signed in and answering"));
        }
    }
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    Err(signin_hint(&err).unwrap_or_else(|| err.lines().last().unwrap_or("Codex gave no answer.").to_string()))
}

#[cfg(all(test, unix))]
mod terminal_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn terminal_scripts_are_private_unique_and_remove_themselves() {
        let path = std::path::Path::new("/tmp/Alter's \"test\" $HOME");
        let a = terminal_script(&format!("printf '%s' {}", shell_path_arg(path))).unwrap();
        let b = terminal_script("exit 0").unwrap();
        assert_ne!(a.path(), b.path());
        assert_eq!(a.as_file().metadata().unwrap().permissions().mode() & 0o077, 0);
        let output = Command::new("sh").arg(a.path()).output().unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8(output.stdout).unwrap(), path.to_string_lossy());
        assert!(!a.path().exists());
    }
}
