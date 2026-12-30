use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

struct Editor {
    id: &'static str,
    name: &'static str,
    commands: &'static [&'static str],
    app: &'static str,
}

const EDITORS: [Editor; 3] = [
    Editor { id: "vscode", name: "VS Code", commands: &["code"], app: "Visual Studio Code.app/Contents/Resources/app/bin/code" },
    Editor { id: "cursor", name: "Cursor", commands: &["cursor"], app: "Cursor.app/Contents/Resources/app/bin/cursor" },
    Editor { id: "zed", name: "Zed", commands: &["zed", "zeditor"], app: "Zed.app/Contents/MacOS/cli" },
];

const GONE: &str = "This file is no longer there.";

fn program(editor: &Editor) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME").map(|h| Path::new(&h).join("Applications"));
        let found = [Some(PathBuf::from("/Applications")), home].into_iter().flatten().map(|dir| dir.join(editor.app)).find(|p| p.is_file());
        if found.is_some() {
            return found;
        }
    }
    editor.commands.iter().find_map(|name| crate::local_cli::find(name))
}

fn named(folder: &Path, file: &str) -> Result<PathBuf, String> {
    let mut name = file;
    while let Some(rest) = ["./", "a/", "b/", "/"].iter().find_map(|start| name.strip_prefix(start)) {
        name = rest;
    }
    let inner = crate::repos::find(folder)?.repos.into_iter().filter(|repo| !repo.name.is_empty());
    let mut found: Vec<String> = crate::mentions::listing(folder)
        .into_iter()
        .chain(inner.flat_map(|repo| crate::mentions::listing(&repo.folder).into_iter().map(move |path| crate::repos::joined(&repo.name, &path))))
        .filter(|path| path.strip_suffix(name).is_some_and(|rest| rest.is_empty() || rest.ends_with('/')) && folder.join(path).is_file())
        .collect();
    found.sort();
    found.dedup();
    match found.as_slice() {
        [] => Err(GONE.into()),
        [one] => Ok(folder.join(one)),
        many => Err(format!("{} files have this name: {}{}", many.len(), many[..many.len().min(3)].join(", "), if many.len() > 3 { " and more." } else { "." })),
    }
}

fn target(cwd: &str, file: Option<&str>) -> Result<(PathBuf, Option<PathBuf>), String> {
    let folder = Path::new(cwd);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("This folder is no longer there.".into());
    }
    let Some(file) = file else { return Ok((folder.into(), None)) };
    let wanted = match file.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(rest),
        None => folder.join(file),
    };
    let path: PathBuf = if wanted.exists() { wanted } else { named(folder, file)? }.components().collect();
    let real = path.canonicalize().map_err(|_| GONE)?;
    if !real.starts_with(folder.canonicalize().map_err(|e| e.to_string())?) {
        return Err("This file is outside the project folder.".into());
    }
    if !real.is_file() {
        return Err("This is not a file.".into());
    }
    Ok((folder.into(), Some(path)))
}

fn arguments(editor: &str, folder: &Path, file: Option<&Path>, line: Option<u32>) -> Vec<std::ffi::OsString> {
    let Some(file) = file else { return vec![folder.into()] };
    let mut place = file.as_os_str().to_owned();
    if let Some(line) = line.filter(|n| *n > 0) {
        place.push(format!(":{line}"));
    }
    if editor == "zed" { vec![place] } else { vec![folder.into(), "--goto".into(), place] }
}

fn plain_folder(path: &Path) -> bool {
    let plain = |p: &Path| p.is_dir() && (p.extension().is_none() || !cfg!(target_os = "macos"));
    plain(path) && path.canonicalize().is_ok_and(|real| plain(&real))
}

fn system(folder: &Path, file: Option<&Path>) -> Result<(), String> {
    if file.is_none() && plain_folder(folder) {
        return crate::open_default(folder.as_os_str());
    }
    crate::agent_browser::media_reveal(file.unwrap_or(folder).to_string_lossy().into_owned())
}

fn launch(editor: &Editor, program: &Path, args: &[std::ffi::OsString]) -> Result<(), String> {
    let failed = || format!("{} did not open.", editor.name);
    let mut child = crate::own_group(Command::new(program))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| failed())?;
    for _ in 0..30 {
        match child.try_wait() {
            Ok(Some(status)) => return if status.success() { Ok(()) } else { Err(failed()) },
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(_) => break,
        }
    }
    crate::reap(child);
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Installed {
    id: &'static str,
    name: &'static str,
}

