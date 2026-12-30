use crate::worktree::{blocking, command, git, record, store, NO_HOOKS};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};

const UNFINISHED: [&str; 6] = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"];

static REMOVING: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
pub struct Entry {
    path: PathBuf,
    branch: String,
    repo: Option<PathBuf>,
}

#[derive(Debug, Default, Serialize)]
pub struct State {
    path: PathBuf,
    branch: String,
    keeps_branch: bool,
    changes: usize,
    commits: usize,
    ignored: Vec<String>,
    problem: Option<String>,
    #[serde(skip)]
    head: String,
}

fn read(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let filters = crate::worktree::folder_filters(cwd)?;
    let mut cmd = command(cwd);
    cmd.env("GIT_CONFIG_COUNT", filters.len().to_string()).env("GIT_OPTIONAL_LOCKS", "0");
    for (index, key) in filters.iter().enumerate() {
        cmd.env(format!("GIT_CONFIG_KEY_{index}"), key).env(format!("GIT_CONFIG_VALUE_{index}"), "");
    }
    let out = crate::run_within(cmd.args(NO_HOOKS).args(args).stdin(Stdio::null()), 60).map_err(|e| e.to_string())?;
    if !out.status.success() {
        let text = String::from_utf8_lossy(&out.stderr);
        return Err(text.trim().lines().last().unwrap_or("Git took too long.").to_owned());
    }
    Ok(out.stdout)
}

fn main_repo(path: &Path) -> Result<PathBuf, String> {
    let dir = PathBuf::from(git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?);
    let own = PathBuf::from(git(path, &["rev-parse", "--path-format=absolute", "--git-dir"])?);
    if own == dir {
        return Err("This folder is not a Git worktree.".into());
    }
    Ok(if dir.file_name().is_some_and(|n| n == ".git") { dir.parent().unwrap_or(&dir).to_owned() } else { dir })
}

fn worktree(root: &Path, path: &Path) -> Result<PathBuf, String> {
    const OTHER: &str = "Alter removes only the worktrees it made.";
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let path = path.canonicalize().map_err(|_| "This worktree is already gone.")?;
    let top = path.ancestors().find(|p| p.parent().and_then(Path::parent) == Some(root.as_path())).ok_or(OTHER)?.to_owned();
    if !top.join(".git").is_file() {
        return Err(OTHER.into());
    }
    let shown = git(&top, &["rev-parse", "--show-toplevel"]).map_err(|_| "The repository of this worktree was moved or deleted.")?;
    if Path::new(&shown).canonicalize().ok().as_ref() != Some(&top) {
        return Err(OTHER.into());
    }
    main_repo(&top)?;
    Ok(top)
}

