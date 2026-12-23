use headless_chrome::browser::tab::point::Point;
use headless_chrome::protocol::cdp::{Emulation, Input, Page};
use headless_chrome::{Browser, Tab};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Default)]
pub struct PaneState(Mutex<Option<(String, Browser)>>);

#[derive(serde::Serialize)]
struct PageInfo {
    id: String,
    title: String,
    url: String,
}

fn pages(list: &serde_json::Value) -> Vec<PageInfo> {
    list.as_array().into_iter().flatten()
        .filter(|t| t["type"] == "page")
        .filter_map(|t| Some(PageInfo {
            id: t["id"].as_str()?.to_owned(),
            title: t["title"].as_str().unwrap_or_default().to_owned(),
            url: t["url"].as_str().unwrap_or_default().to_owned(),
        }))
        .filter(|t| !t.url.starts_with("devtools://"))
        .collect()
}

#[derive(Default)]
struct Follow {
    current: String,
    seen: std::collections::HashMap<String, String>,
}

impl Follow {
    fn target(&mut self, tabs: &[PageInfo], selected: Option<&str>) -> Option<String> {
        let blank = |u: &str| u.is_empty() || u == "about:blank" || u.starts_with("data:") || u.starts_with("chrome://newtab") || u.starts_with("brave://newtab");
        let moved = tabs.iter().rev().find(|t| !blank(&t.url) && self.seen.get(&t.id) != Some(&t.url));
        let page = tabs.iter().find(|t| Some(t.id.as_str()) == selected)
            .or(moved)
            .or_else(|| tabs.iter().find(|t| t.id == self.current))
            .or_else(|| tabs.iter().find(|t| !blank(&t.url)))
            .or(tabs.first())?;
        self.seen = tabs.iter().map(|t| (t.id.clone(), t.url.clone())).collect();
        self.current = page.id.clone();
        Some(page.id.clone())
    }
}

fn with_browser<T>(state: &PaneState, f: impl FnOnce(&Browser) -> Result<T, String>) -> Result<T, String> {
    let ws = crate::agent_browser::ws_url().ok_or("not_running")?;
    crate::agent_browser::touch();
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.as_ref().map(|(endpoint, _)| endpoint) != Some(&ws) {
        let browser = Browser::connect_with_timeout(ws.clone(), Duration::from_secs(7 * 24 * 3600)).map_err(|e| e.to_string())?;
        *guard = Some((ws, browser));
    }
    f(&guard.as_ref().unwrap().1)
}

fn tab(state: &PaneState, target: &str) -> Result<Arc<Tab>, String> {
    with_browser(state, |browser| find_tab(browser, target))
}

fn find_tab(browser: &Browser, target: &str) -> Result<Arc<Tab>, String> {
    for _ in 0..25 {
        let found = browser.get_tabs().lock().ok().and_then(|tabs| tabs.iter().find(|t| t.get_target_id() == target).cloned());
        if let Some(t) = found {
            return Ok(t);
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    Err("Could not attach to the agent browser's tab.".into())
}

#[tauri::command]
pub async fn pane_new_tab(state: tauri::State<'_, PaneState>) -> Result<String, String> {
    let r = with_browser(&state, |browser| {
        browser.new_tab().map(|t| t.get_target_id().clone()).map_err(|e| e.to_string())
    });
    drop_on_error(&state, r)
}

fn drop_on_error<T>(state: &PaneState, r: Result<T, String>) -> Result<T, String> {
    if r.is_err() {
        if let Ok(mut g) = state.0.lock() {
            *g = None;
        }
    }
    r
}

fn page_size(tab: &Tab) -> Vec<f64> {
    tab.evaluate("JSON.stringify([innerWidth, innerHeight])", false)
        .ok()
        .and_then(|o| o.value)
        .and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<Vec<f64>>(s).ok()))
        .unwrap_or_else(|| vec![0.0, 0.0])
}

fn fit_page(tab: &Tab, width: Option<f64>, height: Option<f64>, scale: Option<f64>) -> Result<Vec<f64>, String> {
    let size = page_size(tab);
    let (Some(w), Some(h)) = (width.map(f64::round), height.map(f64::round)) else { return Ok(size) };
    let (cw, ch) = (size.first().copied().unwrap_or(0.0), size.get(1).copied().unwrap_or(0.0));
    if w < 200.0 || h < 200.0 || ((cw - w).abs() < 2.0 && (ch - h).abs() < 2.0) {
        return Ok(size);
    }
    tab.call_method(Emulation::SetDeviceMetricsOverride {
        width: w as u32,
        height: h as u32,
        device_scale_factor: scale.unwrap_or(1.0).clamp(1.0, 2.0),
        mobile: false,
        scale: None,
        screen_width: None,
        screen_height: None,
        position_x: None,
        position_y: None,
        dont_set_visible_size: None,
        screen_orientation: None,
        viewport: None,
        display_feature: None,
        device_posture: None,
    })
    .map_err(|e| e.to_string())?;
    Ok(page_size(tab))
}

