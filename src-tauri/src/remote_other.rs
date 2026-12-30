use serde_json::Value;

const ONLY_MAC: &str = "Remote control works in Alter for Mac.";

pub fn start(_: tauri::AppHandle) {}

pub fn on() -> bool {
    false
}

pub fn linked() -> bool {
    false
}

pub fn turn_off() {}

#[tauri::command]
pub fn remote_state() -> Option<Value> {
    None
}

#[tauri::command]
pub fn remote_switch(on: bool) -> Result<(), String> {
    let _ = on;
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_add() -> Result<(), String> {
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_confirm(number: String) -> Result<(), String> {
    let _ = number;
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_cancel() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn remote_remove(phone: String) -> Result<(), String> {
    let _ = phone;
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_keep_awake(on: bool) -> Result<(), String> {
    let _ = on;
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_relays(relays: Vec<String>) -> Result<(), String> {
    let _ = relays;
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn remote_start_over() -> Result<(), String> {
    Err(ONLY_MAC.into())
}

#[tauri::command]
pub fn phone_notice(chat: String, kind: String, here: bool) {
    let _ = (chat, kind, here);
}

#[tauri::command]
pub fn phone_asks(chats: Vec<String>) {
    let _ = chats;
}
