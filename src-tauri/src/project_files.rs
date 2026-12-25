use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const LIMIT: u64 = 1024 * 1024;
const MOST: usize = 50_000;
const GONE: &str = "This file is no longer there.";
const CHANGED: &str = "changed";

#[derive(serde::Serialize)]
pub struct Opened {
    file: String,
    text: String,
    version: String,
}

fn slashes(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if cfg!(windows) { text.replace('\\', "/") } else { text }
}

fn locate(cwd: &str, file: &str) -> Result<(PathBuf, String), String> {
    let folder = Path::new(cwd);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("This folder is no longer there.".into());
    }
    let root = folder.canonicalize().map_err(|e| e.to_string())?;
    let wanted = match file.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(rest),
        None => folder.join(file),
    };
    let real = wanted.canonicalize().map_err(|_| GONE)?;
    if !real.starts_with(&root) {
        return Err("This file is outside the project folder.".into());
    }
    if !real.is_file() {
        return Err("This is not a file.".into());
    }
    let shown = wanted.strip_prefix(folder).or_else(|_| real.strip_prefix(&root)).unwrap_or(&real);
    let plain = shown.components().all(|c| matches!(c, std::path::Component::Normal(_)));
    let name = slashes(if plain { shown } else { real.strip_prefix(&root).unwrap_or(&real) });
    Ok((real, name))
}

fn read(path: &Path) -> Result<(String, String), String> {
    use sha2::{Digest, Sha256};
    let mut bytes = Vec::new();
    std::fs::File::open(path).and_then(|f| f.take(LIMIT + 1).read_to_end(&mut bytes)).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("This file is too large to show here (1 MB). Use Open in instead.".into());
    }
    let version = format!("{:x}", Sha256::digest(&bytes));
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok((text, version)),
        _ => Err("This is not a text file. Use Open in to see it.".into()),
    }
}

fn open(cwd: &str, file: &str) -> Result<Opened, String> {
    let (path, file) = locate(cwd, file)?;
    let (text, version) = read(&path)?;
    Ok(Opened { file, text, version })
}

fn save(cwd: &str, file: &str, text: &str, version: &str) -> Result<Opened, String> {
    if text.len() as u64 > LIMIT {
        return Err("This file is too large to save here (1 MB).".into());
    }
    let (path, _) = locate(cwd, file).map_err(|e| if e == GONE { CHANGED.into() } else { e })?;
    let unchanged = || read(&path).is_ok_and(|(_, now)| now == version);
    if !unchanged() {
        return Err(CHANGED.into());
    }
    let permissions = path.metadata().map_err(|e| e.to_string())?.permissions();
    if permissions.readonly() {
        return Err("This file is read-only.".into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(GONE)?).map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().set_permissions(permissions).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    if !unchanged() {
        return Err(CHANGED.into());
    }
    tmp.persist(&path).map_err(|e| e.to_string())?;
    open(cwd, file)
}

fn walk(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut folders = std::collections::VecDeque::from([root.to_owned()]);
    let mut seen = 0;
    while let Some(folder) = folders.pop_front() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            seen += 1;
            if seen > MOST {
                return found;
            }
            let name = entry.file_name();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if !name.to_string_lossy().starts_with('.') && !["node_modules", "target", "__pycache__", "Library"].iter().any(|n| name == *n) {
                    folders.push_back(entry.path());
                }
            } else if kind.is_file() {
                if let Ok(path) = entry.path().strip_prefix(root) {
                    found.push(slashes(path));
                }
            }
        }
    }
    found
}

