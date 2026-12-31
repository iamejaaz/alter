use serde::{Deserialize, Serialize};
use crate::repos::{each, joined, Repo};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Condvar, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const FILE_LIMIT: u64 = 10 * 1024 * 1024;
const TURN_LIMITS: (u64, usize) = (64 * 1024 * 1024, 20_000);
const QUICK_LIMITS: (u64, usize) = (16 * 1024 * 1024, 1000);
const PATIENT_SECS: u64 = 60;
const QUICK_SECS: u64 = 4;
const STORE_LIMIT: u64 = 1024 * 1024 * 1024;
const KEEP_TURNS: usize = 30;
const KEEP_MS: u64 = 30 * 24 * 3600 * 1000;
const PREVIEW_LIMIT: usize = 512 * 1024;
const LISTED: usize = 500;
const NOT_GIT: &str = "not-git";
const IGNORED: &str = "ignored";
const SLOW: &str = "slow";
const GONE: &str = "This undo point is no longer available.";
const CHANGED: &str = "it changed again";
const ELSEWHERE: &str = "it is in another folder";
const SHARED: &str = "another chat was working here at the same time";
const BUSY: &str = "Another chat is working in this folder. Wait for it to finish, then undo.";
const RUNNING: &str = "This chat is still working. Wait for it to finish, then undo.";

static HELD: Mutex<Vec<(String, PathBuf, bool)>> = Mutex::new(Vec::new());
static FREED: Condvar = Condvar::new();
static CLEANING: Mutex<()> = Mutex::new(());

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
struct Blob {
    mode: String,
    sha: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Change {
    path: String,
    before: Option<Blob>,
    after: Option<Blob>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Point {
    id: String,
    chat: String,
    turn: String,
    root: PathBuf,
    name: String,
    folder: PathBuf,
    title: String,
    at: u64,
    until: Option<u64>,
    app: String,
    late: bool,
    restore: bool,
    unsaved: BTreeSet<String>,
    files: Vec<Change>,
    skipped: usize,
    lost: bool,
}

impl Point {
    fn shown(&self, file: &str) -> String {
        joined(&self.name, file)
    }

    fn empty(&self) -> bool {
        self.files.is_empty() && self.skipped == 0 && !self.lost
    }

    fn change(&self, shown: &str) -> Option<&Change> {
        self.files.iter().find(|f| self.shown(&f.path) == shown)
    }
}

#[derive(Serialize)]
pub struct Listed {
    path: String,
    repo: String,
    kind: &'static str,
}

#[derive(Serialize)]
pub struct Turn {
    id: String,
    title: String,
    at: u64,
    late: bool,
    restore: bool,
    count: usize,
    files: Vec<Listed>,
    skipped: usize,
    lost: Vec<String>,
}

#[derive(Default, Serialize)]
pub struct Started {
    id: Option<String>,
    why: Option<&'static str>,
}

#[derive(Default, Serialize)]
pub struct Plan {
    files: Vec<String>,
    left: Vec<String>,
    elsewhere: Vec<String>,
    busy: bool,
}

#[derive(Default, Debug, Serialize)]
pub struct Restored {
    files: Vec<String>,
    left: Vec<(String, String)>,
}

fn now() -> u64 {
    millis(SystemTime::now())
}

fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn this_app() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

fn output(mut cmd: std::process::Command, input: Vec<u8>, until: Instant) -> Result<Vec<u8>, String> {
    if until <= Instant::now() {
        return Err(SLOW.into());
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(crate::worktree::not_run)?;
    let pid = child.id();
    let (done, timer) = mpsc::channel::<()>();
    let slow = Arc::new(AtomicBool::new(false));
    let late = slow.clone();
    std::thread::spawn(move || {
        let waited = |wait: Duration| timer.recv_timeout(wait) == Err(mpsc::RecvTimeoutError::Timeout);
        let left = || until.saturating_duration_since(Instant::now());
        if waited(left().min(Duration::from_millis(300))) {
            #[cfg(not(test))]
            crate::children::track(pid);
            if waited(left()) {
                late.store(true, Ordering::Relaxed);
                crate::kill_tree(pid);
            }
        }
    });
    let mut stdin = child.stdin.take().unwrap();
    std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let mut stderr = child.stderr.take().unwrap();
    let errors = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stderr.read_to_end(&mut text);
        text
    });
    let mut bytes = Vec::new();
    let read = child.stdout.take().unwrap().read_to_end(&mut bytes);
    let status = child.wait().map_err(|e| e.to_string())?;
    drop(done);
    if slow.load(Ordering::Relaxed) {
        return Err(SLOW.into());
    }
    read.map_err(|e| e.to_string())?;
    if !status.success() {
        let text = errors.join().unwrap_or_default();
        return Err(String::from_utf8_lossy(&text).trim().lines().last().unwrap_or("Git failed.").to_string());
    }
    Ok(bytes)
}

fn quoted(path: &Path) -> OsString {
    let text = path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{text}\"").into()
}

fn paths(bytes: &[u8]) -> BTreeSet<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty() && !p.ends_with(b"/"))
        .filter_map(|raw| std::str::from_utf8(raw).ok())
        .filter(|name| Path::new(name).components().all(|c| matches!(c, Component::Normal(_))))
        .map(str::to_owned)
        .collect()
}

#[derive(Clone)]
struct Git<'a> {
    folder: &'a Path,
    dir: PathBuf,
    prefix: PathBuf,
    shared: Option<PathBuf>,
    filters: Vec<String>,
    until: Instant,
}

impl<'a> Git<'a> {
    fn open(folder: &'a Path, dir: &Path, seconds: u64) -> Self {
        Self {
            folder,
            dir: dir.to_owned(),
            prefix: PathBuf::new(),
            shared: None,
            filters: Vec::new(),
            until: Instant::now() + Duration::from_secs(seconds),
        }
    }

    fn connect(&mut self) -> Result<Vec<PathBuf>, String> {
        let mut cmd = crate::worktree::command(self.folder);
        cmd.args(["rev-parse", "--is-inside-work-tree", "--show-toplevel"]);
        for name in ["objects", "index", "info/exclude"] {
            cmd.args(["--git-path", name]);
        }
        let text = output(cmd, Vec::new(), self.until).map_err(|e| {
            if e == SLOW || e.starts_with("Could not run Git") { e } else { NOT_GIT.into() }
        })?;
        let lines: Vec<_> = String::from_utf8_lossy(&text).lines().map(str::to_owned).collect();
        if lines.len() != 5 || lines[0] != "true" {
            return Err(NOT_GIT.into());
        }
        let found: Vec<PathBuf> = lines[1..].iter().map(|p| self.folder.join(p)).collect();
        self.filters = crate::worktree::folder_filters(self.folder)?;
        self.shared = Some(found[1].clone());
        self.prefix = found[0].canonicalize().ok().and_then(|top| Some(self.folder.strip_prefix(top).ok()?.to_owned())).unwrap_or_default();
        Ok(found)
    }

    fn run(&self, args: &[&str], input: Vec<u8>) -> Result<Vec<u8>, String> {
        let mut cmd = crate::worktree::command(self.folder);
        cmd.args(crate::worktree::NO_HOOKS)
            .args(["-c", "core.splitIndex=false", "-c", "core.compression=1", "--no-pager"])
            .env("GIT_LITERAL_PATHSPECS", if args[0] == "check-ignore" { "0" } else { "1" })
            .env("GIT_INDEX_FILE", self.dir.join("index"))
            .env("GIT_OBJECT_DIRECTORY", self.dir.join("objects"))
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_CONFIG_COUNT", self.filters.len().to_string());
        match &self.shared {
            Some(objects) => cmd.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", quoted(objects)),
            None => cmd.env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES"),
        };
        for (index, key) in self.filters.iter().enumerate() {
            cmd.env(format!("GIT_CONFIG_KEY_{index}"), key).env(format!("GIT_CONFIG_VALUE_{index}"), "");
        }
        cmd.args(args);
        output(cmd, input, self.until)
    }