#[tauri::command]
pub async fn installed_editors() -> Vec<Installed> {
    tauri::async_runtime::spawn_blocking(|| {
        EDITORS.iter().filter(|e| program(e).is_some()).map(|e| Installed { id: e.id, name: e.name }).collect()
    }).await.unwrap_or_default()
}

#[tauri::command]
pub async fn open_in(cwd: String, file: Option<String>, line: Option<u32>, editor: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (folder, file) = target(&cwd, file.as_deref())?;
        let Some(id) = editor else { return system(&folder, file.as_deref()) };
        let editor = EDITORS.iter().find(|e| e.id == id).ok_or("Alter does not know this editor.")?;
        let program = program(editor).ok_or(format!("{} is not installed.", editor.name))?;
        launch(editor, &program, &arguments(&id, &folder, file.as_deref(), line))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_files_inside_the_folder_open() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("project");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("a.ts"), "x").unwrap();
        std::fs::write(tmp.path().join("secret"), "x").unwrap();
        let cwd = folder.to_str().unwrap();
        assert_eq!(target(cwd, Some("a.ts")).unwrap().1, Some(folder.join("a.ts")));
        assert_eq!(target(cwd, Some(folder.join("a.ts").to_str().unwrap())).unwrap().1, Some(folder.join("a.ts")));
        assert!(target(cwd, None).unwrap().1.is_none());
        assert!(target(cwd, Some("../secret")).is_err());
        assert!(target(cwd, Some(tmp.path().join("secret").to_str().unwrap())).is_err());
        assert!(target(cwd, Some("gone.ts")).is_err());
        assert!(target(cwd, Some(".")).is_err());
        for path in ["src/api/users.ts", "src/lib/api.ts", "docs/api.ts"] {
            std::fs::create_dir_all(folder.join(path).parent().unwrap()).unwrap();
            std::fs::write(folder.join(path), "x").unwrap();
        }
        for name in ["users.ts", "api/users.ts", "a/src/api/users.ts", "/src/api/users.ts"] {
            assert_eq!(target(cwd, Some(name)).unwrap().1, Some(folder.join("src/api/users.ts")), "{name}");
        }
        assert!(target(cwd, Some("sers.ts")).is_err());
        assert!(target(cwd, Some("api.ts")).unwrap_err().starts_with("2 files have this name: "));
        assert!(target("project", None).is_err());
        let git = |dir: &Path, args: &[&str]| assert!(crate::worktree::command(dir).args(args).output().unwrap().status.success());
        let one = folder.join("apps/one");
        std::fs::create_dir_all(one.join("src")).unwrap();
        std::fs::write(one.join("src/deep.ts"), "x").unwrap();
        for dir in [&one, &folder] {
            git(dir, &["init", "-q"]);
            git(dir, &["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "one"]);
        }
        for name in ["deep.ts", "src/deep.ts"] {
            assert_eq!(target(cwd, Some(name)).unwrap().1, Some(one.join("src/deep.ts")), "{name}");
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_link_out_of_the_folder_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/etc/hosts", tmp.path().join("out.txt")).unwrap();
        assert!(target(tmp.path().to_str().unwrap(), Some("out.txt")).is_err());
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn an_app_is_not_opened_as_a_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let at = |name: &str| tmp.path().join(name);
        std::fs::create_dir(at("Tool.app")).unwrap();
        std::fs::create_dir(at("project")).unwrap();
        std::os::unix::fs::symlink("Tool.app", at("linked")).unwrap();
        assert!(plain_folder(&at("project")));
        assert!(!plain_folder(&at("Tool.app")) && !plain_folder(&at("linked")) && !plain_folder(&at("gone")));
    }

    #[test]
    fn editors_get_the_folder_and_line() {
        let (folder, file) = (Path::new("/p"), Path::new("/p/a b.ts"));
        assert_eq!(arguments("vscode", folder, Some(file), Some(3)), ["/p", "--goto", "/p/a b.ts:3"]);
        assert_eq!(arguments("cursor", folder, Some(file), None), ["/p", "--goto", "/p/a b.ts"]);
        assert_eq!(arguments("zed", folder, Some(file), Some(3)), ["/p/a b.ts:3"]);
        assert_eq!(arguments("zed", folder, None, Some(3)), ["/p"]);
    }

    #[test]
    #[cfg(unix)]
    fn a_failed_editor_is_reported() {
        let editor = &EDITORS[0];
        assert!(launch(editor, Path::new("/usr/bin/true"), &[]).is_ok());
        assert_eq!(launch(editor, Path::new("/usr/bin/false"), &[]).unwrap_err(), "VS Code did not open.");
    }
}
