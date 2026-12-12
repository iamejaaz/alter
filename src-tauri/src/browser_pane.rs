use headless_chrome::browser::tab::point::Point;
use headless_chrome::protocol::cdp::{Input, Page};
use headless_chrome::{Browser, Tab};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Default)]
pub struct PaneState(pub Mutex<Option<Browser>>);

static FOLLOW: std::sync::Mutex<Option<(String, std::collections::HashMap<String, String>)>> = std::sync::Mutex::new(None);

fn front_target() -> Option<String> {
    let list: serde_json::Value = serde_json::from_str(&crate::agent_browser::cdp_get("/json/list")?).ok()?;
    let pages: Vec<(String, String)> = list
        .as_array()?
        .iter()
        .filter(|t| t["type"] == "page")
        .filter_map(|t| Some((t["id"].as_str()?.to_string(), t["url"].as_str().unwrap_or("").to_string())))
        .filter(|(_, u)| !u.starts_with("devtools://"))
        .collect();
    let blank = |u: &str| u.is_empty() || u == "about:blank" || u.starts_with("data:") || u.starts_with("chrome://newtab") || u.starts_with("brave://newtab");
    let mut guard = FOLLOW.lock().ok()?;
    let (current, seen) = guard.get_or_insert_with(|| (String::new(), std::collections::HashMap::new()));
    let moved = pages.iter().filter(|(id, u)| !blank(u) && seen.get(id).map(|old| old != u).unwrap_or(true)).last().map(|(id, _)| id.clone());
    *seen = pages.iter().cloned().collect();
    if let Some(id) = moved {
        *current = id;
    }
    if !pages.iter().any(|(id, _)| id == current) {
        *current = pages.iter().find(|(_, u)| !blank(u)).or(pages.first()).map(|(id, _)| id.clone())?;
    }
    Some(current.clone())
}