    fn changed(&self) -> Result<(BTreeSet<String>, BTreeSet<String>), String> {
        let (tracked, new) = std::thread::scope(|scope| {
            let new = scope.spawn(|| self.run(&["ls-files", "-z", "--others", "--exclude-standard", "--", "."], Vec::new()));
            let tracked = self.run(&["diff-files", "-z", "--name-only", "--relative", "--ignore-submodules=dirty", "--", "."], Vec::new());
            (tracked, new.join())
        });
        let tracked = paths(&tracked?);
        let mut new = paths(&new.map_err(|_| "Could not read new files.")??);
        new.retain(|path| !tracked.contains(path));
        Ok((tracked, new))
    }

    fn save(&self, files: impl Iterator<Item = String>, (most_bytes, most_files): (u64, usize)) -> Result<BTreeSet<String>, String> {
        let mut unsaved = BTreeSet::new();
        let (mut bytes, mut count) = (0, 0);
        let (mut present, mut absent) = (Vec::new(), Vec::new());
        for file in files {
            let path = self.folder.join(&file);
            let size = match path.symlink_metadata() {
                Ok(meta) if inside(self.folder, &path) && !meta.is_dir() => if meta.is_file() { meta.len() } else { 0 },
                _ => {
                    absent.extend(file.bytes().chain([0]));
                    continue;
                }
            };
            let readable = size == 0 || fs::File::open(&path).is_ok();
            if !readable || size > FILE_LIMIT || bytes + size > most_bytes || count >= most_files {
                unsaved.insert(file);
                continue;
            }
            bytes += size;
            count += 1;
            present.extend(file.bytes().chain([0]));
        }
        if !absent.is_empty() {
            self.run(&["update-index", "-z", "--force-remove", "--stdin"], absent)?;
        }
        if !present.is_empty() {
            self.run(&["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], present)?;
        }
        Ok(unsaved)
    }

    fn entries<'p>(&self, paths: impl Iterator<Item = &'p String>) -> Result<HashMap<String, Blob>, String> {
        let wanted: BTreeSet<&str> = paths.map(String::as_str).collect();
        let mut args = vec!["ls-files", "-z", "--stage", "--"];
        if wanted.is_empty() {
            return Ok(HashMap::new());
        } else if wanted.len() <= 100 && wanted.iter().map(|p| p.len()).sum::<usize>() < 16_000 {
            args.extend(&wanted);
        } else {
            args.push(".");
        }
        let bytes = self.run(&args, Vec::new())?;
        Ok(bytes
            .split(|b| *b == 0)
            .filter_map(|line| {
                let (meta, path) = std::str::from_utf8(line).ok()?.split_once('\t')?;
                let mut meta = meta.split(' ');
                let blob = Blob { mode: meta.next()?.into(), sha: meta.next()?.into() };
                (blob.mode != "160000" && wanted.contains(path)).then(|| (path.to_owned(), blob))
            })
            .collect())
    }

    fn filtered(&self, files: &[Change]) -> Result<BTreeSet<String>, String> {
        let drivers: BTreeSet<_> = self
            .filters
            .iter()
            .filter_map(|key| key.strip_prefix("filter.")?.rsplit_once('.').map(|(name, _)| name))
            .collect();
        if drivers.is_empty() || files.is_empty() {
            return Ok(BTreeSet::new());
        }
        let input = files.iter().flat_map(|f| f.path.bytes().chain([0])).collect();
        let bytes = self.run(&["check-attr", "-z", "--stdin", "filter"], input)?;
        let parts: Vec<_> = bytes.split(|b| *b == 0).map(String::from_utf8_lossy).collect();
        Ok(parts.chunks_exact(3).filter(|p| drivers.contains(&*p[2])).map(|p| p[0].to_string()).collect())
    }

    fn pack(&self, files: &[Change]) -> Result<(), String> {
        let objects = self.dir.join("objects");
        let shas: BTreeSet<_> = files.iter().flat_map(|f| [&f.before, &f.after]).flatten().map(|b| b.sha.as_str()).collect();
        fs::create_dir_all(objects.join("pack")).map_err(|e| e.to_string())?;
        let base = objects.join("pack/pack");
        let base = base.to_str().ok_or("Invalid storage path.")?;
        let input = shas.iter().flat_map(|sha| sha.bytes().chain([b'\n'])).collect();
        self.run(&["pack-objects", "-q", "--window=0", base], input)?;
        for entry in fs::read_dir(&objects).map_err(|e| e.to_string())?.flatten() {
            if entry.file_name().len() == 2 {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
        Ok(())
    }
}

fn chat_dir(base: &Path, chat: &str) -> Result<PathBuf, String> {
    if !crate::storage_id(chat) {
        return Err("bad chat id".into());
    }
    Ok(base.join(chat))
}

fn write(dir: &Path, point: &Point) -> Result<(), String> {
    crate::replace_storage_file(&dir.join("point.json"), &serde_json::to_vec(point).map_err(|e| e.to_string())?)
}

fn read(dir: &Path) -> Option<Point> {
    let mut point: Point = serde_json::from_slice(&fs::read(dir.join("point.json")).ok()?).ok()?;
    if point.turn.is_empty() {
        point.turn = point.id.clone();
        point.root = point.folder.clone();
    }
    (dir.file_name()?.to_str()? == point.id).then_some(point)
}

fn points(base: &Path, chat: &str) -> Vec<Point> {
    let Ok(dir) = chat_dir(base, chat) else { return Vec::new() };
    let mut list: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| read(&e.path())).collect();
    list.sort_by(|a, b| (a.at, &a.turn, &a.name).cmp(&(b.at, &b.turn, &b.name)));
    list
}

fn others(base: &Path, chat: &str) -> Vec<Point> {
    let chats = fs::read_dir(base).into_iter().flatten().flatten();
    chats
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .filter(|id| id != chat)
        .flat_map(|id| points(base, &id))
        .collect()
}

struct Hold(String, PathBuf, bool);

fn hold(chat: &str, root: &Path, alone: bool) -> Hold {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    while held.iter().any(|(c, r, a)| (alone || *a) && (c == chat || r.starts_with(root) || root.starts_with(r))) {
        held = FREED.wait(held).unwrap_or_else(|e| e.into_inner());
    }
    held.push((chat.to_owned(), root.to_owned(), alone));
    Hold(chat.to_owned(), root.to_owned(), alone)
}

impl Drop for Hold {
    fn drop(&mut self) {
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(at) = held.iter().position(|(c, r, a)| *c == self.0 && *r == self.1 && *a == self.2) {
            held.swap_remove(at);
        }
        FREED.notify_all();
    }
}

fn begin(base: &Path, chat: &str, cwd: &Path, title: &str, seconds: u64) -> Result<Vec<Point>, String> {
    chat_dir(base, chat)?;
    let found = crate::repos::find(cwd)?;
    let root = cwd.canonicalize().map_err(|e| e.to_string())?;
    let _settled = hold(chat, &root, false);
    open_turn(base, chat, &root, &found.repos, title, seconds, false)
}

fn open_turn(base: &Path, chat: &str, root: &Path, repos: &[Repo], title: &str, seconds: u64, restore: bool) -> Result<Vec<Point>, String> {
    let chat_dir = chat_dir(base, chat)?;
    for old in points(base, chat).iter().filter(|p| p.until.is_none()) {
        let _ = fs::remove_dir_all(chat_dir.join(&old.id));
    }
    let turn = uuid::Uuid::new_v4().to_string();
    let seats: Vec<(usize, &Repo)> = repos.iter().enumerate().collect();
    let until = Instant::now() + Duration::from_secs(seconds);
    let at = now();
    let started = each(&seats, |(index, repo)| {
        let point = Point {
            id: if *index == 0 { turn.clone() } else { uuid::Uuid::new_v4().to_string() },
            chat: chat.into(),
            turn: turn.clone(),
            root: root.to_owned(),
            name: repo.name.clone(),
            folder: repo.folder.clone(),
            title: title.chars().take(120).collect(),
            at,
            app: this_app().into(),
            restore,
            ..Point::default()
        };
        start(&chat_dir, point, until, seconds)
    });
    let mut open = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    for result in started {
        match result {
            Ok(point) => open.push(point),
            Err(why) => failed.push(why),
        }
    }
    let serious = failed.iter().find(|why| restore || ![NOT_GIT, IGNORED].contains(&why.as_str()));
    if let Some(why) = serious.or(failed.first().filter(|_| open.is_empty())) {
        for point in &open {
            let _ = fs::remove_dir_all(chat_dir.join(&point.id));
        }
        return Err(why.clone());
    }
    if open.is_empty() { Err(NOT_GIT.into()) } else { Ok(open) }
}

fn start(chat_dir: &Path, mut point: Point, until: Instant, seconds: u64) -> Result<Point, String> {
    let folder = point.folder.clone();
    let dir = chat_dir.join(&point.id);
    let mut git = Git::open(&folder, &dir, seconds);
    git.until = until;
    let found = git.connect()?;
    fs::create_dir_all(dir.join("objects")).map_err(|e| e.to_string())?;
    let result = (|| {
        if let Ok(meta) = found[2].metadata() {
            let index = dir.join("index");
            fs::copy(&found[2], &index).map_err(|e| e.to_string())?;
            let file = fs::File::options().write(true).open(&index).map_err(|e| e.to_string())?;
            if let Ok(time) = meta.modified() {
                let _ = file.set_modified(time);
            }
        }
        if folder != found[0].canonicalize().map_err(|e| e.to_string())? && git.run(&["check-ignore", "-q", "."], Vec::new()).is_ok() {
            return Err(IGNORED.to_string());
        }
        let (tracked, new) = git.changed()?;
        let mut new: Vec<_> = new.into_iter().map(|p| (folder.join(&p).symlink_metadata().and_then(|m| m.modified()).ok(), p)).collect();
        new.sort_by(|a, b| b.0.cmp(&a.0));
        let limits = if seconds > QUICK_SECS { TURN_LIMITS } else { QUICK_LIMITS };
        point.unsaved = git.save(tracked.into_iter().chain(new.into_iter().map(|p| p.1)), limits)?;
        write(&dir, &point)?;
        Ok(point)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    result
}

fn rules_changed(git: &Git, found: &[PathBuf], point: &Point, tracked: &BTreeSet<String>, new: &BTreeSet<String>) -> bool {
    let since = |path: &Path| path.metadata().and_then(|m| m.modified()).is_ok_and(|t| millis(t) + 1000 >= point.at);
    let global = git.run(&["config", "--type=path", "--get", "core.excludesFile"], Vec::new()).ok().map(|out| PathBuf::from(String::from_utf8_lossy(&out).trim_end()));
    let global = global.or_else(|| {
        let home = std::env::var_os("XDG_CONFIG_HOME").filter(|d| !d.is_empty()).map(PathBuf::from);
        Some(home.or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".config")))?.join("git/ignore"))
    });
    let top = found[0].canonicalize().unwrap_or_else(|_| found[0].clone());
    tracked.iter().chain(new).any(|p| Path::new(p).file_name().is_some_and(|n| n == ".gitignore"))
        || since(&found[3])
        || global.is_some_and(|path| since(&path))
        || point.folder.ancestors().skip(1).take_while(|p| p.starts_with(&top)).any(|p| since(&p.join(".gitignore")))
}

fn older(path: &Path, at: u64, strict: bool) -> bool {
    let Ok(meta) = path.symlink_metadata() else { return false };
    let before = |time: std::io::Result<SystemTime>| time.map(|t| millis(t) + 1000 < at);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let changed = meta.ctime().max(0) as u64 * 1000 + meta.ctime_nsec().max(0) as u64 / 1_000_000;
        if changed + 1000 < at {
            return true;
        }
    }
    #[cfg(not(unix))]
    if before(meta.created()).unwrap_or(true) {
        return true;
    }
    strict && before(meta.created()).unwrap_or(true)
}

