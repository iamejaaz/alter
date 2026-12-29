use serde::Serialize;
use std::sync::Mutex;

const LONGEST: usize = 20_000;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LinkDraft {
    text: String,
    source: Option<String>,
    problem: Option<&'static str>,
}

static WAITING: Mutex<Option<LinkDraft>> = Mutex::new(None);

fn hidden(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}')
}

pub fn visible(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n").chars().filter(|&c| c == '\n' || c == '\t' || (!c.is_control() && !hidden(c))).collect::<String>().trim().to_string()
}

fn read(link: &tauri::Url) -> Option<LinkDraft> {
    if link.scheme() != "alter" || link.host_str().unwrap_or(link.path()).trim_matches('/') != "new" {
        return None;
    }
    let value = |name: &str| link.query_pairs().find(|(key, _)| key == name).map(|(_, value)| visible(&value)).filter(|value| !value.is_empty());
    let source = value("source").map(|name| name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect());
    let text = value("prompt")?;
    if text.chars().count() > LONGEST {
        return Some(LinkDraft { text: String::new(), source, problem: Some("The text in this link is too long.") });
    }
    Some(LinkDraft { text, source, problem: None })
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn opened(app: &tauri::AppHandle, links: &[tauri::Url]) {
    use tauri::Emitter;
    let Some(draft) = links.iter().find_map(read) else { return };
    WAITING.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert(draft);
    crate::notices::opened(app, String::new());
    let _ = app.emit("alter://link-draft", ());
}

#[tauri::command]
pub fn take_link_draft() -> Option<LinkDraft> {
    WAITING.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(link: &str) -> Option<LinkDraft> {
        read(&link.parse().unwrap())
    }

    #[test]
    fn a_link_gives_only_visible_text() {
        let got = draft("alter://new?prompt=Fix%20the%20login%0D%0Aand+test%00%1B%5B31m%E2%80%AE%E2%80%8Bend%F3%A0%81%81&source=example.com%0Aok&folder=/etc&mode=auto&send=1").unwrap();
        assert_eq!(got, LinkDraft { text: "Fix the login\nand test[31mend".into(), source: Some("example.com ok".into()), problem: None });
        assert_eq!(draft("alter:new?prompt=%E0%A4%95%E0%A5%8D%E2%80%8D%E0%A4%B7").unwrap().text, "क्\u{200d}ष");
    }

    #[test]
    fn other_links_do_nothing() {
        for link in ["alter://run?prompt=a", "alter://new", "alter://new?prompt=%20%0A", "https://new/?prompt=a", "alter://new/more?text=a"] {
            assert_eq!(draft(link), None, "{link}");
        }
    }

    #[test]
    fn a_very_long_text_is_refused_as_a_whole() {
        assert_eq!(draft(&format!("alter://new?prompt={}", "a".repeat(LONGEST))).unwrap().text.len(), LONGEST);
        let long = draft(&format!("alter://new?prompt={}", "a".repeat(LONGEST + 1))).unwrap();
        assert!(long.text.is_empty() && long.problem.is_some());
    }
}
