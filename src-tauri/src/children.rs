use std::path::PathBuf;
use std::sync::Mutex;

static TRACKED: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());
static ALONE: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());

fn file() -> Option<PathBuf> {
    (!cfg!(test)).then(|| crate::data_dir().join("children.txt"))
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
        let body: String = std::iter::once(format!("boot\t{}\n", boot())).chain(list.iter().map(|(p, s)| format!("{p}\t{s}\n")))
            .chain(ALONE.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|(p, s)| format!("alone\t{p}\t{s}\n"))).collect();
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

#[cfg(target_os = "macos")]
fn owned(rows: &[(u32, u32, u32)], root: u32) -> Vec<u32> {
    extern "C" {
        fn responsibility_get_pid_responsible_for_pid(pid: libc::pid_t) -> libc::pid_t;
    }
    let owner = |pid: u32| unsafe { responsibility_get_pid_responsible_for_pid(pid as libc::pid_t) };
    if owner(root) != root as libc::pid_t {
        return Vec::new();
    }
    rows.iter().map(|row| row.0).filter(|pid| *pid != root && owner(*pid) == root as libc::pid_t).collect()
}

#[cfg(not(target_os = "macos"))]
fn owned(_: &[(u32, u32, u32)], _: u32) -> Vec<u32> {
    Vec::new()
}

pub(crate) fn tree(root: u32) -> (Vec<u32>, Vec<u32>) {
    let Ok(out) = std::process::Command::new("ps").args(["-axo", "pid=,ppid=,pgid="]).output() else { return Default::default() };
    let rows: Vec<(u32, u32, u32)> = String::from_utf8_lossy(&out.stdout).lines().filter_map(|line| {
        let mut parts = line.split_whitespace();
        Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
    }).collect();
    let mut found = vec![root];
    let mut next = 0;
    while next < found.len() {
        let parent = found[next];
        let more: Vec<u32> = rows.iter().filter(|(pid, ppid, _)| *ppid == parent && !found.contains(pid)).map(|(pid, _, _)| *pid).collect();
        found.extend(more);
        next += 1;
    }
    found.remove(0);
    found.extend(owned(&rows, root).into_iter().filter(|pid| !found.contains(pid)).collect::<Vec<_>>());
    let own = unsafe { libc::getpgrp() } as u32;
    let mut groups: Vec<u32> = rows.iter().filter(|(pid, _, group)| found.contains(pid) && *group > 1 && *group != root && *group != own).map(|(_, _, group)| *group).collect();
    groups.sort_unstable();
    groups.dedup();
    (found, groups)
}

