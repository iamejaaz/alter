use headless_chrome::protocol::cdp::{Emulation, Input, Page};
use headless_chrome::protocol::cdp::types::Event;
use headless_chrome::{Browser, Tab};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

pub(crate) const CALL_WAIT: Duration = Duration::from_secs(300);
pub(crate) const RENEW: Duration = Duration::from_secs(240);
const IDLE: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Default, Clone)]
pub struct PaneState(Arc<Mutex<Option<(String, Browser, std::time::Instant)>>>);

pub(crate) async fn blocking<S: Clone + Send + 'static, T: Send + 'static>(state: &S, f: impl FnOnce(&S) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let owned = state.clone();
    tauri::async_runtime::spawn_blocking(move || f(&owned)).await.map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
struct PageInfo {
    id: String,
    title: String,
    url: String,
    icon: String,
}

fn pages(list: &serde_json::Value) -> Vec<PageInfo> {
    list.as_array().into_iter().flatten()
        .filter(|t| t["type"] == "page")
        .filter_map(|t| Some(PageInfo {
            id: t["id"].as_str()?.to_owned(),
            title: t["title"].as_str().unwrap_or_default().to_owned(),
            url: t["url"].as_str().unwrap_or_default().to_owned(),
            icon: t["faviconUrl"].as_str().unwrap_or_default().to_owned(),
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
    let ws = endpoint().ok_or("not_running")?;
    crate::agent_browser::touch();
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some((_, _, since)) = guard.as_mut().filter(|(endpoint, _, since)| endpoint == &ws && since.elapsed() > RENEW && holds_question()) {
        *since = std::time::Instant::now();
    }
    if guard.as_ref().is_none_or(|(endpoint, _, since)| endpoint != &ws || (since.elapsed() > RENEW && !crate::pane_link::asking(None))) {
        let browser = Browser::connect_with_timeout(ws.clone(), IDLE).map_err(|e| e.to_string())?;
        *guard = Some((ws, browser, std::time::Instant::now()));
        asked(HashMap::clear);
    }
    let browser = guard.as_ref().unwrap().1.clone();
    drop(guard);
    hear_questions(&browser);
    f(&browser)
}

struct Asked {
    tab: Arc<Tab>,
    question: serde_json::Value,
    late: bool,
}

static ASKED: Mutex<Option<HashMap<String, Asked>>> = Mutex::new(None);

fn asked<T>(change: impl FnOnce(&mut HashMap<String, Asked>) -> T) -> T {
    change(ASKED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

fn holds_question() -> bool {
    let tabs = asked(|all| all.values().map(|one| one.tab.clone()).collect::<Vec<_>>());
    tabs.iter().any(|tab| within(tab, |tab| tab.get_target_info().map_err(|e| e.to_string())).is_ok())
}

fn hear_questions(browser: &Browser) {
    static HEARD: Mutex<Vec<Weak<Tab>>> = Mutex::new(Vec::new());
    let Ok(tabs) = browser.get_tabs().lock().map(|tabs| tabs.clone()) else { return };
    let mut heard = HEARD.lock().unwrap_or_else(|e| e.into_inner());
    heard.retain(|tab| tab.strong_count() > 0);
    for tab in tabs {
        let page = Arc::downgrade(&tab);
        if heard.iter().any(|tab| tab.ptr_eq(&page)) {
            continue;
        }
        heard.push(page.clone());
        let _ = tab.add_event_listener(Arc::new(move |event: &Event| {
            let Some(tab) = page.upgrade() else { return };
            match event {
                Event::PageJavascriptDialogOpening(event) => {
                    let question = serde_json::to_value(&event.params).map(|params| crate::pane_link::question(&params)).unwrap_or_default();
                    asked(|all| all.insert(tab.get_target_id().clone(), Asked { tab: tab.clone(), question, late: false }));
                }
                Event::PageJavascriptDialogClosed(_) => {
                    asked(|all| all.remove(tab.get_target_id()));
                }
                _ => {}
            }
        }));
    }
}

fn user_acts(target: &str) {
    crate::agent_browser::user_acts();
    crate::browser::user_acts(target);
}

static ENDPOINT: Mutex<Option<(std::time::Instant, String)>> = Mutex::new(None);

fn endpoint() -> Option<String> {
    let mut seen = ENDPOINT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, ws)) = seen.as_ref() {
        if at.elapsed() < Duration::from_secs(1) {
            return Some(ws.clone());
        }
    }
    let ws = crate::agent_browser::ws_url();
    *seen = ws.clone().map(|ws| (std::time::Instant::now(), ws));
    ws
}

pub(crate) struct HeldTab {
    pub(crate) tab: Arc<Tab>,
    pub(crate) _browser: Option<Browser>,
}

impl std::ops::Deref for HeldTab {
    type Target = Arc<Tab>;
    fn deref(&self) -> &Arc<Tab> {
        &self.tab
    }
}

fn hold(browser: &Browser, target: &str) -> Result<HeldTab, String> {
    Ok(HeldTab { tab: find_tab(browser, target)?, _browser: Some(browser.clone()) })
}

fn tab(state: &PaneState, target: &str) -> Result<HeldTab, String> {
    with_browser(state, |browser| hold(browser, target))
}

pub(crate) fn find_tab(browser: &Browser, target: &str) -> Result<Arc<Tab>, String> {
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
pub async fn pane_close_tab(state: tauri::State<'_, PaneState>, target: String) -> Result<(), String> {
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| {
            let closed = within(&t, |tab| tab.close(false).map(|_| ()).map_err(|e| e.to_string()));
            if silent(&closed) { Ok(()) } else { closed }
        });
        drop_on_error(state, r)
    }).await
}

#[tauri::command]
pub async fn pane_icon(url: String) -> Result<String, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Not a web address.".into());
    }
    let mut res = crate::http_builder().timeout(std::time::Duration::from_secs(5)).build().map_err(|e| e.to_string())?
        .get(&url).send().await.map_err(|e| e.to_string())?;
    let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default()
        .split(';').next().unwrap_or_default().trim().to_owned();
    if !res.status().is_success() || !kind.starts_with("image/") || res.content_length().is_some_and(|n| n > 100_000) {
        return Err("No icon.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > 100_000 {
            return Err("Icon too large.".into());
        }
    }
    Ok(format!("data:{kind};base64,{}", crate::bridge::base64_encode(&bytes)))
}

