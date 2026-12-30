use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub(super) const NO_HOOKS: [&str; 2] = ["-c", "core.hooksPath=/dev/null"];

pub(super) fn command(cwd: &Path) -> Command {
    let mut command = crate::own_group(Command::new("git"));
    command
        .current_dir(cwd)
        .env_remove("GIT_DIR")
        .env_remove("GIT_COMMON_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["-c", "core.fsmonitor=false"]);
    command
}

pub(super) fn not_run(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound && crate::local_cli::find("git").is_none() {
        return "Could not run Git, because it is not installed on this computer. Install it from git-scm.com, then try again.".into();
    }
    format!("Could not run Git: {error}")
}

pub(super) fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let child = command(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(not_run)?;
    #[cfg(not(test))]
    crate::children::track(child.id());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

pub(super) fn folder_filters(cwd: &Path) -> Result<Vec<String>, String> {
    let listed = command(cwd)
        .args(["config", "--list", "--name-only", "--show-scope", "-z"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !listed.status.success() {
        return Err("Could not read this folder. Check that it is a Git working folder.".into());
    }
    let mut parts = listed.stdout.split(|&b| b == 0);
    let mut keys = Vec::new();
    while let (Some(scope), Some(key)) = (parts.next(), parts.next()) {
        let runs = [&b".clean"[..], b".smudge", b".process", b".required"].iter().any(|end| key.ends_with(end));
        if (scope == b"local" || scope == b"worktree") && key.starts_with(b"filter.") && runs {
            keys.push(String::from_utf8(key.to_vec()).map_err(|_| "A Git filter in this folder has a name Alter cannot read.")?);
        }
    }
    Ok(keys)
}

#[derive(Default)]
pub(super) struct Start {
    pub branch: Option<String>,
    pub from: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Record {
    pub branch: String,
    source: PathBuf,
}

fn note(cwd: &Path) -> Option<PathBuf> {
    Some(cwd.join(git(cwd, &["rev-parse", "--git-path", "alter.json"]).ok()?))
}

pub(super) fn record(cwd: &Path) -> Record {
    note(cwd).and_then(|path| serde_json::from_slice(&std::fs::read(path).ok()?).ok()).unwrap_or_default()
}

pub(super) fn source_folder(cwd: &Path) -> Option<PathBuf> {
    Some(record(cwd).source).filter(|source| source.is_absolute() && source.is_dir())
}

fn new_branch(cwd: &Path, name: &str) -> Result<(), String> {
    if name.starts_with('-') || git(cwd, &["check-ref-format", "--branch", name]).as_deref() != Ok(name) {
        return Err(format!("“{name}” cannot be a branch name. Use letters, numbers, - and /."));
    }
    if git(cwd, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{name}")]).is_ok() {
        return Err(format!("A branch named “{name}” already exists. Choose another name."));
    }
    Ok(())
}

fn remote_branch(cwd: &Path, from: &str) -> Option<(String, String)> {
    let rest = from.strip_prefix("refs/remotes/")?;
    let remotes = git(cwd, &["remote"]).ok()?;
    let remote = remotes.lines().filter(|r| rest.strip_prefix(r).is_some_and(|b| b.starts_with('/'))).max_by_key(|r| r.len())?;
    Some((remote.to_owned(), rest[remote.len() + 1..].to_owned()))
}

fn head(cwd: &Path) -> Result<String, String> {
    git(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).map_err(|e| {
        if e.is_empty() { "This repository has no commits yet. Make a first commit, then try again.".into() } else { e }
    })
}

fn starting_commit(cwd: &Path, from: Option<&str>) -> Result<String, String> {
    let Some(from) = from else {
        return head(cwd);
    };
    let known = ["refs/heads/", "refs/remotes/"].iter().any(|root| from.starts_with(root));
    if !known || git(cwd, &["check-ref-format", from]).is_err() {
        return Err("Choose a branch to start from.".into());
    }
    if let Some((remote, branch)) = remote_branch(cwd, from) {
        let refspec = format!("+refs/heads/{branch}:{from}");
        let mut fetch = command(cwd);
        fetch
            .env("SSH_ASKPASS_REQUIRE", "never")
            .args(["-c", "gc.auto=0", "-c", "maintenance.auto=false"])
            .args(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", &remote, &refspec]);
        let out = crate::run_within(&mut fetch, 120).map_err(not_run)?;
        if !out.status.success() {
            let text = String::from_utf8_lossy(&out.stderr);
            let why = text.trim().lines().last().unwrap_or("It took too long.");
            return Err(format!("Could not get the newest {branch} from {remote}. {why}"));
        }
    }
    git(cwd, &["rev-parse", "--verify", &format!("{from}^{{commit}}")])
}

pub(super) fn create(cwd: &Path, base: &Path, start: &Start) -> Result<(String, String), String> {
    if !cwd.is_absolute() || git(cwd, &["rev-parse", "--is-inside-work-tree"])? != "true" {
        return Err("Attach a folder inside a Git checkout.".into());
    }
    if let Some(name) = &start.branch {
        new_branch(cwd, name)?;
    }
    let prefix = git(cwd, &["rev-parse", "--show-prefix"])?;
    let relative = Path::new(prefix.trim_end_matches('/'));
    let head = starting_commit(cwd, start.from.as_deref())?;
    if !prefix.is_empty()
        && (!relative
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
            || git(
                cwd,
                &[
                    "cat-file",
                    "-t",
                    &format!("{head}:{}", prefix.trim_end_matches('/')),
                ],
            )
            .as_deref()
                != Ok("tree"))
    {
        return Err("Select a folder that is in the commit you start from.".into());
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let (branch, path) = match &start.branch {
        None => {
            let branch = format!("alter/task-{}", &id[..12]);
            (branch.clone(), base.join(branch))
        }
        Some(name) => {
            let plain: String = name.chars().take(40).map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
            (name.clone(), base.join("alter").join(format!("{}-{}", plain.trim_matches('-'), &id[..6])))
        }
    };
    let folder = path.to_str().ok_or("Invalid worktree path")?;
    if let Err(error) = git(cwd, &["worktree", "add", "--no-track", "-b", &branch, folder, &head]) {
        if !path.join(".git").exists() || git(&path, &["rev-parse", "--verify", "HEAD"]).as_ref() != Ok(&head) {
            let _ = git(cwd, &["worktree", "remove", "--force", folder]);
            let _ = git(cwd, &["branch", "-D", &branch]);
            return Err(error);
        }
    }
    if let (Some(file), Ok(bytes)) = (note(&path), serde_json::to_vec(&Record { branch: branch.clone(), source: cwd.to_owned() })) {
        let _ = std::fs::write(file, bytes);
    }
    let selected = if prefix.is_empty() {
        path.clone()
    } else {
        path.join(relative)
    };
    let root = path.canonicalize().map_err(|e| e.to_string())?;
    if !selected.is_dir() || selected.canonicalize().ok() != Some(root.join(relative)) {
        return Err(format!(
            "Created {branch}, but the selected folder is missing or linked. Inspect {folder}."
        ));
    }
    Ok((
        selected
            .to_str()
            .ok_or("Invalid worktree folder")?
            .to_string(),
        branch,
    ))
}

pub(super) async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

pub(super) fn store() -> PathBuf {
    crate::data_dir().join("worktrees")
}

#[tauri::command]
pub async fn new_worktree(cwd: String, branch: Option<String>, from: Option<String>) -> Result<(String, String), String> {
    blocking(move || {
        let clean = |text: Option<String>| text.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
        create(Path::new(&cwd), &store(), &Start { branch: clean(branch), from: clean(from) })
    })
    .await
}

#[derive(Serialize)]
pub struct Starts {
    current: Option<String>,
    latest: Vec<String>,
    branches: Vec<String>,
}

fn default_branches(cwd: &Path) -> Vec<String> {
    let patterns: Vec<String> = ["refs/remotes/*/", "refs/heads/"]
        .iter()
        .flat_map(|root| ["HEAD", "main", "master", "develop"].map(|name| format!("{root}{name}")))
        .collect();
    let mut args = vec!["for-each-ref", "--format=%(refname)|%(symref)|"];
    args.extend(patterns.iter().map(String::as_str));
    let text = git(cwd, &args).unwrap_or_default();
    let refs: Vec<(&str, &str)> = text.lines().filter_map(|l| l.strip_suffix('|')?.split_once('|')).collect();
    let mut found = Vec::new();
    let mut remotes: Vec<&str> = refs.iter().filter_map(|(name, _)| name.strip_prefix("refs/remotes/")?.rsplit_once('/').map(|r| r.0)).collect();
    remotes.dedup();
    for remote in remotes {
        let of = |name: &str| format!("refs/remotes/{remote}/{name}");
        match refs.iter().find(|(name, _)| *name == of("HEAD")) {
            Some((_, target)) if target.starts_with("refs/remotes/") => found.push((*target).to_owned()),
            _ => found.extend(["main", "master", "develop"].map(of).into_iter().filter(|name| refs.iter().any(|r| r.0 == name))),
        }
    }
    if found.is_empty() {
        found.extend(refs.iter().map(|r| r.0.to_owned()).filter(|name| name.starts_with("refs/heads/") && name != "refs/heads/HEAD"));
    }
    found.dedup();
    found
}

fn starts(cwd: &Path) -> Result<Starts, String> {
    head(cwd)?;
    let newest = |root| git(cwd, &["for-each-ref", "--sort=-committerdate", "--count=80", "--format=%(refname)|%(symref)", root]);
    let listed = newest("refs/heads")? + "\n" + &newest("refs/remotes")?;
    let latest: Vec<String> = default_branches(cwd).into_iter().filter(|name| name.starts_with("refs/remotes/")).collect();
    Ok(Starts {
        current: git(cwd, &["branch", "--show-current"]).ok().filter(|name| !name.is_empty()),
        branches: listed.lines().filter_map(|l| l.strip_suffix('|')).filter(|name| !latest.iter().any(|l| l == name)).map(str::to_owned).collect(),
        latest,
    })
}

#[tauri::command]
pub async fn worktree_starts(cwd: String) -> Result<Starts, String> {
    blocking(move || starts(Path::new(&cwd))).await
}

#[tauri::command]
pub async fn worktree_branch(cwd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git(Path::new(&cwd), &["rev-parse", "--abbrev-ref", "HEAD"])
    })
    .await
    .map_err(|error| error.to_string())?
}

#[test]
fn worktree_tasks_start_at_head_and_keep_unfinished_files() {
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("original checkout");
    let base = dir.path().join("task folders");
    fs::create_dir(&repo).unwrap();
    assert!(create(&repo, &base, &Start::default()).is_err());
    git(&repo, &["init", "-q"]).unwrap();
    let subdir = repo.join("chosen folder");
    fs::create_dir(&subdir).unwrap();
    fs::write(subdir.join("file"), "committed").unwrap();
    git(&repo, &["add", "chosen folder/file"]).unwrap();
    git(
        &repo,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--no-gpg-sign",
            "-qm",
            "initial",
        ],
    )
    .unwrap();
    fs::write(subdir.join("file"), "local changes").unwrap();
    fs::create_dir(repo.join("untracked")).unwrap();
    assert!(create(&repo.join("untracked"), &base, &Start::default()).is_err());
    assert!(!base.exists());
    let empty = dir.path().join("empty");
    fs::create_dir(&empty).unwrap();
    git(&empty, &["init", "-q"]).unwrap();
    assert!(create(&empty, &base, &Start::default()).unwrap_err().contains("no commits yet"));
    assert!(starts(&empty).err().unwrap().contains("no commits yet"));
    let (one, branch) = create(&subdir, &base, &Start::default()).unwrap();
    let first = Path::new(&one);
    assert_eq!(git(first, &["branch", "--show-current"]).unwrap(), branch);
    fs::write(first.join("file"), "unfinished").unwrap();
    let (two, other) = create(&subdir, &base, &Start::default()).unwrap();
    assert_ne!(branch, other);
    assert_eq!(
        fs::read_to_string(Path::new(&two).join("file")).unwrap(),
        "committed"
    );
    assert_eq!(
        fs::read_to_string(first.join("file")).unwrap(),
        "unfinished"
    );
    assert_eq!(
        fs::read_to_string(subdir.join("file")).unwrap(),
        "local changes"
    );
}

#[cfg(unix)]
#[test]
fn a_failed_worktree_leaves_nothing_behind() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let (repo, base) = (dir.path().join("repo"), dir.path().join("tasks"));
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]).unwrap();
    std::fs::write(repo.join("file"), "committed").unwrap();
    git(&repo, &["add", "file"]).unwrap();
    git(&repo, &["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "initial"]).unwrap();
    let hook = repo.join(".git/hooks/post-checkout");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(&hook, "#!/bin/sh\nexit 2\n").unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (folder, branch) = create(&repo, &base, &Start::default()).unwrap();
    assert_eq!(git(Path::new(&folder), &["branch", "--show-current"]).unwrap(), branch);
    git(&repo, &["worktree", "remove", "--force", &folder]).unwrap();
    git(&repo, &["branch", "-D", &branch]).unwrap();
    std::fs::write(repo.join(".git/info/attributes"), "* filter=broken\n").unwrap();
    git(&repo, &["config", "filter.broken.smudge", "false"]).unwrap();
    git(&repo, &["config", "filter.broken.required", "true"]).unwrap();
    assert_eq!(folder_filters(&repo).unwrap(), ["filter.broken.smudge", "filter.broken.required"]);
    assert!(create(&repo, &base, &Start::default()).is_err());
    assert_eq!(git(&repo, &["branch", "--list", "alter/*"]).unwrap(), "");
    assert_eq!(git(&repo, &["worktree", "list", "--porcelain"]).unwrap().matches("worktree ").count(), 1);
}

#[test]
fn a_worktree_can_start_from_the_newest_remote_code_on_a_named_branch() {
    let dir = tempfile::tempdir().unwrap();
    let (remote, repo, base) = (dir.path().join("remote"), dir.path().join("repo"), dir.path().join("tasks"));
    std::fs::create_dir(&remote).unwrap();
    let save = |text: &str| {
        std::fs::write(remote.join("file"), text).unwrap();
        git(&remote, &["add", "file"]).unwrap();
        git(&remote, &["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", text]).unwrap();
    };
    git(&remote, &["init", "-q", "-b", "develop"]).unwrap();
    save("old");
    git(dir.path(), &["clone", "-q", "remote", "repo"]).unwrap();
    save("newest");
    std::fs::write(repo.join("file"), "my edits").unwrap();
    let options = starts(&repo).unwrap();
    assert_eq!((options.current.as_deref(), options.latest.as_slice()), (Some("develop"), &["refs/remotes/origin/develop".to_string()][..]));
    assert_eq!(options.branches, ["refs/heads/develop"]);
    for n in 0..90 { git(&repo, &["update-ref", &format!("refs/remotes/origin/bot/{n}"), "HEAD"]).unwrap(); }
    let options = starts(&repo).unwrap();
    assert_eq!((options.branches[0].as_str(), options.branches.len()), ("refs/heads/develop", 80));
    let start = |branch: &str, from: &str| create(&repo, &base, &Start { branch: Some(branch.into()), from: Some(from.into()) });
    let (folder, branch) = start("fix/print-bug", "refs/remotes/origin/develop").unwrap();
    let folder = Path::new(&folder);
    assert_eq!(branch, "fix/print-bug");
    assert!(folder.file_name().unwrap().to_str().unwrap().starts_with("fix-print-bug-"));
    assert_eq!(std::fs::read_to_string(folder.join("file")).unwrap(), "newest");
    assert_eq!((source_folder(folder), source_folder(&repo)), (Some(repo.clone()), None));
    assert!(git(folder, &["rev-parse", "@{upstream}"]).is_err());
    assert_eq!(git(&repo, &["log", "-1", "--format=%s", "develop"]).unwrap(), "old");
    assert_eq!(std::fs::read_to_string(repo.join("file")).unwrap(), "my edits");
    assert!(start("fix/print-bug", "refs/heads/develop").unwrap_err().contains("already exists"));
    for bad in ["-x", "a..b", "@{-1}", "with space"] {
        assert!(start(bad, "refs/heads/develop").unwrap_err().contains("branch name"), "{bad}");
    }
    assert!(start("other", "--upload-pack=x").is_err());
    let count = std::fs::read_dir(base.join("alter")).unwrap().count();
    std::fs::rename(&remote, dir.path().join("away")).unwrap();
    assert!(start("other", "refs/remotes/origin/develop").unwrap_err().contains("Could not get the newest develop from origin"));
    assert!(git(&repo, &["show-ref", "--verify", "refs/heads/other"]).is_err());
    assert_eq!(std::fs::read_dir(base.join("alter")).unwrap().count(), count);
    let (local, _) = start("other", "refs/heads/develop").unwrap();
    assert_eq!(std::fs::read_to_string(Path::new(&local).join("file")).unwrap(), "old");
}

#[test]
fn a_filter_name_alter_cannot_read_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q"]).unwrap();
    assert!(folder_filters(dir.path()).unwrap().is_empty());
    let mut config = std::fs::read(dir.path().join(".git/config")).unwrap();
    config.extend(b"[filter \"a\xff\"]\n\tclean = cat\n");
    std::fs::write(dir.path().join(".git/config"), config).unwrap();
    assert!(folder_filters(dir.path()).is_err());
}
