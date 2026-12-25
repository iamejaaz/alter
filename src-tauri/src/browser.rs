use headless_chrome::protocol::cdp::Page;
use headless_chrome::{Browser, Tab};
use std::sync::{Arc, Mutex};
use crate::browser_pane::{blocking, HeldTab};
use tauri::Manager;

#[derive(Default, Clone)]
pub struct BrowserState(pub Arc<Mutex<Option<Session>>>);

pub struct Session {
    browser: Browser,
    tab: Arc<Tab>,
    endpoint: Option<String>,
    since: std::time::Instant,
    used: std::time::Instant,
    _profile: Option<OwnProfile>,
}

struct OwnProfile(std::path::PathBuf);

impl Drop for OwnProfile {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn own_profile() -> std::path::PathBuf {
    crate::data_dir().join("own-browser-profile")
}

const OWN_IDLE: std::time::Duration = std::time::Duration::from_secs(600);

pub fn close_idle(state: &BrowserState) {
    let Ok(mut guard) = state.0.try_lock() else { return };
    let idle = guard.take_if(|session| session.endpoint.is_none() && session.used.elapsed() >= OWN_IDLE);
    drop(guard);
    drop(idle);
}

const NO_PAGE: &str = "No page is open. Open it again with browser_open.";

fn tab(state: &BrowserState, open: bool) -> Result<HeldTab, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let shared = crate::agent_browser::ws_url();
    let mut keep = None;
    let stale = guard.as_ref().is_some_and(|session| {
        let open = session.browser.get_tabs().lock().map(|tabs| tabs.iter().any(|tab| tab.get_target_id() == session.tab.get_target_id())).unwrap_or(false);
        if session.endpoint != shared || !open {
            return true;
        }
        if shared.is_none() {
            return session.browser.get_version().is_err();
        }
        keep = Some(session.tab.get_target_id().clone());
        session.since.elapsed() > crate::browser_pane::RENEW
    });
    if stale {
        *guard = None;
    }
    if guard.is_none() {
        if !open && keep.is_none() {
            return Err(NO_PAGE.into());
        }
        let profile = shared.is_none().then(|| OwnProfile(own_profile()));
        if let Some(OwnProfile(dir)) = &profile {
            let _ = std::fs::remove_dir_all(dir);
        }
        let browser = match &shared {
            Some(ws) => Browser::connect_with_timeout(ws.clone(), crate::browser_pane::CALL_WAIT).map_err(|e| format!("Could not attach to the agent browser: {e}"))?,
            None => headless_chrome::LaunchOptions::default_builder()
                .idle_browser_timeout(OWN_IDLE + std::time::Duration::from_secs(120))
                .user_data_dir(Some(own_profile()))
                .build()
                .map_err(|e| e.to_string())
                .and_then(|options| Browser::new(options).map_err(|e| e.to_string()))
                .map_err(|e| format!("Could not start a browser. Install Chrome or start Alter’s agent browser and try again: {e}"))?,
        };
        if let Some(pid) = browser.get_process_id() {
            crate::children::track(pid);
        }
        let tab = match keep.and_then(|id| crate::browser_pane::find_tab(&browser, &id).ok()) {
            Some(tab) => tab,
            None if !open => return Err(NO_PAGE.into()),
            None => browser.new_tab().map_err(|e| e.to_string())?,
        };
        *guard = Some(Session { browser, tab, endpoint: shared, since: std::time::Instant::now(), used: std::time::Instant::now(), _profile: profile });
    }
    let session = guard.as_mut().unwrap();
    session.used = std::time::Instant::now();
    Ok(HeldTab { tab: session.tab.clone(), _browser: session.endpoint.is_some().then(|| session.browser.clone()) })
}

fn page_text(tab: &Tab) -> Result<String, String> {
    let html = tab.get_content().map_err(|e| e.to_string())?;
    Ok(crate::first_page(crate::html_to_text(&html, &tab.get_url())))
}

#[tauri::command]
pub async fn browser_open(app: tauri::AppHandle, state: tauri::State<'_, BrowserState>, url: String, shared: Option<bool>) -> Result<String, String> {
    let url = crate::external_url(&url)?;
    blocking(state.inner(), move |state| {
        if shared.unwrap_or(false) {
            crate::agent_browser::ensure(&app, false)?;
        }
        let tab = tab(state, true)?;
        tab.navigate_to(url.as_str()).map_err(|e| e.to_string())?;
        tab.wait_until_navigated().map_err(|e| e.to_string())?;
        let title = tab.get_title().unwrap_or_default();
        Ok(format!("{}\n{}\n\n{}", title, tab.get_url(), page_text(&tab)?))
    }).await
}

#[tauri::command]
pub async fn browser_read(state: tauri::State<'_, BrowserState>) -> Result<String, String> {
    blocking(state.inner(), |state| page_text(&*tab(state, false)?)).await
}

#[tauri::command]
pub async fn browser_click(state: tauri::State<'_, BrowserState>, text: String) -> Result<String, String> {
    blocking(state.inner(), move |state| {
        let tab = tab(state, false)?;
        let xpath = format!(
            "//a[contains(normalize-space(.), '{t}')] | //button[contains(normalize-space(.), '{t}')]",
            t = text.replace('\'', "")
        );
        let el = tab
            .find_element_by_xpath(&xpath)
            .map_err(|_| format!("No clickable element containing \"{}\".", text))?;
        el.click().map_err(|e| e.to_string())?;
        tab.wait_until_navigated().ok();
        Ok(format!("Clicked \"{}\".\n\n{}", text, page_text(&tab)?))
    }).await
}

#[tauri::command]
pub async fn browser_type(
    state: tauri::State<'_, BrowserState>,
    selector: String,
    text: String,
) -> Result<String, String> {
    blocking(state.inner(), move |state| {
        let tab = tab(state, false)?;
        let el = tab
            .find_element(&selector)
            .map_err(|_| format!("No element matches selector \"{}\".", selector))?;
        el.click().map_err(|e| e.to_string())?;
        tab.type_str(&text).map_err(|e| e.to_string())?;
        Ok(format!("Typed into \"{}\".", selector))
    }).await
}

#[tauri::command]
pub async fn browser_screenshot(
    app: tauri::AppHandle,
    state: tauri::State<'_, BrowserState>,
) -> Result<String, String> {
    blocking(state.inner(), move |state| {
        let tab = tab(state, false)?;
        let data = tab
            .capture_screenshot(Page::CaptureScreenshotFormatOption::Png, None, None, true)
            .map_err(|e| e.to_string())?;
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join("browser_shot.png");
        std::fs::write(&path, data).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().to_string())
    }).await
}

#[tauri::command]
pub async fn browser_close(state: tauri::State<'_, BrowserState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    *guard = None;
    Ok(())
}