fn tab(state: &PaneState) -> Result<Arc<Tab>, String> {
    let ws = crate::agent_browser::ws_url().ok_or("not_running")?;
    crate::agent_browser::touch();
    let target = front_target().ok_or("The agent browser has no open tab.")?;
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = Some(Browser::connect_with_timeout(ws, Duration::from_secs(7 * 24 * 3600)).map_err(|e| e.to_string())?);
    }
    let browser = guard.as_ref().unwrap();
    for _ in 0..25 {
        let found = browser.get_tabs().lock().ok().and_then(|tabs| tabs.iter().find(|t| *t.get_target_id() == target).cloned());
        if let Some(t) = found {
            return Ok(t);
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    *guard = None;
    Err("Could not attach to the agent browser's tab.".into())
}

fn drop_on_error<T>(state: &PaneState, r: Result<T, String>) -> Result<T, String> {
    if r.is_err() {
        if let Ok(mut g) = state.0.lock() {
            *g = None;
        }
    }
    r
}

#[tauri::command]
pub async fn pane_snapshot(state: tauri::State<'_, PaneState>) -> Result<serde_json::Value, String> {
    let r = (|| {
        let t = tab(&state)?;
        let img = t
            .capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true)
            .map_err(|e| e.to_string())?;
        let size = t
            .evaluate("JSON.stringify([innerWidth, innerHeight])", false)
            .ok()
            .and_then(|o| o.value)
            .and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<Vec<f64>>(s).ok()))
            .unwrap_or_else(|| vec![0.0, 0.0]);
        Ok(serde_json::json!({
            "url": t.get_url(),
            "title": t.get_title().unwrap_or_default(),
            "image": crate::bridge::base64_encode(&img),
            "width": size.first().copied().unwrap_or(0.0),
            "height": size.get(1).copied().unwrap_or(0.0),
        }))
    })();
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_click(state: tauri::State<'_, PaneState>, x: f64, y: f64) -> Result<(), String> {
    let r = tab(&state).and_then(|t| t.click_point(Point { x, y }).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_type(state: tauri::State<'_, PaneState>, text: String) -> Result<(), String> {
    let r = tab(&state).and_then(|t| t.type_str(&text).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_key(state: tauri::State<'_, PaneState>, key: String) -> Result<(), String> {
    let allowed = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "PageUp", "PageDown", "Home", "End"];
    if !allowed.contains(&key.as_str()) {
        return Err("unsupported key".into());
    }
    let r = tab(&state).and_then(|t| t.press_key(&key).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_scroll(state: tauri::State<'_, PaneState>, x: f64, y: f64, dy: f64) -> Result<(), String> {
    let r = tab(&state).and_then(|t| scroll_page(&t, x, y, dy));
    drop_on_error(&state, r)
}

fn scroll_page(tab: &Tab, x: f64, y: f64, dy: f64) -> Result<(), String> {
    tab.call_method(Input::DispatchMouseEvent {
        Type: Input::DispatchMouseEventTypeOption::MouseWheel,
        x, y, delta_x: Some(0.0), delta_y: Some(dy),
        modifiers: None, timestamp: None, button: None, buttons: None,
        click_count: None, force: None, tangential_pressure: None,
        tilt_x: None, tilt_y: None, twist: None, pointer_Type: None,
    }).map(|_| ()).map_err(|err| err.to_string())
}

fn address(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let host = raw.split(['/', ':', '?', '#']).next().unwrap_or_default();
    let target = if raw.contains("://") && !raw.contains(char::is_whitespace) {
        raw.to_owned()
    } else if !raw.contains(char::is_whitespace) && matches!(host, "localhost" | "127.0.0.1") {
        format!("http://{raw}")
    } else if host.contains('.') && !raw.contains(char::is_whitespace) {
        format!("https://{raw}")
    } else {
        format!("https://www.google.com/search?q={}", urlencoding::encode(raw))
    };
    crate::external_url(&target).map(String::from)
}

#[tauri::command]
pub async fn pane_navigate(state: tauri::State<'_, PaneState>, action: String, url: Option<String>) -> Result<(), String> {
    let r = tab(&state).and_then(|t| {
        let res = match action.as_str() {
            "back" => t.evaluate("history.back()", false).map(|_| ()),
            "forward" => t.evaluate("history.forward()", false).map(|_| ()),
            "reload" => t.reload(false, None).map(|_| ()),
            _ => {
                let target = address(url.as_deref().unwrap_or_default())?;
                t.navigate_to(&target).map(|_| ())
            }
        };
        res.map_err(|e| e.to_string())
    });
    drop_on_error(&state, r)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_preview_and_search_addresses() {
        assert_eq!(address("localhost:5173/demo").unwrap(), "http://localhost:5173/demo");
        assert_eq!(address("127.0.0.1:8000").unwrap(), "http://127.0.0.1:8000/");
        assert_eq!(address("example.com").unwrap(), "https://example.com/");
        assert_eq!(address("C++ & C#").unwrap(), "https://www.google.com/search?q=C%2B%2B%20%26%20C%23");
    }

    #[test]
    #[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
    fn browser_page_interaction() {
        let options = headless_chrome::LaunchOptions::default_builder()
            .path(Some(std::env::var_os("ALTER_TEST_CHROME").unwrap().into()))
            .build().unwrap();
        let browser = Browser::new(options).unwrap();
        let tab = browser.new_tab().unwrap();
        tab.evaluate(r#"document.body.innerHTML = '<input><button onclick="document.title=document.querySelector(\'input\').value">Save</button><div style="height:100px;overflow:auto"><p style="height:900px">Items</p></div><main style="height:3000px">Page</main>'"#, false).unwrap();
        tab.wait_for_element("input").unwrap().click().unwrap();
        tab.type_str("Alter").unwrap();
        tab.find_element("button").unwrap().click().unwrap();
        assert_eq!(tab.get_title().unwrap(), "Alter");
        for (y, expression) in [(80., "document.querySelector('div').scrollTop"), (210., "scrollY")] {
            scroll_page(&tab, 80., y, 240.).unwrap();
            assert!((0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(20));
                tab.evaluate(expression, false).unwrap().value.unwrap().as_f64().unwrap() > 0.
            }), "No scroll in {expression}");
        }
        assert!(!tab.capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true).unwrap().is_empty());
    }
}