#[tauri::command]
pub async fn pane_new_tab(state: tauri::State<'_, PaneState>) -> Result<String, String> {
    blocking(state.inner(), |state| {
        let r = with_browser(state, |browser| {
            browser.new_tab().map(|t| t.get_target_id().clone()).map_err(|e| e.to_string())
        });
        drop_on_error(state, r)
    }).await
}

fn drop_on_error<T>(state: &PaneState, r: Result<T, String>) -> Result<T, String> {
    if r.is_err() {
        *ENDPOINT.lock().unwrap_or_else(|e| e.into_inner()) = None;
        if let Ok(mut g) = state.0.lock() {
            if !holds_question() {
                *g = None;
                asked(HashMap::clear);
            }
        }
    }
    r
}

const SILENT: &str = "The browser did not answer.";

fn within<T: Send + 'static>(tab: &Arc<Tab>, work: impl FnOnce(&Tab) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (done, result) = std::sync::mpsc::channel();
    let tab = tab.clone();
    std::thread::spawn(move || done.send(work(&tab)));
    result.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| Err(SILENT.into()))
}

fn silent<T>(r: &Result<T, String>) -> bool {
    r.as_ref().is_err_and(|e| e == SILENT)
}

fn measure(tab: &Arc<Tab>) -> Result<Vec<f64>, String> {
    text(tab, "JSON.stringify([innerWidth, innerHeight])").and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
}

fn page_size(tab: &Arc<Tab>) -> Vec<f64> {
    measure(tab).unwrap_or_else(|_| vec![0.0, 0.0])
}

fn fit_page(tab: &Arc<Tab>, width: Option<f64>, height: Option<f64>, scale: Option<f64>) -> Result<Vec<f64>, String> {
    let size = measure(tab);
    if silent(&size) {
        return size;
    }
    let size = size.unwrap_or_else(|_| vec![0.0, 0.0]);
    let (Some(w), Some(h)) = (width.map(f64::round), height.map(f64::round)) else { return Ok(size) };
    let (cw, ch) = (size.first().copied().unwrap_or(0.0), size.get(1).copied().unwrap_or(0.0));
    if w < 200.0 || h < 200.0 || ((cw - w).abs() < 2.0 && (ch - h).abs() < 2.0) {
        return Ok(size);
    }
    {
        let sizing = sizing(tab.get_target_id());
        let _sizing = sizing.lock().unwrap_or_else(|e| e.into_inner());
        set_size(tab, w, h, scale, false)?;
    }
    Ok(page_size(tab))
}

fn sizing(target: &str) -> Arc<Mutex<()>> {
    static EACH: std::sync::LazyLock<Mutex<std::collections::HashMap<String, Arc<Mutex<()>>>>> = std::sync::LazyLock::new(Default::default);
    EACH.lock().unwrap_or_else(|e| e.into_inner()).entry(target.to_owned()).or_default().clone()
}

fn set_size(tab: &Arc<Tab>, w: f64, h: f64, scale: Option<f64>, mobile: bool) -> Result<(), String> {
    if let Some(answer) = crate::pane_link::call(tab.get_target_id(), "Emulation.setDeviceMetricsOverride", serde_json::json!({
        "width": w as u32, "height": h as u32, "deviceScaleFactor": scale.unwrap_or(1.0).clamp(1.0, 2.0), "mobile": mobile,
    })) {
        return answer.map(|_| ());
    }
    within(tab, move |tab| tab.call_method(Emulation::SetDeviceMetricsOverride {
        width: w as u32,
        height: h as u32,
        device_scale_factor: scale.unwrap_or(1.0).clamp(1.0, 2.0),
        mobile,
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
    .map(|_| ())
    .map_err(|e| e.to_string()))
}

fn act_as_phone(tab: &Arc<Tab>) {
    let agent = text(tab, "navigator.userAgent").unwrap_or_default();
    let version = agent.split("Chrome/").nth(1).and_then(|rest| rest.split('.').next()).unwrap_or("140");
    let target = tab.get_target_id();
    crate::pane_link::send(target, "Emulation.setTouchEmulationEnabled", serde_json::json!({"enabled": true, "maxTouchPoints": 5}));
    crate::pane_link::send(target, "Emulation.setUserAgentOverride", serde_json::json!({
        "userAgent": format!("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{version}.0.0.0 Mobile Safari/537.36"),
        "platform": "Linux armv81",
    }));
}

const FIND: &str = r#"(() => {
  const wanted = TEXT;
  const chosen = getSelection();
  if (!wanted) return chosen.removeAllRanges(), "";
  if (RESTART && chosen.rangeCount) chosen.collapse(chosen.getRangeAt(0).startContainer, chosen.getRangeAt(0).startOffset);
  return window.find(wanted, false, BACK, true, false, true) ? "found" : "";
})()"#;

fn find_text(tab: &Arc<Tab>, wanted: &str, back: bool, restart: bool) -> Result<bool, String> {
    let script = FIND.replace("BACK", &back.to_string()).replace("RESTART", &restart.to_string())
        .replace("TEXT", &serde_json::json!(wanted).to_string());
    text(tab, &script).map(|found| found == "found")
}

#[tauri::command]
pub async fn pane_find(state: tauri::State<'_, PaneState>, target: String, text: String, back: bool, restart: bool) -> Result<bool, String> {
    blocking(state.inner(), move |state| tab(state, &target).and_then(|t| find_text(&t, &text, back, restart))).await
}

fn picture(tab: &Arc<Tab>) -> Result<Vec<u8>, String> {
    let taken = within(tab, |tab| tab.capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true).map_err(|e| e.to_string()));
    if silent(&taken) { Ok(Vec::new()) } else { taken }
}

