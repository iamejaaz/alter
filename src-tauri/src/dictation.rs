use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::AsyncWriteExt;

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
    let transcribe = async {
        let write = async {
            stdin.write_all(audio).await?;
            drop(stdin);
            Ok::<_, std::io::Error>(())
        };
        tokio::try_join!(write, child.wait_with_output())
    };
    let (_, output) = tokio::time::timeout(std::time::Duration::from_secs(120), transcribe)
        .await
        .map_err(|_| "Dictation timed out. Try a shorter recording.")?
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
