use std::sync::Mutex;
use tauri::http::{header, Request, Response, StatusCode};

pub const SCHEME: &str = "alter-preview";
const POLICY: &str = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
const START: &str = "<!doctype html><script>Object.defineProperty(window, 'chrome', { value: undefined }); for (const kind of ['localStorage', 'sessionStorage']) try { window[kind] } catch { Object.defineProperty(window, kind, { value: Object.create({ getItem(k) { return Object.hasOwn(this, k) ? this[k] : null }, setItem(k, v) { this[k] = String(v) }, removeItem(k) { delete this[k] }, clear() { for (const k of Object.keys(this)) delete this[k] }, key(i) { return Object.keys(this)[i] ?? null }, get length() { return Object.keys(this).length } }) }) }; addEventListener('click', e => { const link = e.target.closest?.('a[href]'); if (link && !/^\\s*(#|javascript:)/i.test(link.getAttribute('href'))) e.preventDefault() })</script>";

const FRAMES: &str = "if (window !== window.top) Object.defineProperty(window, 'chrome', { value: undefined, writable: false, configurable: false })";

static PAGE: Mutex<Option<(String, String)>> = Mutex::new(None);

pub fn guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("preview-guard").js_init_script_on_all_frames(FRAMES).build()
}

#[tauri::command]
pub fn preview_html(html: String) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    *PAGE.lock().unwrap_or_else(|e| e.into_inner()) = Some((id.clone(), html));
    id
}

pub fn serve(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let page = PAGE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .filter(|(id, _)| request.uri().path().trim_start_matches('/') == id)
        .map(|(_, html)| format!("{START}{html}").into_bytes());
    let mut response = Response::new(page.clone().unwrap_or_default());
    if page.is_none() {
        *response.status_mut() = StatusCode::NOT_FOUND;
    }
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static(POLICY));
    headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response
}

#[test]
fn serves_only_the_open_preview_in_a_sandbox() {
    let get = |id: &str| serve(&Request::builder().uri(format!("{SCHEME}://localhost/{id}")).body(Vec::new()).unwrap());
    let first = preview_html("<p>One</p>".into());
    assert_eq!(get(&first).body(), format!("{START}<p>One</p>").as_bytes());
    let second = preview_html("<p>Two</p>".into());
    assert_eq!(get(&first).status(), StatusCode::NOT_FOUND);
    let page = get(&second);
    assert_eq!(page.body(), format!("{START}<p>Two</p>").as_bytes());
    let policy = page.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    assert!(policy.starts_with("sandbox allow-scripts allow-forms;") && policy.contains("connect-src 'none'") && policy.contains("form-action 'none'") && !policy.contains("allow-same-origin"));
}