fn end(base: &Path, chat: &str, turn: &str, seconds: u64) -> Result<Vec<Point>, String> {
    let chat_dir = chat_dir(base, chat)?;
    let open: Vec<_> = points(base, chat).into_iter().filter(|p| p.turn == turn && p.until.is_none()).collect();
    if open.is_empty() {
        return Err(GONE.into());
    }
    let ended = each(&open, |point| finish(&chat_dir.join(&point.id), point.clone(), seconds));
    if ended.iter().all(Result::is_err) {
        return Err(ended.into_iter().find_map(Result::err).unwrap());
    }
    let mut done = Vec::new();
    for (mut point, result) in open.into_iter().zip(ended) {
        match result {
            Ok(point) => done.push(point),
            Err(_) => {
                point.until = Some(now());
                point.unsaved.clear();
                point.lost = true;
                let dir = chat_dir.join(&point.id);
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                write(&dir, &point)?;
                done.push(point);
            }
        }
    }
    done.sort_by_key(Point::empty);
    for empty in done.iter().skip(1).filter(|p| p.empty()) {
        let _ = fs::remove_dir_all(chat_dir.join(&empty.id));
    }
    let kept = done.iter().filter(|p| !p.empty()).count().max(1);
    done.truncate(kept);
    Ok(done)
}

fn finish(dir: &Path, mut point: Point, seconds: u64) -> Result<Point, String> {
    let folder = point.folder.clone();
    let result = (|| {
        let mut git = Git::open(&folder, dir, seconds);
        let found = git.connect()?;
        let (tracked, new) = git.changed()?;
        let mut skipped: BTreeSet<String> = point.unsaved.iter().filter(|p| !older(&folder.join(p), point.at, false)).cloned().collect();
        let all: BTreeSet<String> = tracked.union(&new).filter(|p| !point.unsaved.contains(*p)).cloned().collect();
        if all.is_empty() {
            return Ok((Vec::new(), skipped.len()));
        }
        let before = git.entries(all.iter())?;
        let strict = !new.is_empty() && rules_changed(&git, &found, &point, &tracked, &new);
        let old: BTreeSet<String> = new.iter().filter(|p| older(&folder.join(p), point.at, strict)).cloned().collect();
        let large = git.save(all.iter().cloned(), TURN_LIMITS)?;
        let after = git.entries(all.iter())?;
        let mut files: Vec<Change> = all
            .iter()
            .map(|path| Change { path: path.clone(), before: before.get(path).cloned(), after: after.get(path).cloned() })
            .filter(|c| c.before != c.after)
            .collect();
        let moved: BTreeSet<String> = files.iter().filter(|c| c.after.is_none()).filter_map(|c| Some(c.before.as_ref()?.sha.clone())).collect();
        files.retain(|c| !old.contains(&c.path) || c.after.as_ref().is_some_and(|b| moved.contains(&b.sha)));
        skipped.extend(large.into_iter().filter(|p| !older(&folder.join(p), point.at, false)));
        skipped.extend(git.filtered(&files)?);
        files.retain(|c| !skipped.contains(&c.path));
        if !files.is_empty() {
            git.pack(&files)?;
        }
        Ok::<_, String>((files, skipped.len()))
    })();
    let (files, skipped) = match result {
        Ok(found) => found,
        Err(error) => {
            let _ = fs::remove_dir_all(dir);
            return Err(error);
        }
    };
    if files.is_empty() {
        let _ = fs::remove_dir_all(dir.join("objects"));
    }
    let _ = fs::remove_file(dir.join("index"));
    point.late = point.app != this_app();
    point.until = Some(now());
    point.unsaved.clear();
    point.files = files;
    point.skipped = skipped;
    write(dir, &point)?;
    Ok(point)
}

fn overlap(a: &Point, b: &Point) -> bool {
    a.at <= b.until.unwrap_or(u64::MAX)
        && b.at <= a.until.unwrap_or(u64::MAX)
        && (a.folder.starts_with(&b.folder) || b.folder.starts_with(&a.folder))
}

fn busy(point: &Point, others: &[Point]) -> bool {
    others.iter().any(|o| o.until.is_none() && o.app == this_app() && (o.folder.starts_with(&point.folder) || point.folder.starts_with(&o.folder)))
}

