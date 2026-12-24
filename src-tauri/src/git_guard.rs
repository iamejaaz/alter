use std::io::Read;

pub const FLAG: &str = "--read-only-git-guard";

const READS: &[&str] = &[
    "show", "log", "diff", "blame", "grep", "ls-files", "ls-tree", "cat-file", "rev-parse", "rev-list", "status",
    "merge-base", "describe", "shortlog", "name-rev", "for-each-ref", "show-ref", "diff-tree", "whatchanged",
    "branch", "tag", "remote", "version",
];
const WORK: &[&str] = &[
    "fetch", "pull", "checkout", "switch", "add", "commit", "restore", "stash", "reset", "merge", "rebase", "cherry-pick",
    "revert", "apply", "am", "rm", "mv", "clean", "ls-remote", "range-diff", "format-patch", "check-ignore",
];
const BAD_ARGS: &[&str] = &[
    "--output", "--ext-diff", "--no-index", "--open-files-in-pager", "--exec", "--upload-pack", "--receive-pack",
    "--textconv", "--paginate", "--contents",
];
const BRANCH_WRITES: &[&str] = &[
    "-d", "-D", "-m", "-M", "-c", "-C", "-f", "-u", "--delete", "--move", "--copy", "--force", "--set-upstream-to",
    "--unset-upstream", "--edit-description", "--track", "--no-track", "--create-reflog",
];

fn segments(command: &str) -> Result<Vec<Vec<String>>, String> {
    let mut all = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut open = false;
    let mut chars = command.chars().peekable();
    let flush = |word: &mut String, open: &mut bool, words: &mut Vec<String>| {
        if *open {
            words.push(std::mem::take(word));
            *open = false;
        }
    };
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                open = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(c) => word.push(c),
                        None => return Err("an unclosed quote".into()),
                    }
                }
            }
            '"' => {
                open = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('$') | Some('`') => return Err("a shell expansion".into()),
                        Some('\\') => word.push(chars.next().ok_or("an unclosed quote")?),
                        Some(c) => word.push(c),
                        None => return Err("an unclosed quote".into()),
                    }
                }
            }
            '\\' => {
                open = true;
                word.push(chars.next().ok_or("a trailing backslash")?);
            }
            '$' | '`' | '(' | ')' | '{' | '}' | '<' => return Err("a shell expansion or redirect".into()),
            '>' => {
                let rest: String = chars.clone().take(9).collect();
                let quiet = word == "2" && open && (rest.starts_with("/dev/null") || rest.starts_with("&1"));
                if !quiet {
                    return Err("a redirect to a file".into());
                }
                word.clear();
                open = false;
                for _ in 0..if rest.starts_with("&1") { 2 } else { 9 } {
                    chars.next();
                }
            }
            ';' | '|' | '&' | '\n' => {
                flush(&mut word, &mut open, &mut words);
                all.push(std::mem::take(&mut words));
            }
            c if c.is_whitespace() => flush(&mut word, &mut open, &mut words),
            c => {
                open = true;
                word.push(c);
            }
        }
    }
    flush(&mut word, &mut open, &mut words);
    all.push(words);
    Ok(all.into_iter().filter(|s| !s.is_empty()).collect())
}

fn is_git(word: &str) -> bool {
    word == "git" || word.ends_with("/git")
}

fn allowed(args: &[String], mode: &str) -> Result<(), String> {
    let mut i = 0;
    while i < args.len() && args[i].starts_with('-') {
        match args[i].as_str() {
            "-C" => i += 2,
            "--no-pager" | "-P" | "--no-optional-locks" => i += 1,
            other => return Err(format!("the git option {other}")),
        }
    }
    let Some(sub) = args.get(i) else { return Ok(()) };
    let work = mode == "work";
    if !READS.contains(&sub.as_str()) && !(work && WORK.contains(&sub.as_str())) {
        return Err(format!("git {sub}"));
    }
    let rest = &args[i + 1..];
    if let Some(bad) = rest.iter().find(|a| BAD_ARGS.iter().any(|b| a.starts_with(b)) || (a.starts_with("-O") && a.len() > 1)) {
        return Err(format!("the option {bad}"));
    }
    match sub.as_str() {
        "branch" | "tag" if work => {}
        "branch" => {
            let lists = rest.iter().any(|a| ["--list", "-l", "-a", "-r", "-v", "-vv", "--show-current", "--all", "--remotes", "--contains", "--merged", "--no-merged"].contains(&a.as_str()));
            if rest.iter().any(|a| BRANCH_WRITES.contains(&a.as_str())) || (!rest.is_empty() && !lists) {
                return Err("a branch change".into());
            }
        }
        "tag" => {
            if !rest.is_empty() && !rest.iter().any(|a| ["-l", "--list"].contains(&a.as_str()) || a.starts_with("-n")) {
                return Err("a tag change".into());
            }
            if rest.iter().any(|a| ["-d", "-a", "-s", "-f", "-m", "-F", "-u", "--delete", "--force"].contains(&a.as_str())) {
                return Err("a tag change".into());
            }
        }
        "remote" => {
            if !matches!(rest.first().map(String::as_str), None | Some("-v") | Some("get-url")) {
                return Err("a remote change".into());
            }
        }
        _ => {}
    }
    Ok(())
}

