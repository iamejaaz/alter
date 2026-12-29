use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

static CLOSED: AtomicBool = AtomicBool::new(true);

pub fn closed() -> bool {
    CLOSED.load(Ordering::SeqCst)
}

pub fn opened() {
    CLOSED.store(false, Ordering::SeqCst);
}

pub fn show(app: &AppHandle) {
    opened();
    if let Some(w) = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
    {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn hide(app: &AppHandle) {
    CLOSED.store(true, Ordering::SeqCst);
    let Some(w) = app.get_webview_window("main") else { return };
    if cfg!(target_os = "macos") && w.is_fullscreen().unwrap_or(false) {
        let _ = w.set_fullscreen(false);
    } else {
        let _ = w.hide();
    }
}

#[cfg(target_os = "macos")]
pub fn hide_after_full_screen(app: &AppHandle) {
    use objc2::{class, msg_send, runtime::AnyObject};
    let app = app.clone();
    let left = block2::RcBlock::new(move |_: *mut AnyObject| {
        if closed() {
            hide(&app);
        }
    });
    unsafe {
        let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
        let name = crate::dictation::ns_string("NSWindowDidExitFullScreenNotification");
        let none = std::ptr::null_mut::<AnyObject>();
        let _: *mut AnyObject = msg_send![center, addObserverForName: name, object: none, queue: none, usingBlock: &*left];
    }
}
