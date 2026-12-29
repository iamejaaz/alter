use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path};
use std::process::Stdio;

const LIMIT: u64 = 512 * 1024;
const LIST_LIMIT: u64 = 16 * 1024 * 1024;
const UNREADABLE: &str = "Could not read changes. Check that this is a Git working folder.";

pub(super) fn folder_filters(cwd: &Path) -> Result<Vec<String>, String> {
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
    output(cwd, args, LIMIT, "This change is too large for a preview (512 KB).")
}

fn listed(cwd: &Path, args: &[&str]) -> Result<Vec<String>, String> {
    output(cwd, args, LIST_LIMIT, "This folder has too many changed files to list.").map(names)
}

fn output(cwd: &Path, args: &[&str], limit: u64, too_large: &str) -> Result<Vec<u8>, String> {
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
        .take(limit + 1)
        .read_to_end(&mut bytes);
    if read.is_err() || bytes.len() > limit as usize {
        let _ = child.kill();
        let _ = child.wait();
        return Err(too_large.into());
    }
    if !child.wait().map_err(|e| e.to_string())?.success() {
        return Err(UNREADABLE.into());
    }
    Ok(bytes)
}

#[derive(Default, serde::Serialize)]
pub struct Changes {
    files: Vec<String>,
    file: Option<String>,
    patch: String,
    repos: Vec<Group>,
    cut: bool,
}

#[derive(serde::Serialize)]
pub struct Group {
    name: String,
    count: usize,
    base: Option<String>,
    error: Option<String>,
}

#[derive(Clone, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    Branch,
    Turn { chat: String, id: String },
}

struct List {
    files: Vec<String>,
    new: HashSet<String>,
    since: Option<Base>,
}

const DIFF: [&str; 8] = [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--ignore-submodules=dirty",
    "--submodule=short",
    "--relative",
];

fn names(data: Vec<u8>) -> Vec<String> {
    data.split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .filter_map(|s| std::str::from_utf8(s).ok().map(str::to_owned))
        .collect()
}