#[tauri::command]
pub async fn pane_snapshot(
    state: tauri::State<'_, PaneState>,
    selected: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    scale: Option<f64>,
    image: Option<bool>,
) -> Result<serde_json::Value, String> {
    static FOLLOW: std::sync::LazyLock<Mutex<Follow>> = std::sync::LazyLock::new(Default::default);
    blocking(state.inner(), move |state| {
        let r = (|| {
            let (t, tabs) = with_browser(state, |browser| {
                let tabs = pages(&crate::agent_browser::pages().ok_or("Could not list browser tabs.")?.into());
                let target = FOLLOW.lock().map_err(|e| e.to_string())?.target(&tabs, selected.as_deref())
                    .ok_or("no_open_tab")?;
                Ok((hold(browser, &target)?, tabs))
            })?;
            asked(|all| all.retain(|id, _| tabs.iter().any(|tab| tab.id == *id)));
            let asking = crate::pane_link::asking(Some(t.get_target_id())) || asked(|all| all.contains_key(t.get_target_id()));
            let plain = image == Some(false) || asking;
            let size = if plain { measure(&t) } else { fit_page(&t, width, height, scale) };
            let quiet = silent(&size);
            let size = if plain || quiet { size.unwrap_or_default() } else { size? };
            let img = if plain || quiet { Vec::new() } else { picture(&t)? };
            let read = |expression| if quiet { Err(SILENT.into()) } else { text(&t, expression) };
            Ok(serde_json::json!({
                "target": t.get_target_id(),
                "tabs": tabs,
                "url": t.get_url(),
                "title": read("document.title").unwrap_or_default(),
                "image": crate::bridge::base64_encode(&img),
                "streaming": crate::pane_link::live(t.get_target_id()),
                "failed": read("location.protocol").is_ok_and(|p| p == "chrome-error:"),
                "width": size.first().copied().unwrap_or(0.0),
                "height": size.get(1).copied().unwrap_or(0.0),
            }))
        })();
        drop_on_error(state, r)
    }).await
}

#[tauri::command]
pub async fn pane_stream(
    state: tauri::State<'_, PaneState>,
    target: String,
    width: f64,
    height: f64,
    scale: Option<f64>,
    phone: Option<bool>,
    frames: tauri::ipc::Channel<serde_json::Value>,
) -> Result<(u64, Vec<f64>), String> {
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| stream(&t, &crate::browser_link::page_url(&target)?, width, height, scale, phone == Some(true), move |frame| {
            let _ = frames.send(frame);
        }));
        drop_on_error(state, r)
    }).await
}

fn stream(tab: &Arc<Tab>, page: &str, width: f64, height: f64, scale: Option<f64>, phone: bool, frame: impl Fn(serde_json::Value) + Send + 'static) -> Result<(u64, Vec<f64>), String> {
    let target = tab.get_target_id();
    let late = asked(|all| all.get_mut(target).filter(|_| !crate::pane_link::live(target)).map(|one| {
        one.late = true;
        one.question.clone()
    }));
    if late.is_some() {
        return Ok((crate::pane_link::start(page, target, late, frame)?, vec![0.0, 0.0]));
    }
    tab.bring_to_front().map_err(|e| e.to_string())?;
    let id = {
        let sizing = sizing(target);
        let _sizing = sizing.lock().unwrap_or_else(|e| e.into_inner());
        if !crate::pane_link::live(target) {
            tab.call_method(Emulation::ClearDeviceMetricsOverride(None)).map_err(|e| e.to_string())?;
        }
        let id = crate::pane_link::start(page, target, None, frame)?;
        if width >= 200.0 && height >= 200.0 {
            let _ = set_size(tab, width.round(), height.round(), scale, phone);
        }
        if phone {
            act_as_phone(tab);
        }
        id
    };
    if crate::agent_browser::headless() {
        ask_for_files(target);
    }
    let scale = scale.unwrap_or(1.0).clamp(1.0, 2.0);
    crate::pane_link::send(target, "Page.startScreencast", serde_json::json!({
        "format": "jpeg", "quality": 80, "maxWidth": (width * scale) as u32, "maxHeight": (height * scale) as u32,
    }));
    Ok((id, page_size(tab)))
}

#[tauri::command]
pub async fn pane_answer(target: String, accept: bool, text: Option<String>) -> Result<(), String> {
    if let Some(tab) = asked(|all| all.get(&target).filter(|one| one.late).map(|one| one.tab.clone())) {
        return blocking(&(), move |_| {
            let dialog = tab.get_dialog();
            if accept { dialog.accept(text) } else { dialog.dismiss() }.map_err(|e| e.to_string())
        }).await;
    }
    let mut params = serde_json::json!({ "accept": accept });
    if let Some(text) = text {
        params["promptText"] = text.into();
    }
    crate::pane_link::send(&target, "Page.handleJavaScriptDialog", params);
    Ok(())
}

#[tauri::command]
pub fn pane_stream_stop(id: Option<u64>) {
    crate::pane_link::stop(id);
}

fn mouse(tab: &Tab, kind: &str, x: f64, y: f64, buttons: u32, clicks: u32) -> Result<(), String> {
    let kind = match kind {
        "down" => Input::DispatchMouseEventTypeOption::MousePressed,
        "up" => Input::DispatchMouseEventTypeOption::MouseReleased,
        _ => Input::DispatchMouseEventTypeOption::MouseMoved,
    };
    let moving = matches!(kind, Input::DispatchMouseEventTypeOption::MouseMoved);
    let name = match kind {
        Input::DispatchMouseEventTypeOption::MousePressed => "mousePressed",
        Input::DispatchMouseEventTypeOption::MouseReleased => "mouseReleased",
        _ => "mouseMoved",
    };
    if crate::pane_link::send(tab.get_target_id(), "Input.dispatchMouseEvent", serde_json::json!({
        "type": name, "x": x, "y": y, "buttons": buttons,
        "button": if !moving || buttons & 1 == 1 { "left" } else { "none" },
        "clickCount": if moving { 0 } else { clicks.max(1) },
    })) {
        return Ok(());
    }
    tab.call_method(Input::DispatchMouseEvent {
        Type: kind,
        x, y, delta_x: None, delta_y: None,
        modifiers: None, timestamp: None,
        button: (!moving || buttons & 1 == 1).then_some(Input::MouseButton::Left),
        buttons: Some(buttons),
        click_count: (!moving).then_some(clicks.max(1)),
        force: None, tangential_pressure: None,
        tilt_x: None, tilt_y: None, twist: None, pointer_Type: None,
    }).map(|_| ()).map_err(|err| err.to_string())
}

const CURSOR: &str = r#"(() => {
  const el = document.elementFromPoint(X, Y);
  if (!el) return "default";
  const cursor = getComputedStyle(el).cursor;
  if (cursor !== "auto") return cursor;
  if (el.isContentEditable || el.matches("textarea, input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file])")) return "text";
  const range = document.caretRangeFromPoint(X, Y);
  if (range && range.startContainer.nodeType === 3 && getComputedStyle(el).userSelect !== "none") {
    const all = document.createRange();
    all.selectNodeContents(range.startContainer);
    for (const r of all.getClientRects()) if (X >= r.left && X <= r.right && Y >= r.top && Y <= r.bottom) return "text";
  }
  return "default";
})()"#;

