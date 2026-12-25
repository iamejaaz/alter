use std::sync::Mutex;
use tauri::{Emitter, Manager};

static CLICKED: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn opened(app: &tauri::AppHandle, chat: String) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if !chat.is_empty() {
        *CLICKED.lock().unwrap_or_else(|e| e.into_inner()) = Some(chat);
        let _ = app.emit("alter://notice-clicked", ());
    }
}

#[tauri::command]
pub fn notice_chat() -> Option<String> {
    CLICKED.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[tauri::command]
pub fn notify(app: tauri::AppHandle, title: String, body: String, chat: Option<String>, sound: Option<bool>) -> Result<(), String> {
    platform::show(app, title, body, chat.unwrap_or_default(), sound == Some(true))
}

pub fn listen(_app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    platform::listen(_app);
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, AnyObject, NSObject};
    use objc2::{class, define_class, msg_send, AllocAnyThread};
    use std::sync::OnceLock;

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    #[link(name = "Foundation", kind = "framework")]
    extern "C" {
        static NSUserNotificationDefaultSoundName: *mut AnyObject;
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "AlterNoticeDelegate"]
        struct Delegate;

        impl Delegate {
            #[unsafe(method(userNotificationCenter:didActivateNotification:))]
            fn activated(&self, center: *mut AnyObject, notice: *mut AnyObject) {
                let chat = unsafe { chat_of(notice) };
                if !center.is_null() {
                    let _: () = unsafe { msg_send![center, removeDeliveredNotification: notice] };
                }
                if let Some(app) = APP.get() {
                    super::opened(app, chat);
                }
            }
        }
    );

    impl Delegate {
        fn new() -> Retained<Self> {
            unsafe { msg_send![Self::alloc(), init] }
        }
    }

    unsafe fn text(value: &str) -> *mut AnyObject {
        let value = std::ffi::CString::new(value.replace('\0', "")).unwrap_or_default();
        msg_send![class!(NSString), stringWithUTF8String: value.as_ptr()]
    }

    unsafe fn chat_of(notice: *mut AnyObject) -> String {
        let info: *mut AnyObject = msg_send![notice, userInfo];
        if info.is_null() {
            return String::new();
        }
        crate::speech_text(msg_send![info, objectForKey: text("chat")])
    }

    unsafe fn build(title: &str, body: &str, chat: &str, sound: bool) -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"NSUserNotification")?;
        let notice: Option<Retained<AnyObject>> = msg_send![class, new];
        let notice = notice?;
        let _: () = msg_send![&*notice, setTitle: text(title)];
        let _: () = msg_send![&*notice, setInformativeText: text(body)];
        let info: *mut AnyObject = msg_send![class!(NSDictionary), dictionaryWithObject: text(chat), forKey: text("chat")];
        let _: () = msg_send![&*notice, setUserInfo: info];
        if sound {
            let _: () = msg_send![&*notice, setSoundName: NSUserNotificationDefaultSoundName];
        }
        Some(notice)
    }

    fn center() -> Option<*mut AnyObject> {
        let bundle: *mut AnyObject = unsafe { msg_send![class!(NSBundle), mainBundle] };
        let id: *mut AnyObject = unsafe { msg_send![bundle, bundleIdentifier] };
        if id.is_null() {
            return None;
        }
        let center: *mut AnyObject = unsafe { msg_send![AnyClass::get(c"NSUserNotificationCenter")?, defaultUserNotificationCenter] };
        (!center.is_null()).then_some(center)
    }

    pub fn listen(app: &tauri::AppHandle) {
        let Some(center) = center() else { return };
        if APP.set(app.clone()).is_ok() {
            let delegate = Retained::into_raw(Delegate::new());
            let _: () = unsafe { msg_send![center, setDelegate: delegate] };
        }
    }

    pub fn show(app: tauri::AppHandle, title: String, body: String, chat: String, sound: bool) -> Result<(), String> {
        if center().is_none() {
            use tauri_plugin_notification::NotificationExt;
            return app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string());
        }
        app.run_on_main_thread(move || autoreleasepool(|_| unsafe {
            if let (Some(center), Some(notice)) = (center(), build(&title, &body, &chat, sound)) {
                let _: () = msg_send![center, deliverNotification: &*notice];
            }
        }))
        .map_err(|e| e.to_string())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_clicked_notification_names_its_chat() {
            autoreleasepool(|_| unsafe {
                let silent = build("Fix the login", "Finished. Ready for you.", "chat-1", false).unwrap();
                assert_eq!(chat_of(&*silent as *const _ as *mut _), "chat-1");
                assert_eq!(crate::speech_text(msg_send![&*silent, title]), "Fix the login");
                assert_eq!(crate::speech_text(msg_send![&*silent, informativeText]), "Finished. Ready for you.");
                assert_eq!(crate::speech_text(msg_send![&*silent, soundName]), "");
                let loud = build("A\0B", "", "", true).unwrap();
                assert_ne!(crate::speech_text(msg_send![&*loud, soundName]), "");
                assert_eq!(crate::speech_text(msg_send![&*loud, title]), "AB");
                let delegate = Delegate::new();
                let nobody: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![&*delegate, userNotificationCenter: nobody, didActivateNotification: &*silent];
            });
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use notify_rust::{Notification, NotificationResponse};

    pub fn show(app: tauri::AppHandle, title: String, body: String, chat: String, sound: bool) -> Result<(), String> {
        let mut notice = Notification::new();
        notice.summary(&title).body(&body);
        #[cfg(target_os = "linux")]
        notice.auto_icon().action("default", "Open");
        if sound {
            notice.sound_name(if cfg!(windows) { "Default" } else { "message-new-instant" });
        }
        #[cfg(windows)]
        {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let dir = exe.parent().unwrap_or(&exe);
            if !dir.ends_with("target\\debug") && !dir.ends_with("target\\release") {
                notice.app_id(&app.config().identifier);
            }
        }
        std::thread::spawn(move || {
            if let Ok(handle) = notice.show() {
                let _ = handle.wait_for_response(|response: &NotificationResponse| {
                    if response.is_default_action() {
                        super::opened(&app, chat);
                    }
                });
            }
        });
        Ok(())
    }
}
