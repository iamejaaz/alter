use std::io::Read;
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

const SAFE: [&str; 13] = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "md", "txt", "csv", "log", "mp4", "mov", "webm"];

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

fn target(cwd: &str, file: Option<&str>) -> Result<(PathBuf, Option<PathBuf>), String> {
    let folder = Path::new(cwd);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("This folder is no longer there.".into());
    }
    let Some(file) = file else { return Ok((folder.into(), None)) };
    let path: PathBuf = folder.join(file).components().collect();
    let real = path.canonicalize().map_err(|_| "This file is no longer there.")?;
    if !real.starts_with(folder.canonicalize().map_err(|e| e.to_string())?) {
        return Err("This file is outside the project folder.".into());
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

fn is_text(path: &Path) -> bool {
    let mut bytes = Vec::new();
    std::fs::File::open(path).is_ok_and(|f| f.take(8192).read_to_end(&mut bytes).is_ok()) && !bytes.contains(&0)
}

fn safe(path: &Path) -> bool {
    let Ok(real) = path.canonicalize() else { return false };
    let good = |p: &Path| {
        let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        SAFE.contains(&ext.as_str()) && p.is_file() || p.is_dir() && (ext.is_empty() || !cfg!(target_os = "macos"))
    };
    good(path) && good(&real)
}

fn system(path: &Path) -> Result<(), String> {
    if safe(path) {
        return crate::open_default(path.as_os_str());
    }
    if cfg!(target_os = "macos") && path.is_file() && is_text(path) {
        return Command::new("open").arg("-t").arg(path).spawn().map(crate::reap).map_err(|e| e.to_string());
    }
    crate::agent_browser::media_reveal(path.to_string_lossy().into_owned())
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
        let Some(id) = editor else { return system(file.as_deref().unwrap_or(&folder)) };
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
        assert!(target("project", None).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn a_link_to_a_program_is_not_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let at = |name: &str| tmp.path().join(name);
        std::fs::write(at("run.command"), "x").unwrap();
        std::fs::write(at("a.pdf"), "x").unwrap();
        std::os::unix::fs::symlink("run.command", at("doc.pdf")).unwrap();
        std::os::unix::fs::symlink("a.pdf", at("b.pdf")).unwrap();
        assert!(safe(&at("a.pdf")) && safe(&at("b.pdf")));
        assert!(!safe(&at("run.command")) && !safe(&at("doc.pdf")) && !safe(&at("gone.pdf")));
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