fn text(tab: &Arc<Tab>, expression: &str) -> Result<String, String> {
    if let Some(answer) = crate::pane_link::call(tab.get_target_id(), "Runtime.evaluate", serde_json::json!({"expression": expression, "returnByValue": true})) {
        return answer.map(|v| v["result"]["value"].as_str().unwrap_or_default().to_owned());
    }
    if asked(|all| all.contains_key(tab.get_target_id())) {
        return Err("The page asks a question. Answer it first.".into());
    }
    let expression = expression.to_owned();
    within(tab, move |tab| tab.evaluate(&expression, false)
        .map(|o| o.value.and_then(|v| v.as_str().map(String::from)).unwrap_or_default())
        .map_err(|e| e.to_string()))
}

fn select(tab: &Arc<Tab>, at: Option<(f64, f64)>, chosen: Option<(u32, &str)>) -> Result<String, String> {
    text(tab, &include_str!("pane_select.js").replacen("AT;", &format!("{};", serde_json::json!(at)), 1).replacen("CHOSEN;", &format!("{};", serde_json::json!(chosen)), 1))
}

fn choices(tab: &Arc<Tab>, at: Option<(f64, f64)>) -> Option<serde_json::Value> {
    serde_json::from_str(&select(tab, at, None).ok()?).ok()
}

fn ask_for_files(target: &str) {
    crate::pane_link::send(target, "Page.setInterceptFileChooserDialog", serde_json::json!({"enabled": true}));
}

fn give_files(target: &str, node: i64, paths: &[String]) -> Result<(), String> {
    crate::pane_link::call(target, "DOM.setFileInputFiles", serde_json::json!({"files": paths, "backendNodeId": node}))
        .ok_or("This page changed. Choose the files again.")?.map(|_| ())
}

#[tauri::command]
pub async fn pane_files(target: String, node: i64, paths: Vec<String>) -> Result<(), String> {
    user_acts(&target);
    blocking(&(), move |_| give_files(&target, node, &paths)).await
}

#[tauri::command]
pub async fn pane_choose(state: tauri::State<'_, PaneState>, target: String, index: u32, label: String) -> Result<(), String> {
    user_acts(&target);
    blocking(state.inner(), move |state| {
        let done = tab(state, &target).and_then(|t| select(&t, None, Some((index, &label))))?;
        if done.is_empty() { Err("This list changed. Open it again.".into()) } else { Ok(()) }
    }).await
}

#[tauri::command]
pub async fn pane_mouse(state: tauri::State<'_, PaneState>, target: String, kind: String, x: f64, y: f64, buttons: u32, clicks: u32) -> Result<Option<serde_json::Value>, String> {
    if kind == "down" {
        user_acts(&target);
    }
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| {
            if kind == "down" {
                if let Some(list) = choices(&t, Some((x, y))) {
                    return Ok(Some(list));
                }
            }
            mouse(&t, &kind, x, y, buttons, clicks).map(|_| None)
        });
        drop_on_error(state, r)
    }).await
}

#[tauri::command]
pub async fn pane_cursor(state: tauri::State<'_, PaneState>, target: String, x: f64, y: f64) -> Result<String, String> {
    blocking(state.inner(), move |state| tab(state, &target).and_then(|t| text(&t, &CURSOR.replace('X', &x.to_string()).replace('Y', &y.to_string())))).await
}

#[derive(serde::Deserialize, serde::Serialize, Default)]
#[serde(default)]
pub struct Picked {
    name: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    selector: String,
    text: String,
    html: String,
    styles: String,
    url: String,
    title: String,
    image: String,
}

fn pick(tab: &Arc<Tab>, x: f64, y: f64, full: bool) -> Result<Option<Picked>, String> {
    let script = include_str!("pick.js").replace("AT_X", &x.to_string()).replace("AT_Y", &y.to_string()).replace("FULL", &full.to_string());
    let found = text(tab, &script)?;
    let Ok(mut picked) = serde_json::from_str::<Picked>(&found) else { return Ok(None) };
    let clip = |value: &mut String, most: usize| if value.chars().count() > most { *value = value.chars().take(most).collect() };
    clip(&mut picked.name, 120);
    clip(&mut picked.selector, 500);
    clip(&mut picked.text, 1000);
    clip(&mut picked.html, 4000);
    clip(&mut picked.styles, 600);
    clip(&mut picked.url, 2000);
    clip(&mut picked.title, 200);
    picked.image = String::new();
    if full {
        let size = page_size(tab);
        let (left, top) = ((picked.x - 12.0).max(0.0), (picked.y - 12.0).max(0.0));
        let (right, bottom) = ((picked.x + picked.width + 12.0).min(size[0]), (picked.y + picked.height + 12.0).min(size[1]));
        if right - left >= 1.0 && bottom - top >= 1.0 {
            let scroll = tab.call_method(Page::GetLayoutMetrics(None)).map_err(|e| e.to_string())?.css_visual_viewport;
            let area = Page::Viewport { x: left + scroll.page_x, y: top + scroll.page_y, width: right - left, height: bottom - top, scale: 1.0 };
            picked.image = tab.capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(80), Some(area), true)
                .map(|bytes| crate::bridge::base64_encode(&bytes)).unwrap_or_default();
        }
    }
    Ok(Some(picked))
}

#[tauri::command]
pub async fn pane_pick(state: tauri::State<'_, PaneState>, target: String, x: f64, y: f64, full: bool) -> Result<Option<Picked>, String> {
    blocking(state.inner(), move |state| tab(state, &target).and_then(|t| pick(&t, x, y, full))).await
}

#[tauri::command]
pub async fn pane_selection(state: tauri::State<'_, PaneState>, target: String, all: bool) -> Result<String, String> {
    blocking(state.inner(), move |state| tab(state, &target).and_then(|t| text(&t, if all { "document.execCommand('selectAll'), ''" } else { "String(getSelection())" }))).await
}

#[tauri::command]
pub async fn pane_type(state: tauri::State<'_, PaneState>, target: String, text: String) -> Result<Option<serde_json::Value>, String> {
    if text.chars().count() > 200_000 {
        return Err("You can paste up to 200,000 characters into the page at once.".into());
    }
    user_acts(&target);
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| {
            if text == " " {
                if let Some(list) = choices(&t, None) {
                    return Ok(Some(list));
                }
            }
            write(&t, &text).map(|_| None)
        });
        drop_on_error(state, r)
    }).await
}

