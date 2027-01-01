//! What the berg:work desktop apps need on macOS only, shared by PDF, Image and Projects. Empty on every other system.
//!
//! - [`set_menu`]: the menu bar in the language of the system. Copy, paste and undo in text fields depend on it.
//! - [`on_quit`]: Cmd+Q, "Quit" in the menu or the Dock and logging out end the process at once, without asking any
//!   window. The app gets the question instead and closes its windows the way it always does (unsaved changes). It always
//!   answers "not now": the app saves and closes, but logging out has to be started a second time.
//! - [`opened_files`]: Finder hands files over as an event (`RunEvent::Opened`), not as arguments.
//! - [`fit_on_screen`]: a new window no larger than the screen and all of it on the screen.
//! - [`place_buttons`]: the window buttons of the system in the middle of the title bar the page draws.
//! - [`keychain`]: a secret that the next version of the app may still read.
//! - [`print_pdf`]: the web view cannot print a PDF; the system's own PDF printing can.
#![cfg(target_os = "macos")]
#![warn(clippy::all, clippy::pedantic)]
#![allow(clippy::missing_errors_doc, clippy::must_use_candidate)]

pub mod keychain;

use std::cell::Cell;
use std::path::PathBuf;
use std::ptr::NonNull;
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::ffi::class_addMethod;
use objc2::rc::{Allocated, Retained, Weak};
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSPrintInfo, NSPrintOperation, NSScreen, NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowDidUpdateNotification, NSWindowStyleMask};
use objc2_foundation::{NSData, NSLocale, NSNotification, NSNotificationCenter, NSNotificationName, NSOperationQueue, NSString};
use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime, Url, WebviewWindow};

/// Does the user read German? The first of the languages set in System Settings decides, as for the web view.
pub fn speaks_german() -> bool {
    NSLocale::preferredLanguages().iter().next().is_some_and(|tag| tag.to_string().starts_with("de"))
}

/// The menu bar. `name`: the app as people read it ("berg:work PDF").
pub fn set_menu<R: Runtime>(app: &AppHandle<R>, name: &str) -> tauri::Result<()> {
    let german = speaks_german();
    let tr = |de: &str, en: &str| if german { de.to_string() } else { en.to_string() };
    let about = AboutMetadata { name: Some(name.into()), version: Some(app.package_info().version.to_string()), ..AboutMetadata::default() };
    let line = || PredefinedMenuItem::separator(app);
    let own = Submenu::with_items(app, name, true, &[
        &PredefinedMenuItem::about(app, Some(&tr(&format!("Über {name}"), &format!("About {name}"))), Some(about))?,
        &line()?,
        &PredefinedMenuItem::hide(app, Some(&tr(&format!("{name} ausblenden"), &format!("Hide {name}"))))?,
        &PredefinedMenuItem::hide_others(app, Some(&tr("Andere ausblenden", "Hide Others")))?,
        &PredefinedMenuItem::show_all(app, Some(&tr("Alle einblenden", "Show All")))?,
        &line()?,
        &PredefinedMenuItem::quit(app, Some(&tr(&format!("{name} beenden"), &format!("Quit {name}"))))?,
    ])?;
    let edit = Submenu::with_items(app, tr("Bearbeiten", "Edit"), true, &[
        &PredefinedMenuItem::undo(app, Some(&tr("Widerrufen", "Undo")))?,
        &PredefinedMenuItem::redo(app, Some(&tr("Wiederholen", "Redo")))?,
        &line()?,
        &PredefinedMenuItem::cut(app, Some(&tr("Ausschneiden", "Cut")))?,
        &PredefinedMenuItem::copy(app, Some(&tr("Kopieren", "Copy")))?,
        &PredefinedMenuItem::paste(app, Some(&tr("Einsetzen", "Paste")))?,
        &PredefinedMenuItem::select_all(app, Some(&tr("Alles auswählen", "Select All")))?,
    ])?;
    let window = Submenu::with_items(app, tr("Fenster", "Window"), true, &[
        &PredefinedMenuItem::minimize(app, Some(&tr("Im Dock ablegen", "Minimize")))?,
        &PredefinedMenuItem::maximize(app, Some(&tr("Zoomen", "Zoom")))?,
        &PredefinedMenuItem::fullscreen(app, Some(&tr("Vollbild", "Full Screen")))?,
        &line()?,
        &PredefinedMenuItem::close_window(app, Some(&tr("Schließen", "Close")))?,
    ])?;
    app.set_menu(Menu::with_items(app, &[&own, &edit, &window])?)?;
    Ok(())
}

