use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "macos")]
pub unsafe fn ns_string(text: &str) -> *mut objc2::runtime::AnyObject {
    let text = std::ffi::CString::new(text.replace('\0', "")).unwrap_or_default();
    objc2::msg_send![objc2::class!(NSString), stringWithUTF8String: text.as_ptr()]
}

#[cfg(target_os = "macos")]
pub unsafe fn new_recognizer(language: Option<&str>) -> *mut objc2::runtime::AnyObject {
    use objc2::{class, msg_send, runtime::AnyObject};
    let Some(language) = language else {
        return msg_send![class!(SFSpeechRecognizer), new];
    };
    objc2::rc::autoreleasepool(|_| {
        let locale: *mut AnyObject =
            msg_send![class!(NSLocale), localeWithLocaleIdentifier: ns_string(language)];
        let recognizer: *mut AnyObject = msg_send![class!(SFSpeechRecognizer), alloc];
        msg_send![recognizer, initWithLocale: locale]
    })
}

#[cfg(target_os = "macos")]
pub fn system_language() -> String {
    use objc2::{class, msg_send, runtime::AnyObject};
    objc2::rc::autoreleasepool(|_| unsafe {
        let locale: *mut AnyObject = msg_send![class!(NSLocale), currentLocale];
        crate::speech_text(msg_send![locale, localeIdentifier])
    })
}

#[tauri::command(async)]
pub fn dictation_languages() -> Vec<(String, String)> {
    #[cfg(target_os = "macos")]
    {
        use objc2::{class, msg_send, runtime::AnyObject};
        let mut languages = objc2::rc::autoreleasepool(|_| unsafe {
            let english: *mut AnyObject =
                msg_send![class!(NSLocale), localeWithLocaleIdentifier: ns_string("en_US")];
            let supported: *mut AnyObject = msg_send![class!(SFSpeechRecognizer), supportedLocales];
            let supported: *mut AnyObject = msg_send![supported, allObjects];
            let count: usize = msg_send![supported, count];
            (0..count)
                .map(|i| {
                    let locale: *mut AnyObject = msg_send![supported, objectAtIndex: i];
                    let id: *mut AnyObject = msg_send![locale, localeIdentifier];
                    let id = crate::speech_text(id);
                    let name = |id: &str| {
                        crate::speech_text(
                            msg_send![english, localizedStringForLocaleIdentifier: ns_string(id)],
                        )
                    };
                    let known = name(&id);
                    match id.rsplit_once('-').filter(|_| known.is_empty()) {
                        Some((base, kind)) => (id.clone(), format!("{}, {kind}", name(base))),
                        None => (id, known),
                    }
                })
                .collect::<Vec<_>>()
        });
        languages.sort_by(|a, b| a.1.cmp(&b.1));
        languages
    }
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

#[cfg(target_os = "macos")]
pub unsafe fn expect_words(request: *mut objc2::runtime::AnyObject, words: &[String]) {
    use objc2::{class, msg_send, runtime::AnyObject};
    objc2::rc::autoreleasepool(|_| {
        let list: *mut AnyObject = msg_send![class!(NSMutableArray), array];
        for word in words {
            let _: () = msg_send![list, addObject: ns_string(word)];
        }
        let _: () = msg_send![request, setContextualStrings: list];
    });
}

#[cfg(target_os = "macos")]
#[derive(Default)]
pub struct Heard {
    done: String,
    current: String,
    end: f64,
    changed: Option<std::time::Instant>,
}

#[cfg(target_os = "macos")]
impl Heard {
    pub fn add(&mut self, text: String, start: f64, end: f64) -> String {
        let quiet = self.changed.is_some_and(|at| at.elapsed().as_secs_f32() >= 1.0);
        self.join(text, start, end, quiet)
    }

    fn join(&mut self, text: String, start: f64, end: f64, quiet: bool) -> String {
        let new = spoken_words(&text);
        if !new.is_empty() {
            let old = spoken_words(&self.current);
            let later = self.end > 0.0 && start >= self.end;
            let shrunk = old.len() >= 4 && new.len() * 2 <= old.len();
            let other = !same_start(&old, &new);
            if other && new.len() > old.len() && same_start(&spoken_words(&self.done), &new) {
                self.done.clear();
            } else if later || shrunk || (quiet && other) {
                self.done = [self.done.as_str(), self.current.as_str()].join(" ").trim().into();
            }
            if new != old {
                self.changed = Some(std::time::Instant::now());
            }
            self.current = text;
            self.end = end;
        }
        [self.done.as_str(), self.current.as_str()].join(" ").trim().into()
    }
}

#[cfg(target_os = "macos")]
fn spoken_words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

#[cfg(target_os = "macos")]
fn same_start(old: &[String], new: &[String]) -> bool {
    let n = old.len().min(new.len()).min(8);
    let shared = new[..n].iter().filter(|w| old[..n].contains(w)).count();
    n > 0 && shared * 2 >= n
}

static WORDS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

#[cfg(not(target_os = "macos"))]
pub fn set_words(words: Vec<String>) {
    *WORDS.lock().unwrap_or_else(|e| e.into_inner()) = words;
}

fn prompt_args(words: &[String]) -> Vec<String> {
    if words.is_empty() {
        return Vec::new();
    }
    vec!["--prompt".into(), format!("{}.", words.join(", "))]
}

pub fn recognizer() -> Result<(PathBuf, PathBuf), String> {
    let exe = crate::local_cli::find("whisper-cli")
        .filter(|p| {
            p.is_absolute() && (!cfg!(windows) || p.extension().is_some_and(|e| e == "exe"))
        })
        .ok_or(
            "For offline dictation, install whisper.cpp’s whisper-cli on PATH and restart Alter.",
        )?;
    let model = std::env::var_os("ALTER_WHISPER_MODEL")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::data_dir().join("ggml-base.bin"));
    if !model.is_absolute() || !model.is_file() {
        return Err(format!("Place the whisper.cpp model at {} or set ALTER_WHISPER_MODEL to its full path and restart Alter.", model.display()));
    }
    Ok((exe, model))
}