fn key_code(key: &str) -> Option<(&str, u32)> {
    Some(match key {
        "Enter" => (key, 13),
        "Backspace" => (key, 8),
        "Tab" => (key, 9),
        "Escape" => (key, 27),
        "PageUp" => (key, 33),
        "PageDown" => (key, 34),
        "End" => (key, 35),
        "Home" => (key, 36),
        "ArrowLeft" => (key, 37),
        "ArrowUp" => (key, 38),
        "ArrowRight" => (key, 39),
        "ArrowDown" => (key, 40),
        "Delete" => (key, 46),
        "x" => ("KeyX", 88),
        "z" => ("KeyZ", 90),
        _ => return None,
    })
}

#[derive(serde::Deserialize, Clone, Copy, Default, PartialEq)]
pub struct Held {
    shift: bool,
    alt: bool,
    command: bool,
}

fn mac_edit(key: &str, held: Held) -> Option<String> {
    let pick = |plain: &str, alt: &str, command: &str| Some(if held.command { command } else if held.alt { alt } else { plain }.to_owned());
    let moved = match key {
        "z" if held.command => return Some(if held.shift { "redo" } else { "undo" }.into()),
        "x" if held.command => return Some("cut".into()),
        "Backspace" => return pick("deleteBackward", "deleteWordBackward", "deleteToBeginningOfLine"),
        "Delete" => return pick("deleteForward", "deleteWordForward", "deleteToEndOfLine"),
        "ArrowLeft" => pick("moveLeft", "moveWordLeft", "moveToLeftEndOfLine"),
        "ArrowRight" => pick("moveRight", "moveWordRight", "moveToRightEndOfLine"),
        "ArrowUp" => pick("moveUp", "moveToBeginningOfParagraph", "moveToBeginningOfDocument"),
        "ArrowDown" => pick("moveDown", "moveToEndOfParagraph", "moveToEndOfDocument"),
        "Home" => pick("moveToBeginningOfDocument", "moveToBeginningOfDocument", "moveToBeginningOfDocument"),
        "End" => pick("moveToEndOfDocument", "moveToEndOfDocument", "moveToEndOfDocument"),
        _ => None,
    }?;
    Some(if held.shift { moved + "AndModifySelection" } else { moved })
}

fn send_key(tab: &Tab, event: serde_json::Value) -> Result<(), String> {
    if crate::pane_link::send(tab.get_target_id(), "Input.dispatchKeyEvent", event.clone()) {
        return Ok(());
    }
    let event: Input::DispatchKeyEvent = serde_json::from_value(event).map_err(|e| e.to_string())?;
    tab.call_method(event).map(|_| ()).map_err(|e| e.to_string())
}

fn press(tab: &Tab, key: &str, held: Held) -> Result<(), String> {
    let (code, number) = key_code(key).ok_or("unsupported key")?;
    let command = if cfg!(target_os = "macos") { 4 } else { 2 };
    let modifiers = u32::from(held.alt) | if held.command { command } else { 0 } | if held.shift { 8 } else { 0 };
    let event = serde_json::json!({ "type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": number, "modifiers": modifiers });
    let mut down = event.clone();
    down["type"] = "rawKeyDown".into();
    if key == "Enter" && !held.command {
        down["type"] = "keyDown".into();
        down["text"] = "\r".into();
    }
    if cfg!(target_os = "macos") && held != Held::default() {
        if let Some(name) = mac_edit(key, held) {
            down["commands"] = serde_json::json!([name]);
        }
    }
    send_key(tab, down)?;
    send_key(tab, event)
}

const SIGNS: [(&str, &str, u32); 12] = [
    (" ", "Space", 32), (";:", "Semicolon", 186), ("=+", "Equal", 187), (",<", "Comma", 188), ("-_", "Minus", 189), (".>", "Period", 190),
    ("/?", "Slash", 191), ("`~", "Backquote", 192), ("[{", "BracketLeft", 219), ("\\|", "Backslash", 220), ("]}", "BracketRight", 221), ("'\"", "Quote", 222),
];

fn char_code(typed: char) -> Option<(String, u32)> {
    if typed.is_ascii_alphabetic() {
        let letter = typed.to_ascii_uppercase();
        return Some((format!("Key{letter}"), letter as u32));
    }
    if let Some(digit) = typed.to_digit(10).or_else(|| ")!@#$%^&*(".find(typed).map(|at| at as u32)) {
        return Some((format!("Digit{digit}"), 48 + digit));
    }
    SIGNS.iter().find(|(signs, ..)| signs.contains(typed)).map(|(_, code, number)| ((*code).to_owned(), *number))
}

fn write(tab: &Tab, text: &str) -> Result<(), String> {
    let mut chars = text.chars();
    if let (Some(typed), None) = (chars.next(), chars.next()) {
        if let Some((code, number)) = char_code(typed) {
            let event = |kind| serde_json::json!({ "type": kind, "key": text, "text": text, "code": code, "windowsVirtualKeyCode": number });
            send_key(tab, event("keyDown"))?;
            return send_key(tab, event("keyUp"));
        }
    }
    if crate::pane_link::send(tab.get_target_id(), "Input.insertText", serde_json::json!({ "text": text })) {
        return Ok(());
    }
    tab.send_character(text).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pane_key(state: tauri::State<'_, PaneState>, target: String, key: String, held: Option<Held>) -> Result<Option<serde_json::Value>, String> {
    if key_code(&key).is_none() {
        return Err("unsupported key".into());
    }
    user_acts(&target);
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| {
            if cfg!(target_os = "macos") && ["ArrowUp", "ArrowDown"].contains(&key.as_str()) {
                if let Some(list) = choices(&t, None) {
                    return Ok(Some(list));
                }
            }
            press(&t, &key, held.unwrap_or_default()).map(|_| None)
        });
        drop_on_error(state, r)
    }).await
}

#[tauri::command]
pub async fn pane_scroll(state: tauri::State<'_, PaneState>, target: String, x: f64, y: f64, dx: f64, dy: f64) -> Result<(), String> {
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| scroll_page(&t, x, y, dx, dy));
        drop_on_error(state, r)
    }).await
}

fn scroll_page(tab: &Tab, x: f64, y: f64, dx: f64, dy: f64) -> Result<(), String> {
    if crate::pane_link::send(tab.get_target_id(), "Input.dispatchMouseEvent", serde_json::json!({
        "type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy,
    })) {
        return Ok(());
    }
    tab.call_method(Input::DispatchMouseEvent {
        Type: Input::DispatchMouseEventTypeOption::MouseWheel,
        x, y, delta_x: Some(dx), delta_y: Some(dy),
        modifiers: None, timestamp: None, button: None, buttons: None,
        click_count: None, force: None, tangential_pressure: None,
        tilt_x: None, tilt_y: None, twist: None, pointer_Type: None,
    }).map(|_| ()).map_err(|err| err.to_string())
}

