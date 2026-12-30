use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MOST: usize = 100_000;
const SHOWN: usize = 30;

type Listing = Option<(String, Arc<Vec<String>>)>;
static LAST: Mutex<Listing> = Mutex::new(None);

fn git_files(root: &Path) -> Option<Vec<String>> {
    if !root.ancestors().any(|dir| dir.join(".git").exists()) {
        return None;
    }
    let out = crate::run_within(
        crate::worktree::command(root).args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
        10,
    )
    .ok()
    .filter(|out| out.status.success())?;
    let files: Vec<String> = out
        .stdout
        .split(|&b| b == 0)
        .filter(|name| !name.is_empty())
        .take(MOST)
        .map(|name| String::from_utf8_lossy(name).into_owned())
        .collect();
    (!files.is_empty()).then_some(files)
}

fn plain_files(root: &Path) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let home = std::env::var_os("HOME").is_some_and(|home| Path::new(&home) == root);
    let mut folders = VecDeque::from([String::new()]);
    let mut out = Vec::new();
    while let Some(folder) = folders.pop_front() {
        let Ok(entries) = std::fs::read_dir(root.join(&folder)) else { continue };
        let venv = root.join(&folder).join("pyvenv.cfg").exists();
        for entry in entries.flatten() {
            if out.len() >= MOST || Instant::now() > deadline {
                return out;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" || name == "target" || name == "__pycache__" || name.ends_with(".pyc") {
                continue;
            }
            let path = format!("{folder}{name}");
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if !home && !(venv && matches!(name.as_str(), "bin" | "include" | "Include" | "lib" | "Lib" | "lib64" | "Scripts" | "share")) {
                    folders.push_back(path.clone() + "/");
                }
                out.push(path + "/");
            } else {
                out.push(path);
            }
        }
    }
    out
}

pub(super) fn listing(root: &Path) -> Vec<String> {
    let mut paths = git_files(root).unwrap_or_else(|| plain_files(root));
    let mut folders = HashSet::new();
    for path in &paths {
        let mut end = path.trim_end_matches('/').rfind('/');
        while let Some(at) = end {
            if !folders.insert(path[..=at].to_string()) {
                break;
            }
            end = path[..at].rfind('/');
        }
    }
    for path in &paths {
        folders.remove(path);
    }
    paths.extend(folders);
    paths
}

fn best(paths: &[String], query: &str, root: &Path) -> Vec<String> {
    let query = query.to_lowercase();
    let query = query.trim_start_matches("./");
    let mut found: Vec<(u8, usize, &String)> = paths
        .iter()
        .filter_map(|path| {
            let lower = path.to_lowercase();
            let whole = lower.trim_end_matches('/');
            let name = whole.rsplit('/').next().unwrap_or(whole);
            let rank = if query.is_empty() {
                whole.matches('/').count().min(250) as u8
            } else if name.starts_with(query) {
                0
            } else if name.contains(query) {
                1
            } else if lower.starts_with(query) {
                2
            } else if lower.contains(query) {
                3
            } else {
                return None;
            };
            Some((rank, path.len(), path))
        })
        .collect();
    found.sort_unstable();
    found.into_iter().map(|(_, _, path)| path).filter(|path| root.join(path).exists()).take(SHOWN).cloned().collect()
}

#[tauri::command(async)]
pub fn mention_files(folder: String, query: String, fresh: bool) -> Vec<String> {
    let root = Path::new(&folder);
    let known = LAST.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(of, _)| !fresh && *of == folder).map(|(_, paths)| paths.clone());
    let paths = known.unwrap_or_else(|| {
        let paths = Arc::new(listing(root));
        *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((folder.clone(), paths.clone()));
        paths
    });
    best(&paths, &query, root)
}

#[test]
fn finds_project_files_and_folders_by_name_and_path() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path();
    for (path, text) in [("src/api/users.ts", ""), ("src/lib/api.ts", ""), ("docs/My api notes.md", ""), ("build/api.js", ""), (".gitignore", "build\n")] {
        std::fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        std::fs::write(root.join(path), text).unwrap();
    }
    let find = |query: &str| mention_files(root.display().to_string(), query.into(), true);
    assert!(find("api").contains(&"build/api.js".to_string()));
    for path in ["env/pyvenv.cfg", "env/lib/venv_only.py", "src/__pycache__/users.pyc", "src/loose.pyc"] {
        std::fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
        std::fs::write(root.join(path), "").unwrap();
    }
    assert!(find("venv_only").is_empty() && find("pyc").is_empty());
    assert_eq!(find("env")[0], "env/");
    std::fs::remove_dir_all(root.join("env")).unwrap();
    std::fs::remove_dir_all(root.join("src/__pycache__")).unwrap();
    std::fs::remove_file(root.join("src/loose.pyc")).unwrap();
    assert!(crate::run_within(std::process::Command::new("git").current_dir(root).args(["init", "-q"]), 10).unwrap().status.success());
    assert_eq!(find("API"), ["src/api/", "src/lib/api.ts", "docs/My api notes.md", "src/api/users.ts"]);
    assert_eq!(find("./src/lib"), ["src/lib/", "src/lib/api.ts"]);
    assert_eq!(find("")[..3], ["src/", "docs/", ".gitignore"]);
    std::fs::remove_file(root.join("src/lib/api.ts")).unwrap();
    assert!(!mention_files(root.display().to_string(), "api.ts".into(), false).contains(&"src/lib/api.ts".to_string()));
    assert!(find("nothing like it").is_empty());
}
