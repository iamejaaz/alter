use std::io::Read;
use std::path::{Component, Path};
use std::process::Stdio;

const LIMIT: u64 = 512 * 1024;

fn folder_filters(cwd: &Path) -> Vec<String> {
    let listed = crate::worktree::command(cwd)
        .args(["config", "--show-scope", "-z", "--get-regexp", r"^filter\..*\.(clean|smudge|process|required)$"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    let Ok(listed) = listed else { return Vec::new() };
    let mut parts = listed.stdout.split(|&b| b == 0);
    let mut keys = Vec::new();
    while let (Some(scope), Some(entry)) = (parts.next(), parts.next()) {
        if scope == b"local" || scope == b"worktree" {
            keys.extend(std::str::from_utf8(entry.split(|&b| b == b'\n').next().unwrap_or_default()).ok().map(str::to_owned));
        }
    }
    keys
}

fn git(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = crate::worktree::command(cwd);
    if args.first() == Some(&"diff") {
        let keys = folder_filters(cwd);
        cmd.env("GIT_CONFIG_COUNT", keys.len().to_string());
        for (index, key) in keys.iter().enumerate() {
            cmd.env(format!("GIT_CONFIG_KEY_{index}"), key).env(format!("GIT_CONFIG_VALUE_{index}"), "");
        }
    }
    let mut child = cmd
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
        return Err("Could not read changes. Check that this is a Git working folder.".into());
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
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("Choose an existing project folder.".into());
    }
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-renames",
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
pub async fn project_diff(cwd: String, file: Option<String>, scope: Option<Vec<String>>) -> Result<Changes, String> {
    tauri::async_runtime::spawn_blocking(move || changes(Path::new(&cwd), file.as_deref(), scope.as_deref()))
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
    assert_eq!(folder_filters(&dir), ["filter.mark.clean", "filter.mark.required"]);
    assert!(changes(&dir, None, None).unwrap().patch.contains("-old\n+changed"));
    assert!(!ran.exists());
}
