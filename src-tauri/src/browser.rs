use headless_chrome::protocol::cdp::types::Event;
use headless_chrome::{Browser, Element, Tab};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use crate::browser_pane::{blocking, HeldTab};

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
    held_tab(state, open).inspect_err(|_| *DRIVEN.lock().unwrap_or_else(|e| e.into_inner()) = None)
}

fn held_tab(state: &BrowserState, open: bool) -> Result<HeldTab, String> {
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
        cancel_questions(&tab)?;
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

struct Driven {
    target: String,
    steps: Vec<(usize, Vec<String>)>,
    acted: bool,
    late: Vec<String>,
}

impl Driven {
    fn left(&self) -> bool {
        self.acted && self.steps.is_empty()
    }
}

static DRIVEN: Mutex<Option<Driven>> = Mutex::new(None);

fn drive<T>(target: &str, change: impl FnOnce(&mut Driven) -> T) -> Option<T> {
    DRIVEN.lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|driven| driven.target == target).map(change)
}

pub(crate) fn driven(target: &str) -> bool {
    drive(target, |driven| !driven.left()) == Some(true)
}

pub(crate) fn user_acts(target: &str) {
    drive(target, |driven| driven.acted = true);
}

fn cancel_questions(tab: &Arc<Tab>) -> Result<(), String> {
    let page = Arc::downgrade(tab);
    tab.add_event_listener(Arc::new(move |event: &Event| {
        let (Event::PageJavascriptDialogOpening(event), Some(page)) = (event, page.upgrade()) else { return };
        let kind = format!("{:?}", event.params.Type).to_lowercase();
        let message: String = event.params.message.chars().take(300).collect();
        let note = format!("The page showed a dialog ({kind}), which was {}: {message}", if kind == "alert" { "closed" } else { "cancelled" });
        let ours = drive(page.get_target_id(), |driven| {
            if driven.left() {
                return false;
            }
            let late = driven.steps.is_empty().then_some(&mut driven.late);
            for notes in driven.steps.iter_mut().map(|(_, notes)| notes).chain(late) {
                if notes.last() != Some(&note) && notes.len() < 20 {
                    notes.push(note.clone());
                }
            }
            true
        });
        if ours == Some(true) {
            let _ = page.get_dialog().dismiss();
        }
    })).map(|_| ()).map_err(|e| e.to_string())
}

fn cancelling(tab: &Arc<Tab>, act: impl FnOnce() -> Result<String, String>) -> Result<String, String> {
    let target = tab.get_target_id();
    let mut notes = drive(target, |driven| std::mem::take(&mut driven.late)).unwrap_or_default();
    if tab.get_dialog().dismiss().is_ok() {
        notes.push("The page had a question open, which was cancelled.".to_owned());
    }
    static STEPS: AtomicUsize = AtomicUsize::new(0);
    let step = STEPS.fetch_add(1, Ordering::Relaxed);
    {
        let mut held = DRIVEN.lock().unwrap_or_else(|e| e.into_inner());
        held.take_if(|driven| driven.target != *target);
        let driven = held.get_or_insert_with(|| Driven { target: target.clone(), steps: vec![], acted: false, late: vec![] });
        driven.steps.push((step, notes));
        driven.acted = false;
    }
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(act)).unwrap_or_else(|_| Err("The browser step stopped. Try it again.".into()));
    let visible = crate::agent_browser::visible();
    let notes = drive(target, |driven| {
        let at = driven.steps.iter().position(|(id, _)| *id == step)?;
        let (_, notes) = driven.steps.remove(at);
        driven.acted |= visible && driven.steps.is_empty();
        Some(notes)
    }).flatten().unwrap_or_default().join("\n");
    if notes.is_empty() {
        return result;
    }
    result.map(|text| format!("{notes}\n\n{text}")).map_err(|error| format!("{error}\n{notes}"))
}

#[tauri::command]
pub async fn browser_open(app: tauri::AppHandle, state: tauri::State<'_, BrowserState>, url: String, shared: Option<bool>) -> Result<String, String> {
    let url = crate::external_url(&url)?;
    blocking(state.inner(), move |state| {
        if shared.unwrap_or(false) {
            crate::agent_browser::ensure(&app, false)?;
        }
        let tab = tab(state, true)?;
        cancelling(&tab.tab, || {
            tab.navigate_to(url.as_str()).map_err(|e| e.to_string())?;
            tab.wait_until_navigated().map_err(|e| e.to_string())?;
            let title = tab.get_title().unwrap_or_default();
            Ok(format!("{}\n{}\n\n{}", title, tab.get_url(), page_text(&tab)?))
        })
    }).await
}