static QUIT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// `NSTerminateCancel`: the app ends by itself once its windows are closed.
extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> usize {
    match QUIT.get() {
        Some(quit) => {
            quit();
            0
        }
        None => 1,
    }
}

/// Called instead of ending the process when the user quits the app. Once, on the main thread (`setup`).
/// `false`: not possible here, quitting then ends the process at once as before.
#[must_use]
pub fn on_quit(quit: impl Fn() + Send + Sync + 'static) -> bool {
    let Some(main) = MainThreadMarker::new() else { return false };
    let Some(delegate) = NSApplication::sharedApplication(main).delegate() else { return false };
    let delegate: &AnyObject = (*delegate).as_ref();
    let class: *const AnyClass = delegate.class();
    // SAFETY: the delegate's class (tao) has no such method; the function has the signature AppKit calls it with
    // (`NSUInteger (id, SEL, NSApplication *)`, encoded "Q@:@") and lives as long as the program.
    let added = unsafe {
        let method: extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> usize = should_terminate;
        let method: Imp = std::mem::transmute(method);
        class_addMethod(class.cast_mut(), sel!(applicationShouldTerminate:), method, c"Q@:@".as_ptr())
    };
    added.as_bool() && QUIT.set(Box::new(quit)).is_ok()
}

/// The files among the addresses of `RunEvent::Opened`.
pub fn opened_files(urls: &[Url]) -> Vec<PathBuf> {
    urls.iter().filter_map(|url| url.to_file_path().ok()).filter(|path| path.is_file()).collect()
}

/// Puts a new window in the middle of the screen, no larger than the room between menu bar and Dock. Instead of `center` in
/// the window configuration: that centres a window wider than the screen too, which then stood out on the left with its
/// buttons (1440 points wide on a MacBook with 1280), and it does so a moment later, after any correction.
pub fn fit_on_screen<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let own = window.clone();
    window.run_on_main_thread(move || {
        let Ok(host) = own.ns_window() else { return };
        // SAFETY: the native window of `own`, which is alive
        let Some(host) = (unsafe { Retained::retain(host.cast::<NSWindow>()) }) else { return };
        let Some(screen) = host.screen().or_else(|| NSScreen::mainScreen(MainThreadMarker::new()?)) else { return };
        let (room, now) = (screen.visibleFrame(), host.frame());
        let mut frame = now;
        frame.size.width = now.size.width.min(room.size.width);
        frame.size.height = now.size.height.min(room.size.height);
        frame.origin.x = room.origin.x + (room.size.width - frame.size.width) / 2.0;
        frame.origin.y = room.origin.y + (room.size.height - frame.size.height) / 2.0;
        if frame != now {
            host.setFrame_display(frame, true);
        }
    })
}

/// Height of the title bar the page draws, left edge of the first button, distance to the next one (as macOS has it)
const BAR: f64 = 48.0;
const LEFT: f64 = 18.0;
const STEP: f64 = 20.0;

/// The three buttons and the view around them that gives the title bar its height
fn buttons(window: &NSWindow) -> Option<(Vec<Retained<NSView>>, Retained<NSView>)> {
    let all: Vec<Retained<NSView>> = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
        .into_iter()
        .filter_map(|kind| window.standardWindowButton(kind).map(|button| Retained::into_super(Retained::into_super(button))))
        .collect();
    // SAFETY: views of a living window on the main thread
    let around = unsafe { all.first()?.superview()?.superview() }?;
    Some((all, around))
}

thread_local! {
    /// The buttons are being moved right now, by [`put_buttons`] itself
    static MOVING: Cell<bool> = const { Cell::new(false) };
    /// A look at the buttons once macOS is done with the title bar is on its way
    static LATER: Cell<bool> = const { Cell::new(false) };
}

/// Every step of it changes a frame and with that calls the observers of [`watch_buttons`], before the next step is done.
/// Without `MOVING` it called itself without an end and the app crashed at its start.
fn put_buttons(window: &NSWindow) {
    if MOVING.replace(true) {
        return;
    }
    move_buttons(window);
    MOVING.set(false);
}

