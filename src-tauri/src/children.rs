use std::path::PathBuf;
use std::sync::Mutex;

static TRACKED: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());

fn file() -> Option<PathBuf> {
    Some(crate::data_dir().join("children.txt"))
}

pub(crate) fn start_times(pids: &[u32]) -> Vec<(u32, String)> {
    if pids.is_empty() {
        return Vec::new();
    }
    let list = pids.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(",");
    let Ok(out) = std::process::Command::new("ps").args(["-o", "pid=,lstart=", "-p", &list]).output() else { return Vec::new() };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let l = l.trim();
            let (pid, start) = l.split_once(char::is_whitespace)?;
            Some((pid.parse().ok()?, start.trim().to_string()))
        })
        .collect()
}

fn boot() -> &'static str {
    static BOOT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BOOT.get_or_init(|| start_times(&[1]).pop().map(|(_, start)| start).unwrap_or_default())
}

fn same_boot(body: &str) -> bool {
    body.lines().find_map(|l| l.strip_prefix("boot\t")).is_none_or(|then| then == boot())
}

fn save(list: &[(u32, String)]) {
    if let Some(f) = file() {
        let body: String = std::iter::once(format!("boot\t{}\n", boot())).chain(list.iter().map(|(p, s)| format!("{p}\t{s}\n"))).collect();
        let _ = std::fs::write(f, body);
    }
}

pub(crate) fn group_left(pid: u32) -> bool {
    std::process::Command::new("kill").args(["-0", "--", &format!("-{pid}")]).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
}

fn alive(list: &[(u32, String)]) -> Vec<(u32, String)> {
    let now = start_times(&list.iter().map(|(p, _)| *p).collect::<Vec<_>>());
    list.iter().filter(|e| now.contains(e) || (!now.iter().any(|(pid, _)| *pid == e.0) && group_left(e.0))).cloned().collect()
}

pub(crate) fn descendants(root: u32) -> Vec<u32> {
    let Ok(out) = std::process::Command::new("ps").args(["-axo", "pid=,ppid="]).output() else { return Vec::new() };
    let pairs: Vec<(u32, u32)> = String::from_utf8_lossy(&out.stdout).lines().filter_map(|line| {
        let mut parts = line.split_whitespace();
        Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
    }).collect();
    let mut found = vec![root];
    let mut next = 0;
    while next < found.len() {
        let parent = found[next];
        let more: Vec<u32> = pairs.iter().filter(|(pid, ppid)| *ppid == parent && !found.contains(pid)).map(|(pid, _)| *pid).collect();
        found.extend(more);
        next += 1;
    }
    found.remove(0);
    found
}

pub fn track(pid: u32) {
    let mut list = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
    let mut pids: Vec<u32> = list.iter().map(|(p, _)| *p).collect();
    pids.push(pid);
    let now = start_times(&pids);
    let mut next = alive(&list);
    if let Some(e) = now.into_iter().find(|(p, _)| *p == pid) {
        next.push(e);
    }
    *list = next;
    save(&list);
}

fn kill_group(pid: u32) {
    for target in [format!("-{pid}"), pid.to_string()] {
        let _ = std::process::Command::new("kill").args(["-TERM", "--", &target]).status();
    }
}

fn kill_list(list: &[(u32, String)]) {
    let live = alive(list);
    for (pid, _) in &live {
        kill_group(*pid);
    }
    if live.is_empty() {
        return;
    }
    std::thread::sleep(std::time::Duration::from_millis(800));
    for (pid, _) in alive(&live) {
        for target in [format!("-{pid}"), pid.to_string()] {
            let _ = std::process::Command::new("kill").args(["-KILL", "--", &target]).status();
        }
    }
}

pub fn stop(pid: u32) {
    let entry: Vec<(u32, String)> = TRACKED.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(p, _)| *p == pid).cloned().collect();
    kill_list(&entry);
}

pub fn kill_all() {
    let mut list = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
    kill_list(&list);
    list.clear();
    save(&list);
}

pub fn sweep() {
    let Some(f) = file() else { return };
    let Ok(body) = std::fs::read_to_string(&f) else { return };
    let old: Vec<(u32, String)> = body
        .lines()
        .filter_map(|l| {
            let (p, s) = l.split_once('\t')?;
            Some((p.parse().ok()?, s.to_string()))
        })
        .collect();
    if same_boot(&body) {
        kill_list(&old);
    }
    let _ = std::fs::remove_file(f);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    #[test]
    fn a_list_from_before_a_restart_is_not_trusted() {
        assert!(same_boot("12\tMon Dec  1 10:00:00 2025\n"));
        assert!(same_boot(&format!("boot\t{}\n12\tx\n", boot())));
        assert!(!same_boot("boot\tMon Jan  1 00:00:00 2001\n12\tx\n"));
    }

    #[test]
    fn stop_kills_a_group_that_ignores_term() {
        let mut cmd = crate::own_group(std::process::Command::new("/bin/sh"));
        let mut child = cmd.args(["-c", "trap '' TERM; echo ready; sleep 300"]).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let mut ready = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut ready).unwrap();
        TRACKED.lock().unwrap().extend(start_times(&[child.id()]));
        stop(child.id());
        assert!(!child.wait().unwrap().success());
        assert!(!group_left(child.id()));
    }
}
