use std::io::{Seek, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

const PART: &str = ".upload";
const SAVED: &str = ".saved";
const MOST: u64 = 2_000_000_000;

fn clean_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c })
        .collect();
    let name = name.trim_start_matches([' ', '.']).trim_end_matches([' ', '.']);
    let (stem, ext) = name.rsplit_once('.').filter(|(stem, ext)| !stem.is_empty() && ext.len() <= 12).unwrap_or((name, ""));
    let mut stem: String = stem.chars().take(60).collect();
    if stem.is_empty() {
        stem = "file".into();
    } else if !crate::storage_id(&stem) && crate::storage_id(&format!("{stem}x")) {
        stem = format!("file-{stem}");
    }
    if ext.is_empty() { stem } else { format!("{stem}.{ext}") }
}

fn stamp(path: &Path) -> Option<String> {
    let meta = path.symlink_metadata().ok().filter(|meta| meta.is_file())?;
    let changed = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{} {changed} {}", meta.len(), path.file_name()?.to_str()?))
}

fn drop_old_uploads(root: &Path) {
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let part = entry.path().join(PART);
        let old = part.symlink_metadata().ok().and_then(|meta| meta.modified().ok()?.elapsed().ok()).is_some_and(|age| age > Duration::from_secs(86_400));
        if old && std::fs::remove_file(part).is_ok() {
            let _ = std::fs::remove_dir(entry.path());
        }
    }
}

fn save_part(root: &Path, id: &str, name: &str, offset: u64, bytes: &[u8], last: bool) -> Result<Option<String>, String> {
    if !crate::storage_id(id) {
        return Err("bad attachment id".into());
    }
    if offset + bytes.len() as u64 > MOST {
        return Err("The file is larger than 2 GB.".into());
    }
    if offset == 0 {
        drop_old_uploads(root);
    }
    let dir = crate::storage_dir(root.join(id))?;
    let part = crate::storage_file(dir.join(PART))?;
    let mut file = std::fs::OpenOptions::new().write(true).create(offset == 0).truncate(offset == 0).open(&part).map_err(|e| e.to_string())?;
    if file.seek(std::io::SeekFrom::End(0)).map_err(|e| e.to_string())? != offset {
        return Err("The copy was interrupted.".into());
    }
    file.write_all(bytes).map_err(|e| e.to_string())?;
    if !last {
        return Ok(None);
    }
    drop(file);
    let path = dir.join(clean_name(name));
    std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(SAVED), stamp(&path).unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

fn remove(root: &Path, id: &str) {
    let dir = root.join(id);
    if !crate::storage_id(id) || !dir.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
        return;
    }
    let _ = std::fs::remove_file(dir.join(PART));
    let saved = std::fs::read_to_string(dir.join(SAVED)).unwrap_or_default();
    let others: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name() != SAVED && e.file_name() != ".DS_Store")
        .map(|e| e.path())
        .collect();
    let unchanged = others.iter().all(|path| stamp(path).is_some_and(|now| now == saved));
    if !unchanged {
        return;
    }
    for path in others.iter().chain([&dir.join(SAVED), &dir.join(".DS_Store")]) {
        let _ = std::fs::remove_file(path);
    }
    let _ = std::fs::remove_dir(dir);
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    crate::storage_dir(app.path().app_data_dir().map_err(|e| e.to_string())?.join("attached-files"))
}

#[tauri::command(async)]
pub fn save_attached_file(app: tauri::AppHandle, id: String, name: String, offset: u64, data: String, last: bool) -> Result<Option<String>, String> {
    let bytes = crate::bridge::base64_decode(&data).ok_or("Could not read the file.")?;
    save_part(&root(&app)?, &id, &name, offset, &bytes, last)
}

pub fn delete(app: &tauri::AppHandle, id: &str) {
    if let Ok(root) = root(app) {
        remove(&root, id);
    }
}

#[test]
fn keeps_the_name_and_refuses_a_broken_copy() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path();
    assert_eq!(save_part(root, "a1", "../My report.xlsx", 0, b"one", false), Ok(None));
    assert!(save_part(root, "a1", "../My report.xlsx", 9, b"two", true).is_err());
    let path = save_part(root, "a1", "../My report.xlsx", 3, b"two", true).unwrap().unwrap();
    assert!(Path::new(&path).starts_with(root.join("a1")) && path.ends_with("My report.xlsx"));
    assert_eq!(std::fs::read(&path).unwrap(), b"onetwo");
    assert!(save_part(root, "../a", "x", 0, b"x", true).is_err());
    assert!(save_part(root, "a2", "x", MOST, b"x", true).is_err());
    for (name, clean) in [("", "file"), ("..", "file"), (".env", "env"), ("CON.zip", "file-CON.zip"), ("a\nb:c.zip", "a-b-c.zip")] {
        assert_eq!(clean_name(name), clean);
    }
    remove(root, "a1");
    assert!(!root.join("a1").exists());
}

#[test]
fn deleting_keeps_a_changed_copy_and_new_files() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path();
    let save = |id: &str| PathBuf::from(save_part(root, id, "data.zip", 0, b"data", true).unwrap().unwrap());
    let changed = save("changed");
    std::fs::write(&changed, "new content").unwrap();
    remove(root, "changed");
    assert_eq!(std::fs::read_to_string(&changed).unwrap(), "new content");
    let copy = save("extracted");
    std::fs::write(copy.with_file_name("result.txt"), "result").unwrap();
    remove(root, "extracted");
    assert!(copy.exists() && copy.with_file_name("result.txt").exists());
    remove(root, "..");
    remove(root, "missing");
    assert!(root.exists());
}
