use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};

const FILE_LIMIT: u64 = 512 * 1024;
const RUN_LIMIT: usize = 24 * 1024 * 1024;
const CONFLICT: &str = "This file changed again. Nothing was overwritten. Review the later edits before undoing it manually.";

struct Entry {
    before: String,
    after: String,
}

struct Snapshot {
    id: String,
    root: PathBuf,
    files: BTreeMap<String, Entry>,
    skipped: usize,
    finished: bool,
}

static SNAPSHOTS: Mutex<VecDeque<Snapshot>> = Mutex::new(VecDeque::new());

fn regular(path: &Path) -> Option<fs::Metadata> {
    let meta = path.symlink_metadata().ok()?;
    (meta.is_file() && meta.len() <= FILE_LIMIT && path.canonicalize().ok()? == path)
        .then_some(meta)
}

fn read(path: &Path) -> Option<String> {
    regular(path)?;
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(FILE_LIMIT + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() <= FILE_LIMIT as usize
        && !text.contains('\0')
        && text.lines().take(5001).count() <= 5000)
        .then_some(text)
}

impl Snapshot {
    fn capture(cwd: &Path) -> Result<Self, String> {
        if !cwd.is_absolute() {
            return Err("Choose an absolute working folder.".into());
        }
        let root = cwd.canonicalize().map_err(|e| e.to_string())?;
        let mut git = crate::own_group(Command::new("git"));
        let out = git
            .current_dir(&root)
            .env_remove("GIT_DIR")
            .env_remove("GIT_COMMON_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .args(["ls-files", "--cached", "-z", "--", "."])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err("Checkpoints require a Git working folder.".into());
        }
        let mut files = BTreeMap::new();
        let mut skipped = 0;
        let mut bytes = 0;
        for raw in out.stdout.split(|b| *b == 0).filter(|p| !p.is_empty()) {
            let Ok(file) = std::str::from_utf8(raw) else {
                skipped += 1;
                continue;
            };
            if !Path::new(file)
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_)))
            {
                skipped += 1;
                continue;
            }
            let path = root.join(file);
            if !path.starts_with(&root) || bytes >= RUN_LIMIT || files.len() >= 5000 {
                skipped += 1;
                continue;
            }
            let Some(before) = read(&path) else {
                skipped += 1;
                continue;
            };
            if bytes + before.len() > RUN_LIMIT {
                skipped += 1;
                continue;
            }
            bytes += before.len();
            files.insert(
                file.to_string(),
                Entry {
                    before,
                    after: String::new(),
                },
            );
        }
        Ok(Self {
            id: uuid::Uuid::new_v4().to_string(),
            root,
            files,
            skipped,
            finished: false,
        })
    }

    fn finish(&mut self) {
        let mut bytes = 0;
        self.files.retain(|file, entry| {
            let Some(after) = read(&self.root.join(file)) else {
                self.skipped += 1;
                return false;
            };
            if after == entry.before {
                return false;
            }
            if bytes + after.len() > RUN_LIMIT {
                self.skipped += 1;
                return false;
            }
            bytes += after.len();
            entry.after = after;
            true
        });
        self.finished = true;
    }

    fn restore(&mut self, file: &str) -> Result<(), String> {
        let entry = self.files.get(file).ok_or("Checkpoint unavailable.")?;
        let path = self.root.join(file);
        if !self.finished || read(&path).as_ref() != Some(&entry.after) {
            return Err(CONFLICT.into());
        }
        crate::worktree::git(
            &self.root,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--error-unmatch",
                "--",
                file,
            ],
        )
        .map_err(|_| CONFLICT.to_string())?;
        let permissions = regular(&path).ok_or(CONFLICT)?.permissions();
        if permissions.readonly() {
            return Err("The file is read-only.".into());
        }
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(CONFLICT)?)
            .map_err(|e| e.to_string())?;
        tmp.write_all(entry.before.as_bytes())
            .map_err(|e| e.to_string())?;
        tmp.as_file()
            .set_permissions(permissions)
            .map_err(|e| e.to_string())?;
        if read(&path).as_ref() != Some(&entry.after) {
            return Err(CONFLICT.into());
        }
        tmp.persist(path).map_err(|e| e.to_string())?;
        self.files.remove(file);
        Ok(())
    }
}

