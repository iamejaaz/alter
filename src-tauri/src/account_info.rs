use serde_json::{json, Value};

use crate::app_signin::{ask_once, Agent, Login};

fn plan_limits(agent: Agent, answer: &Value) -> Value {
    match agent {
        Agent::Claude => json!({ "five_hour": answer["rate_limits"]["five_hour"], "seven_day": answer["rate_limits"]["seven_day"] }),
        Agent::Codex => {
            let own = &answer["rateLimitsByLimitId"]["codex"];
            if own.is_object() { own.clone() } else { answer["rateLimits"].clone() }
        }
    }
}

#[tauri::command]
pub async fn account_limits(login: Login) -> Result<Value, String> {
    let agent = login.agent;
    let (method, params) = match agent {
        Agent::Claude => ("get_usage", json!({ "skip_behaviors": true })),
        Agent::Codex => ("account/rateLimits/read", Value::Null),
    };
    ask_once(login, method, params).await.map(|answer| plan_limits(agent, &answer))
}

fn fast_models(answer: &Value) -> Vec<String> {
    if answer["fast_mode_disabled_reason"].is_string() {
        return Vec::new();
    }
    let models = answer["models"].as_array().into_iter().flatten().filter(|model| model["supportsFastMode"] == true);
    let mut names: Vec<String> = models
        .flat_map(|model| [&model["value"], &model["resolvedModel"]])
        .filter_map(|name| Some(name.as_str()?.trim_end_matches("[1m]").to_string()))
        .collect();
    names.sort();
    names.dedup();
    names
}

fn offered_models(answer: &Value) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for model in answer["models"].as_array().into_iter().flatten() {
        let name = model["resolvedModel"].as_str().unwrap_or_default().trim_end_matches("[1m]");
        if name.starts_with("claude-") && !names.iter().any(|known| known == name) {
            names.push(name.to_string());
        }
    }
    names
}

#[tauri::command]
pub async fn claude_models(alter_profile: crate::profiles::Profile) -> Result<Value, String> {
    let login = Login { agent: Agent::Claude, alter_profile };
    ask_once(login, "initialize", json!({})).await
        .map(|answer| json!({ "models": offered_models(&answer), "fast": fast_models(&answer) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_is_offered_only_when_the_account_and_model_allow_it() {
        let models = json!([
            { "value": "default", "resolvedModel": "claude-opus-5-5[1m]", "supportsFastMode": true },
            { "value": "opus", "resolvedModel": "claude-opus-5-5", "supportsFastMode": true },
            { "value": "sonnet", "resolvedModel": "claude-sonnet-5-5" },
        ]);
        assert_eq!(fast_models(&json!({ "models": models, "fast_mode_state": "on" })), ["claude-opus-5-5", "default", "opus"]);
        assert!(fast_models(&json!({ "models": models, "fast_mode_disabled_reason": "extra_usage_disabled" })).is_empty());
        assert!(fast_models(&json!({})).is_empty());
        assert_eq!(offered_models(&json!({ "models": models })), ["claude-opus-5-5", "claude-sonnet-5-5"]);
        assert!(offered_models(&json!({})).is_empty());
    }

    #[test]
    fn only_the_plan_limits_leave_the_answer() {
        let claude = json!({ "subscription_type": "max", "rate_limits": { "five_hour": { "utilization": 3 }, "seven_day": null, "extra_usage": { "used_credits": 1 } } });
        assert_eq!(plan_limits(Agent::Claude, &claude), json!({ "five_hour": { "utilization": 3 }, "seven_day": null }));
        assert_eq!(plan_limits(Agent::Claude, &json!({ "rate_limits": null })), json!({ "five_hour": null, "seven_day": null }));
        let codex = json!({ "accountId": "a", "rateLimits": { "limitId": "other" }, "rateLimitsByLimitId": { "codex": { "limitId": "codex" } } });
        assert_eq!(plan_limits(Agent::Codex, &codex), json!({ "limitId": "codex" }));
        assert_eq!(plan_limits(Agent::Codex, &json!({ "rateLimits": { "limitId": "codex" }, "rateLimitsByLimitId": null })), json!({ "limitId": "codex" }));
    }
}
