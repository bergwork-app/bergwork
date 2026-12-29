//! How much memory is free right now, for a warning before work that needs a lot of it.

/// `None` where the system does not say.
#[tauri::command(async)]
pub fn available_memory_bytes() -> Option<u64> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status = MEMORYSTATUSEX {
            dwLength: u32::try_from(std::mem::size_of::<MEMORYSTATUSEX>()).ok()?,
            ..Default::default()
        };
        // SAFETY: status is writable and its length matches the Windows ABI.
        (unsafe { GlobalMemoryStatusEx(&raw mut status) } != 0)
            .then_some(status.ullAvailPhys.min(status.ullAvailPageFile))
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "android")))]
    None
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn meminfo(text: &str) -> Option<u64> {
    let available = text
        .lines()
        .find_map(|line| line.strip_prefix("MemAvailable:"))?;
    available
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?
        .checked_mul(1024)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_what_linux_can_give_without_swapping() {
        assert_eq!(
            meminfo("MemTotal: 16 kB\nMemFree: 1 kB\nMemAvailable:    8 kB\n"),
            Some(8192)
        );
        assert_eq!(meminfo("MemTotal: 16 kB\n"), None);
    }
}
