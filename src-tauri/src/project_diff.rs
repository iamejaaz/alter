use std::io::Read;
use std::path::{Component, Path};
use std::process::Stdio;

const LIMIT: u64 = 512 * 1024;
const UNREADABLE: &str = "Could not read changes. Check that this is a Git working folder.";

fn folder_filters(cwd: &Path) -> Result<Vec<String>, String> {
    let listed = crate::worktree::command(cwd)
        .args(["config", "--list", "--name-only", "--show-scope", "-z"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !listed.status.success() {
        return Err(UNREADABLE.into());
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

fn git(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = crate::worktree::command(cwd);
    if args.first() == Some(&"diff") {
        let keys = folder_filters(cwd)?;
        cmd.env("GIT_CONFIG_COUNT", keys.len().to_string());
        for (index, key) in keys.iter().enumerate() {
            cmd.env(format!("GIT_CONFIG_KEY_{index}"), key).env(format!("GIT_CONFIG_VALUE_{index}"), "");
        }
    }
    let mut child = cmd
        .args(crate::worktree::NO_HOOKS)
        .args(["--literal-pathspecs", "--no-pager"])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(LIMIT + 1)
        .read_to_end(&mut bytes);
    if read.is_err() || bytes.len() > LIMIT as usize {
        let _ = child.kill();
        let _ = child.wait();
        return Err("This change is too large for a preview (512 KB).".into());
    }
    if !child.wait().map_err(|e| e.to_string())?.success() {
        return Err(UNREADABLE.into());
    }
    Ok(bytes)
}

#[derive(serde::Serialize)]
pub struct Changes {
    files: Vec<String>,
    file: Option<String>,
    patch: String,
}

fn changes(cwd: &Path, selected: Option<&str>, scope: Option<&[String]>) -> Result<Changes, String> {
    compare(cwd, selected, scope, false)
}

fn compare(cwd: &Path, selected: Option<&str>, scope: Option<&[String]>, hide_space: bool) -> Result<Changes, String> {
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Choose an existing project folder.".into());
    }
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
        "--ignore-submodules=dirty",
        "--submodule=short",
        "--relative",
    ];
    let committed = git(cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    if committed {
        args.push("HEAD");
    }
    let names = |data: Vec<u8>| -> Vec<String> {
        data.split(|&b| b == 0)
            .filter(|s| !s.is_empty())
            .filter_map(|s| std::str::from_utf8(s).ok().map(str::to_owned))
            .collect()
    };
    let mut files = names(git(
        cwd,
        &[args.as_slice(), &["--name-only", "-z", "--", "."]].concat(),
    )?);
    let mut new = names(git(
        cwd,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
        ],
    )?);
    if !committed {
        new.extend(names(git(cwd, &["ls-files", "--cached", "-z", "--", "."])?));
    }
    files.extend(new.iter().cloned());
    files.sort();
    files.dedup();
    if let Some(paths) = scope {
        let allowed: std::collections::HashSet<_> = paths.iter().collect();
        files.retain(|file| allowed.contains(file));
    }
    let file = selected.and_then(|name| files.iter().find(|f| *f == name))
        .or_else(|| if scope.is_none() { files.first() } else { None }).cloned();
    let patch = match file.as_deref() {
        None => String::new(),
        Some(name) if new.iter().any(|f| f == name) => preview_new(cwd, name)
            .unwrap_or_else(|| "New file unavailable, binary or larger than 512 KB.".into()),
        Some(name) => {
            if hide_space {
                args.push("-w");
            }
            args.extend(["--", name]);
            match git(cwd, &args) {
                Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                Err(error) => error,
            }
        }
    };
    Ok(Changes { files, file, patch })
}

fn preview_new(cwd: &Path, name: &str) -> Option<String> {
    let mut path = cwd.to_owned();
    for component in Path::new(name).components() {
        let Component::Normal(part) = component else {
            return None;
        };
        path.push(part);
        if path.symlink_metadata().ok()?.is_symlink() {
            return None;
        }
    }
    if !path.is_file()
        || !path
            .canonicalize()
            .ok()?
            .starts_with(cwd.canonicalize().ok()?)
    {
        return None;
    }
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(LIMIT + 1)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() > LIMIT as usize || text.contains('\0') {
        return None;
    }
    if text.is_empty() {
        return Some("New empty file".into());
    }
    let mut patch = format!("@@ -0,0 +1,{} @@\n", text.lines().count());
    for line in text.lines() {
        patch.push('+');
        patch.push_str(line);
        patch.push('\n');
    }
    Some(patch)
}

#[tauri::command]
pub async fn project_diff(cwd: String, file: Option<String>, scope: Option<Vec<String>>, hide_space: Option<bool>) -> Result<Changes, String> {
    tauri::async_runtime::spawn_blocking(move || compare(Path::new(&cwd), file.as_deref(), scope.as_deref(), hide_space.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

#[test]
fn review_is_relative_to_the_attached_folder() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("project");
    std::fs::create_dir_all(&dir).unwrap();
    git(root.path(), &["init", "-q"]).unwrap();
    std::fs::write(root.path().join("outside"), "private").unwrap();
    std::fs::write(dir.join("first file"), "old\n").unwrap();
    git(&dir, &["add", "first file"]).unwrap();
    assert!(changes(&dir, None, None).unwrap().patch.contains("+old"));
    git(
        &dir,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=t@example.org",
            "commit",
            "--no-gpg-sign",
            "-qm",
            "initial",
        ],
    )
    .unwrap();
    std::fs::write(dir.join("first file"), "changed\n").unwrap();
    std::fs::write(dir.join("second"), "added\n").unwrap();
    let diff = changes(&dir, Some("../outside"), None).unwrap();
    assert_eq!(diff.files, ["first file", "second"]);
    assert!(diff.patch.contains("-old\n+changed"));
    assert_eq!(
        changes(&dir, Some("second"), None).unwrap().patch,
        "@@ -0,0 +1,1 @@\n+added\n"
    );
    std::fs::write(dir.join("first file"), "  old\n").unwrap();
    assert!(changes(&dir, Some("first file"), None).unwrap().patch.contains("+  old"));
    let spaces = compare(&dir, Some("first file"), None, true).unwrap();
    assert!(spaces.file.is_some() && spaces.patch.is_empty());
    let scope = ["second".to_string()];
    let list = changes(&dir, None, Some(&scope)).unwrap();
    assert_eq!(list.files, ["second"]);
    assert!(list.patch.is_empty());
    let selected = changes(&dir, Some("second"), Some(&scope)).unwrap();
    assert!(selected.patch.contains("+added"));
    std::fs::remove_file(dir.join("second")).unwrap();
    let stale = changes(&dir, Some("second"), Some(&scope)).unwrap();
    assert!(stale.files.is_empty() && stale.file.is_none() && stale.patch.is_empty());
    assert!(preview_new(&dir, "../outside").is_none());
}

#[cfg(unix)]
#[test]
fn review_does_not_run_filters_set_in_the_folder() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("project");
    let ran = root.path().join("ran");
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q"]).unwrap();
    std::fs::write(dir.join("file"), "old\n").unwrap();
    git(&dir, &["add", "file"]).unwrap();
    git(&dir, &["-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--no-gpg-sign", "-qm", "initial"]).unwrap();
    std::fs::write(dir.join(".git/info/attributes"), "* filter=mark\n").unwrap();
    git(&dir, &["config", "filter.mark.clean", &format!("touch '{}'; cat", ran.display())]).unwrap();
    git(&dir, &["config", "filter.mark.required", "true"]).unwrap();
    std::fs::write(dir.join("file"), "changed\n").unwrap();
    assert_eq!(folder_filters(&dir).unwrap(), ["filter.mark.clean", "filter.mark.required"]);
    assert!(changes(&dir, None, None).unwrap().patch.contains("-old\n+changed"));
    assert!(!ran.exists());
    let mut config = std::fs::read(dir.join(".git/config")).unwrap();
    config.extend(b"[filter \"a\xff\"]\n\tclean = cat\n");
    std::fs::write(dir.join(".git/config"), config).unwrap();
    assert!(changes(&dir, None, None).is_err());
}

#[cfg(unix)]
#[test]
fn review_does_not_run_hooks_or_nested_repository_programs() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("project");
    let nested = dir.join("nested");
    let ran = root.path().join("ran");
    let mark = format!("touch '{}'; cat", ran.display());
    let commit = ["-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--no-gpg-sign", "-qam", "saved"];
    std::fs::create_dir_all(&nested).unwrap();
    for repo in [&nested, &dir] {
        git(repo, &["init", "-q"]).unwrap();
        std::fs::write(repo.join("file"), "old\n").unwrap();
        git(repo, &["add", "."]).unwrap();
        git(repo, &commit).unwrap();
    }
    std::fs::write(nested.join("file"), "new\n").unwrap();
    git(&nested, &commit).unwrap();
    git(&nested, &["config", "filter.mark.clean", &mark]).unwrap();
    git(&nested, &["config", "diff.external", &mark]).unwrap();
    std::fs::write(nested.join(".git/info/attributes"), "* filter=mark\n").unwrap();
    let touch = |path: std::path::PathBuf| std::fs::File::options().append(true).open(path).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
    std::fs::write(nested.join("file"), "old\n").unwrap();
    touch(nested.join("file"));
    git(&dir, &["config", "diff.submodule", "diff"]).unwrap();
    let hook = dir.join(".git/hooks/post-index-change");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", ran.display())).unwrap();
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    touch(dir.join("file"));
    let review = changes(&dir, None, None).unwrap();
    assert_eq!(review.files, ["nested"]);
    assert!(review.patch.contains("+Subproject commit"));
    assert!(!ran.exists());
}
