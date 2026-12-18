use std::sync::{atomic::Ordering, Mutex};

static STATE: Mutex<State> = Mutex::new(State {
    jobs: 0,
    request: None,
});

struct State {
    jobs: usize,
    request: Option<platform::Request>,
}

impl State {
    fn update(&mut self, chat: bool) {
        if !chat && self.jobs == 0 {
            self.request = None;
        } else if !self.request.as_mut().is_some_and(platform::Request::active) {
            self.request = platform::Request::acquire();
        }
    }
}

fn reconcile(change: impl FnOnce(&mut State)) {
    let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
    change(&mut state);
    state.update(crate::updater::BUSY.load(Ordering::SeqCst));
}

pub fn refresh() {
    reconcile(|_| {});
}

pub struct Job(());

pub fn job() -> Job {
    reconcile(|state| state.jobs += 1);
    Job(())
}

impl Drop for Job {
    fn drop(&mut self) {
        reconcile(|state| state.jobs -= 1);
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::process::{Child, Command, Stdio};

    pub struct Request(pub Child);

    impl Request {
        pub fn acquire() -> Option<Self> {
            let child = crate::own_group(Command::new("/usr/bin/caffeinate"))
                .args(["-i", "-w", &std::process::id().to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            #[cfg(not(test))]
            crate::children::track(child.id());
            Some(Self(child))
        }

        pub fn active(&mut self) -> bool {
            matches!(self.0.try_wait(), Ok(None))
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Power::{
                PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
            },
            SystemServices::POWER_REQUEST_CONTEXT_VERSION,
            Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0},
        },
    };

    pub struct Request(OwnedHandle);

    impl Request {
        pub fn acquire() -> Option<Self> {
            let mut reason: Vec<u16> = "Alter is running a chat\0".encode_utf16().collect();
            let context = REASON_CONTEXT {
                Version: POWER_REQUEST_CONTEXT_VERSION,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: reason.as_mut_ptr(),
                },
            };
            unsafe {
                let raw = PowerCreateRequest(&context);
                if raw.is_null() || raw == INVALID_HANDLE_VALUE {
                    return None;
                }
                let handle = OwnedHandle::from_raw_handle(raw);
                if PowerSetRequest(raw, PowerRequestSystemRequired) == 0 {
                    return None;
                }
                Some(Self(handle))
            }
        }

        pub fn active(&mut self) -> bool {
            true
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            unsafe {
                PowerClearRequest(self.0.as_raw_handle(), PowerRequestSystemRequired);
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use zbus::zvariant::OwnedFd;

    async fn inhibit() -> zbus::Result<OwnedFd> {
        let bus = zbus::Connection::system().await?;
        let reply = bus
            .call_method(
                Some("org.freedesktop.login1"),
                "/org/freedesktop/login1",
                Some("org.freedesktop.login1.Manager"),
                "Inhibit",
                &("sleep", "Alter", "Running a chat", "block"),
            )
            .await?;
        reply.body().deserialize()
    }

    pub struct Request(tauri::async_runtime::JoinHandle<()>);

    impl Request {
        pub fn acquire() -> Option<Self> {
            Some(Self::start(inhibit()))
        }

        fn start(
            request: impl std::future::Future<Output = zbus::Result<OwnedFd>> + Send + 'static,
        ) -> Self {
            Self(tauri::async_runtime::spawn(async move {
                if let Ok(Ok(_lock)) =
                    tokio::time::timeout(std::time::Duration::from_secs(5), request).await
                {
                    std::future::pending::<()>().await;
                }
            }))
        }

        pub fn active(&mut self) -> bool {
            !self.0.inner().is_finished()
        }
    }

    impl Drop for Request {
        fn drop(&mut self) {
            self.0.abort();
        }
    }
    #[test]
    fn releases_inhibitor_descriptor() {
        use std::{io::Read, os::unix::net::UnixStream, sync::mpsc, time::Duration};
        let (mut reader, writer) = UnixStream::pair().unwrap();
        let (ready, started) = mpsc::channel();
        let request = Request::start(async move {
            let fd = std::os::fd::OwnedFd::from(writer);
            ready.send(()).unwrap();
            Ok(fd.into())
        });
        started.recv_timeout(Duration::from_secs(5)).unwrap();
        reader.set_nonblocking(true).unwrap();
        assert_eq!(
            reader.read(&mut [0]).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        drop(request);
        reader.set_nonblocking(false).unwrap();
        reader
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        assert_eq!(reader.read(&mut [0]).unwrap(), 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_only_after_last_job_and_chat() {
        let mut state = State {
            jobs: 2,
            request: None,
        };
        state.update(false);
        assert!(state.request.is_some());
        state.jobs -= 1;
        state.update(false);
        assert!(state.request.is_some());
        state.jobs -= 1;
        state.update(true);
        assert!(state.request.is_some());
        state.update(false);
        assert!(state.request.is_none());
        state.update(false);
        assert!(state.request.is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn keep_awake_replaces_exited_helper_and_releases_when_idle() {
        let mut state = State {
            jobs: 0,
            request: None,
        };
        state.update(true);
        let first = state.request.as_ref().unwrap().0.id();
        state.update(true);
        assert_eq!(state.request.as_ref().unwrap().0.id(), first);
        let child = &mut state.request.as_mut().unwrap().0;
        child.kill().unwrap();
        child.wait().unwrap();
        state.update(true);
        assert_ne!(state.request.as_ref().unwrap().0.id(), first);
        state.update(false);
        assert!(state.request.is_none());
    }
}