#[tauri::command]
pub async fn browser_read(state: tauri::State<'_, BrowserState>) -> Result<String, String> {
    blocking(state.inner(), |state| {
        let tab = tab(state, false)?;
        cancelling(&tab.tab, || page_text(&tab))
    }).await
}

#[tauri::command]
pub async fn browser_click(state: tauri::State<'_, BrowserState>, text: String) -> Result<String, String> {
    blocking(state.inner(), move |state| {
        let tab = tab(state, false)?;
        cancelling(&tab.tab, || click(&tab, &text))
    }).await
}

fn xpath_text(text: &str) -> String {
    if !text.contains('\'') {
        return format!("'{text}'");
    }
    if !text.contains('"') {
        return format!("\"{text}\"");
    }
    format!("concat('{}')", text.replace('\'', "', \"'\", '"))
}

fn labelled<'a>(tab: &'a Tab, test: &str) -> Vec<(Element<'a>, String)> {
    tab.find_elements_by_xpath(&format!("//a[{test}] | //button[{test}]")).unwrap_or_default().into_iter()
        .filter_map(|el| {
            let shown = el.call_js_fn("function() { return this.checkVisibility() ? this.textContent : '' }", vec![], false).ok()?.value?;
            let label = shown.as_str()?.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect::<String>();
            (!label.is_empty()).then_some((el, label))
        })
        .collect()
}

fn click(tab: &Tab, text: &str) -> Result<String, String> {
    let wanted = xpath_text(&text.split_whitespace().collect::<Vec<_>>().join(" "));
    let mut found = labelled(tab, &format!("normalize-space(.) = {wanted}"));
    if found.is_empty() {
        found = labelled(tab, &format!("contains(normalize-space(.), {wanted})"));
        let mut labels: Vec<String> = found.iter().map(|(_, label)| format!("\"{label}\"")).collect();
        labels.dedup();
        if labels.len() > 1 {
            labels.truncate(20);
            return Err(format!("Several links or buttons contain \"{text}\", so none was clicked: {}. Use the full text of one.", labels.join(", ")));
        }
    }
    let (el, label) = found.first().ok_or_else(|| format!("No clickable element containing \"{text}\"."))?;
    el.click().map_err(|e| e.to_string())?;
    tab.wait_until_navigated().ok();
    Ok(format!("Clicked \"{label}\".\n\n{}", page_text(tab)?))
}

#[tauri::command]
pub async fn browser_type(
    state: tauri::State<'_, BrowserState>,
    selector: String,
    text: String,
) -> Result<String, String> {
    blocking(state.inner(), move |state| {
        let tab = tab(state, false)?;
        cancelling(&tab.tab, || type_text(&tab, &selector, &text))
    }).await
}

fn type_text(tab: &Tab, selector: &str, text: &str) -> Result<String, String> {
    let el = tab
        .find_element(selector)
        .map_err(|_| format!("No element matches selector \"{}\".", selector))?;
    el.click().map_err(|e| e.to_string())?;
    let field = "const el = this.select || this.isContentEditable ? this : document.activeElement;";
    el.call_js_fn(&format!("function() {{ {field} if (el.select) el.select(); else if (el.isContentEditable) getSelection().selectAllChildren(el); }}"), vec![], false).map_err(|e| e.to_string())?;
    if text.is_empty() {
        tab.press_key("Delete").map_err(|e| e.to_string())?;
    } else {
        tab.type_str(text).map_err(|e| e.to_string())?;
    }
    let holds = el.call_js_fn(&format!("function() {{ {field} return el.type === 'password' ? null : el.value ?? (el.isContentEditable ? el.innerText : null); }}"), vec![], false).ok()
        .and_then(|held| held.value?.as_str().map(|value| value.chars().take(500).collect::<String>()));
    Ok(match holds {
        Some(value) => format!("Typed into \"{selector}\". It now holds: {value:?}"),
        None => format!("Typed into \"{selector}\"."),
    })
}