fn local_host(host: &str) -> bool {
    use std::net::IpAddr;
    let name = host.to_ascii_lowercase();
    match name.parse() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified() || ip.is_unique_local() || ip.is_unicast_link_local(),
        Err(_) => name == "localhost" || [".localhost", ".local", ".test"].iter().any(|end| name.ends_with(end)),
    }
}

fn address(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let authority = raw.split(['/', '?', '#']).next().unwrap_or_default();
    let bracketed = authority.strip_prefix('[').and_then(|rest| rest.split_once(']'))
        .filter(|(host, _)| host.parse::<std::net::Ipv6Addr>().is_ok());
    let (host, port) = match bracketed {
        Some((host, rest)) => (host, rest.strip_prefix(':')),
        None => authority.split_once(':').map_or((authority, None), |(host, port)| (host, Some(port))),
    };
    let has_port = !host.is_empty() && port.is_some_and(|port| port.parse::<u16>().is_ok());
    let target = if raw.contains(char::is_whitespace) {
        None
    } else if raw.split_once("://").is_some_and(|(scheme, _)| !scheme.contains(['/', '?', '#', '.'])) {
        Some(raw.to_owned())
    } else if local_host(host) || (has_port && !host.contains('.') && bracketed.is_none()) {
        Some(format!("http://{raw}"))
    } else if host.contains('.') || bracketed.is_some() {
        Some(format!("https://{raw}"))
    } else {
        None
    };
    let target = target.unwrap_or_else(|| format!("https://www.google.com/search?q={}", urlencoding::encode(raw)));
    crate::external_url(&target).map(String::from)
}