fn plan(points: &[Point], others: &[Point], folder: &Path) -> (Vec<Change>, Vec<(String, String)>) {
    let mut wanted: BTreeMap<&str, Change> = BTreeMap::new();
    let mut left: BTreeMap<&str, &str> = BTreeMap::new();
    for point in points.iter().filter(|p| p.folder == folder) {
        let near: Vec<_> = others.iter().filter(|o| overlap(point, o)).collect();
        for file in &point.files {
            let full = point.folder.join(&file.path);
            if near.iter().any(|o| o.files.iter().any(|f| o.folder.join(&f.path) == full)) {
                left.insert(&file.path, SHARED);
            }
            match wanted.get_mut(file.path.as_str()) {
                None => {
                    wanted.insert(&file.path, file.clone());
                }
                Some(old) => {
                    if old.after != file.before {
                        left.entry(&file.path).or_insert(CHANGED);
                    }
                    old.after = file.after.clone();
                }
            }
        }
    }
    left.retain(|path, _| wanted.get(path).is_some_and(|c| c.before != c.after));
    let wanted = wanted.into_values().filter(|c| c.before != c.after && !left.contains_key(c.path.as_str())).collect();
    (wanted, left.into_iter().map(|(path, why)| (path.to_owned(), why.to_owned())).collect())
}

struct Part {
    name: String,
    folder: PathBuf,
    wanted: Vec<Change>,
    left: Vec<(String, String)>,
}

fn parts(points: &[Point], others: &[Point]) -> Vec<Part> {
    let mut parts: Vec<Part> = Vec::new();
    for point in points.iter().filter(|p| p.root == points[0].root) {
        if !parts.iter().any(|p| p.folder == point.folder) {
            let (wanted, left) = plan(points, others, &point.folder);
            let left = left.into_iter().map(|(path, why)| (point.shown(&path), why)).collect();
            parts.push(Part { name: point.name.clone(), folder: point.folder.clone(), wanted, left });
        }
    }
    parts
}

fn elsewhere(points: &[Point]) -> Vec<String> {
    let there = points.iter().filter(|p| !points.iter().any(|q| q.root == points[0].root && q.folder == p.folder));
    there.flat_map(|p| {
        let (wanted, left) = plan(points, &[], &p.folder);
        let root = p.root.file_name().unwrap_or_default().to_string_lossy();
        wanted.into_iter().map(|c| c.path).chain(left.into_iter().map(|l| l.0)).map(|path| joined(&root, &p.shown(&path))).collect::<Vec<_>>()
    }).collect::<BTreeSet<_>>().into_iter().collect()
}

fn since(points: Vec<Point>, from: &[String]) -> Result<Vec<Point>, String> {
    if from.is_empty() || from.iter().any(|turn| !points.iter().any(|p| p.turn == *turn && p.until.is_some())) {
        return Err(GONE.into());
    }
    let first = points.iter().position(|p| from.contains(&p.turn)).unwrap();
    Ok(points.into_iter().skip(first).collect())
}

fn turn(base: &Path, chat: &str, id: &str) -> Result<Vec<Point>, String> {
    let list: Vec<_> = points(base, chat).into_iter().filter(|p| p.turn == id && p.until.is_some()).collect();
    if list.is_empty() { Err(GONE.into()) } else { Ok(list) }
}

fn path_name(path: &Path) -> String {
    path.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/")
}

type Stamp = Option<(u64, SystemTime, bool)>;

fn stamp(path: &Path) -> Stamp {
    let meta = path.symlink_metadata().ok()?;
    Some((meta.len(), meta.modified().ok()?, meta.is_file()))
}

fn inside(folder: &Path, path: &Path) -> bool {
    let mut parent = path.parent();
    while let Some(dir) = parent.filter(|d| *d != folder) {
        if dir.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return false;
        }
        parent = dir.parent();
    }
    parent.is_some()
}

fn old_text(git: &Git, change: &Change) -> Result<Vec<u8>, String> {
    let Some(before) = &change.before else { return Ok(Vec::new()) };
    if before.mode == "120000" {
        return git.run(&["cat-file", "blob", &before.sha], Vec::new());
    }
    git.run(&["cat-file", "--filters", &format!("--path={}", path_name(&git.prefix.join(&change.path))), &before.sha], Vec::new())
}