#[tauri::command]
pub async fn pane_snapshot(
    state: tauri::State<'_, PaneState>,
    selected: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    scale: Option<f64>,
) -> Result<serde_json::Value, String> {
    static FOLLOW: std::sync::LazyLock<Mutex<Follow>> = std::sync::LazyLock::new(Default::default);
    let r = (|| {
        let (t, tabs) = with_browser(&state, |browser| {
            let list = crate::agent_browser::cdp_get("/json/list").ok_or("Could not list browser tabs.")?;
            let tabs = pages(&serde_json::from_str(&list).map_err(|e| e.to_string())?);
            let target = FOLLOW.lock().map_err(|e| e.to_string())?.target(&tabs, selected.as_deref())
                .ok_or("The agent browser has no open tab.")?;
            Ok((find_tab(browser, &target)?, tabs))
        })?;
        let size = fit_page(&t, width, height, scale)?;
        let img = t
            .capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true)
            .map_err(|e| e.to_string())?;
        Ok(serde_json::json!({
            "target": t.get_target_id(),
            "tabs": tabs,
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
pub async fn pane_click(state: tauri::State<'_, PaneState>, target: String, x: f64, y: f64) -> Result<(), String> {
    let r = tab(&state, &target).and_then(|t| t.click_point(Point { x, y }).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_type(state: tauri::State<'_, PaneState>, target: String, text: String) -> Result<(), String> {
    let r = tab(&state, &target).and_then(|t| t.type_str(&text).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_key(state: tauri::State<'_, PaneState>, target: String, key: String) -> Result<(), String> {
    let allowed = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "PageUp", "PageDown", "Home", "End"];
    if !allowed.contains(&key.as_str()) {
        return Err("unsupported key".into());
    }
    let r = tab(&state, &target).and_then(|t| t.press_key(&key).map(|_| ()).map_err(|e| e.to_string()));
    drop_on_error(&state, r)
}

#[tauri::command]
pub async fn pane_scroll(state: tauri::State<'_, PaneState>, target: String, x: f64, y: f64, dy: f64) -> Result<(), String> {
    let r = tab(&state, &target).and_then(|t| scroll_page(&t, x, y, dy));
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
pub async fn pane_navigate(state: tauri::State<'_, PaneState>, target: String, action: String, url: Option<String>) -> Result<(), String> {
    let r = tab(&state, &target).and_then(|t| {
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
    fn follow_navigation_until_selected_and_recover_after_close() {
        let mut tabs = pages(&serde_json::json!([
            {"type":"worker","id":"worker"},
            {"type":"page","id":"tools","url":"devtools://inspect"},
            {"type":"page","id":"first","url":"https://example.org","title":"Example"},
            {"type":"page","id":"second","url":"about:blank"}
        ]));
        assert_eq!(tabs.len(), 2);
        let mut follow = Follow::default();
        assert_eq!(follow.target(&tabs, None).unwrap(), "first");
        tabs[1].url = "https://example.com".into();
        assert_eq!(follow.target(&tabs, None).unwrap(), "second");
        tabs[1].url.push_str("/next");
        assert_eq!(follow.target(&tabs, Some("first")).unwrap(), "first");
        assert_eq!(follow.target(&tabs[1..], Some("first")).unwrap(), "second");
        assert!(follow.target(&[], Some("first")).is_none());
    }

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
        assert_eq!(fit_page(&tab, Some(500.), Some(700.), Some(2.)).unwrap(), vec![500., 700.]);
        assert_eq!(tab.evaluate("devicePixelRatio", false).unwrap().value.unwrap().as_f64(), Some(2.));
        assert_eq!(fit_page(&tab, Some(120.), Some(700.), None).unwrap(), vec![500., 700.]);
        let second = browser.new_tab().unwrap();
        second.evaluate("document.title = 'Second'", false).unwrap();
        let first = find_tab(&browser, tab.get_target_id()).unwrap();
        assert_eq!(first.get_title().unwrap(), "Alter");
        assert_eq!(find_tab(&browser, second.get_target_id()).unwrap().get_title().unwrap(), "Second");
        assert!(!tab.capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true).unwrap().is_empty());
    }
}
