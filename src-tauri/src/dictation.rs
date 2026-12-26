use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "macos")]
pub unsafe fn expect_words(request: *mut objc2::runtime::AnyObject, words: &[String]) {
    use objc2::{class, msg_send, runtime::AnyObject};
    objc2::rc::autoreleasepool(|_| {
        let list: *mut AnyObject = msg_send![class!(NSMutableArray), array];
        for word in words {
            let word = std::ffi::CString::new(word.replace('\0', "")).unwrap_or_default();
            let word: *mut AnyObject =
                msg_send![class!(NSString), stringWithUTF8String: word.as_ptr()];
            let _: () = msg_send![list, addObject: word];
        }
        let _: () = msg_send![request, setContextualStrings: list];
    });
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