fn list(cwd: &Path) -> Result<Vec<String>, String> {
    if !cwd.is_absolute() || !cwd.is_dir() {
        return Err("This folder is no longer there.".into());
    }
    let tracked = |folder: &Path| -> Option<Vec<String>> {
        let mut git = crate::worktree::command(folder);
        git.args(crate::worktree::NO_HOOKS).args(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."]);
        let out = crate::run_within(&mut git, 20).ok().filter(|out| out.status.success())?;
        Some(out.stdout.split(|b| *b == 0).filter(|name| !name.is_empty() && !name.ends_with(b"/"))
            .map(|name| String::from_utf8_lossy(name).into_owned()).take(MOST).collect())
    };
    let mut files = match tracked(cwd) {
        Some(mut files) => {
            for repo in crate::repos::find(cwd)?.repos.iter().filter(|repo| !repo.name.is_empty()) {
                files.extend(tracked(&repo.folder).unwrap_or_default().iter().map(|file| crate::repos::joined(&repo.name, file)));
            }
            files.truncate(MOST);
            files
        }
        None => walk(cwd),
    };
    files.sort();
    files.dedup();
    Ok(files)
}

#[tauri::command]
pub async fn project_files(cwd: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || list(Path::new(&cwd))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_file_open(cwd: String, file: String) -> Result<Opened, String> {
    tauri::async_runtime::spawn_blocking(move || open(&cwd, &file)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn project_file_save(cwd: String, file: String, text: String, version: String) -> Result<Opened, String> {
    tauri::async_runtime::spawn_blocking(move || save(&cwd, &file, &text, &version)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_files_open_and_save_only_when_unchanged() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("project");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.ts"), "one\r\n").unwrap();
        std::fs::write(dir.join("photo"), [0, 1, 2]).unwrap();
        std::fs::write(tmp.path().join("secret"), "x").unwrap();
        let cwd = dir.to_str().unwrap();
        let first = open(cwd, "src/a.ts").unwrap();
        assert_eq!((first.file.as_str(), first.text.as_str()), ("src/a.ts", "one\r\n"));
        assert_eq!(open(cwd, dir.join("src/a.ts").to_str().unwrap()).unwrap().file, "src/a.ts");
        assert_eq!(open(cwd, dir.canonicalize().unwrap().join("src/a.ts").to_str().unwrap()).unwrap().file, "src/a.ts");
        assert_eq!(open(cwd, "src/../src/a.ts").unwrap().file, "src/a.ts");
        assert!(open(cwd, "../secret").is_err());
        assert!(open(cwd, "photo").is_err());
        assert!(open(cwd, "src").is_err());
        assert!(save(cwd, "../secret", "y", &first.version).is_err());
        let saved = save(cwd, "src/a.ts", "two\r\n", &first.version).unwrap();
        assert_eq!(std::fs::read(dir.join("src/a.ts")).unwrap(), b"two\r\n");
        std::fs::write(dir.join("src/a.ts"), "agent").unwrap();
        assert_eq!(save(cwd, "src/a.ts", "three", &saved.version).err().unwrap(), CHANGED);
        assert_eq!(std::fs::read_to_string(dir.join("src/a.ts")).unwrap(), "agent");
        std::fs::remove_file(dir.join("src/a.ts")).unwrap();
        assert_eq!(save(cwd, "src/a.ts", "three", &saved.version).err().unwrap(), CHANGED);
        assert!(!dir.join("src/a.ts").exists());
        assert_eq!(std::fs::read_dir(dir.join("src")).unwrap().count(), 0);
        std::fs::write(dir.join("big"), vec![b'a'; LIMIT as usize + 1]).unwrap();
        assert!(open(cwd, "big").is_err());
    }

    #[test]
    #[cfg(unix)]
    fn project_files_keep_links_and_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().to_str().unwrap();
        let real = tmp.path().join("run.sh");
        std::fs::write(&real, "one").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("run.sh", tmp.path().join("link.sh")).unwrap();
        std::os::unix::fs::symlink("/etc/hosts", tmp.path().join("out")).unwrap();
        let opened = open(cwd, "link.sh").unwrap();
        assert_eq!(opened.file, "link.sh");
        save(cwd, "link.sh", "two", &opened.version).unwrap();
        assert!(tmp.path().join("link.sh").symlink_metadata().unwrap().is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "two");
        assert_eq!(real.metadata().unwrap().permissions().mode() & 0o777, 0o755);
        assert!(open(cwd, "out").is_err());
    }

    #[test]
    fn project_files_are_listed_with_and_without_git() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("node_modules")).unwrap();
        for name in ["b.ts", "a b.py", "skip.log", "node_modules/x.js"] {
            std::fs::write(tmp.path().join(name), "x").unwrap();
        }
        assert_eq!(list(tmp.path()).unwrap(), ["a b.py", "b.ts", "skip.log"]);
        crate::worktree::git(tmp.path(), &["init", "-q"]).unwrap();
        std::fs::write(tmp.path().join(".gitignore"), "*.log\nnode_modules\n").unwrap();
        assert_eq!(list(tmp.path()).unwrap(), [".gitignore", "a b.py", "b.ts"]);
    }
}
