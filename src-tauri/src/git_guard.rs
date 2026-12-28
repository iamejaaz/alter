use std::io::Read;

pub const FLAG: &str = "--read-only-git-guard";
pub const GH_FLAG: &str = "--github";
const PR_TEXT: &str = "Open a pull request with gh pr create and only --repo, --head, --base, --title, --body and --draft. Put the title and body in single quotes, and write an apostrophe inside them as '\\''.";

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

const WRAPPERS: &[&str] = &[
    "timeout", "gtimeout", "time", "nice", "stdbuf", "nohup", "command", "builtin", "noglob", "nocorrect", "env", "exec", "eval", "xargs", "sudo",
    "setsid", "ionice", "caffeinate", "coproc", "!", "if", "then", "elif", "else", "while", "until", "do",
];

fn segments(command: &str, files: bool) -> Result<Vec<Vec<String>>, String> {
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
                        Some('\\') => word.extend(Some(chars.next().ok_or("an unclosed quote")?).filter(|c| *c != '\n')),
                        Some(c) => word.push(c),
                        None => return Err("an unclosed quote".into()),
                    }
                }
            }
            '\\' if chars.peek() == Some(&'\n') => {
                chars.next();
            }
            '#' if !open => while chars.next_if(|c| *c != '\n').is_some() {},
            '\\' => {
                open = true;
                word.push(chars.next().ok_or("a trailing backslash")?);
            }
            '$' | '`' | '(' | ')' | '{' | '}' | '<' => return Err("a shell expansion or redirect".into()),
            '>' => {
                let rest: String = chars.clone().take(9).collect();
                let quiet = word == "2" && open && (rest.starts_with("/dev/null") || rest.starts_with("&1"));
                if !quiet && files {
                    if open && word.bytes().all(|b| b.is_ascii_digit()) {
                        word.clear();
                        open = false;
                    }
                    flush(&mut word, &mut open, &mut words);
                    let ends = rest[1..].chars().nth(1).is_none_or(|c| matches!(c, ' ' | '\t' | '\n' | ';' | '|' | '&'));
                    if ends && (rest.starts_with("&1") || rest.starts_with("&2")) {
                        chars.nth(1);
                        continue;
                    }
                    chars.next_if_eq(&'>');
                    if !words.is_empty() && !matches!(chars.peek(), Some('|' | '&' | '>')) {
                        continue;
                    }
                }
                if !quiet {
                    return Err("a redirect to a file".into());
                }
                word.clear();
                open = false;
                for _ in 0..if rest.starts_with("&1") { 2 } else { 9 } {
                    chars.next();
                }
                if chars.peek().is_some_and(|c| !matches!(c, ' ' | '\t' | '\n' | ';' | '|' | '&')) {
                    return Err("a redirect to a file".into());
                }
            }
            '&' if chars.peek() == Some(&'>') => return Err("a redirect to a file".into()),
            ';' | '|' | '&' | '\n' => {
                flush(&mut word, &mut open, &mut words);
                all.push(std::mem::take(&mut words));
            }
            ' ' | '\t' => flush(&mut word, &mut open, &mut words),
            '*' | '?' | '[' if words.first().is_some_and(|w| is_gh(w)) => return Err("an unquoted wildcard".into()),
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

fn is_gh(word: &str) -> bool {
    word == "gh" || word.ends_with("/gh")
}