#[cfg(test)]
pub(crate) fn track_only(pid: u32) {
    TRACKED.lock().unwrap_or_else(|e| e.into_inner()).extend(start_times(&[pid]));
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

#[cfg(target_os = "linux")]
pub(crate) fn track_alone(pid: u32) {
    let list = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
    ALONE.lock().unwrap_or_else(|e| e.into_inner()).extend(start_times(&[pid]));
    save(&list);
}

#[cfg(target_os = "linux")]
pub(crate) fn forget_alone(pid: u32) {
    let list = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
    ALONE.lock().unwrap_or_else(|e| e.into_inner()).retain(|(p, _)| *p != pid);
    save(&list);
}

fn kill_group(pid: u32) {
    for target in [format!("-{pid}"), pid.to_string()] {
        let _ = std::process::Command::new("kill").args(["-TERM", "--", &target]).status();
    }
}

fn signal(name: &str, targets: &[String]) {
    if !targets.is_empty() {
        let _ = std::process::Command::new("kill").args([name, "--"]).args(targets).stderr(std::process::Stdio::null()).status();
    }
}

fn kill_list(list: &[(u32, String)]) {
    let live = alive(list);
    if live.is_empty() {
        return;
    }
    let mut started = Vec::new();
    for (pid, _) in &live {
        let (pids, groups) = tree(*pid);
        started.extend(groups.iter().map(|group| format!("-{group}")));
        started.extend(pids.iter().map(|pid| pid.to_string()));
    }
    for (pid, _) in &live {
        kill_group(*pid);
    }
    signal("-TERM", &started);
    std::thread::sleep(std::time::Duration::from_millis(800));
    for (pid, _) in alive(&live) {
        signal("-KILL", &[format!("-{pid}"), pid.to_string()]);
    }
    signal("-KILL", &started);
}

fn kill_alone(list: &[(u32, String)]) {
    for step in 0..=20 {
        let now = start_times(&list.iter().map(|(pid, _)| *pid).collect::<Vec<_>>());
        let left: Vec<String> = list.iter().filter(|entry| now.contains(entry)).map(|(pid, _)| pid.to_string()).collect();
        if left.is_empty() {
            return;
        }
        match step {
            0 => signal("-TERM", &left),
            20 => signal("-KILL", &left),
            _ => {}
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
}

pub fn stop(pid: u32) {
    let entry: Vec<(u32, String)> = TRACKED.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(p, _)| *p == pid).cloned().collect();
    kill_list(&entry);
}

pub fn kill_all() {
    let mut list = TRACKED.lock().unwrap_or_else(|e| e.into_inner());
    let alone = std::mem::take(&mut *ALONE.lock().unwrap_or_else(|e| e.into_inner()));
    kill_alone(&alone);
    kill_list(&list);
    list.clear();
    save(&list);
}

pub fn sweep() {
    sweep_when(|| true)
}

pub fn sweep_when(free: impl FnOnce() -> bool) {
    let Some(f) = file() else { return };
    let turn = std::fs::File::create(f.with_file_name("sweep.lock")).ok();
    if let Some(turn) = &turn {
        let _ = turn.lock();
    }
    if !free() {
        return;
    }
    let Ok(body) = std::fs::read_to_string(&f) else { return };
    let entry = |l: &str| {
        let (p, s) = l.split_once('\t')?;
        Some((p.parse().ok()?, s.to_string()))
    };
    let old: Vec<(u32, String)> = body.lines().filter_map(entry).collect();
    let alone: Vec<(u32, String)> = body.lines().filter_map(|l| entry(l.strip_prefix("alone\t")?)).collect();
    if same_boot(&body) {
        kill_alone(&alone);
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

    #[test]
    fn stop_reaches_a_command_in_its_own_session() {
        let script = "perl -MPOSIX -e 'POSIX::setsid(); $|=1; print qq($$\\n); exec q(sleep), q(300)' & wait";
        let mut cmd = crate::own_group(std::process::Command::new("/bin/sh"));
        let mut child = cmd.args(["-c", script]).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let job: i32 = line.trim().parse().unwrap();
        TRACKED.lock().unwrap().extend(start_times(&[child.id()]));
        stop(child.id());
        child.wait().unwrap();
        let mut left = true;
        for _ in 0..50 {
            left = unsafe { libc::kill(job, 0) } == 0;
            if !left { break; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        unsafe { libc::kill(job, libc::SIGKILL); }
        assert!(!left);
    }

    #[test]
    fn stopping_an_agent_stops_a_job_whose_parent_exited_in_another_session() {
        let script = "perl -MPOSIX -e 'POSIX::setsid(); exec q(/bin/sh), q(-c), q((sleep 300 >/dev/null & echo $!); sleep 300)'; true";
        let mut cmd = crate::own_group(std::process::Command::new("/bin/sh"));
        let mut child = cmd.args(["-c", script]).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let job: i32 = line.trim().parse().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let (pids, groups) = tree(child.id());
        assert!(!pids.contains(&(job as u32)));
        assert_eq!(groups, [unsafe { libc::getpgid(job) } as u32]);
        crate::kill_tree(child.id());
        let mut left = true;
        for _ in 0..50 {
            left = unsafe { libc::kill(job, 0) } == 0;
            if !left { break; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        child.wait().unwrap();
        unsafe { libc::kill(job, libc::SIGKILL); }
        assert!(!left);
    }
}