fn inspect(path: &Path) -> Result<State, String> {
    let branch = git(path, &["branch", "--show-current"])?;
    let head = git(path, &["rev-parse", "--verify", "HEAD"])?;
    let mut state = State { path: path.to_owned(), branch, head, ..State::default() };
    let status = read(path, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"])?;
    for line in status.split(|b| *b == 0).filter(|l| l.len() > 3) {
        let name = String::from_utf8_lossy(&line[3..]).into_owned();
        if line.starts_with(b"!!") { state.ignored.push(name) } else { state.changes += 1 }
    }
    let marked = read(path, &["ls-files", "-v", "-z"])?;
    state.changes += marked
        .split(|b| *b == 0)
        .filter(|l| l.len() > 2)
        .filter(|l| l[0].is_ascii_lowercase() || (l[0] == b'S' && path.join(String::from_utf8_lossy(&l[2..]).as_ref()).symlink_metadata().is_ok()))
        .count();
    let own = format!("--exclude={}", state.branch);
    let count = if state.branch.is_empty() {
        git(path, &["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes", "--tags"])?
    } else {
        git(path, &["rev-list", "--count", "HEAD", "--not", &own, "--branches", "--remotes", "--tags"])?
    };
    state.commits = count.parse().map_err(|_| "Could not read the commits.")?;
    state.keeps_branch = !state.branch.is_empty() && (state.commits > 0 || record(path).branch != state.branch);
    let pending = UNFINISHED.iter().any(|name| git(path, &["rev-parse", "--git-path", name]).is_ok_and(|file| path.join(file).exists()));
    let inner = crate::repos::below(path, &crate::repos::Limits { depth: 6, folders: 20_000, time: Duration::from_secs(5), hidden: true });
    let submodules = git(path, &["rev-parse", "--git-path", "modules"]).is_ok_and(|dir| path.join(dir).exists());
    let locked = git(path, &["rev-parse", "--git-path", "locked"]).is_ok_and(|file| path.join(file).exists());
    state.problem = if state.changes > 0 {
        None
    } else if pending {
        Some("A merge or rebase is not finished here.".into())
    } else if state.branch.is_empty() && state.commits > 0 {
        Some("It has commits that are on no branch.".into())
    } else if submodules {
        Some("It has submodules, and Git does not remove such a worktree by itself. You can remove it in a terminal with git worktree remove --force.".into())
    } else if !inner.repos.is_empty() {
        Some("It has another Git repository inside.".into())
    } else if inner.cut {
        Some("It has too many folders to check.".into())
    } else if locked {
        Some("Git has locked this worktree.".into())
    } else {
        None
    };
    state.ignored.sort_by_cached_key(|name| (name.ends_with(".pyc") || name.split('/').any(crate::repos::heavy), name.clone()));
    state.ignored.truncate(200);
    Ok(state)
}

#[derive(Debug, Serialize)]
pub struct Removed {
    branch: Option<String>,
}

fn remove(root: &Path, path: &Path) -> Result<Removed, String> {
    let _one = REMOVING.lock().unwrap_or_else(|e| e.into_inner());
    let path = worktree(root, path)?;
    let repo = main_repo(&path)?;
    let state = inspect(&path)?;
    if state.changes > 0 {
        return Err("This worktree has changes that are not committed, so it stays.".into());
    }
    if let Some(problem) = state.problem {
        return Err(format!("{problem} The worktree stays."));
    }
    git(&repo, &["worktree", "remove", path.to_str().ok_or("Invalid worktree path")?])?;
    if state.keeps_branch || state.branch.is_empty() {
        return Ok(Removed { branch: Some(state.branch).filter(|b| !b.is_empty()) });
    }
    let name = format!("refs/heads/{}", state.branch);
    let used = git(&repo, &["for-each-ref", "--format=%(worktreepath)", &name]).map_or(true, |text| !text.is_empty());
    if used || git(&repo, &["update-ref", "-d", &name, &state.head]).is_err() {
        return Ok(Removed { branch: Some(state.branch) });
    }
    let _ = git(&repo, &["config", "--local", "--remove-section", &format!("branch.{}", state.branch)]);
    Ok(Removed { branch: None })
}

fn all(root: &Path) -> Vec<Entry> {
    let groups = std::fs::read_dir(root).into_iter().flatten().flatten().map(|e| e.path());
    let mut paths: Vec<_> = groups.flat_map(|dir| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())).filter(|p| p.join(".git").is_file()).collect();
    paths.sort();
    crate::repos::each(&paths, |path| Entry {
        branch: git(path, &["branch", "--show-current"]).unwrap_or_default(),
        repo: main_repo(path).ok(),
        path: path.clone(),
    })
}

fn size(dir: &Path) -> u64 {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries.map(|e| match e.metadata() {
        Ok(m) if m.is_dir() => size(&e.path()),
        Ok(m) => m.len(),
        Err(_) => 0,
    }).sum()
}

#[tauri::command]
pub async fn worktree_list() -> Result<Vec<Entry>, String> {
    blocking(|| Ok(all(&store()))).await
}

