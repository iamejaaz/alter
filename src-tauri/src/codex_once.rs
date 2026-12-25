use std::process::Stdio;

use crate::{agent_cmd, children, codex_home, feed_prompt, local_cli, output_within, own_group};

fn args(model: &str) -> Vec<&str> {
    let mut args = vec!["exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "read-only", "-m", model];
    for setting in [
        "model_reasoning_effort=\"low\"",
        "web_search=\"disabled\"",
        "features.hooks=false",
        "features.apps=false",
        "features.plugins=false",
        "features.memories=false",
        "features.shell_tool=false",
    ] {
        args.extend(["-c", setting]);
    }
    args.push("-");
    args
}

fn own_provider(config: &str) -> bool {
    ["model_provider", "base_url", "oss_provider"].iter().any(|key| config.contains(key))
}

pub(crate) async fn answer(alter_profile: crate::profiles::Profile, model: &str, text: String) -> Result<String, String> {
    if model.is_empty() || model == "codex" {
        return Err("No small Codex model was chosen.".into());
    }
    let bin = local_cli::find("codex").ok_or("Codex isn't installed.")?;
    crate::agent_env::ready(true, alter_profile, false).await?;
    let mut command = agent_cmd(&bin);
    local_cli::apply_cli_profile(&mut command, "codex", alter_profile)?;
    if std::fs::read_to_string(codex_home(&command).join("config.toml")).is_ok_and(|config| own_provider(&config)) {
        return Err("Codex uses its own provider here.".into());
    }
    let mut cmd = tokio::process::Command::from(own_group(command));
    cmd.args(args(model))
        .current_dir(std::env::temp_dir())
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start Codex ({e})"))?;
    if let Some(pid) = child.id() {
        children::track(pid);
    }
    feed_prompt(&mut child, text);
    let out = output_within(child, 60).await.ok_or("Codex took too long.")?.map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err("Codex stopped without an answer.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_small_answer_keeps_no_session_and_no_tools() {
        let args = args("small");
        for wanted in ["--ephemeral", "read-only", "features.shell_tool=false", "features.hooks=false"] {
            assert!(args.contains(&wanted), "{wanted}");
        }
        assert_eq!(args.last(), Some(&"-"));
    }

    #[test]
    fn a_provider_from_the_config_is_never_replaced() {
        assert!(own_provider("model_provider = \"example\""));
        assert!(own_provider("[profiles.work]\nmodel_provider = \"example\""));
        assert!(own_provider("openai_base_url = \"https://api.example.com/v1\""));
        assert!(!own_provider("model = \"gpt-6.1-sol\"\n[mcp_servers.docs]\nurl = \"https://example.com\""));
    }
}
