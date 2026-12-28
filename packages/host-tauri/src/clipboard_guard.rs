//! Linux: paste with an empty clipboard must not end the app.
//!
//! WebKitGTK asks GTK which formats the clipboard holds before every paste (key, menu, context menu and
//! `navigator.clipboard.read`). When nobody owns the clipboard, or its owner does not answer, GTK reports
//! "no list, count -1". WebKitGTK (seen in 2.54.1) only checks the count for zero and reads the missing list:
//! SIGSEGV. An AppImage brings that library along, a .deb uses the system's, so the answer is corrected here.
//!
//! The dynamic linker looks a symbol up in the program before its libraries. This definition is therefore the one
//! WebKitGTK calls; it passes the request on to GTK and turns "no list" into an empty one.
use std::ffi::{c_char, c_int, c_void};

type TargetsReceived = unsafe extern "C" fn(*mut c_void, *mut *mut c_void, c_int, *mut c_void);
type RequestTargets = unsafe extern "C" fn(*mut c_void, TargetsReceived, *mut c_void);

const NAME: *const c_char = c"gtk_clipboard_request_targets".as_ptr();
/// `RTLD_NEXT` and `RTLD_DEFAULT` of glibc and musl.
const NEXT: *mut c_void = -1isize as *mut c_void;
const DEFAULT: *mut c_void = std::ptr::null_mut();

extern "C" {
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
}

struct Request {
    received: TargetsReceived,
    data: *mut c_void,
}

unsafe extern "C" fn received(clipboard: *mut c_void, targets: *mut *mut c_void, count: c_int, data: *mut c_void) {
    // SAFETY: `data` is the box made below; GTK calls back exactly once per request.
    let request = unsafe { Box::from_raw(data.cast::<Request>()) };
    let count = if targets.is_null() { 0 } else { count.max(0) };
    // SAFETY: WebKitGTK's own callback with its own data, as GTK would call it.
    unsafe { (request.received)(clipboard, targets, count, request.data) };
}

/// Takes the place of GTK's function of the same name, see above.
///
/// # Safety
/// Called by WebKitGTK with GTK's contract: `callback` is valid and `data` belongs to it.
#[no_mangle]
pub unsafe extern "C" fn gtk_clipboard_request_targets(clipboard: *mut c_void, callback: TargetsReceived, data: *mut c_void) {
    // SAFETY: plain symbol lookup.
    let gtk = unsafe { dlsym(NEXT, NAME) };
    if gtk.is_null() {
        // SAFETY: the caller's callback and data, with no formats.
        unsafe { callback(clipboard, std::ptr::null_mut(), 0, data) };
        return;
    }
    let request = Box::into_raw(Box::new(Request { received: callback, data })).cast();
    // SAFETY: the next definition is GTK's own, with this signature since GTK 2.4; `received` takes the box back.
    unsafe { std::mem::transmute::<*mut c_void, RequestTargets>(gtk)(clipboard, received, request) };
}

/// Keeps the definition in the program and reports whether libraries really reach it.
pub fn install() -> bool {
    // SAFETY: plain symbol lookup.
    let active = unsafe { dlsym(DEFAULT, NAME) } == gtk_clipboard_request_targets as *mut c_void;
    if !active {
        eprintln!("[host] clipboard guard is not active: pasting with an empty clipboard can end the app");
    }
    active
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe extern "C" fn note(_: *mut c_void, targets: *mut *mut c_void, count: c_int, data: *mut c_void) {
        // SAFETY: `answer` passes its own vector.
        unsafe { *data.cast::<Vec<(bool, c_int)>>() = vec![(targets.is_null(), count)] };
    }

    fn answer(targets: *mut *mut c_void, count: c_int) -> (bool, c_int) {
        let mut seen: Vec<(bool, c_int)> = Vec::new();
        let request = Box::into_raw(Box::new(Request { received: note, data: (&raw mut seen).cast() }));
        // SAFETY: the arguments GTK would pass.
        unsafe { received(std::ptr::null_mut(), targets, count, request.cast()) };
        seen[0]
    }

    #[test]
    fn an_empty_or_silent_clipboard_has_no_formats() {
        assert_eq!(answer(std::ptr::null_mut(), -1), (true, 0));
        let mut list = [std::ptr::null_mut(); 2];
        assert_eq!(answer(list.as_mut_ptr(), -1), (false, 0));
        assert_eq!(answer(list.as_mut_ptr(), 2), (false, 2));
    }
}
