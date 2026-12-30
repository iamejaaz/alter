#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
fn exec_disclaimed(path: &std::ffi::OsStr, args: Vec<std::ffi::OsString>) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn responsibility_spawnattrs_setdisclaim(attr: *mut libc::posix_spawnattr_t, disclaim: libc::c_int) -> libc::c_int;
    }
    let Ok(path) = CString::new(path.as_bytes()) else { return };
    let args: Vec<CString> = args.iter().filter_map(|a| CString::new(a.as_bytes()).ok()).collect();
    let envs: Vec<CString> = std::env::vars_os()
        .filter_map(|(k, v)| {
            let mut kv = k.as_bytes().to_vec();
            kv.push(b'=');
            kv.extend_from_slice(v.as_bytes());
            CString::new(kv).ok()
        })
        .collect();
    let mut argv: Vec<*mut libc::c_char> = args.iter().map(|a| a.as_ptr() as *mut _).collect();
    argv.push(std::ptr::null_mut());
    let mut envp: Vec<*mut libc::c_char> = envs.iter().map(|e| e.as_ptr() as *mut _).collect();
    envp.push(std::ptr::null_mut());
    unsafe {
        let mut attr: libc::posix_spawnattr_t = std::ptr::null_mut();
        if libc::posix_spawnattr_init(&mut attr) != 0 {
            return;
        }
        libc::posix_spawnattr_setflags(&mut attr, libc::POSIX_SPAWN_SETEXEC as libc::c_short);
        responsibility_spawnattrs_setdisclaim(&mut attr, 1);
        let mut pid: libc::pid_t = 0;
        libc::posix_spawnp(&mut pid, path.as_ptr(), std::ptr::null(), &attr, argv.as_ptr(), envp.as_ptr());
        libc::posix_spawnattr_destroy(&mut attr);
    }
}

#[cfg(target_os = "macos")]
fn own_privacy_prompts() {
    let mut args = std::env::args_os();
    if args.nth(1).as_deref() == Some(std::ffi::OsStr::new(alter_lib::DISCLAIM_FLAG)) {
        let rest: Vec<std::ffi::OsString> = args.collect();
        if let Some(bin) = rest.first().cloned() {
            exec_disclaimed(&bin, rest);
        }
        std::process::exit(127);
    }
    if std::env::var_os("ALTER_OWN_TCC").is_some() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    if exe.to_string_lossy().contains(".app/Contents/MacOS/") {
        return;
    }
    std::env::set_var("ALTER_OWN_TCC", "1");
    exec_disclaimed(exe.as_os_str(), std::env::args_os().collect());
}

fn claim_instance(dir: &std::path::Path, retries: u8) -> std::io::Result<Option<std::fs::File>> {
    use std::fs::{OpenOptions, TryLockError};

    std::fs::create_dir_all(dir)?;
    #[cfg(target_os = "linux")]
    let _ = std::fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700));
    let file = OpenOptions::new().write(true).create(true).truncate(false).open(dir.join("instance.lock"))?;
    for attempt in 0..=retries {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(TryLockError::Error(error)) => return Err(error),
            Err(TryLockError::WouldBlock) if attempt == retries => return Ok(None),
            Err(TryLockError::WouldBlock) => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
    }
    Ok(None)
}

#[cfg(test)]
#[test]
fn concurrent_launch_waits_for_the_previous_instance_to_exit() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let first = claim_instance(&dir, 0).unwrap().unwrap();
    #[cfg(target_os = "linux")]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&dir.metadata().unwrap().permissions()) & 0o777, 0o700);
    assert!(claim_instance(&dir, 0).unwrap().is_none());
    let restart = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(75));
        drop(first);
    });
    let next = claim_instance(&dir, 40).unwrap().unwrap();
    restart.join().unwrap();
    drop(next);
    std::fs::remove_file(dir.join("instance.lock")).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

fn main() {
    #[cfg(unix)]
    if std::env::args().nth(1).as_deref() == Some(alter_lib::REAP_FLAG) {
        let parent = std::env::args().nth(2).and_then(|pid| pid.parse().ok()).unwrap_or(0);
        return alter_lib::reap_after_exit(parent, || claim_instance(&alter_lib::data_dir(), 0).ok().flatten().is_some());
    }
    #[cfg(target_os = "macos")]
    own_privacy_prompts();
    #[cfg(not(target_os = "macos"))]
    let wake = alter_lib::data_dir().join(alter_lib::SHOW_REQUEST);
    let _instance = match claim_instance(&alter_lib::data_dir(), 40) {
        Ok(Some(file)) => file,
        Ok(None) => {
            #[cfg(not(target_os = "macos"))]
            if !std::env::args().any(|arg| arg == "--background") {
                let _ = std::fs::write(wake, "");
            }
            return;
        }
        Err(error) => {
            eprintln!("Cannot lock the Alter data folder: {error}");
            return;
        }
    };
    #[cfg(not(target_os = "macos"))]
    let _ = std::fs::remove_file(wake);
    alter_lib::run()
}
