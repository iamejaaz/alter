use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Runtime};

const MOST: usize = 100;

static WAITING: Mutex<Vec<Value>> = Mutex::new(Vec::new());

pub fn arrived<R: Runtime>(app: &AppHandle<R>, event: &str, payload: Value) -> bool {
    if event != "alter://peer-message" {
        return app.emit(event, payload).is_ok();
    }
    {
        let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
        if waiting.len() >= MOST {
            return false;
        }
        waiting.push(payload);
    }
    let _ = app.emit(event, ());
    true
}

#[tauri::command]
pub fn take_peer_messages() -> Vec<Value> {
    std::mem::take(&mut *WAITING.lock().unwrap_or_else(|e| e.into_inner()))
}

#[test]
fn a_message_waits_for_the_window_and_a_full_list_refuses_more() {
    let app = tauri::test::mock_app();
    let add = |n: usize| arrived(app.handle(), "alter://peer-message", serde_json::json!({ "msgId": n }));
    assert!((0..MOST).all(add));
    assert!(!add(MOST));
    let taken = take_peer_messages();
    assert_eq!(taken.len(), MOST);
    assert_eq!(taken[0]["msgId"], 0);
    assert!(take_peer_messages().is_empty());
}