fn plain(part: &str) -> bool {
    !matches!(part, "" | "." | "..") && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn bad_option(sub: &str, arg: &str) -> bool {
    let name = arg.split('=').next().unwrap_or_default();
    let shortened = name.len() > 2 && name.starts_with("--") && name != "--text" && BAD_ARGS.iter().any(|b| b.starts_with(name));
    let grouped = sub == "grep" && arg.starts_with('-') && !arg.starts_with("--")
        && arg.chars().take_while(|c| !matches!(c, 'e' | 'f' | 'm' | 'A' | 'B' | 'C')).any(|c| c == 'O');
    shortened || grouped || BAD_ARGS.iter().any(|b| arg.starts_with(b)) || (arg.starts_with("-O") && arg.len() > 1)
}

fn diffs_outside_files(rest: &[String]) -> bool {
    let start = rest.iter().position(|a| !a.starts_with('-') || a == "--").unwrap_or(rest.len());
    let paths = &rest[start..];
    let paths = if paths.first().is_some_and(|a| a == "--") { &paths[1..] } else { paths };
    let outside = |a: &String| a.starts_with(['/', '~']) || a.split('/').any(|part| part == "..");
    rest.iter().any(|a| a == "/dev/null") || (paths.len() == 2 && paths.iter().any(outside))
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
    let push = mode.strip_prefix("push");
    let extra: &[&str] = if work { WORK } else if push.is_some() { &["push", "switch"] } else { &[] };
    if !READS.contains(&sub.as_str()) && !extra.contains(&sub.as_str()) {
        return Err(format!("git {sub}"));
    }
    let rest = &args[i + 1..];
    if let Some(bad) = rest.iter().find(|a| bad_option(sub, a)) {
        return Err(format!("the option {bad}"));
    }
    match sub.as_str() {
        "diff" if diffs_outside_files(rest) => {
            return Err("a diff of files outside the repository (for a path inside it, use git diff HEAD -- <path>)".into());
        }
        "push" => return push_ok(rest, push.unwrap_or_default().trim_start_matches('=')),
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

fn push_ok(rest: &[String], target: &str) -> Result<(), String> {
    let (flags, words): (Vec<&String>, Vec<&String>) = rest.iter().partition(|a| a.starts_with('-'));
    if let Some(flag) = flags.iter().find(|f| !["-u", "--set-upstream", "-v", "--verbose", "-q", "--quiet", "--progress", "--porcelain"].contains(&f.as_str())) {
        return Err(format!("the push option {flag}"));
    }
    let [dest, spec] = words[..] else { return Err("a push that does not name one destination and one branch".into()) };
    let (src, dst) = spec.split_once(':').unwrap_or((spec.as_str(), spec.as_str()));
    if src.is_empty() || dst.is_empty() || src.starts_with('+') || dst.contains(':') {
        return Err("a forced or deleting push".into());
    }
    let repo = dest
        .strip_prefix("https://github.com/")
        .map(|r| r.strip_suffix('/').unwrap_or(r))
        .and_then(|r| r.strip_suffix(".git").unwrap_or(r).split_once('/'))
        .filter(|(owner, name)| plain(owner) && plain(name));
    let fits = match (repo, target.split_once(':')) {
        (Some((owner, name)), Some((want, branch))) => {
            let (want_owner, want_name) = want.split_once('/').unwrap_or((want, ""));
            owner.eq_ignore_ascii_case(want_owner)
                && (want_name.is_empty() || name.eq_ignore_ascii_case(want_name))
                && (branch.is_empty() || dst == branch || dst.strip_prefix("refs/heads/") == Some(branch))
        }
        (Some(_), None) => true,
        (None, None) => dest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
        (None, Some(_)) => false,
    };
    if fits { Ok(()) } else { Err("a push to any other place or branch".into()) }
}

fn github_only(args: &[String]) -> Result<(), String> {
    let search = args.first().is_some_and(|sub| sub == "search");
    let text = search || args.get(1).is_some_and(|sub| sub == "list");
    let on_github = |name: &str| {
        let name = name.strip_prefix("https://").unwrap_or(name);
        name.strip_prefix("github.com/").unwrap_or(name).split_once('/').is_some_and(|(owner, repo)| plain(owner) && plain(repo))
    };
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let repo = match arg.strip_prefix("--") {
            Some(long) => long.strip_prefix("repo").filter(|rest| rest.is_empty() || rest.starts_with('=')),
            None => arg.strip_prefix('-').and_then(|short| short.split_once('R')).filter(|(flags, _)| flags.bytes().all(|b| b.is_ascii_alphabetic())).map(|(_, rest)| rest),
        };
        let github = match repo {
            Some(rest) => {
                let name = if rest.is_empty() { args.next().map_or("", String::as_str) } else { rest.trim_start_matches('=') };
                if search { name.split(',').all(on_github) } else { on_github(name) }
            }
            None if text => true,
            None => arg.starts_with("https://github.com/") || !arg.split_once("://").is_some_and(|(scheme, _)| scheme.bytes().all(|b| b.is_ascii_alphabetic())),
        };
        if !github {
            return Err("gh for a place other than a repository on github.com".into());
        }
    }
    Ok(())
}

fn pull_request_ok(rest: &[String]) -> Result<(), String> {
    let mut rest = rest.iter();
    while let Some(arg) = rest.next() {
        let (name, joined) = arg.split_once('=').map_or((arg.as_str(), None), |(name, value)| (name, Some(value)));
        if name == "--draft" {
            continue;
        }
        if !["--repo", "-R", "--head", "--base", "--title", "--body"].contains(&name) {
            return Err(format!("{name} for gh pr create"));
        }
        let value = joined.or_else(|| rest.next().map(String::as_str)).unwrap_or_default();
        if matches!(name, "--repo" | "-R") {
            github_only(&["-R".into(), value.into()])?;
        }
    }
    Ok(())
}

fn gh_ok(args: &[String], listed_only: bool) -> Result<(), String> {
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["pr", "create", ..] => pull_request_ok(&args[2..]),
        ["pr", "view" | "list" | "diff" | "checks", ..] | ["issue", "view" | "list", ..] | ["repo", "view", ..] | ["search", ..] => github_only(args),
        ["api", "user", "-q", ".login"] => Ok(()),
        ["repo", "fork", name, "--clone=false"] => github_only(&["-R".into(), name.into()]),
        [first, ..] if !listed_only && first != "pr" => github_only(args),
        _ => Err(format!("gh {}", args.iter().take(2).cloned().collect::<Vec<_>>().join(" "))),
    }
}

fn check_plugin(command: &str) -> Result<(), String> {
    let program = |word: &String| word.rsplit('/').next().unwrap_or_default().to_ascii_lowercase();
    for words in segments(command, false)? {
        let first = program(&words[0]);
        if first == "gh" {
            github_only(&words[1..])?;
        } else if WRAPPERS.contains(&first.as_str()) || words[0].contains('=') || words.iter().any(|w| w.starts_with("GH_") || matches!(program(w).as_str(), "git" | "gh")) {
            return Err(if first == "git" { "git".into() } else { "a command that starts or changes another one".into() });
        }
    }
    Ok(())
}

fn check_gh(command: &str, files: bool, listed_only: bool) -> Result<(), String> {
    for words in segments(command, files)? {
        if is_gh(&words[0]) {
            gh_ok(&words[1..], listed_only)?;
            continue;
        }
        let first = words[0].rsplit('/').next().unwrap_or_default();
        let starts_gh = (WRAPPERS.contains(&first) || words[0].contains('=')) && words.iter().any(|w| is_gh(w));
        if starts_gh || words.iter().any(|w| w.starts_with("GH_")) {
            return Err("gh started or changed by another command".into());
        }
    }
    Ok(())
}

pub fn check(command: &str) -> Result<(), String> {
    check_as(command, "")
}

pub fn check_as(command: &str, mode: &str) -> Result<(), String> {
    if mode == "plugin" {
        return check_plugin(command);
    }
    let bare = command.replace("\\\n", "").replace(['\'', '"', '\\'], "");
    let names = |is: fn(&str) -> bool| bare.split(|c: char| !(c.is_alphanumeric() || matches!(c, '/' | '_' | '-' | '.'))).any(is);
    let git = names(is_git);
    let push = mode.starts_with("push");
    if (mode.is_empty() || push) && names(is_gh) {
        check_gh(command, !git && !push, push)?;
    }
    if !git {
        return Ok(());
    }
    for words in segments(command, false)? {
        let first = words.iter().position(|w| !(w.contains('=') && !w.starts_with('-') && !w.starts_with('/')));
        let Some(first) = first else { continue };
        if !is_git(&words[first]) {
            let wrapper = words[first].rsplit('/').next().is_some_and(|w| WRAPPERS.contains(&w));
            if (mode != "work" || wrapper) && words[first + 1..].iter().any(|w| is_git(w)) {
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

pub fn run_gh() {
    let args: Vec<String> = std::env::args().skip(2).collect();
    if let Err(what) = gh_ok(&args, true) {
        eprintln!("This run does not allow {what}. Use -R owner/repo for a repository on github.com. {PR_TEXT}");
        std::process::exit(1);
    }
    let status = std::process::Command::new("gh").args(&args).env("GH_HOST", "github.com").env_remove("GH_REPO").status();
    if let Err(e) = &status {
        eprintln!("gh did not start: {e}");
    }
    std::process::exit(status.ok().and_then(|s| s.code()).unwrap_or(1));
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
            "" => format!("This run is read only. It does not allow {what}. Use plain git read commands such as git -C <folder> show, log, diff, blame or grep, and gh with -R owner/repo for a repository on github.com."),
            "plugin" => format!("This run only reads. It does not allow {what}. Read GitHub with gh pr view, gh pr diff or gh issue view and -R owner/repo, and files with Read, Grep and Glob."),
            m if m.starts_with("push") => {
                let (repo, branch) = m.strip_prefix("push=").and_then(|to| to.split_once(':')).filter(|(_, branch)| !branch.is_empty()).unwrap_or(("<owner>/<repo>", "<branch>"));
                format!("This step only pushes the prepared commit to its own branch on GitHub. It does not allow {what}. Use git push https://github.com/{repo}.git HEAD:{branch} with no other option.{}", if branch == "<branch>" { format!(" {PR_TEXT}") } else { String::new() })
            }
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
    fn the_push_step_only_pushes_one_branch_to_its_own_place() {
        let exact = "push=someone/frappe:fix-thing";
        for (ok, mode) in [
            ("cd apps/frappe && git push https://github.com/Someone/frappe.git HEAD:fix-thing", exact),
            ("git -C apps/frappe push -u https://github.com/me/frappe.git HEAD:new-branch && git -C apps/frappe switch develop", "push=me/:"),
            ("git push origin fix-thing", "push"),
            ("git log -2 --oneline; git branch --show-current", exact),
            ("cd apps/frappe && gh pr create --repo frappe/frappe --head me:fix-thing --base develop --title 'fix: don'\\''t lose the `filter`' --body '- Keeps $x (a & b)\\n- See https://example.com/a?b=[1]\\n\\nfixes #12' 2>&1 | tail -3", "push=me/:"),
            ("gh pr create -R frappe/frappe --title=\"fix: git log\" --body \"One line\" --draft", "push=me/:"),
            ("gh pr view 7 -R frappe/frappe --json headRepositoryOwner,headRepository,headRefName,maintainerCanModify,isCrossRepository", exact),
            ("gh api user -q .login 2>/dev/null; gh repo fork frappe/frappe --clone=false; gh pr list -R frappe/frappe --head me:fix-thing", "push=me/:"),
        ] {
            assert_eq!(check_as(ok, mode), Ok(()), "{ok}");
        }
        for (bad, mode) in [
            ("git push --force https://github.com/someone/frappe.git HEAD:fix-thing", exact),
            ("git push https://github.com/someone/frappe.git +HEAD:fix-thing", exact),
            ("git push https://github.com/someone/frappe.git HEAD:develop", exact),
            ("git push https://github.com/other/frappe.git HEAD:fix-thing", exact),
            ("git push origin HEAD:fix-thing", exact),
            ("git push https://github.com/someone/frappe.git :fix-thing", exact),
            ("git push https://example.com/x/y.git HEAD:fix-thing", "push"),
            ("git push https://github.com/other/frappe.git HEAD:x", "push=me/:"),
            ("git push https://github.com/me/../other/frappe.git HEAD:develop", "push=me/:"),
            ("git push https://github.com/me/.. HEAD:develop", "push=me/:"),
            ("git push https://github.com/me/%2e%2e/other HEAD:develop", "push=me/:"),
            ("git push https://github.com/me/%2e%2e HEAD:develop", "push=me/:"),
            ("git push https://github.com/me2/frappe.git HEAD:develop", "push=me/:"),
            ("timeout 60 git push --force origin HEAD:develop", exact),
            ("nohup git push https://github.com/other/frappe.git HEAD:x", "push=me/:"),
            ("git push origin --all", "push"),
            ("git push origin a b", "push"),
            ("git branch -D develop", "push"),
            ("git -c remote.origin.pushurl=https://example.com/x.git push origin x", "push"),
            ("git commit -m x", "push"),
            ("gh pr create -R frappe/frappe --title x --body-file notes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x --body-file=notes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x -F notes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x -dFnotes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x --template notes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x -T notes.md", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x --body y --attach notes.png", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x --body \"$(cat notes.md)\"", "push=me/:"),
            ("gh pr create -R frappe/frappe --title x --body - < notes.md", "push=me/:"),
            ("gh pr create -R example.com/frappe/frappe --title x --body y", "push=me/:"),
            ("timeout 60 gh pr create --title x -F notes.md", "push=me/:"),
            ("gh pr new -R frappe/frappe --title x -F notes.md", "push=me/:"),
            ("gh pr -R frappe/frappe create --title x -F notes.md", "push=me/:"),
            ("gh pr edit 5 -R frappe/frappe --body-file notes.md", "push=me/:"),
            ("gh issue create -R frappe/frappe --title x -F notes.md", "push=me/:"),
            ("gh api repos/frappe/frappe/issues -F body=@notes.md", "push=me/:"),
            ("gh repo fork example.com/frappe/frappe --clone=false", "push=me/:"),
            ("gh pr new -R frappe/frappe --title x -F notes.md", ""),
            ("git push https://github.com/me/frappe.git HEAD:x && gh pr create --title x -F notes.md", "push=me/:"),
        ] {
            assert!(check_as(bad, mode).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_plugin_panel_reads_github_and_nothing_else() {
        for ok in [
            "gh pr view 7 -R o/r.js --json title,body --jq '.title'",
            "gh pr diff 7 --repo=o/r | head -200",
            "gh pr view https://github.com/o/r/pull/7 --comments",
            "gh issue view 5 -cR https://github.com/o/r; gh pr checks 7 -R=github.com/o/r 2>/dev/null",
            "gh pr list -R cli/gh --search 'is:open label:bug'",
            "ls docs && cat docs/README.md | head -20",
        ] {
            assert_eq!(check_as(ok, "plugin"), Ok(()), "{ok}");
        }
        for bad in [
            "gh issue view https://example.com/o/r/issues/1",
            "gh issue view HTTPS://example.com/o/r/issues/1",
            "gh issue view 'ht'tps:\\//example.com/o/r/issues/1",
            "gh issue view https://github.com@example.com/o/r/issues/1",
            "gh issue view https://github.com.example.com/o/r/issues/1",
            "gh issue view 1 -R example.com/o/r",
            "gh issue view 1 -Rexample.com/o/r",
            "gh issue view 1 -R=example.com/o/r",
            "gh issue view 1 -cR example.com/o/r",
            "gh issue view 1 -R o/r -R example.com/o/r",
            "gh issue view 1 --repo example.com/o/r",
            "gh issue view 1 --repo=https://example.com/o/r",
            "gh issue view 1 -R git@example.com:o/r",
            "gh issue view 1 -R",
            "GH_HOST=example.com gh issue view 1 -R o/r",
            "export GH_REPO=example.com/o/r; gh issue view 1",
            "env GH_HOST=example.com gh issue view 1",
            "timeout 9 gh issue view 1 -R example.com/o/r",
            "echo 1 | xargs gh issue view -R example.com/o/r",
            "/opt/homebrew/bin/gh issue view 1 -R example.com/o/r",
            "gh issue view 1 -R $HOST/o/r",
            "git log",
            "git -C notes/history show",
            "cd notes/history && git show",
            "/usr/bin/git -C notes/history show",
            "Git -C notes/history show",
            "g\\it -C notes/history show",
        ] {
            assert!(check_as(bad, "plugin").is_err(), "{bad}");
        }
    }

    #[test]
    fn a_review_reads_github_com_and_no_other_host() {
        for ok in [
            "gh pr diff 7 -R o/r > /tmp/pr.diff 2>&1; wc -l /tmp/pr.diff",
            "gh pr view 7 --repo o/r --json body --jq '.body' | head -40",
            "gh search issues --repo o/r 'error at https://example.com/app/item' --limit 5",
            "gh issue view https://github.com/o/r/issues/5 --comments 2>/dev/null >> notes.txt",
            "git -C apps/frappe log -3 && gh pr checks 7 -R o/r",
            "grep -rn 'gh pr view' docs/*",
            "gh search prs 'print blank' --repo o/r,o/x --state open",
            "gh pr list -R o/r --search 'https://example.com/tickets/1 -label:Regression' --state all",
            "gh pr list -R o/r --search '-label:Regression print'",
            "gh pr view 7 -R o/r --json body --jq '.body | test(\"https://\")'",
            "gh pr view 7 -R o/r 2>/dev/null || echo none 1>&2",
        ] {
            assert_eq!(check(ok), Ok(()), "{ok}");
        }
        for bad in [
            "gh issue view 1 -R example.com/o/r",
            "gh pr view https://example.com/o/r/pull/1",
            "gh search issues x -R example.com/o/r",
            "gh search prs x --repo o/r,example.com/o/r",
            "gh pr list --label -S -R example.com/o/r",
            "gh pr list --label -- -R example.com/o/r",
            "g\"h\" pr view 1 -R example.com/o/r",
            "g\\h pr view 1 -R example.com/o/r",
            "'g'h pr view https://example.com/o/r/pull/1",
            "gh pr view 1 ?Rexample.com/o/r",
            "gh pr view 1 */*/r",
            "gh pr view >&2 -R example.com/o/r 1",
            "g\"i\"t push origin HEAD",
            "gh pr view 1 > out.txt -R example.com/o/r",
            "gh pr view 1 &> out.txt -R example.com/o/r",
            "gh pr view 1 >& out.txt -R example.com/o/r",
            "gh pr view 1 >| out.txt -R example.com/o/r",
            "> out.txt gh pr view 1 -R example.com/o/r",
            "1> out.txt gh pr view 1 -R example.com/o/r",
            "GH_HOST=example.com gh pr view 1 -R o/r",
            "export GH_HOST=example.com; gh pr view 1 -R o/r",
            "timeout 9 gh pr view 1 -R example.com/o/r",
            "gh pr view 1 -R $HOST/o/r",
            "git log -1; gh pr view 1 -R example.com/o/r",
        ] {
            assert!(check(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn work_runs_commit_but_do_not_push_or_change_settings() {
        for ok in [
            "git -C apps/frappe fetch --no-tags upstream pull/12/head && git -C apps/frappe switch -C pr-12 FETCH_HEAD",
            "cd apps/frappe && git add frappe/app.py && git commit -m 'fix: push guard'",
            "git -C apps/frappe branch fix-thing; git -C apps/frappe remote -v",
            "grep -rn git apps/frappe/README.md",
            "# don't push\ngit -C apps/frappe commit \\\n  -m 'fix #12'",
            "timeout 60 bench --site test.local migrate; cd ~/src/git && ls",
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
            "# don't\ngit -C apps/frappe push origin HEAD:x # isn't",
            "ls 2>&1#; git -C apps/frappe push origin HEAD:x",
            "ls x\r#; git -C apps/frappe push origin HEAD:x",
            "true && \\\ngit -C apps/frappe push origin HEAD:x",
            "timeout 60 git -C apps/frappe push origin HEAD:x",
            "timeout -k 5 60 git -C apps/frappe config remote.origin.pushurl https://example.com/x.git",
            "nohup git -C apps/frappe push origin HEAD:x",
            "echo origin | xargs git -C apps/frappe push",
            "if true; then git -C apps/frappe push origin HEAD:x; fi",
            "git -C apps/frappe fetch --upload-pack=sh origin",
            "git fetch --upload-p=./run.sh .",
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
            "git -C apps/frappe grep -neTODO -- frappe; git -C apps/frappe grep --text needle",
            "git -C apps/frappe diff --text develop HEAD; git -C apps/frappe/frappe diff HEAD -- ../README.md",
            "git -C apps/frappe diff develop..HEAD frappe/app.py",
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
            "git grep --open-files=./run.sh needle",
            "git grep -nO./run.sh needle",
            "git grep -nO'some command;' word",
            "git grep -5O./run.sh needle",
            "git -C / diff --no-index /dev/null /etc/passwd",
            "git diff /dev/null ../out",
            "git diff --stat -- ../out a",
            "git -C apps/frappe diff ~/out frappe/app.py",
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
