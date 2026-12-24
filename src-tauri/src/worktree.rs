use std::path::Path;
use std::process::{Command, Stdio};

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

pub(super) fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let child = command(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not run Git: {error}"))?;
    #[cfg(not(test))]
    crate::children::track(child.id());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

fn create(cwd: &Path, base: &Path) -> Result<(String, String), String> {
    if !cwd.is_absolute() || git(cwd, &["rev-parse", "--is-inside-work-tree"])? != "true" {
        return Err("Attach a folder inside a Git checkout.".into());
    }
    let prefix = git(cwd, &["rev-parse", "--show-prefix"])?;
    let relative = Path::new(prefix.trim_end_matches('/'));
    let head = git(cwd, &["rev-parse", "--verify", "HEAD"])?;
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
        return Err("Select a folder tracked in the current commit.".into());
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let branch = format!("alter/task-{}", &id[..12]);
    let path = base.join(&branch);
    let folder = path.to_str().ok_or("Invalid worktree path")?;
    git(cwd, &["worktree", "add", "-b", &branch, folder, &head])?;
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

#[tauri::command]
pub async fn new_worktree(cwd: String) -> Result<(String, String), String> {
    tauri::async_runtime::spawn_blocking(move || {
        create(Path::new(&cwd), &crate::data_dir().join("worktrees"))
    })
    .await
    .map_err(|error| error.to_string())?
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
    assert!(create(&repo, &base).is_err());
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
    assert!(create(&repo.join("untracked"), &base).is_err());
    assert!(!base.exists());
    let (one, branch) = create(&subdir, &base).unwrap();
    let first = Path::new(&one);
    assert_eq!(git(first, &["branch", "--show-current"]).unwrap(), branch);
    fs::write(first.join("file"), "unfinished").unwrap();
    let (two, other) = create(&subdir, &base).unwrap();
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