fn move_buttons(window: &NSWindow) {
    // Full screen: macOS shows them in a bar of its own
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }
    let Some((all, around)) = buttons(window) else { return };
    let mut bar = around.frame();
    let top = window.frame().size.height - BAR;
    if (bar.size.height - BAR).abs() > 0.5 || (bar.origin.y - top).abs() > 0.5 {
        bar.size.height = BAR;
        bar.origin.y = top;
        around.setFrame(bar);
    }
    // Every button to its own fixed place: macOS moves them back one by one, so none of them tells where the others belong
    let mut left = LEFT;
    for button in &all {
        let frame = button.frame();
        // SAFETY: a view of a living window on the main thread
        let height = unsafe { button.superview() }.map_or(BAR, |view| view.frame().size.height);
        let mut origin = frame.origin;
        origin.x = left;
        origin.y = height - (BAR + frame.size.height) / 2.0;
        if (origin.x - frame.origin.x).abs() > 0.5 || (origin.y - frame.origin.y).abs() > 0.5 {
            button.setFrameOrigin(origin);
        }
        left += STEP;
    }
}

/// Puts the window buttons in the middle of the page's title bar and keeps them there: macOS moves them back with every
/// new title, size and look of the window. Once per window, from any thread.
pub fn place_buttons<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let own = window.clone();
    window.run_on_main_thread(move || {
        if let Ok(host) = own.ns_window() {
            // SAFETY: the native window of `own`, which is alive
            if let Some(host) = unsafe { Retained::retain(host.cast::<NSWindow>()) } {
                watch_buttons(&host);
            }
        }
    })
}

fn watch_buttons(host: &Retained<NSWindow>) {
    put_buttons(host);
    let Some((all, around)) = buttons(host) else { return };
    let center = NSNotificationCenter::defaultCenter();
    // The observers stay as long as the program; their block holds the window weakly.
    let observe = |name: &NSNotificationName, object: &AnyObject| {
        let watched = Weak::from_retained(host);
        let again = RcBlock::new(move |_: NonNull<NSNotification>| {
            if MOVING.get() {
                return;
            }
            let Some(host) = watched.load() else { return };
            put_buttons(&host);
            // With a new title macOS lays the bar out button by button and goes on after this one. Without an event no window
            // update follows, and the last button stayed where macOS had put it until the mouse moved.
            if !LATER.replace(true) {
                let watched = watched.clone();
                let settled = RcBlock::new(move || {
                    LATER.set(false);
                    if let Some(host) = watched.load() {
                        put_buttons(&host);
                    }
                });
                // SAFETY: the main queue runs it on the main thread, where the window belongs
                unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&settled) };
            }
        });
        // SAFETY: posted on the main thread, where the block runs too (no queue: at once)
        std::mem::forget(unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), Some(object), None, &again) });
    };
    for view in all.iter().chain([&around]) {
        view.setPostsFrameChangedNotifications(true);
        // SAFETY: a constant of AppKit
        observe(unsafe { NSViewFrameDidChangeNotification }, view);
    }
    // macOS also makes a button anew, and nobody watches the new one. This comes after every event the window handled.
    // SAFETY: a constant of AppKit
    observe(unsafe { NSWindowDidUpdateNotification }, host);
}

#[link(name = "PDFKit", kind = "framework")]
extern "C" {}

/// `kPDFPrintPageScaleDownToFit`: true size, smaller only where the paper is smaller
const SCALE_DOWN_TO_FIT: isize = 2;

/// Opens the print dialog of the system for a finished PDF. On the main thread; returns while the dialog is open.
pub fn print_pdf<R: Runtime>(window: &WebviewWindow<R>, title: &str, pdf: &[u8]) -> Result<(), String> {
    MainThreadMarker::new().ok_or("not on the main thread")?;
    let host = window.ns_window().map_err(|error| error.to_string())?;
    let class = AnyClass::get(c"PDFDocument").ok_or("PDFKit is missing")?;
    let data = NSData::with_bytes(pdf);
    // SAFETY: documented PDFKit and AppKit calls with their documented types on the main thread; `ns_window` is the
    // window of `window`, which is alive. The print operation keeps the document and itself until the dialog is closed.
    unsafe {
        let empty: Allocated<AnyObject> = msg_send![class, alloc];
        let document: Option<Retained<AnyObject>> = msg_send![empty, initWithData: &*data];
        let document = document.ok_or("the PDF cannot be read")?;
        let paper = NSPrintInfo::sharedPrintInfo();
        let job: Option<Retained<NSPrintOperation>> =
            msg_send![&*document, printOperationForPrintInfo: &*paper, scalingMode: SCALE_DOWN_TO_FIT, autoRotate: true];
        let job = job.ok_or("the PDF may not be printed")?;
        job.setJobTitle(Some(&NSString::from_str(title)));
        job.runOperationModalForWindow_delegate_didRunSelector_contextInfo(&*host.cast::<NSWindow>(), None, None, std::ptr::null_mut());
    }
    Ok(())
}
