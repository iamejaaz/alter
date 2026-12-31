use crate::{chat_file, chats_dir, pair_surrogates, replace_storage_file, storage_file, storage_id};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri::ipc::Response;

const BATCH: usize = 4_000_000;

#[derive(serde::Deserialize)]
struct Head {
    id: String,
    #[serde(rename = "messages")]
    _messages: Vec<serde::de::IgnoredAny>,
    archived: Option<bool>,
    #[serde(rename = "routineId")]
    routine: Option<String>,
}

struct Saved {
    archived: bool,
    routine: bool,
    size: usize,
    json: String,
}

fn tail_file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    chat_file(dir, id)?;
    storage_file(dir.join(format!("{id}.tail.json")))
}

fn read_chat(dir: &Path, id: &str) -> Result<Saved, String> {
    let mut data = std::fs::read_to_string(chat_file(dir, id)?).map_err(|e| format!("Cannot read {id}.json: {e}"))?;
    let invalid = |e: serde_json::Error| format!("Invalid {id}.json: {e}");
    if data.contains("\\ud") || data.contains("\\uD") {
        if serde_json::from_str::<serde_json::Value>(&data).is_err() {
            data = pair_surrogates(&data);
        }
        serde_json::from_str::<serde_json::Value>(&data).map_err(invalid)?;
    }
    let head: Head = serde_json::from_str(&data).map_err(invalid)?;
    if head.id != id {
        return Err(format!("Invalid chat data in {id}.json"));
    }
    let size = data.len();
    let tail = match std::fs::read_to_string(tail_file(dir, id)?) {
        Ok(tail) if serde_json::from_str::<serde::de::IgnoredAny>(&tail).is_ok() => tail,
        Ok(_) => "null".into(),
        Err(e) if e.kind() == ErrorKind::NotFound => "null".into(),
        Err(e) => return Err(format!("Cannot read {id}.tail.json: {e}")),
    };
    Ok(Saved { archived: head.archived == Some(true), routine: head.routine.is_some(), size, json: format!("[{size},{data},{tail}]") })
}

fn newest_first(dir: &Path) -> Result<Vec<String>, String> {
    let mut chats = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| format!("Cannot read the chat folder: {e}"))? {
        let entry = entry.map_err(|e| format!("Cannot read the chat folder: {e}"))?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")) else { continue };
        let Ok(file) = chat_file(dir, id) else { continue };
        let changed = |path: PathBuf| path.metadata().and_then(|meta| meta.modified()).ok();
        let tail = tail_file(dir, id).ok().and_then(changed);
        chats.push((changed(file).max(tail), id.to_string()));
    }
    chats.sort_by(|a, b| b.cmp(a));
    Ok(chats.into_iter().map(|(_, id)| id).collect())
}

fn index(dir: &Path, open: Option<&str>) -> Result<Option<String>, String> {
    let file = storage_file(dir.join("_order.json"))?;
    let order = match std::fs::read(&file) {
        Ok(data) => data,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let ids = newest_first(dir)?;
            if ids.is_empty() || legacy(dir)?.is_some() {
                return Ok(None);
            }
            serde_json::to_vec(&ids).map_err(|e| e.to_string())?
        }
        Err(e) => return Err(format!("Cannot read the chat index: {e}")),
    };
    let ids = match serde_json::from_slice::<Vec<String>>(&order) {
        Ok(ids) if ids.iter().all(|id| !id.eq_ignore_ascii_case("_order") && storage_id(id)) => ids,
        _ => {
            replace_storage_file(&storage_file(dir.join("_order.json.damaged"))?, &order)?;
            newest_first(dir)?
        }
    };
    let read = |id: &String| read_chat(dir, id).ok().filter(|chat| !chat.archived);
    let first = ids.iter().find(|id| open == Some(id.as_str())).and_then(read)
        .or_else(|| ids.iter().filter_map(read).find(|chat| !chat.routine)).map(|chat| chat.json);
    let order = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
    Ok(Some(format!(r#"{{"order":{order},"first":{}}}"#, first.as_deref().unwrap_or("null"))))
}

fn batch(dir: &Path, ids: &[String]) -> String {
    let (mut chats, mut failed, mut size, mut read) = (Vec::new(), Vec::new(), 0, 0);
    for id in ids {
        if size >= BATCH {
            break;
        }
        read += 1;
        match read_chat(dir, id) {
            Ok(chat) => {
                size += chat.size;
                chats.push(chat.json);
            }
            Err(e) => failed.push((id, e)),
        }
    }
    let failed = serde_json::to_string(&failed).unwrap_or_else(|_| "[]".into());
    format!(r#"{{"read":{read},"chats":[{}],"failed":{failed}}}"#, chats.join(","))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_index(app: tauri::AppHandle, open: Option<String>) -> Result<Response, String> {
    let dir = chats_dir(&app)?;
    let json = blocking(move || index(&dir, open.as_deref())).await?;
    Ok(Response::new(json.unwrap_or_else(|| "null".into())))
}

#[tauri::command]
pub async fn load_chats(app: tauri::AppHandle, ids: Vec<String>) -> Result<Response, String> {
    let dir = chats_dir(&app)?;
    Ok(Response::new(blocking(move || Ok(batch(&dir, &ids))).await?))
}

#[tauri::command]
pub async fn load_conversations(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = chats_dir(&app)?;
    blocking(move || legacy(&dir)).await
}

fn legacy(dir: &Path) -> Result<Option<String>, String> {
    let file = dir.parent().ok_or("Missing app data directory")?.join("conversations.json");
    match std::fs::read_to_string(storage_file(file)?) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read conversations.json: {e}")),
    }
}

#[tauri::command]
pub async fn save_conversations(
    app: tauri::AppHandle,
    order: Vec<String>,
    changed: Vec<(String, String)>,
    tails: Option<Vec<(String, String)>>,
    removed: Option<Vec<String>>,
) -> Result<(), String> {
    let dir = chats_dir(&app)?;
    blocking(move || write_chats(&dir, order, changed, tails.unwrap_or_default(), removed.unwrap_or_default())).await
}

fn remove(path: PathBuf) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != ErrorKind::NotFound => {
            Err(format!("Cannot delete {}: {e}", path.file_name().unwrap_or_default().to_string_lossy()))
        }
        _ => Ok(()),
    }
}

