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

#[cfg(test)]
mod tests {
    use super::*;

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
