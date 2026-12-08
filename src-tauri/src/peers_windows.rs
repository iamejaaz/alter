use tauri::AppHandle;

pub fn start(_app: AppHandle) {}

pub fn stop() {}

#[tauri::command]
pub async fn peers_list() -> Vec<serde_json::Value> {
    Vec::new()
}

#[tauri::command]
pub async fn peer_send(pid: u32, text: String, #[allow(non_snake_case)] fromName: String, files: Option<serde_json::Value>, msg_id: Option<String>) -> Result<String, String> {
    let _ = (pid, text, fromName, files, msg_id);
    Err("Messaging Claude Code sessions is not available on Windows yet.".into())
}