#[tauri::command]
pub async fn transcribe_dictation(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(audio) = request.body() else {
        return Err("Missing microphone audio.".into());
    };
    if !(45..=44 + 120 * 32000).contains(&audio.len()) || !audio.starts_with(b"RIFF") {
        return Err("Invalid microphone audio.".into());
    }
    let (exe, model) = recognizer()?;
    let mut cmd = crate::own_group(std::process::Command::new(exe));
    cmd.arg("-m")
        .arg(model)
        .args(["-l", "auto", "-nt", "-np", "-f", "-"])
        .args(prompt_args(
            &WORDS.lock().unwrap_or_else(|e| e.into_inner()),
        ))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Cannot start whisper-cli. {e}"))?;
    if let Some(pid) = child.id() {
        crate::children::track(pid);
    }
    let mut stdin = child
        .stdin
        .take()
        .ok_or("Cannot send audio to whisper-cli.")?;
    let write = async {
        stdin.write_all(audio).await?;
        drop(stdin);
        Ok::<_, std::io::Error>(())
    };
    let (written, output) = tokio::join!(write, crate::output_within(child, 120));
    let output = output
        .ok_or("Dictation timed out. Try a shorter recording.")?
        .and_then(|output| written.map(|_| output))
        .map_err(|e| format!("Cannot transcribe audio with whisper-cli. {e}"))?;
    if !output.status.success() {
        return Err("Dictation failed. Check your whisper.cpp installation and model.".into());
    }
    let text = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() || text == "[BLANK_AUDIO]" {
        return Err("No speech detected. Try again.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    #[test]
    fn words_reach_whisper_as_one_argument() {
        assert!(super::prompt_args(&[]).is_empty());
        assert_eq!(
            super::prompt_args(&["frappe bench".into(), "-f".into()]),
            ["--prompt", "frappe bench, -f."]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn words_before_a_pause_are_kept() {
        let mut heard = super::Heard::default();
        let mut hear = |text: &str, start, end, quiet| heard.join(text.into(), start, end, quiet);
        hear("wreck a nice", 0.0, 0.0, false);
        assert_eq!(hear("recognize speech", 0.0, 0.0, false), "recognize speech");
        assert_eq!(hear("Recognize speech, and test it", 0.0, 0.0, true), "Recognize speech, and test it");
        assert_eq!(hear("then", 0.0, 0.0, true), "Recognize speech, and test it then");
        assert_eq!(hear("then open", 1.0, 2.0, false), "Recognize speech, and test it then open");
        assert_eq!(hear("", 0.0, 0.0, true), "Recognize speech, and test it then open");
        assert_eq!(hear("then stop", 3.0, 4.0, false), "Recognize speech, and test it then open then stop");
        let whole = "Recognize speech, and test it, then open, then stop.";
        assert_eq!(hear(whole, 0.0, 0.0, false), whole);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn words_reach_the_mac_recognizer() {
        use objc2::{class, msg_send, runtime::AnyObject};
        unsafe {
            let request: *mut AnyObject =
                msg_send![class!(SFSpeechAudioBufferRecognitionRequest), new];
            super::expect_words(request, &["frappe bench".into(), "Zoë".into()]);
            let list: *mut AnyObject = msg_send![request, contextualStrings];
            let count: usize = msg_send![list, count];
            assert_eq!(count, 2);
            assert_eq!(
                crate::speech_text(msg_send![list, objectAtIndex: 1usize]),
                "Zoë"
            );
            objc2::ffi::objc_release(request);
        }
    }
}