#[tauri::command]
pub async fn checkpoint_start(cwd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = Snapshot::capture(Path::new(&cwd))?;
        let id = snapshot.id.clone();
        let mut list = SNAPSHOTS.lock().unwrap_or_else(|e| e.into_inner());
        if list.len() >= 8 {
            let index = list
                .iter()
                .position(|s| s.finished)
                .ok_or("Too many active checkpoints.")?;
            list.remove(index);
        }
        list.push_back(snapshot);
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn checkpoint_finish(id: String) -> Result<(Vec<String>, usize), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut list = SNAPSHOTS.lock().unwrap_or_else(|e| e.into_inner());
        let index = list
            .iter()
            .position(|s| s.id == id && !s.finished)
            .ok_or("Checkpoint unavailable.")?;
        let snapshot = &mut list[index];
        snapshot.finish();
        let result = (snapshot.files.keys().cloned().collect(), snapshot.skipped);
        if snapshot.files.is_empty() {
            list.remove(index);
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn checkpoint_review(id: String, file: String) -> Result<(String, String), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let list = SNAPSHOTS.lock().unwrap_or_else(|e| e.into_inner());
        let entry = list
            .iter()
            .find(|s| s.id == id && s.finished)
            .and_then(|s| s.files.get(&file))
            .ok_or("Checkpoint expired.")?;
        Ok((entry.before.clone(), entry.after.clone()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn checkpoint_restore(id: String, file: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut list = SNAPSHOTS.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = list
            .iter_mut()
            .find(|s| s.id == id && s.finished)
            .ok_or("Checkpoint expired.")?;
        snapshot.restore(&file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
fn checkpoint_preserves_prior_and_later_changes() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("notes");
    let other = root.path().join("other");
    fs::write(&path, "initial").unwrap();
    fs::write(&other, "initial").unwrap();
    for args in [vec!["init", "-q"], vec!["add", "notes", "other"]] {
        assert!(Command::new("git")
            .current_dir(root.path())
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    fs::write(&path, "my edits").unwrap();
    let mut shot = Snapshot::capture(root.path()).unwrap();
    fs::write(&path, "agent changes").unwrap();
    fs::write(&other, "also edited").unwrap();
    fs::write(root.path().join("untracked"), "mine").unwrap();
    shot.finish();
    assert_eq!(shot.files.len(), 2);
    fs::write(&other, "later edits").unwrap();
    assert!(shot.restore("other").is_err());
    assert!(shot.restore("../notes").is_err());
    shot.restore("notes").unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), "my edits");
    assert_eq!(fs::read_to_string(other).unwrap(), "later edits");
    assert!(shot.restore("notes").is_err());
}

#[cfg(all(test, unix))]
#[test]
fn checkpoint_refuses_link_swaps_and_untracked_files() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    let nested = repo.join("nested");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&nested).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(nested.join("file"), "prior").unwrap();
    fs::write(outside.join("file"), "after").unwrap();
    crate::worktree::git(&repo, &["init", "-q"]).unwrap();
    crate::worktree::git(&repo, &["add", "nested/file"]).unwrap();
    let mut shot = Snapshot::capture(&repo).unwrap();
    fs::write(nested.join("file"), "after").unwrap();
    shot.finish();
    assert!(shot.files.contains_key("nested/file"));
    fs::rename(&nested, repo.join("saved")).unwrap();
    symlink(&outside, &nested).unwrap();
    assert!(shot.restore("nested/file").is_err());
    fs::remove_file(&nested).unwrap();
    fs::create_dir(&nested).unwrap();
    symlink(outside.join("file"), nested.join("file")).unwrap();
    assert!(shot.restore("nested/file").is_err());
    assert_eq!(fs::read_to_string(outside.join("file")).unwrap(), "after");
    fs::remove_file(nested.join("file")).unwrap();
    fs::write(nested.join("file"), "after").unwrap();
    crate::worktree::git(&repo, &["add", "nested/file"]).unwrap();
    crate::worktree::git(&repo, &["rm", "--cached", "--", "nested/file"]).unwrap();
    assert!(shot.restore("nested/file").is_err());
    assert_eq!(fs::read_to_string(nested.join("file")).unwrap(), "after");
}
