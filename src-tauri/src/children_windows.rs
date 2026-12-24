use std::sync::OnceLock;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

struct Job(HANDLE);
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

static JOB: OnceLock<Job> = OnceLock::new();

fn job() -> HANDLE {
    JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of_val(&info) as u32);
        Job(job)
    })
    .0
}

pub fn track(pid: u32) {
    unsafe {
        let h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if !h.is_null() {
            AssignProcessToJobObject(job(), h);
            CloseHandle(h);
        }
    }
}

pub fn has_child(pid: u32) -> bool {
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut more = Process32FirstW(list, &mut entry) != 0;
        while more && entry.th32ParentProcessID != pid {
            more = Process32NextW(list, &mut entry) != 0;
        }
        CloseHandle(list);
        more
    }
}

pub fn kill_all() {
    if let Some(j) = JOB.get() {
        unsafe { TerminateJobObject(j.0, 1) };
    }
}

pub fn sweep() {
    job();
}

pub fn stop(pid: u32) {
    crate::kill_tree(pid);
}