#[tauri::command]
pub async fn worktree_state(path: String) -> Result<State, String> {
    blocking(move || {
        let top = worktree(&store(), Path::new(&path))?;
        let state = inspect(&top)?;
        let root = store().canonicalize().map_err(|e| e.to_string())?;
        Ok(State { path: store().join(top.strip_prefix(root).map_err(|e| e.to_string())?), ..state })
    })
    .await
}

#[tauri::command]
pub async fn worktree_size(path: String) -> Result<u64, String> {
    blocking(move || Ok(size(&worktree(&store(), Path::new(&path))?))).await
}

#[tauri::command]
pub async fn worktree_remove(path: String) -> Result<Removed, String> {
    blocking(move || remove(&store(), Path::new(&path))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worktree::{create, Start};
    use std::fs;

    const WHO: [&str; 4] = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

    fn commit(cwd: &Path, file: &str) {
        fs::write(cwd.join(file), file).unwrap();
        git(cwd, &["add", "-A"]).unwrap();
        git(cwd, &[&WHO[..], &["commit", "--no-gpg-sign", "-qm", file]].concat()).unwrap();
    }

    struct Lab {
        _dir: tempfile::TempDir,
        repo: PathBuf,
        root: PathBuf,
    }

    fn lab() -> Lab {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let (repo, root) = (base.join("repo"), base.join("worktrees"));
        fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        fs::write(repo.join(".gitignore"), "node_modules\n.env\ninner\n").unwrap();
        commit(&repo, "file");
        Lab { _dir: dir, repo, root }
    }

    impl Lab {
        fn tree(&self) -> (PathBuf, String) {
            let (path, branch) = create(&self.repo, &self.root, &Start::default()).unwrap();
            (PathBuf::from(path), branch)
        }

        fn branches(&self) -> usize {
            git(&self.repo, &["branch", "--list"]).unwrap().lines().count()
        }
    }

    #[test]
    fn unfinished_work_is_never_removed() {
        let lab = lab();
        let refuse = |path: &Path, why: &str| {
            let error = remove(&lab.root, path).unwrap_err();
            assert!(error.contains(why), "{error}");
            assert!(path.join("file").exists());
        };
        let (path, branch) = lab.tree();
        fs::write(path.join("file"), "edited").unwrap();
        refuse(&path, "not committed");
        git(&path, &["add", "file"]).unwrap();
        refuse(&path, "not committed");
        git(&path, &["reset", "-q", "--hard"]).unwrap();
        fs::write(path.join("draft"), "new").unwrap();
        git(&path, &["config", "status.showUntrackedFiles", "no"]).unwrap();
        refuse(&path, "not committed");
        fs::remove_file(path.join("draft")).unwrap();
        for flag in ["--assume-unchanged", "--skip-worktree"] {
            git(&path, &["update-index", flag, "file"]).unwrap();
            fs::write(path.join("file"), "hidden edit").unwrap();
            refuse(&path, "not committed");
            git(&path, &["update-index", &flag.replace("--", "--no-"), "file"]).unwrap();
            git(&path, &["checkout", "-q", "file"]).unwrap();
        }
        let inner = path.join("inner");
        fs::create_dir(&inner).unwrap();
        git(&inner, &["init", "-q"]).unwrap();
        refuse(&path, "another Git repository");
        fs::remove_dir_all(&inner).unwrap();
        git(&path, &["checkout", "-q", "--detach"]).unwrap();
        commit(&path, "loose");
        refuse(&path, "on no branch");
        git(&path, &["checkout", "-q", &branch]).unwrap();
        commit(&path, "mine");
        git(&path, &["checkout", "-q", "-b", "other", "main"]).unwrap();
        fs::write(path.join("mine"), "different").unwrap();
        git(&path, &["add", "mine"]).unwrap();
        git(&path, &[&WHO[..], &["commit", "--no-gpg-sign", "-qm", "clash"]].concat()).unwrap();
        assert!(git(&path, &[&WHO[..], &["merge", "-q", &branch]].concat()).is_err());
        refuse(&path, "not committed");
        git(&path, &["checkout", "-q", "HEAD", "--", "."]).unwrap();
        assert!(git(&path, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok());
        refuse(&path, "not finished");
        git(&path, &["merge", "--abort"]).unwrap();
        git(&lab.repo, &["worktree", "lock", path.to_str().unwrap()]).unwrap();
        refuse(&path, "locked");
        assert_eq!(remove(&lab.root, &lab.repo).unwrap_err(), "Alter removes only the worktrees it made.");
        let outside = lab.repo.parent().unwrap().join("outside");
        git(&lab.repo, &["worktree", "add", "-q", outside.to_str().unwrap()]).unwrap();
        assert!(remove(&lab.root, &outside).is_err() && outside.join("file").exists());
        assert!(remove(&lab.root, &lab.root).is_err() && lab.root.exists());
    }

    #[test]
    fn a_worktree_with_submodules_says_why_it_stays() {
        let lab = lab();
        let library = lab.repo.with_extension("library");
        fs::create_dir(&library).unwrap();
        git(&library, &["init", "-q"]).unwrap();
        commit(&library, "code");
        let allow = ["-c", "protocol.file.allow=always"];
        git(&lab.repo, &[&allow[..], &["submodule", "--quiet", "add", library.to_str().unwrap(), "vendor/lib"]].concat()).unwrap();
        commit(&lab.repo, "with library");
        let (path, _) = lab.tree();
        assert!(inspect(&path).unwrap().problem.is_none());
        git(&path, &[&allow[..], &["submodule", "--quiet", "update", "--init"]].concat()).unwrap();
        assert!(inspect(&path).unwrap().problem.unwrap().contains("submodules"));
        assert!(remove(&lab.root, &path).unwrap_err().contains("submodules"));
        let (path, _) = lab.tree();
        remove(&lab.root, &path).unwrap();
    }

    #[test]
    fn commits_that_are_only_here_keep_their_branch() {
        let lab = lab();
        let (path, branch) = lab.tree();
        fs::write(path.join(".env"), "x").unwrap();
        fs::create_dir(path.join("node_modules")).unwrap();
        fs::write(path.join("node_modules/a"), "x").unwrap();
        commit(&path, "mine");
        let state = inspect(&path).unwrap();
        assert_eq!((state.commits, state.keeps_branch, state.changes), (1, true, 0));
        assert_eq!(state.ignored, [".env", "node_modules/"]);
        let sha = git(&path, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(remove(&lab.root, &path).unwrap().branch.as_ref(), Some(&branch));
        assert!(!path.exists());
        assert_eq!(git(&lab.repo, &["rev-parse", &branch]).unwrap(), sha);

        let (path, branch) = lab.tree();
        commit(&path, "shared");
        git(&lab.repo, &["update-ref", "refs/remotes/origin/pushed", &git(&path, &["rev-parse", "HEAD"]).unwrap()]).unwrap();
        fs::create_dir(path.join("sub")).unwrap();
        assert_eq!(all(&lab.root).iter().map(|e| (e.branch.as_str(), e.repo.as_deref())).collect::<Vec<_>>(), [(branch.as_str(), Some(lab.repo.as_path()))]);
        assert!(size(&path) > 0);
        let before = lab.branches();
        assert_eq!(remove(&lab.root, &path.join("sub")).unwrap().branch, None);
        assert!(!path.exists());
        assert_eq!(lab.branches(), before - 1);

        let (path, _) = lab.tree();
        git(&path, &["switch", "-q", "-c", "chosen-later"]).unwrap();
        assert_eq!(remove(&lab.root, &path).unwrap().branch.as_deref(), Some("chosen-later"));
        assert!(git(&lab.repo, &["rev-parse", "chosen-later"]).is_ok());

        let (path, _) = lab.tree();
        fs::rename(&lab.repo, lab.repo.with_extension("moved")).unwrap();
        assert!(remove(&lab.root, &path).unwrap_err().contains("moved or deleted"));
        assert!(path.exists() && all(&lab.root)[0].repo.is_none());
    }
}
