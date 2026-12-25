use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

const MOST_REPOS: usize = 40;
const FRESH: Duration = Duration::from_secs(30);
const HEAVY: [&str; 13] = [
    "node_modules", "bower_components", "vendor", "target", "dist", "build", "out", "env", "venv", "virtualenv", "__pycache__", "site-packages", "Pods",
];

type Seen = HashMap<PathBuf, (Instant, Found)>;
static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Repo {
    pub name: String,
    pub folder: PathBuf,
}

#[derive(Clone, Debug, Default)]
pub struct Found {
    pub repos: Vec<Repo>,
    pub cut: bool,
}

pub struct Limits {
    pub depth: usize,
    pub folders: usize,
    pub time: Duration,
    pub hidden: bool,
}

const USUAL: Limits = Limits { depth: 3, folders: 4000, time: Duration::from_millis(700), hidden: false };

pub fn joined(name: &str, file: &str) -> String {
    if name.is_empty() { file.to_owned() } else { format!("{name}/{file}") }
}

pub fn heavy(name: &str) -> bool {
    HEAVY.contains(&name)
}

pub fn below(root: &Path, limits: &Limits) -> Found {
    let until = Instant::now() + limits.time;
    let mut found = Found::default();
    let mut queue = VecDeque::from([(root.to_owned(), String::new(), 0)]);
    let mut read = 0;
    while let Some((dir, name, depth)) = queue.pop_front() {
        if read >= limits.folders || Instant::now() > until {
            found.cut = true;
            break;
        }
        read += 1;
        let mut inner: Vec<_> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n != ".git" && (limits.hidden || !n.starts_with('.')))
            .collect();
        inner.sort();
        for part in inner {
            let folder = dir.join(&part);
            let name = joined(&name, &part);
            if folder.join(".git").exists() {
                if found.repos.len() == MOST_REPOS {
                    found.cut = true;
                    return found;
                }
                found.repos.push(Repo { name, folder });
            } else if depth + 1 < limits.depth && !heavy(&part) {
                queue.push_back((folder, name, depth + 1));
            }
        }
    }
    found
}

fn search(root: &Path, home: Option<&Path>) -> Found {
    let wide = home.is_some_and(|home| home.starts_with(root));
    let mut found = if wide { Found::default() } else { below(root, &USUAL) };
    found.repos.sort_by(|a, b| a.name.cmp(&b.name));
    if root.ancestors().any(|dir| dir.join(".git").exists()) {
        found.repos.insert(0, Repo { name: String::new(), folder: root.to_owned() });
    }
    found
}

pub fn find(folder: &Path) -> Result<Found, String> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("Choose an existing project folder.".into());
    }
    let root = folder.canonicalize().map_err(|e| e.to_string())?;
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let seen = seen.get_or_insert_with(HashMap::new);
    if let Some((at, found)) = seen.get(&root) {
        let same = !found.repos.is_empty() && found.repos.iter().all(|r| r.name.is_empty() || r.folder.join(".git").exists());
        if at.elapsed() < FRESH && same {
            return Ok(found.clone());
        }
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).and_then(|home| Path::new(&home).canonicalize().ok());
    let found = search(&root, home.as_deref());
    seen.retain(|_, (at, _)| at.elapsed() < FRESH);
    seen.insert(root, (Instant::now(), found.clone()));
    Ok(found)
}

pub fn forget(folder: &Path) {
    if let (Ok(root), Some(seen)) = (folder.canonicalize(), SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_mut()) {
        seen.remove(&root);
    }
}

pub fn each<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(items.len()));
    std::thread::scope(|scope| {
        for _ in 0..items.len().min(6) {
            scope.spawn(|| loop {
                let at = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(item) = items.get(at) else { break };
                let result = work(item);
                done.lock().unwrap_or_else(|e| e.into_inner()).push((at, result));
            });
        }
    });
    let mut done = done.into_inner().unwrap_or_else(|e| e.into_inner());
    done.sort_by_key(|d| d.0);
    done.into_iter().map(|d| d.1).collect()
}

#[tauri::command]
pub async fn project_repos(cwd: String) -> Result<Vec<Repo>, String> {
    tauri::async_runtime::spawn_blocking(move || find(Path::new(&cwd)).map(|f| f.repos)).await.map_err(|e| e.to_string())?
}

#[test]
fn repositories_are_found_within_limits_and_remembered() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    for path in ["apps/one/.git", "apps/two/.git", "apps/two/inner/.git", "node_modules/x/.git", ".hidden/x/.git", "a/b/c/.git", "a/b/d/e/.git", "sites"] {
        std::fs::create_dir_all(root.join(path)).unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("apps"), root.join("linked")).unwrap();
    let names = |found: Found| found.repos.into_iter().map(|r| r.name).collect::<Vec<_>>();
    assert_eq!(names(find(&root).unwrap()), ["a/b/c", "apps/one", "apps/two"]);
    std::fs::create_dir_all(root.join("sites/new/.git")).unwrap();
    assert_eq!(find(&root).unwrap().repos.len(), 3);
    forget(&root);
    assert_eq!(find(&root).unwrap().repos.len(), 4);
    std::fs::remove_dir_all(root.join("apps/one")).unwrap();
    assert_eq!(names(find(&root).unwrap()), ["a/b/c", "apps/two", "sites/new"]);
    assert_eq!(names(find(&root.join("apps/two")).unwrap()), ["", "inner"]);
    assert!(find(Path::new("apps")).is_err());
    assert!(below(&root, &Limits { folders: 1, ..USUAL }).cut);
    for n in 0..MOST_REPOS + 5 {
        std::fs::create_dir_all(root.join(format!("many/r{n}/.git"))).unwrap();
    }
    let many = below(&root.join("many"), &USUAL);
    assert!(many.cut && many.repos.len() == MOST_REPOS);
    assert_eq!(each(&[1, 2, 3, 4, 5, 6, 7, 8], |n| n * 2), [2, 4, 6, 8, 10, 12, 14, 16]);
}

#[test]
fn a_home_folder_is_not_searched() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("users/me");
    for path in ["Documents/site/.git", "Library/App/data/.git"] {
        std::fs::create_dir_all(home.join(path)).unwrap();
    }
    assert!(search(&home, Some(&home)).repos.is_empty());
    assert!(search(dir.path(), Some(&home)).repos.is_empty());
    assert_eq!(search(&home.join("Documents"), Some(&home)).repos.len(), 1);
    std::fs::create_dir(home.join(".git")).unwrap();
    assert_eq!(search(&home, Some(&home)).repos.len(), 1);
}