fn compared<'a>(since: &'a Option<Base>, rest: &[&'a str]) -> Vec<&'a str> {
    let base = since.as_ref().map(|b| b.sha.as_str());
    DIFF.iter().copied().chain(base).chain(rest.iter().copied()).collect()
}

fn list(cwd: &Path, branch: bool) -> Result<List, String> {
    let committed = git(cwd, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let since = match (branch, committed) {
        (true, true) => Some(base(cwd)?),
        (true, false) => return Err("There are no commits yet.".into()),
        (false, true) => Some(Base { name: "HEAD".into(), sha: "HEAD".into() }),
        (false, false) => None,
    };
    let mut files = listed(cwd, &compared(&since, &["--name-only", "-z", "--", "."]))?;
    let mut new = listed(cwd, &["ls-files", "--others", "--exclude-standard", "-z", "--", "."])?;
    if !committed {
        new.extend(listed(cwd, &["ls-files", "--cached", "-z", "--", "."])?);
    }
    files.extend(new.iter().cloned());
    files.sort();
    files.dedup();
    Ok(List { files, new: new.into_iter().collect(), since })
}

fn patch(cwd: &Path, list: &List, name: &str, hide_space: bool) -> String {
    if list.new.contains(name) {
        return preview_new(cwd, name).unwrap_or_else(|| "New file unavailable, binary or larger than 512 KB.".into());
    }
    let rest = ["-w", "--", name];
    match git(cwd, &compared(&list.since, if hide_space { &rest } else { &rest[1..] })) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(error) => error,
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Base {
    pub name: String,
    pub sha: String,
}

fn line(cwd: &Path, args: &[&str]) -> Option<String> {
    let text = String::from_utf8(git(cwd, args).ok()?).ok()?.trim().to_owned();
    (!text.is_empty()).then_some(text)
}

pub(super) fn default_branches(cwd: &Path) -> Vec<String> {
    let patterns: Vec<String> = ["refs/remotes/*/", "refs/heads/"]
        .iter()
        .flat_map(|root| ["HEAD", "main", "master", "develop"].map(|name| format!("{root}{name}")))
        .collect();
    let mut args = vec!["for-each-ref", "--format=%(refname)|%(symref)|"];
    args.extend(patterns.iter().map(String::as_str));
    let text = line(cwd, &args).unwrap_or_default();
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

fn short(name: &str) -> String {
    name.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/").to_owned()
}

fn base(cwd: &Path) -> Result<Base, String> {
    let current = line(cwd, &["symbolic-ref", "-q", "HEAD"]);
    let own = current.as_deref().map(short);
    let since = |name: &str| line(cwd, &["merge-base", "HEAD", name]).map(|sha| Base { name: short(name), sha });
    let ahead = |found: &Base| line(cwd, &["rev-list", "--count", &format!("{}..HEAD", found.sha)])?.parse::<usize>().ok();
    if let Some((name, found)) = crate::worktree::started_from(cwd).and_then(|name| since(&name).map(|found| (name, found))) {
        let remote = line(cwd, &["for-each-ref", "--format=%(upstream)", &name]).and_then(|name| since(&name));
        let closer = remote.filter(|remote| ahead(remote).is_some_and(|own| own > 0 && ahead(&found).is_some_and(|all| own < all)));
        return Ok(closer.unwrap_or(found));
    }
    let mut candidates = default_branches(cwd);
    let upstream = line(cwd, &["rev-parse", "--symbolic-full-name", "@{upstream}"]);
    candidates.extend(upstream.filter(|name| own.as_ref().is_some_and(|own| !name.ends_with(&format!("/{own}")))));
    candidates
        .iter()
        .filter(|name| Some(*name) != current.as_ref())
        .filter_map(|name| {
            let found = since(name)?;
            Some((ahead(&found)?, found))
        })
        .min_by_key(|(count, _)| *count)
        .map(|(_, found)| found)
        .ok_or_else(|| "Alter found no main branch to compare with.".into())
}

fn review(cwd: &Path, selected: Option<&str>, scope: Option<&[String]>, source: Option<&Source>, hide_space: bool) -> Result<Changes, String> {
    let wanted = |file: &str| scope.is_none_or(|paths| paths.iter().any(|p| p == file));
    let pick = |files: &[String]| {
        let first = || if scope.is_none() { files.first() } else { None };
        selected.and_then(|name| files.iter().find(|f| *f == name)).or_else(first).cloned()
    };
    if let Some(Source::Turn { chat, id }) = source {
        let (found, repos) = crate::checkpoint::turn_files(chat, id)?;
        let files: Vec<String> = found.into_iter().filter(|f| wanted(f)).collect();
        let file = pick(&files);
        let patch = file.as_deref().map(|name| crate::checkpoint::turn_patch(chat, id, name, hide_space)).transpose()?.unwrap_or_default();
        let repos = repos.into_iter().map(|(name, count)| Group { name, count, base: None, error: None }).collect();
        return Ok(Changes { files, file, patch, repos, cut: false });
    }
    let found = crate::repos::find(cwd)?;
    if found.repos.is_empty() {
        return Err(UNREADABLE.into());
    }
    let inner: HashSet<String> = found.repos.iter().map(|r| format!("{}/", r.name)).collect();
    let owner = |file: &str| {
        let holds = |r: &&crate::repos::Repo| r.name.is_empty() || file.strip_prefix(&r.name).is_some_and(|rest| rest.starts_with('/'));
        found.repos.iter().filter(holds).max_by_key(|r| r.name.len())
    };
    let used: Vec<_> = found.repos.iter().filter(|r| scope.is_none_or(|paths| paths.iter().any(|p| owner(p) == Some(*r)))).collect();
    let branch = matches!(source, Some(Source::Branch));
    let mut lists = crate::repos::each(&used, |repo| list(&repo.folder, branch));
    if let [Err(_)] = lists.as_slice() {
        return Err(lists.remove(0).err().unwrap());
    }
    let mut changes = Changes { cut: found.cut, ..Changes::default() };
    for (repo, list) in used.iter().zip(&lists) {
        let mut files: Vec<String> = list.iter().flat_map(|l| &l.files).map(|f| crate::repos::joined(&repo.name, f)).collect();
        files.retain(|f| wanted(f) && !inner.contains(f));
        changes.repos.push(Group {
            name: repo.name.clone(),
            count: files.len(),
            base: list.as_ref().ok().filter(|_| branch).and_then(|l| Some(l.since.as_ref()?.name.clone())),
            error: list.as_ref().err().cloned(),
        });
        changes.files.append(&mut files);
    }
    changes.file = pick(&changes.files);
    if let Some(name) = &changes.file {
        let shown = used.iter().zip(&lists).filter_map(|(repo, list)| {
            let own = if repo.name.is_empty() { name } else { name.strip_prefix(&repo.name)?.strip_prefix('/')? };
            let list = list.as_ref().ok()?;
            list.files.iter().any(|f| f == own).then(|| patch(&repo.folder, list, own, hide_space))
        });
        changes.patch = shown.last().unwrap_or_default();
    }
    Ok(changes)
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
pub async fn project_diff(cwd: String, file: Option<String>, scope: Option<Vec<String>>, source: Option<Source>, fresh: Option<bool>, hide_space: Option<bool>) -> Result<Changes, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cwd = Path::new(&cwd);
        if fresh == Some(true) {
            crate::repos::forget(cwd);
        }
        review(cwd, file.as_deref(), scope.as_deref(), source.as_ref(), hide_space.unwrap_or(false))
    })
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
fn changes(cwd: &Path, selected: Option<&str>, scope: Option<&[String]>) -> Result<Changes, String> {
    review(cwd, selected, scope, None, false)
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
    let spaces = review(&dir, Some("first file"), None, None, true).unwrap();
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
    assert_eq!(review.files, ["nested", "nested/file"]);
    assert_eq!(review.repos.iter().map(|r| r.count).collect::<Vec<_>>(), [1, 1]);
    assert!(review.patch.contains("+Subproject commit"));
    assert!(!ran.exists());
}

#[test]
fn a_folder_with_several_repositories_is_reviewed_by_repository() {
    let root = tempfile::tempdir().unwrap();
    let bench = root.path();
    let commit = ["-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--no-gpg-sign", "-qam", "saved"];
    for name in ["apps/one", "apps/two", "apps/three"] {
        let repo = bench.join(name);
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        std::fs::write(repo.join("file"), "old\n").unwrap();
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &commit).unwrap();
    }
    std::fs::write(bench.join("apps/one/file"), "one\n").unwrap();
    std::fs::write(bench.join("apps/two/new"), "two\n").unwrap();
    let all = changes(bench, None, None).unwrap();
    assert_eq!(all.files, ["apps/one/file", "apps/two/new"]);
    assert_eq!(all.repos.iter().map(|r| (r.name.as_str(), r.count)).collect::<Vec<_>>(), [("apps/one", 1), ("apps/three", 0), ("apps/two", 1)]);
    assert!(all.patch.contains("-old\n+one"));
    let scope = ["apps/two/new".to_string()];
    let one = changes(bench, Some("apps/two/new"), Some(&scope)).unwrap();
    assert_eq!((one.repos.len(), one.patch.as_str()), (1, "@@ -0,0 +1,1 @@\n+two\n"));
    std::fs::write(bench.join("apps/three/.git/HEAD"), "broken").unwrap();
    let some = changes(bench, None, None).unwrap();
    assert_eq!(some.files.len(), 2);
    assert!(some.repos[1].error.is_some());
    assert!(changes(&bench.join("apps"), Some("one/file"), None).unwrap().patch.contains("+one"));
    let plain = root.path().join("sites");
    std::fs::create_dir(&plain).unwrap();
    assert!(changes(&plain, None, None).is_err());
}

#[test]
fn a_branch_is_compared_with_the_closest_main_branch() {
    let root = tempfile::tempdir().unwrap();
    let (remote, repo) = (root.path().join("remote"), root.path().join("repo"));
    std::fs::create_dir(&remote).unwrap();
    let save = |cwd: &Path, file: &str, text: &str| {
        std::fs::write(cwd.join(file), text).unwrap();
        git(cwd, &["add", "."]).unwrap();
        git(cwd, &["-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "--no-gpg-sign", "-qm", file]).unwrap();
    };
    git(&remote, &["init", "-q", "-b", "develop"]).unwrap();
    assert!(review(&remote, None, None, Some(&Source::Branch), false).is_err());
    save(&remote, "a", "a\n");
    assert!(review(&remote, None, None, Some(&Source::Branch), false).is_err());
    git(root.path(), &["clone", "-q", "remote", "repo"]).unwrap();
    git(&repo, &["remote", "add", "fork", "../fork"]).unwrap();
    git(&repo, &["update-ref", "refs/remotes/fork/develop", "HEAD"]).unwrap();
    save(&remote, "b", "b\n");
    git(&repo, &["fetch", "-q", "origin"]).unwrap();
    git(&repo, &["switch", "-q", "--no-track", "-c", "fix/one", "origin/develop"]).unwrap();
    save(&repo, "c", "c\n");
    std::fs::write(repo.join("a"), "changed\n").unwrap();
    std::fs::write(repo.join("d"), "d\n").unwrap();
    let whole = review(&repo, Some("c"), None, Some(&Source::Branch), false).unwrap();
    assert_eq!(whole.files, ["a", "c", "d"]);
    assert_eq!(whole.repos[0].base.as_deref(), Some("origin/develop"));
    assert!(whole.patch.contains("+c"));
    assert_eq!(changes(&repo, None, None).unwrap().files, ["a", "d"]);
    std::fs::write(repo.join(".git/alter.json"), r#"{"base":"refs/heads/develop"}"#).unwrap();
    assert_eq!(base(&repo).unwrap().name, "origin/develop");
    git(&repo, &["update-ref", "refs/remotes/origin/develop", "HEAD"]).unwrap();
    assert_eq!(base(&repo).unwrap().name, "develop");
}