fn put_back(git: &Git, change: &Change, seen: &Stamp, text: Result<Vec<u8>, String>) -> Result<(), String> {
    let path = git.folder.join(&change.path);
    if !inside(git.folder, &path) {
        return Err(CHANGED.into());
    }
    let Some(before) = &change.before else {
        if stamp(&path) != *seen {
            return Err(CHANGED.into());
        }
        fs::remove_file(&path).map_err(|e| e.to_string())?;
        let mut parent = path.parent();
        while let Some(dir) = parent.filter(|d| *d != git.folder) {
            if fs::remove_dir(dir).is_err() {
                break;
            }
            parent = dir.parent();
        }
        return Ok(());
    };
    let old = path.symlink_metadata().ok().filter(|m| m.is_file()).map(|m| m.permissions());
    if old.as_ref().is_some_and(|p| p.readonly()) {
        return Err("it is read-only".into());
    }
    let bytes = text?;
    let parent = path.parent().ok_or(CHANGED)?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if before.mode == "120000" {
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let tmp = parent.join(format!(".alter-{}", uuid::Uuid::new_v4().simple()));
            std::os::unix::fs::symlink(std::ffi::OsStr::from_bytes(&bytes), &tmp).map_err(|e| e.to_string())?;
            if stamp(&path) != *seen {
                let _ = fs::remove_file(&tmp);
                return Err(CHANGED.into());
            }
            return fs::rename(&tmp, &path).map_err(|e| e.to_string());
        }
        #[cfg(not(unix))]
        return Err("links cannot be put back on this system".into());
    }
    let mut tmp = tempfile::Builder::new().prefix(".alter-").tempfile_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(&bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = old.map_or(0o644, |p| p.mode() & 0o777);
        let mode = if before.mode == "100755" { mode | ((mode & 0o444) >> 2) } else { mode & !0o111 };
        tmp.as_file().set_permissions(fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    if stamp(&path) != *seen {
        return Err(CHANGED.into());
    }
    if seen.is_none() {
        return tmp.persist_noclobber(&path).map(|_| ()).map_err(|e| e.to_string());
    }
    tmp.persist(&path).map(|_| ()).map_err(|e| e.to_string())
}

fn restore(base: &Path, chat: &str, sources: Vec<Point>, file: Option<&str>) -> Result<Restored, String> {
    let first = sources.first().ok_or(GONE)?;
    let _alone = hold(chat, &first.root, true);
    if points(base, chat).iter().any(|p| p.until.is_none() && p.app == this_app()) {
        return Err(RUNNING.into());
    }
    let mut parts = match file {
        Some(shown) => {
            let (point, change) = sources.iter().find_map(|p| Some((p, p.change(shown)?))).ok_or(GONE)?;
            vec![Part { name: point.name.clone(), folder: point.folder.clone(), wanted: vec![change.clone()], left: Vec::new() }]
        }
        None => {
            let others = others(base, chat);
            if sources.iter().any(|p| busy(p, &others)) {
                return Err(BUSY.into());
            }
            parts(&sources, &others)
        }
    };
    let mut done = Restored { left: parts.iter_mut().flat_map(|p| std::mem::take(&mut p.left)).collect(), ..Restored::default() };
    if file.is_none() {
        done.left.extend(elsewhere(&sources).into_iter().map(|path| (path, ELSEWHERE.into())));
    }
    parts.retain(|p| !p.wanted.is_empty());
    if parts.is_empty() {
        return Ok(done);
    }
    let mut seen: Vec<Vec<Stamp>> = Vec::new();
    for part in &mut parts {
        part.wanted.sort_by_key(|c| c.before.is_some());
        seen.push(part.wanted.iter().map(|c| c.after.as_ref().and_then(|_| stamp(&part.folder.join(&c.path)))).collect());
    }
    let repos: Vec<_> = parts.iter().map(|p| Repo { name: p.name.clone(), folder: p.folder.clone() }).collect();
    let opened = open_turn(base, chat, &first.root, &repos, &first.title, PATIENT_SECS, true).map_err(|e| match e.as_str() {
        NOT_GIT => "This folder is no longer in a Git checkout.".into(),
        IGNORED => "Git ignores this folder now.".into(),
        SLOW => "Reading this folder took too long. Nothing was changed.".into(),
        _ => e,
    })?;
    let chat_dir = chat_dir(base, chat)?;
    let ready: Result<Vec<_>, String> = parts.iter().zip(&opened).map(|(part, point)| {
        let mut git = Git::open(&part.folder, &chat_dir.join(&point.id), 120);
        git.connect()?;
        let current = git.entries(part.wanted.iter().map(|c| &c.path))?;
        Ok((git, current))
    }).collect();
    let ready = match ready {
        Ok(ready) => ready,
        Err(error) => {
            for point in &opened {
                let _ = fs::remove_dir_all(chat_dir.join(&point.id));
            }
            return Err(error);
        }
    };
    for (((part, point), (git, current)), seen) in parts.iter().zip(&opened).zip(ready).zip(&seen) {
        let mut wanted = Vec::new();
        for (change, seen) in part.wanted.iter().zip(seen) {
            let shown = point.shown(&change.path);
            let is = current.get(&change.path);
            let unsaved = point.unsaved.contains(&change.path);
            if !unsaved && is == change.before.as_ref() {
                continue;
            }
            if unsaved || is != change.after.as_ref() {
                done.left.push((shown, CHANGED.into()));
                continue;
            }
            let owner = sources.iter().find(|p| p.folder == part.folder && p.files.iter().any(|f| f.path == change.path)).unwrap_or(first);
            wanted.push((change, seen, shown, chat_dir.join(&owner.id)));
        }
        let rules = |change: &Change| change.before.is_none() || Path::new(&change.path).file_name().is_some_and(|n| n == ".gitattributes");
        wanted.sort_by_key(|w| (w.0.before.is_some(), !rules(w.0)));
        let (first, rest) = wanted.split_at(wanted.partition_point(|w| rules(w.0)));
        for some in first.chunks(32).chain(rest.chunks(32)) {
            let texts = each(some, |(change, _, _, dir)| {
                old_text(&Git { dir: dir.clone(), until: Instant::now() + Duration::from_secs(120), ..git.clone() }, change)
            });
            for ((change, seen, shown, _), text) in some.iter().zip(texts) {
                match put_back(&git, change, seen, text) {
                    Ok(()) => done.files.push(shown.clone()),
                    Err(why) => done.left.push((shown.clone(), why)),
                }
            }
        }
    }
    let _ = end(base, chat, &opened[0].turn, PATIENT_SECS);
    Ok(done)
}

fn size(dir: &Path) -> u64 {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries.map(|e| match e.metadata() {
        Ok(m) if m.is_dir() => size(&e.path()),
        Ok(m) => m.len(),
        Err(_) => 0,
    }).sum()
}

fn clean(base: &Path, chats: &Path, limit: u64) {
    let Ok(_one) = CLEANING.try_lock() else { return };
    let time = now();
    let mut kept = Vec::new();
    for entry in fs::read_dir(base).into_iter().flatten().flatten() {
        let Some(chat) = entry.file_name().to_str().map(str::to_owned) else { continue };
        let list = points(base, &chat);
        let open = |p: &Point| p.until.is_none() && p.app == this_app();
        let last = list.last().map_or(0, |p| p.at);
        if !list.iter().any(open) && last + 24 * 3600 * 1000 < time && !chats.join(format!("{chat}.json")).exists() {
            let _ = fs::remove_dir_all(entry.path());
            continue;
        }
        for dir in fs::read_dir(entry.path()).into_iter().flatten().flatten().map(|e| e.path()) {
            let old = dir.metadata().and_then(|m| m.modified()).is_ok_and(|t| millis(t) + 24 * 3600 * 1000 < time);
            if old && !dir.join("point.json").exists() {
                let _ = fs::remove_dir_all(dir);
            }
        }
        let mut turns = BTreeSet::new();
        for point in list.into_iter().rev() {
            if !point.files.is_empty() {
                turns.insert(point.turn.clone());
            }
            let dir = entry.path().join(&point.id);
            if !open(&point) && (turns.len() > KEEP_TURNS || point.at + KEEP_MS < time) {
                let _ = fs::remove_dir_all(dir);
            } else if !open(&point) {
                kept.push((point.at, size(&dir), dir));
            }
        }
    }
    let mut total: u64 = kept.iter().map(|k| k.1).sum();
    kept.sort_by_key(|k| k.0);
    for (_, bytes, dir) in kept {
        if total <= limit {
            break;
        }
        if fs::remove_dir_all(dir).is_ok() {
            total -= bytes;
        }
    }
}

fn listed(points: &[Point]) -> Turn {
    let first = &points[0];
    let files = points.iter().flat_map(|point| point.files.iter().map(move |f| Listed {
        path: point.shown(&f.path),
        repo: point.name.clone(),
        kind: match (&f.before, &f.after) {
            (None, _) => "new",
            (_, None) => "deleted",
            _ => "changed",
        },
    }));
    Turn {
        count: points.iter().map(|p| p.files.len()).sum(),
        files: files.take(LISTED).collect(),
        id: first.turn.clone(),
        title: first.title.clone(),
        at: first.at,
        late: points.iter().any(|p| p.late),
        restore: first.restore,
        skipped: points.iter().map(|p| p.skipped).sum(),
        lost: points.iter().filter(|p| p.lost).map(|p| p.name.clone()).collect(),
    }
}

fn turns(base: &Path, chat: &str) -> Vec<Turn> {
    let done: Vec<_> = points(base, chat).into_iter().filter(|p| p.until.is_some()).collect();
    done.chunk_by(|a, b| a.turn == b.turn).rev().filter(|t| t.iter().any(|p| !p.files.is_empty() || p.skipped > 0)).map(listed).collect()
}

fn base() -> PathBuf {
    crate::data_dir().join("undo")
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn checkpoint_start(chat: String, cwd: String, title: String, patient: bool) -> Result<Started, String> {
    blocking(move || {
        crate::storage_dir(base())?;
        match begin(&base(), &chat, Path::new(&cwd), &title, if patient { PATIENT_SECS } else { QUICK_SECS }) {
            Ok(points) => Ok(Started { id: Some(points[0].turn.clone()), why: None }),
            Err(e) => match [NOT_GIT, IGNORED, SLOW].into_iter().find(|why| *why == e) {
                Some(why) => Ok(Started { id: None, why: Some(why) }),
                None => Err(e),
            },
        }
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_finish(chat: String, id: String) -> Result<(), String> {
    blocking(move || {
        let result = end(&base(), &chat, &id, PATIENT_SECS);
        std::thread::spawn(|| clean(&base(), &crate::data_dir().join("chats"), STORE_LIMIT));
        result.map(|_| ()).map_err(|e| if e == SLOW { "Reading this folder took too long.".into() } else { e })
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_list(chat: String) -> Result<Vec<Turn>, String> {
    blocking(move || Ok(turns(&base(), &chat))).await
}

fn contents(base: &Path, chat: &str, id: &str, file: &str) -> Result<Option<(String, String)>, String> {
    let points = turn(base, chat, id)?;
    let (point, change) = points.iter().find_map(|p| Some((p, p.change(file)?))).ok_or(GONE)?;
    let git = Git::open(&point.folder, &chat_dir(base, chat)?.join(&point.id), 20);
    let text = |blob: &Option<Blob>| -> Result<Option<String>, String> {
        let Some(blob) = blob else { return Ok(Some(String::new())) };
        let bytes = git.run(&["cat-file", "blob", &blob.sha], Vec::new())?;
        let fits = bytes.len() <= PREVIEW_LIMIT && !bytes.contains(&0);
        Ok(String::from_utf8(bytes).ok().filter(|t| fits && t.lines().take(5001).count() <= 5000))
    };
    Ok(text(&change.before)?.zip(text(&change.after)?))
}

#[tauri::command]
pub async fn checkpoint_review(chat: String, id: String, file: String) -> Result<Option<(String, String)>, String> {
    blocking(move || contents(&base(), &chat, &id, &file)).await
}

#[tauri::command]
pub async fn checkpoint_plan(chat: String, from: Vec<String>) -> Result<Plan, String> {
    blocking(move || {
        let Ok(list) = since(points(&base(), &chat), &from) else { return Ok(Plan::default()) };
        let others = others(&base(), &chat);
        let parts = parts(&list, &others);
        Ok(Plan {
            files: parts.iter().flat_map(|p| p.wanted.iter().map(|f| joined(&p.name, &f.path))).collect(),
            left: parts.iter().flat_map(|p| p.left.iter().map(|f| f.0.clone())).collect(),
            elsewhere: elsewhere(&list),
            busy: list.iter().any(|p| busy(p, &others)),
        })
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_restore(chat: String, id: String, file: Option<String>) -> Result<Restored, String> {
    blocking(move || {
        restore(&base(), &chat, turn(&base(), &chat, &id)?, file.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_rewind(chat: String, from: Vec<String>) -> Result<Restored, String> {
    blocking(move || restore(&base(), &chat, since(points(&base(), &chat), &from)?, None)).await
}

#[tauri::command]
pub async fn checkpoint_forget(chat: String) -> Result<(), String> {
    blocking(move || {
        let dir = chat_dir(&base(), &chat)?;
        match fs::remove_dir_all(dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Lab {
        dir: tempfile::TempDir,
        repo: PathBuf,
        base: PathBuf,
    }

    fn sh(cwd: &Path, args: &[&str]) -> String {
        crate::worktree::git(cwd, args).unwrap()
    }

    fn commit(repo: &Path) {
        sh(repo, &["add", "-A"]);
        sh(repo, &["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--no-gpg-sign", "-qm", "saved"]);
    }

    fn put(path: PathBuf, text: impl AsRef<[u8]>) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    impl Lab {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().canonicalize().unwrap();
            let (repo, base) = (root.join("repo"), root.join("undo"));
            fs::create_dir_all(&repo).unwrap();
            fs::create_dir(&base).unwrap();
            sh(&repo, &["init", "-q"]);
            Self { dir, repo, base }
        }

        fn start(&self, chat: &str) -> String {
            begin(&self.base, chat, &self.repo, "a request", 60).unwrap().remove(0).id
        }

        fn finish(&self, chat: &str, id: &str) -> Point {
            end(&self.base, chat, id, 60).unwrap().remove(0)
        }

        fn undo(&self, chat: &str, id: &str) -> Restored {
            self.rewind(chat, &[id], None).unwrap()
        }

        fn rewind(&self, chat: &str, ids: &[&str], file: Option<&str>) -> Result<Restored, String> {
            let list = points(&self.base, chat);
            let picked = if ids.len() == 1 { list.into_iter().filter(|p| p.id == ids[0]).collect() } else { since(list, &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>())? };
            restore(&self.base, chat, picked, file)
        }

        fn text(&self, file: &str) -> String {
            fs::read_to_string(self.repo.join(file)).unwrap_or_else(|_| "missing".into())
        }
    }

    fn kinds(point: &Point) -> Vec<(&str, bool, bool)> {
        point.files.iter().map(|f| (f.path.as_str(), f.before.is_some(), f.after.is_some())).collect()
    }

    #[test]
    fn a_turn_with_new_deleted_moved_and_binary_files_goes_back_in_one_step() {
        let lab = Lab::new();
        let repo = &lab.repo;
        for (file, text) in [("edited", "committed"), ("deleted", "old"), ("src/moved/one", "1"), ("src/moved/two", "2"), (".gitignore", "secret\n")] {
            put(repo.join(file), text);
        }
        put(repo.join("picture"), [0u8, 159, 146, 150]);
        commit(repo);
        put(repo.join("edited"), "my edits");
        put(repo.join("draft"), "untracked draft");
        put(repo.join("secret"), "ignored");
        sh(repo, &["add", "edited"]);
        put(repo.join("edited"), "my newer edits");
        let state = || [sh(repo, &["diff", "--cached"]), sh(repo, &["rev-parse", "HEAD"]), sh(repo, &["for-each-ref"]), sh(repo, &["count-objects", "-v"])];
        let index = fs::read(repo.join(".git/index")).unwrap();
        let git = state();
        let id = lab.start("chat");
        put(repo.join("edited"), "agent");
        fs::remove_file(repo.join("deleted")).unwrap();
        put(repo.join("draft"), "agent draft");
        put(repo.join("picture"), [0u8, 1]);
        put(repo.join("made/deep/file"), "generated");
        put(repo.join("secret"), "still ignored");
        fs::rename(repo.join("src/moved"), repo.join("lib")).unwrap();
        let point = lab.finish("chat", &id);
        assert_eq!(kinds(&point), [
            ("deleted", true, false), ("draft", true, true), ("edited", true, true), ("lib/one", false, true), ("lib/two", false, true),
            ("made/deep/file", false, true), ("picture", true, true), ("src/moved/one", true, false), ("src/moved/two", true, false),
        ]);
        assert_eq!(point.skipped, 0);
        assert_eq!(contents(&lab.base, "chat", &id, "edited").unwrap(), Some(("my newer edits".into(), "agent".into())));
        assert_eq!(contents(&lab.base, "chat", &id, "picture").unwrap(), None);
        let done = lab.undo("chat", &id);
        assert_eq!((done.files.len(), done.left.len()), (9, 0));
        for (file, text) in [("edited", "my newer edits"), ("deleted", "old"), ("draft", "untracked draft"), ("src/moved/two", "2"), ("secret", "still ignored")] {
            assert_eq!(lab.text(file), text);
        }
        assert_eq!(fs::read(repo.join("picture")).unwrap(), [0, 159, 146, 150]);
        assert!(!repo.join("made").exists() && !repo.join("lib").exists());
        assert_eq!(state(), git);
        assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
        let back = points(&lab.base, "chat").pop().unwrap();
        assert!(back.restore);
        assert_eq!(lab.undo("chat", &back.id).files.len(), 9);
        assert_eq!(lab.text("edited"), "agent");
        assert_eq!(lab.text("lib/two"), "2");
        assert_eq!(lab.text("deleted"), "missing");
    }

    #[test]
    fn later_edits_are_never_overwritten_and_several_turns_rewind_together() {
        let lab = Lab::new();
        let repo = &lab.repo;
        for file in ["a", "b", "c", "d"] {
            put(repo.join(file), "0");
        }
        commit(repo);
        let one = lab.start("chat");
        put(repo.join("a"), "1");
        put(repo.join("b"), "1");
        put(repo.join("new"), "1");
        lab.finish("chat", &one);
        put(repo.join("b"), "mine");
        let two = lab.start("chat");
        put(repo.join("a"), "2");
        put(repo.join("b"), "2");
        put(repo.join("c"), "2");
        put(repo.join("d"), "2");
        fs::remove_file(repo.join("new")).unwrap();
        lab.finish("chat", &two);
        put(repo.join("c"), "later");
        fs::remove_file(repo.join("d")).unwrap();
        commit(repo);
        let done = lab.rewind("chat", &[&one, &two], None).unwrap();
        assert_eq!(done.files, ["a"]);
        let left: Vec<_> = done.left.iter().map(|l| l.0.as_str()).collect();
        assert_eq!(left, ["b", "c", "d"]);
        assert_eq!((lab.text("a"), lab.text("b"), lab.text("c"), lab.text("d")), ("0".into(), "2".into(), "later".into(), "missing".into()));
        assert!(lab.rewind("chat", &["gone", &two], None).is_err());
        let only = lab.rewind("chat", &[&two], Some("b")).unwrap();
        assert_eq!((only.files.len(), lab.text("b")), (1, "mine".into()));
    }

    #[cfg(unix)]
    #[test]
    fn links_modes_and_swapped_folders_are_handled() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let lab = Lab::new();
        let repo = &lab.repo;
        put(repo.join("nested/file"), "prior");
        put(repo.join("run"), "script");
        put(repo.join("becomes-folder"), "file");
        fs::set_permissions(repo.join("run"), fs::Permissions::from_mode(0o755)).unwrap();
        symlink("run", repo.join("link")).unwrap();
        commit(repo);
        let id = lab.start("chat");
        put(repo.join("nested/file"), "after");
        fs::set_permissions(repo.join("run"), fs::Permissions::from_mode(0o644)).unwrap();
        fs::remove_file(repo.join("link")).unwrap();
        symlink("nested", repo.join("link")).unwrap();
        fs::remove_file(repo.join("becomes-folder")).unwrap();
        put(repo.join("becomes-folder/x"), "x");
        lab.finish("chat", &id);
        let outside = lab.dir.path().join("outside");
        put(outside.join("file"), "after");
        fs::rename(repo.join("nested"), repo.join("saved")).unwrap();
        symlink(&outside, repo.join("nested")).unwrap();
        let done = lab.undo("chat", &id);
        assert_eq!(done.left, [("nested/file".to_string(), CHANGED.to_string())]);
        assert_eq!(fs::read_to_string(outside.join("file")).unwrap(), "after");
        assert_eq!(fs::read_link(repo.join("link")).unwrap(), Path::new("run"));
        assert_eq!(fs::metadata(repo.join("run")).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(lab.text("becomes-folder"), "file");
    }

    #[test]
    fn files_that_were_there_before_are_not_taken_for_new_ones() {
        let lab = Lab::new();
        let repo = &lab.repo;
        put(repo.join(".gitignore"), "private\n");
        commit(repo);
        put(repo.join("private/keys"), "mine");
        put(repo.join("private/touched"), "mine");
        std::thread::sleep(Duration::from_millis(1200));
        let id = lab.start("chat");
        put(repo.join(".gitignore"), "");
        put(repo.join("private/touched"), "agent");
        put(repo.join("made"), "agent");
        let point = lab.finish("chat", &id);
        assert_eq!(kinds(&point), [(".gitignore", true, true), ("made", false, true)]);
        lab.undo("chat", &id);
        assert_eq!((lab.text("private/keys"), lab.text("private/touched")), ("mine".into(), "agent".into()));
        assert_eq!((lab.text("made"), lab.text(".gitignore")), ("missing".into(), "private\n".into()));
    }

    #[test]
    fn chats_working_at_the_same_time_do_not_undo_each_other() {
        let lab = Lab::new();
        let repo = &lab.repo;
        put(repo.join("a"), "0");
        commit(repo);
        let one = lab.start("one");
        let two = lab.start("two");
        put(repo.join("a"), "one");
        put(repo.join("b"), "two");
        lab.finish("one", &one);
        assert_eq!(lab.rewind("one", &[&one], None).unwrap_err(), BUSY);
        assert_eq!(lab.rewind("two", &[&one], None).unwrap_err(), GONE);
        put(repo.join("c"), "two");
        lab.finish("two", &two);
        let done = lab.undo("two", &two);
        assert_eq!(done.files, ["c"]);
        assert_eq!(done.left.iter().map(|l| l.1.as_str()).collect::<Vec<_>>(), [SHARED, SHARED]);
        assert_eq!(lab.rewind("one", &[&one], Some("a")).unwrap().files, ["a"]);
        assert_eq!((lab.text("a"), lab.text("b")), ("0".into(), "two".into()));
        lab.start("one");
        assert_eq!(lab.rewind("one", &[&one], Some("b")).unwrap_err(), RUNNING);
    }

    #[test]
    fn folder_programs_large_files_and_other_folders_are_left_out() {
        let lab = Lab::new();
        let repo = &lab.repo;
        put(repo.join(".gitattributes"), "*.locked filter=lock\n*.txt text eol=crlf\n");
        put(repo.join("sub/key.locked"), "0");
        put(repo.join("sub/note.txt"), "one\r\ntwo\r\n");
        put(repo.join("outside"), "0");
        commit(repo);
        put(repo.join("sub/large"), vec![b'x'; FILE_LIMIT as usize + 1]);
        put(repo.join("sub/kept-large"), vec![b'x'; FILE_LIMIT as usize + 1]);
        sh(repo, &["config", "filter.lock.clean", "touch ran; cat"]);
        sh(repo, &["config", "filter.lock.smudge", "touch ran; cat"]);
        let sub = repo.join("sub");
        std::thread::sleep(Duration::from_millis(1200));
        let id = begin(&lab.base, "chat", &sub, "", 60).unwrap().remove(0).id;
        put(sub.join("key.locked"), "1");
        put(sub.join("note.txt"), "three\r\n");
        put(sub.join("large"), "small now");
        put(repo.join("outside"), "1");
        let point = lab.finish("chat", &id);
        assert_eq!(kinds(&point), [("note.txt", true, true)]);
        assert_eq!(point.skipped, 2);
        assert_eq!(lab.undo("chat", &id).files, ["note.txt"]);
        assert_eq!(lab.text("sub/note.txt"), "one\r\ntwo\r\n");
        assert_eq!((lab.text("sub/large"), lab.text("outside")), ("small now".into(), "1".into()));
        assert!(!sub.join("ran").exists() && !repo.join("ran").exists());
        let id = begin(&lab.base, "other", &sub, "", 60).unwrap().remove(0).id;
        assert!(turns(&lab.base, "other").is_empty());
        lab.finish("other", &id);
        assert!(turns(&lab.base, "other").is_empty());
        let id = begin(&lab.base, "other", &sub, "", 60).unwrap().remove(0).id;
        fs::remove_file(sub.join("kept-large")).unwrap();
        lab.finish("other", &id);
        assert_eq!((turns(&lab.base, "other")[0].count, turns(&lab.base, "other")[0].skipped), (0, 1));
    }

    #[test]
    fn folders_without_git_and_ignored_folders_have_no_undo() {
        let lab = Lab::new();
        let plain = lab.dir.path().join("plain");
        fs::create_dir(&plain).unwrap();
        let why = |cwd: &Path| begin(&lab.base, "chat", cwd, "", 60).map(|p| p.len()).unwrap_err();
        assert_eq!(why(&plain), NOT_GIT);
        put(lab.repo.join(".gitignore"), "build\n");
        put(lab.repo.join("build/x"), "x");
        assert_eq!(why(&lab.repo.join("build")), IGNORED);
        assert!(begin(&lab.base, "../chat", &lab.repo, "", 60).is_err());
        assert_eq!(begin(&lab.base, "chat", &lab.repo, "", 0).map(|p| p.len()).unwrap_err(), SLOW);
        assert!(points(&lab.base, "chat").is_empty());
        let id = lab.start("chat");
        put(lab.repo.join("first"), "in a repository without commits");
        assert_eq!(lab.finish("chat", &id).files.len(), 1);
        assert_eq!(lab.undo("chat", &id).files, ["first"]);
    }

    #[test]
    fn undo_survives_a_restart_and_git_cleanup_and_old_points_are_removed() {
        let lab = Lab::new();
        let repo = &lab.repo;
        put(repo.join("a"), "0");
        commit(repo);
        let id = lab.start("chat");
        let dir = lab.base.join("chat").join(&id);
        let mut open = read(&dir).unwrap();
        open.app = "an earlier run".into();
        write(&dir, &open).unwrap();
        put(repo.join("a"), "1");
        assert!(lab.finish("chat", &id).late);
        sh(repo, &["reflog", "expire", "--expire=now", "--all"]);
        sh(repo, &["checkout", "-q", "--orphan", "fresh"]);
        commit(repo);
        sh(repo, &["gc", "-q", "--prune=now"]);
        assert_eq!(lab.undo("chat", &id).files, ["a"]);
        assert_eq!(lab.text("a"), "0");
        let chats = lab.dir.path().join("chats");
        put(chats.join("chat.json"), "{}");
        for turn in 0..KEEP_TURNS + 3 {
            let mut point = read(&dir).unwrap();
            point.id = format!("turn-{turn}");
            point.turn = point.id.clone();
            point.at += 10 + turn as u64;
            let next = lab.base.join("chat").join(&point.id);
            put(next.join("objects/data"), vec![b'x'; 5000]);
            write(&next, &point).unwrap();
        }
        let old = lab.start("removed");
        lab.finish("removed", &old);
        let dir = lab.base.join("removed").join(&old);
        write(&dir, &Point { at: 5, ..read(&dir).unwrap() }).unwrap();
        let (crashed, starting) = (lab.base.join("chat/crashed"), lab.base.join("chat/starting"));
        put(crashed.join("index"), "x");
        put(starting.join("index"), "x");
        fs::File::open(&crashed).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(5)).unwrap();
        clean(&lab.base, &chats, STORE_LIMIT);
        assert_eq!(points(&lab.base, "chat").len(), KEEP_TURNS);
        assert!(!crashed.exists() && starting.exists());
        assert!(!lab.base.join("removed").exists());
        clean(&lab.base, &chats, size(&lab.base) / 2);
        let left = points(&lab.base, "chat");
        assert!(!left.is_empty() && left.len() <= KEEP_TURNS / 2 + 1, "{}", left.len());
        assert_eq!(left.last().unwrap().title, "a request");
    }

    #[test]
    fn a_turn_in_several_repositories_goes_back_in_one_step() {
        let lab = Lab::new();
        let bench = lab.dir.path().canonicalize().unwrap().join("bench");
        let app = |name: &str| bench.join("apps").join(name);
        for name in ["one", "two", "three"] {
            put(app(name).join("file"), "0");
            put(app(name).join("gone"), "old");
            sh(&app(name), &["init", "-q"]);
            commit(&app(name));
        }
        put(bench.join("sites/config"), "0");
        let run = |chat: &str, cwd: &Path, work: &dyn Fn()| {
            let id = begin(&lab.base, chat, cwd, "a request", 60).unwrap()[0].turn.clone();
            work();
            end(&lab.base, chat, &id, 60).unwrap();
            id
        };
        let first = run("chat", &bench, &|| {
            put(app("one").join("file"), "1");
            put(app("two").join("file"), "1");
            fs::remove_file(app("two").join("gone")).unwrap();
            put(bench.join("sites/config"), "1");
        });
        let list = turns(&lab.base, "chat");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].files.iter().map(|f| (f.path.as_str(), f.repo.as_str(), f.kind)).collect::<Vec<_>>(), [
            ("apps/one/file", "apps/one", "changed"), ("apps/two/file", "apps/two", "changed"), ("apps/two/gone", "apps/two", "deleted"),
        ]);
        assert_eq!(points(&lab.base, "chat").len(), 2);
        assert_eq!(contents(&lab.base, "chat", &first, "apps/two/file").unwrap(), Some(("0".into(), "1".into())));
        let second = run("chat", &bench, &|| put(app("three").join("file"), "2"));
        let empty = run("chat", &bench, &|| {});
        assert_eq!((turns(&lab.base, "chat").len(), points(&lab.base, "chat").len()), (2, 4));
        put(app("two").join("file"), "mine");
        let back = |ids: &[&String]| restore(&lab.base, "chat", since(points(&lab.base, "chat"), &ids.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap(), None);
        let other = begin(&lab.base, "other", &app("three"), "", 60).unwrap()[0].turn.clone();
        assert_eq!(back(&[&first, &second, &empty]).unwrap_err(), BUSY);
        assert_eq!(fs::read_to_string(app("one").join("file")).unwrap(), "1");
        end(&lab.base, "other", &other, 60).unwrap();
        let done = back(&[&first, &second, &empty]).unwrap();
        assert_eq!(done.files, ["apps/one/file", "apps/two/gone", "apps/three/file"]);
        assert_eq!(done.left, [("apps/two/file".to_string(), CHANGED.to_string())]);
        let step = turns(&lab.base, "chat").remove(0);
        assert!(step.restore && step.count == 3);
        assert_eq!(restore(&lab.base, "chat", turn(&lab.base, "chat", &step.id).unwrap(), Some("apps/three/file")).unwrap().files, ["apps/three/file"]);
        assert_eq!(fs::read_to_string(app("three").join("file")).unwrap(), "2");
        assert_eq!(restore(&lab.base, "chat", turn(&lab.base, "chat", &step.id).unwrap(), None).unwrap().files.len(), 2);
        assert_eq!(fs::read_to_string(app("one").join("file")).unwrap(), "1");
        assert!(!app("two").join("gone").exists());
        fs::remove_dir_all(app("three").join(".git")).unwrap();
        put(app("one").join("file"), "0");
        assert!(restore(&lab.base, "chat", turn(&lab.base, "chat", &second).unwrap(), None).is_err());
        assert_eq!(fs::read_to_string(app("three").join("file")).unwrap(), "2");
    }

    #[test]
    fn a_repository_that_cannot_be_read_after_a_turn_is_named() {
        let lab = Lab::new();
        let bench = lab.dir.path().canonicalize().unwrap().join("bench");
        for name in ["one", "two"] {
            put(bench.join(name).join("file"), "0");
            sh(&bench.join(name), &["init", "-q"]);
            commit(&bench.join(name));
        }
        let id = begin(&lab.base, "chat", &bench, "", 60).unwrap()[0].turn.clone();
        put(bench.join("one/file"), "1");
        fs::remove_dir_all(bench.join("two")).unwrap();
        end(&lab.base, "chat", &id, 60).unwrap();
        let list = turns(&lab.base, "chat");
        assert_eq!((list[0].count, list[0].lost.as_slice()), (1, &["two".to_string()][..]));
        assert_eq!(restore(&lab.base, "chat", turn(&lab.base, "chat", &id).unwrap(), None).unwrap().files, ["one/file"]);
    }

    #[test]
    fn a_message_sent_while_files_go_back_waits_for_them() {
        let lab = Lab::new();
        let repo = &lab.repo;
        for n in 0..150 { put(repo.join(format!("f{n}")), "0"); }
        commit(repo);
        let id = lab.start("chat");
        for n in 0..150 { put(repo.join(format!("f{n}")), "1"); }
        lab.finish("chat", &id);
        let next = std::thread::scope(|scope| {
            let undo = scope.spawn(|| lab.undo("chat", &id));
            while lab.text("f0") != "0" { std::thread::sleep(Duration::from_millis(1)); }
            let next = lab.start("chat");
            assert_eq!(undo.join().unwrap().files.len(), 150);
            next
        });
        assert!(lab.finish("chat", &next).files.is_empty());
        assert!(turns(&lab.base, "chat")[0].restore);
    }

    #[test]
    fn only_the_same_folder_or_chat_waits_for_an_undo() {
        let (send, got) = mpsc::channel();
        let undo = hold("one", Path::new("/hold-test/a"), true);
        let _other = hold("two", Path::new("/hold-test/b"), false);
        std::thread::scope(|scope| {
            for (chat, root) in [("one", "/hold-test/c"), ("three", "/hold-test/a/sub"), ("four", "/hold-test")] {
                let send = send.clone();
                scope.spawn(move || { let _held = hold(chat, Path::new(root), false); send.send(()).unwrap(); });
            }
            assert!(got.recv_timeout(Duration::from_millis(200)).is_err());
            drop(undo);
            for _ in 0..3 { got.recv_timeout(Duration::from_secs(5)).unwrap(); }
        });
    }

    #[test]
    fn line_endings_come_back_when_their_rules_do() {
        let lab = Lab::new();
        put(lab.repo.join("a/.gitattributes"), "*.txt text eol=crlf\n");
        put(lab.repo.join("a/1.txt"), "one\r\n");
        put(lab.repo.join("a/2.txt"), "two\r\n");
        commit(&lab.repo);
        let id = lab.start("chat");
        fs::remove_dir_all(lab.repo.join("a")).unwrap();
        put(lab.repo.join("a"), "a file now");
        lab.finish("chat", &id);
        assert_eq!(lab.undo("chat", &id).files.len(), 4);
        assert_eq!((lab.text("a/1.txt"), lab.text("a/2.txt")), ("one\r\n".into(), "two\r\n".into()));
    }

    #[test]
    #[ignore]
    fn measure() {
        let repo = PathBuf::from(std::env::var("ALTER_MEASURE").unwrap()).canonicalize().unwrap();
        let base = tempfile::tempdir().unwrap();
        for _ in 0..5 {
            let clock = Instant::now();
            let id = begin(base.path(), "chat", &repo, "", QUICK_SECS).unwrap().remove(0).turn;
            let first = clock.elapsed();
            fs::write(crate::repos::find(&repo).unwrap().repos[0].folder.join("alter-measure"), "x").unwrap();
            let clock = Instant::now();
            let points = end(base.path(), "chat", &id, 60).unwrap();
            eprintln!("start {first:?} finish {:?} files {} disk {} KB", clock.elapsed(), points.iter().map(|p| p.files.len()).sum::<usize>(), size(base.path()) / 1024);
            fs::remove_file(crate::repos::find(&repo).unwrap().repos[0].folder.join("alter-measure")).unwrap();
        }
    }
}