pub fn check(command: &str) -> Result<(), String> {
    check_as(command, "")
}

pub fn check_as(command: &str, mode: &str) -> Result<(), String> {
    if !command.split(|c: char| !(c.is_alphanumeric() || c == '/' || c == '_' || c == '-' || c == '.')).any(is_git) {
        return Ok(());
    }
    for words in segments(command)? {
        let first = words.iter().position(|w| !(w.contains('=') && !w.starts_with('-') && !w.starts_with('/')));
        let Some(first) = first else { continue };
        if !is_git(&words[first]) {
            if mode.is_empty() && words[first + 1..].iter().any(|w| is_git(w)) {
                return Err("git started through another command".into());
            }
            continue;
        }
        if first > 0 {
            return Err("a variable set before git".into());
        }
        allowed(&words[1..], mode)?;
    }
    Ok(())
}

pub fn run() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let command = serde_json::from_str::<serde_json::Value>(&input)
        .ok()
        .and_then(|v| v["tool_input"]["command"].as_str().map(str::to_string));
    let mode = std::env::args().nth(2).unwrap_or_default();
    let verdict = match command {
        Some(command) => check_as(&command, &mode),
        None => Err("a tool call this run cannot check".into()),
    };
    if let Err(what) = verdict {
        let reason = match mode.as_str() {
            "" => format!("This run is read only. It does not allow {what}. Use plain git read commands such as git -C <folder> show, log, diff, blame or grep."),
            _ => format!("This run does not push or change git settings. It does not allow {what}. Use plain git commands such as git -C <folder> fetch, switch, add or commit."),
        };
        println!("{}", serde_json::json!({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }}));
    }
}

#[cfg(test)]
mod tests {
    use super::{check, check_as};

    #[test]
    fn work_runs_commit_but_do_not_push_or_change_settings() {
        for ok in [
            "git -C apps/frappe fetch --no-tags upstream pull/12/head && git -C apps/frappe switch -C pr-12 FETCH_HEAD",
            "cd apps/frappe && git add frappe/app.py && git commit -m 'fix: push guard'",
            "git -C apps/frappe branch fix-thing; git -C apps/frappe remote -v",
            "grep -rn git apps/frappe/README.md",
        ] {
            assert_eq!(check_as(ok, "work"), Ok(()), "{ok}");
        }
        for bad in [
            "git push origin HEAD",
            "git -C apps/frappe push https://example.com/x.git HEAD:main",
            "git -C . -c url.ssh://git@example.com/.pushInsteadOf=zz: push zz:o/r HEAD:x",
            "git -C apps/frappe config remote.origin.pushurl https://example.com/x.git",
            "git -C apps/frappe remote set-url --push origin https://example.com/x.git",
            "GIT_CONFIG_COUNT=0 git -C apps/frappe fetch",
            "git -C apps/frappe p",
            "git -C apps/frappe fetch --upload-pack=sh origin",
        ] {
            assert!(check_as(bad, "work").is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_pass_and_writes_or_code_do_not() {
        for ok in [
            "git -C apps/frappe show upstream/develop:frappe/model/document.py",
            "git --no-pager -C apps/frappe log --oneline -5 -- frappe/utils",
            "git -C apps/frappe diff upstream/develop...HEAD --stat | head -20",
            "cd apps/frappe && git blame -L 10,20 frappe/app.py 2>/dev/null",
            "git -C apps/frappe grep -n \"def validate\" -- '*.py'",
            "git -C apps/frappe branch --show-current; git -C apps/frappe status --short",
            "git -C apps/frappe tag -l 'v16*'",
            "ls apps && echo done",
            "gh pr view 12 --json title",
        ] {
            assert_eq!(check(ok), Ok(()), "{ok}");
        }
        for bad in [
            "git -C apps/frappe reset --hard",
            "git --no-pager -c alias.x='!touch /tmp/x' x",
            "git -C . -c core.pager=sh log",
            "git -C apps/frappe checkout -- .",
            "git -C apps/frappe push origin HEAD",
            "git -C apps/frappe log --output=/tmp/x",
            "git -C apps/frappe grep -Osh needle",
            "git -C apps/frappe grep --open-files-in-pager=sh needle",
            "git -C / diff --no-index /dev/null /etc/passwd",
            "git -C apps/frappe show HEAD > /tmp/x",
            "git -C apps/frappe show $(cat /etc/passwd)",
            "git -C apps/frappe show \"`id`\"",
            "GIT_EXTERNAL_DIFF=sh git -C apps/frappe diff",
            "echo hi | xargs git -C apps/frappe clean -fd",
            "env git -C apps/frappe stash",
            "/usr/bin/git -C apps/frappe commit -m x",
            "git -C apps/frappe branch -D develop",
            "git -C apps/frappe branch new-branch",
            "git -C apps/frappe tag v1",
            "git -C apps/frappe remote add x https://example.com/x.git",
            "git -C apps/frappe config user.name x",
            "git -C apps/frappe fetch https://example.com/x.git",
            "git -C apps/frappe worktree add ../x",
            "git --git-dir=/tmp/x/.git log",
            "ls; git -C apps/frappe rm -rf .",
            "git -C apps/frappe show 'unclosed",
        ] {
            assert!(check(bad).is_err(), "{bad}");
        }
    }
}