#[tauri::command]
pub async fn pane_navigate(state: tauri::State<'_, PaneState>, target: String, action: String, url: Option<String>) -> Result<(), String> {
    user_acts(&target);
    if action == "open" {
        crate::agent_browser::touch();
        let address = address(url.as_deref().unwrap_or_default())?;
        return blocking(state.inner(), move |state| {
            let opened = crate::pane_link::navigate(&crate::browser_link::page_url(&target)?, &address);
            if opened.is_err() && crate::agent_browser::ws_url().is_none() {
                return drop_on_error(state, Err("not_running".into()));
            }
            opened
        }).await;
    }
    blocking(state.inner(), move |state| {
        let r = tab(state, &target).and_then(|t| {
            let res = match action.as_str() {
                "back" => t.evaluate("history.back()", false).map(|_| ()),
                "forward" => t.evaluate("history.forward()", false).map(|_| ()),
                "reload" => t.reload(false, None).map(|_| ()),
                _ => t.call_method(Page::StopLoading(None)).map(|_| ()),
            };
            res.map_err(|e| e.to_string())
        });
        drop_on_error(state, r)
    }).await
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
        for local in ["site.localhost:8000", "192.168.1.20:3000", "0.0.0.0:8000", "devbox:8000", "[::1]:5173", "shop.test", "10.0.0.4"] {
            assert_eq!(address(local).unwrap(), format!("http://{local}/"));
        }
        assert_eq!(address("example.com").unwrap(), "https://example.com/");
        assert_eq!(address("example.com:8443/a").unwrap(), "https://example.com:8443/a");
        assert_eq!(address("web.archive.org/web/2020/https://example.com").unwrap(), "https://web.archive.org/web/2020/https://example.com");
        assert_eq!(address("localhost:5173/login?back=http://localhost:5173/").unwrap(), "http://localhost:5173/login?back=http://localhost:5173/");
        assert!(address("file:///etc/hosts").is_err() && address("chrome://settings").is_err());
        assert_eq!(address("8.8.8.8").unwrap(), "https://8.8.8.8/");
        assert_eq!(address("error:foo").unwrap(), "https://www.google.com/search?q=error%3Afoo");
        assert_eq!(address("devbox").unwrap(), "https://www.google.com/search?q=devbox");
        assert_eq!(address("C++ & C#").unwrap(), "https://www.google.com/search?q=C%2B%2B%20%26%20C%23");
    }

    #[test]
    #[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
    fn a_picked_element_has_its_text_and_picture() {
        let options = headless_chrome::LaunchOptions::default_builder()
            .path(Some(std::env::var_os("ALTER_TEST_CHROME").unwrap().into()))
            .build().unwrap();
        let browser = Browser::new(options).unwrap();
        let tab = browser.new_tab().unwrap();
        set_size(&tab, 500.0, 600.0, Some(2.0), false).unwrap();
        tab.evaluate(r#"document.body.innerHTML = '<main style="height:3000px;position:relative"><form id="login"><button class="save wide big" style="position:absolute;left:100px;top:1200px;width:200px;height:50px;background:rgb(255,0,0);border:0">Save<input type="password" value="hidden"></button></form></main>'; document.body.style.cssText = 'margin:0;background:white'; scrollTo(0, 1000)"#, false).unwrap();
        let small = pick(&tab, 150.0, 210.0, false).unwrap().unwrap();
        assert_eq!((small.name.as_str(), small.x, small.y, small.width), ("button.save.wide", 100.0, 200.0, 200.0));
        assert!(small.html.is_empty() && small.image.is_empty());
        let full = pick(&tab, 110.0, 245.0, true).unwrap().unwrap();
        assert_eq!(full.selector, "#login > button");
        assert!(full.html.contains("Save") && !full.html.contains("hidden") && full.styles.contains("rgb(255, 0, 0)"));
        let probe = format!("(async () => {{ const i = new Image(); i.src = 'data:image/jpeg;base64,{}'; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const at = (x, y) => g.getImageData(i.width * x / 224, i.height * y / 74, 1, 1).data[1]; return JSON.stringify([i.width / i.height, at(4, 4) > 200, at(16, 16) < 60, at(208, 58) < 60, at(220, 70) > 200]); }})()", full.image);
        let seen = tab.evaluate(&probe, true).unwrap().value.unwrap();
        let seen: serde_json::Value = serde_json::from_str(seen.as_str().unwrap()).unwrap();
        assert!((seen[0].as_f64().unwrap() - 224.0 / 74.0).abs() < 0.05, "{seen}");
        assert_eq!(seen.as_array().unwrap()[1..], [true, true, true, true]);
        assert!(pick(&tab, 5000.0, 5000.0, true).unwrap().is_none());
    }

    #[test]
    #[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
    fn a_phone_sized_page_takes_clicks_and_search_and_goes_back_to_normal() {
        let options = headless_chrome::LaunchOptions::default_builder()
            .path(Some(std::env::var_os("ALTER_TEST_CHROME").unwrap().into()))
            .build().unwrap();
        let browser = Browser::new(options).unwrap();
        let tab = browser.new_tab().unwrap();
        let page = browser.get_ws_url().split("browser/").next().unwrap().to_owned() + "page/" + tab.get_target_id();
        let read = |script: &str| text(&tab, script).unwrap();
        let open = |head: &str| {
            let html = format!("<!doctype html>{head}<body style='margin:0'><button style='position:absolute;left:10%;top:300px;width:40%;height:60px' onclick='document.title=`Saved`'>Save</button><p style='margin-top:4000px'>Second needle</p><p>Third NEEDLE</p>");
            tab.navigate_to(&format!("data:text/html,{}", urlencoding::encode(&html))).unwrap();
            assert!((0..100).any(|_| {
                std::thread::sleep(Duration::from_millis(30));
                text(&tab, "document.readyState + document.querySelectorAll('p').length").is_ok_and(|seen| seen == "complete2")
            }));
        };
        let (id, _) = stream(&tab, &page, 390., 844., Some(2.), true, |_| {}).unwrap();
        for (head, wide) in [("<meta name=viewport content='width=device-width'>", 390.), ("", 980.)] {
            open(head);
            let size = page_size(&tab);
            assert_eq!(size[0], wide);
            assert_eq!(read("[navigator.maxTouchPoints, /Android.*Mobile/.test(navigator.userAgent), matchMedia('(pointer: coarse)').matches].join()"), "5,true,true");
            let (x, y) = (wide * 0.3, 330.);
            assert_eq!(pick(&tab, x, y, false).unwrap().unwrap().name, "button");
            mouse(&tab, "down", x, y, 1, 1).unwrap();
            mouse(&tab, "up", x, y, 0, 1).unwrap();
            assert!((0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(20));
                read("document.title") == "Saved"
            }), "No click at {wide}");
        }
        let chosen = || read("getSelection().toString() + getSelection().anchorNode?.data?.slice(0, 3)");
        assert!(find_text(&tab, "need", false, true).unwrap());
        assert!(find_text(&tab, "needle", false, true).unwrap());
        assert_eq!(chosen(), "needleSec");
        assert_eq!(read("String(scrollY > 1000)"), "true");
        assert!(find_text(&tab, "needle", false, false).unwrap());
        assert_eq!(chosen(), "NEEDLEThi");
        assert!(find_text(&tab, "needle", false, false).unwrap());
        assert_eq!(chosen(), "needleSec");
        assert!(find_text(&tab, "needle", true, false).unwrap());
        assert_eq!(chosen(), "NEEDLEThi");
        assert!(!find_text(&tab, "\"); document.title = (\"", false, true).unwrap());
        assert_eq!(read("document.title"), "Saved");
        assert!(!find_text(&tab, "", false, true).unwrap());
        assert_eq!(read("String(getSelection())"), "");
        crate::pane_link::stop(Some(id));
        let (_, size) = stream(&tab, &page, 500., 700., Some(2.), false, |_| {}).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!((size, page_size(&tab)), (vec![500., 700.], vec![500., 700.]));
        assert_eq!(read("[navigator.maxTouchPoints, /Mobile/.test(navigator.userAgent)].join()"), "0,false");
        crate::pane_link::stop(None);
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
        tab.type_str("A").unwrap();
        tab.send_character("lter").unwrap();
        tab.find_element("button").unwrap().click().unwrap();
        assert_eq!(tab.get_title().unwrap(), "Alter");
        for (y, expression) in [(80., "document.querySelector('div').scrollTop"), (210., "scrollY")] {
            scroll_page(&tab, 80., y, 0., 240.).unwrap();
            assert!((0..50).any(|_| {
                std::thread::sleep(Duration::from_millis(20));
                tab.evaluate(expression, false).unwrap().value.unwrap().as_f64().unwrap() > 0.
            }), "No scroll in {expression}");
        }
        tab.evaluate("document.body.innerHTML = '<textarea></textarea>'; document.querySelector('textarea').focus(); addEventListener('keydown', e => window.last = [e.key, e.shiftKey, e.altKey].join())", false).unwrap();
        let value = || text(&tab, "document.querySelector('textarea').value").unwrap();
        let hold = |shift, alt, command| Held { shift, alt, command };
        tab.send_character("one two three").unwrap();
        press(&tab, "Enter", hold(true, false, false)).unwrap();
        assert_eq!(text(&tab, "last").unwrap(), "Enter,true,false");
        assert_eq!(value(), "one two three\n");
        press(&tab, "Backspace", Held::default()).unwrap();
        press(&tab, "ArrowLeft", hold(true, false, false)).unwrap();
        press(&tab, "ArrowLeft", hold(true, false, false)).unwrap();
        assert_eq!(text(&tab, "String(getSelection())").unwrap(), "ee");
        press(&tab, "Backspace", Held::default()).unwrap();
        assert_eq!(value(), "one two thr");
        press(&tab, "Backspace", hold(false, cfg!(target_os = "macos"), !cfg!(target_os = "macos"))).unwrap();
        assert_eq!(value(), "one two ");
        press(&tab, "z", hold(false, false, true)).unwrap();
        assert_eq!(value(), "one two thr");
        #[cfg(target_os = "macos")]
        {
            press(&tab, "ArrowLeft", hold(true, false, true)).unwrap();
            assert_eq!(text(&tab, "String(getSelection())").unwrap(), "one two thr");
            press(&tab, "x", hold(false, false, true)).unwrap();
            assert_eq!(value(), "");
        }
        let slow = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", slow.local_addr().unwrap());
        let going = tab.clone();
        let started = std::time::Instant::now();
        let navigation = std::thread::spawn(move || going.navigate_to(&address).map(|_| ()).map_err(|e| e.to_string()));
        std::thread::sleep(Duration::from_millis(700));
        assert!(!navigation.is_finished());
        tab.call_method(Page::StopLoading(None)).unwrap();
        assert!(navigation.join().unwrap().unwrap_err().contains("ERR_ABORTED"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(fit_page(&tab, Some(500.), Some(700.), Some(2.)).unwrap(), vec![500., 700.]);
        assert_eq!(tab.evaluate("devicePixelRatio", false).unwrap().value.unwrap().as_f64(), Some(2.));
        assert_eq!(fit_page(&tab, Some(120.), Some(700.), None).unwrap(), vec![500., 700.]);
        let second = browser.new_tab().unwrap();
        second.evaluate("document.title = 'Second'", false).unwrap();
        let first = find_tab(&browser, tab.get_target_id()).unwrap();
        assert_eq!(first.get_title().unwrap(), "Alter");
        assert_eq!(find_tab(&browser, second.get_target_id()).unwrap().get_title().unwrap(), "Second");
        assert!(!tab.capture_screenshot(Page::CaptureScreenshotFormatOption::Jpeg, Some(70), None, true).unwrap().is_empty());
        tab.evaluate(r#"document.body.innerHTML = '<p style="margin:0;font:20px/30px monospace">Alter browser pane</p><a href="/x" style="position:absolute;top:100px;left:0">Link</a>'; scrollTo(0, 0)"#, false).unwrap();
        let frames = Arc::new(Mutex::new(0));
        let seen = frames.clone();
        let page = browser.get_ws_url().split("browser/").next().unwrap().to_owned() + "page/" + tab.get_target_id();
        let earlier = Browser::connect(browser.get_ws_url()).unwrap();
        fit_page(&find_tab(&earlier, tab.get_target_id()).unwrap(), Some(400.), Some(600.), None).unwrap();
        let (first, _) = stream(&find_tab(&earlier, tab.get_target_id()).unwrap(), &page, 420., 700., None, false, |_| {}).unwrap();
        drop(earlier);
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(page_size(&tab), vec![420., 700.]);
        let (id, size) = stream(&tab, &page, 500., 700., Some(2.), false, move |frame| {
            assert!(frame.as_str().is_some_and(|data| !data.is_empty()));
            *seen.lock().unwrap() += 1;
        }).unwrap();
        assert!(id > first);
        assert_eq!(size, vec![500., 700.]);
        mouse(&tab, "move", 2., 15., 0, 0).unwrap();
        mouse(&tab, "down", 2., 15., 1, 1).unwrap();
        mouse(&tab, "move", 80., 15., 1, 0).unwrap();
        mouse(&tab, "up", 80., 15., 0, 1).unwrap();
        let picked = text(&tab, "String(getSelection())").unwrap();
        assert!(!picked.is_empty() && "Alter browser pane".starts_with(&picked), "Selected {picked:?}");
        assert_eq!(text(&tab, &CURSOR.replace('X', "40").replace('Y', "15")).unwrap(), "text");
        assert_eq!(text(&tab, &CURSOR.replace('X', "10").replace('Y', "108")).unwrap(), "pointer");
        assert_eq!(text(&tab, &CURSOR.replace('X', "400").replace('Y', "400")).unwrap(), "default");
        text(&tab, "document.execCommand('selectAll'), ''").unwrap();
        assert!(text(&tab, "String(getSelection())").unwrap().contains("Link"));
        assert!((0..100).any(|step| {
            tab.evaluate(&format!("document.body.style.background = 'rgb({step}, 0, 0)'"), false).unwrap();
            std::thread::sleep(Duration::from_millis(20));
            *frames.lock().unwrap() >= 2
        }), "Screencast frames: {}", *frames.lock().unwrap());
        crate::pane_link::stop(Some(id + 1));
        assert!(crate::pane_link::live(tab.get_target_id()));
        crate::pane_link::stop(Some(id));
        assert!(!crate::pane_link::live(tab.get_target_id()));
    }

    #[test]
    #[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
    fn the_pane_hears_of_downloads() {
        let folder = tempfile::tempdir().unwrap();
        let options = headless_chrome::LaunchOptions::default_builder()
            .path(Some(std::env::var_os("ALTER_TEST_CHROME").unwrap().into()))
            .build().unwrap();
        let browser = Browser::new(options).unwrap();
        let tab = browser.new_tab().unwrap();
        let page = browser.get_ws_url().split("browser/").next().unwrap().to_owned() + "page/" + tab.get_target_id();
        let frames = Arc::new(Mutex::new(Vec::new()));
        let seen = frames.clone();
        let (id, _) = stream(&tab, &page, 500., 700., None, false, move |frame| if frame.is_object() { seen.lock().unwrap().push(frame) }).unwrap();
        crate::pane_link::call(tab.get_target_id(), "Page.setDownloadBehavior", serde_json::json!({"behavior": "allow", "downloadPath": folder.path()})).unwrap().unwrap();
        text(&tab, "document.body.innerHTML = '<a download=report.txt href=\"data:text/plain,ready\">Get</a>'; document.querySelector('a').click(); ''").unwrap();
        assert!((0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(30));
            frames.lock().unwrap().len() == 2
        }), "{:?}", frames.lock().unwrap());
        let shown = |state: &str| serde_json::json!({"download": "report.txt", "state": state});
        assert_eq!(*frames.lock().unwrap(), [shown("inProgress"), shown("completed")]);
        assert!(folder.path().join("report.txt").exists());
        crate::pane_link::stop(Some(id));
    }

    #[test]
    #[ignore = "requires a local Chromium executable in ALTER_TEST_CHROME"]
    fn a_page_gets_the_files_the_user_chose() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let options = headless_chrome::LaunchOptions::default_builder()
            .path(Some(std::env::var_os("ALTER_TEST_CHROME").unwrap().into()))
            .build().unwrap();
        let browser = Browser::new(options).unwrap();
        let tab = browser.new_tab().unwrap();
        let page = browser.get_ws_url().split("browser/").next().unwrap().to_owned() + "page/" + tab.get_target_id();
        let asked = Arc::new(Mutex::new(None));
        let seen = asked.clone();
        let (id, _) = stream(&tab, &page, 500., 700., None, false, move |frame| if frame.is_object() { *seen.lock().unwrap() = Some(frame) }).unwrap();
        ask_for_files(tab.get_target_id());
        text(&tab, "document.body.innerHTML = '<input type=file style=\"position:absolute;left:0;top:0;width:200px;height:40px\">'; ''").unwrap();
        mouse(&tab, "down", 20., 20., 1, 1).unwrap();
        mouse(&tab, "up", 20., 20., 0, 1).unwrap();
        assert!((0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(30));
            asked.lock().unwrap().is_some()
        }));
        let asked = asked.lock().unwrap().take().unwrap();
        assert_eq!(asked["many"], false);
        give_files(tab.get_target_id(), asked["files"].as_i64().unwrap(), &[file.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(text(&tab, "document.querySelector('input').files[0].name").unwrap(), "notes.txt");
        crate::pane_link::stop(Some(id));
    }
}