pub(crate) fn write_chats(
    dir: &Path,
    order: Vec<String>,
    changed: Vec<(String, String)>,
    tails: Vec<(String, String)>,
    removed: Vec<String>,
) -> Result<(), String> {
    if order.iter().any(|id| id.eq_ignore_ascii_case("_order") || !storage_id(id)) {
        return Err("bad chat id".into());
    }
    for (id, json) in changed {
        replace_storage_file(&chat_file(dir, &id)?, json.as_bytes())?;
        remove(tail_file(dir, &id)?)?;
    }
    for (id, json) in tails {
        replace_storage_file(&tail_file(dir, &id)?, json.as_bytes())?;
    }
    let index = dir.join("_order.json");
    let order_json = serde_json::to_vec(&order).map_err(|e| e.to_string())?;
    if std::fs::read(&index).ok().as_deref() != Some(&order_json[..]) {
        replace_storage_file(&index, &order_json)?;
    }
    for id in removed {
        if !order.contains(&id) {
            remove(chat_file(dir, &id)?)?;
            remove(tail_file(dir, &id)?)?;
            crate::panel_chat::forget(&id);
            if let Some(data) = dir.parent() {
                crate::panel_chat::delete_folder(data, &id);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    fn load(dir: &Path) -> Result<Option<Value>, String> {
        let Some(index) = index(dir, None)? else { return Ok(None) };
        let index: Value = serde_json::from_str(&index).unwrap();
        let ids: Vec<String> = serde_json::from_value(index["order"].clone()).unwrap();
        Ok(Some(serde_json::from_str(&batch(dir, &ids)).unwrap()))
    }

    #[test]
    fn history_survives_failed_reads_and_explicit_deletions() {
        let base = tempfile::tempdir().unwrap();
        let dir = base.path().join("chats");
        fs::create_dir(&dir).unwrap();
        assert_eq!(index(&dir, None).unwrap(), None);
        assert_eq!(legacy(&dir).unwrap(), None);
        let old = r#"[{"id":"old","messages":[]}]"#;
        fs::write(base.path().join("conversations.json"), old).unwrap();
        assert_eq!(legacy(&dir).unwrap().as_deref(), Some(old));
        let save = || write_chats(&dir, vec!["new".into()], vec![("new".into(), r#"{"id":"new","messages":[]}"#.into())], vec![], vec![]);
        save().unwrap();
        fs::write(dir.join("unlisted.json"), "preserved").unwrap();
        let hour_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::File::options().write(true).open(dir.join("unlisted.json")).unwrap().set_modified(hour_ago).unwrap();
        fs::write(dir.join("unlisted.tail.json"), "{}").unwrap();
        fs::File::options().write(true).open(dir.join("unlisted.tail.json")).unwrap().set_modified(hour_ago).unwrap();
        for damaged in ["[", "", r#"["../new"]"#] {
            fs::write(dir.join("_order.json"), damaged).unwrap();
            let index: Value = serde_json::from_str(&index(&dir, None).unwrap().unwrap()).unwrap();
            assert_eq!(index["order"], json!(["new", "unlisted"]));
            assert_eq!(index["first"][1]["id"], "new");
            assert_eq!(fs::read_to_string(dir.join("_order.json.damaged")).unwrap(), damaged);
        }
        fs::remove_file(dir.join("_order.json")).unwrap();
        assert_eq!(index(&dir, None).unwrap(), None);
        fs::remove_file(base.path().join("conversations.json")).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&index(&dir, None).unwrap().unwrap()).unwrap()["order"], json!(["new", "unlisted"]));
        save().unwrap();
        for broken in ["{", r#"{"id":"new","messages":{}}"#, r#"{"id":"other","messages":[]}"#] {
            fs::write(dir.join("new.json"), broken).unwrap();
            let read = load(&dir).unwrap().unwrap();
            assert_eq!(read["chats"], json!([]));
            assert_eq!(read["failed"][0][0], "new");
            assert_eq!(fs::read_to_string(dir.join("new.json")).unwrap(), broken);
        }
        save().unwrap();
        assert_eq!(load(&dir).unwrap().unwrap()["chats"][0][1]["id"], "new");
        fs::write(dir.join("new.json"), r#"{"id":"new","title":"a\\\ud83d \ud83d\ude00 \ude00","messages":[]}"#).unwrap();
        assert_eq!(load(&dir).unwrap().unwrap()["chats"][0][1]["title"], "a\\\u{fffd} \u{1f600} \u{fffd}");
        write_chats(&dir, vec![], vec![], vec![], vec!["new".into()]).unwrap();
        assert_eq!(load(&dir).unwrap().unwrap()["chats"], json!([]));
        assert!(!dir.join("new.json").exists());
        assert_eq!(fs::read_to_string(dir.join("unlisted.json")).unwrap(), "preserved");
    }

    #[test]
    fn the_first_open_chat_comes_with_the_index() {
        let dir = tempfile::tempdir().unwrap();
        let chat = |id: &str, archived: bool| (id.to_string(), json!({ "id": id, "messages": [], "archived": archived }).to_string());
        let run = ("run".to_string(), json!({ "id": "run", "messages": [], "routineId": "mail" }).to_string());
        let ids = ["broken", "old", "run", "open", "last"].map(String::from).to_vec();
        write_chats(dir.path(), ids.clone(), vec![chat("old", true), run, chat("open", false), chat("last", false)], vec![], vec![]).unwrap();
        fs::write(dir.path().join("broken.json"), "").unwrap();
        for (open, first) in [(None, "open"), (Some("last"), "last"), (Some("run"), "run"), (Some("old"), "open"), (Some("broken"), "open"), (Some("gone"), "open")] {
            let index: Value = serde_json::from_str(&index(dir.path(), open).unwrap().unwrap()).unwrap();
            assert_eq!(index["order"], json!(ids));
            assert_eq!(index["first"][1]["id"], first);
        }
        let read = load(dir.path()).unwrap().unwrap();
        assert_eq!(read["read"], 5);
        assert_eq!(read["chats"].as_array().unwrap().len(), 4);
        assert_eq!(read["failed"][0][0], "broken");
    }

    #[test]
    fn a_batch_stops_at_its_limit() {
        let dir = tempfile::tempdir().unwrap();
        let big = "a".repeat(BATCH);
        let ids = ["one", "two"].map(String::from).to_vec();
        let chats = ids.iter().map(|id| (id.clone(), json!({ "id": id, "messages": [{ "content": big }] }).to_string())).collect();
        write_chats(dir.path(), ids.clone(), chats, vec![], vec![]).unwrap();
        let read: Value = serde_json::from_str(&batch(dir.path(), &ids)).unwrap();
        assert_eq!((&read["read"], read["chats"].as_array().unwrap().len()), (&json!(1), 1));
    }

    #[test]
    fn a_full_save_or_deletion_removes_the_tail() {
        let dir = tempfile::tempdir().unwrap();
        let ids = vec!["one".to_string()];
        let full = |rev: &str| vec![("one".to_string(), json!({ "id": "one", "rev": rev, "messages": [] }).to_string())];
        let tail = || vec![("one".to_string(), r#"{"rev":"a","from":0}"#.to_string())];
        let file = dir.path().join("one.tail.json");
        write_chats(dir.path(), ids.clone(), full("a"), vec![], vec![]).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap()["chats"][0][2], Value::Null);
        write_chats(dir.path(), ids.clone(), vec![], tail(), vec![]).unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap()["chats"][0][2]["rev"], "a");
        write_chats(dir.path(), ids.clone(), full("b"), vec![], vec![]).unwrap();
        assert!(!file.exists());
        write_chats(dir.path(), ids.clone(), vec![], tail(), vec![]).unwrap();
        fs::write(&file, "{").unwrap();
        assert_eq!(load(dir.path()).unwrap().unwrap()["chats"][0][2], Value::Null);
        write_chats(dir.path(), vec![], vec![], vec![], ids).unwrap();
        assert!(!file.exists() && !dir.path().join("one.json").exists());
        assert!(write_chats(dir.path(), vec![], vec![], vec![("../one".into(), "{}".into())], vec![]).is_err());
    }
}
