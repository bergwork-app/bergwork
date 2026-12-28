// A file chooser also takes focus. Detect a real change without requesting
// clipboard contents or overwriting another application's data on layer copy.
#[cfg(target_os = "linux")]
static CHANGES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[cfg(target_os = "linux")]
pub fn watch_owner() {
    use gtk::prelude::ObjectExt;

    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    // gtk-rs 0.18 does not generate a typed handler for GdkEventOwnerChange.
    clipboard.connect_local("owner-change", false, |_| {
        CHANGES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        None
    });
}

#[tauri::command]
pub fn clipboard_change_count() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        Some(CHANGES.load(std::sync::atomic::Ordering::Relaxed).into())
    }
    #[cfg(windows)]
    {
        // SAFETY: this parameterless query has no memory or lifetime requirements.
        let count = unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
        (count != 0).then_some(count.into())
    }
    #[cfg(target_os = "macos")]
    {
        objc2_app_kit::NSPasteboard::generalPasteboard().changeCount().try_into().ok()
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    {
        None
    }
}
