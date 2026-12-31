//! A window with nothing but a web view and the row of `input_order.rs`, for `tests/input-order/run.py` (Linux).
//! `input_order_window <page.html | address>`: a line on standard input runs as script, `MODAL` opens a dialog; mouse button 9 tells the page something as a dropped file does; the page's title and what the view asks for come out as lines.

#[cfg(target_os = "linux")]
#[path = "../../../../packages/host-tauri/src/input_order.rs"]
mod input_order;

#[cfg(target_os = "linux")]
fn main() {
    use gtk::prelude::*;
    use std::io::BufRead;
    use webkit2gtk::{ColorChooserRequestExt, FileChooserRequestExt, OptionMenuExt, PermissionRequestExt, SettingsExt, WebView, WebViewExt};

    gtk::init().expect("a display");
    let page = std::env::args().nth(1).expect("a page");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(850, 600);
    window.set_decorated(false);
    let view = WebView::new();
    if let Some(settings) = WebViewExt::settings(&view) {
        settings.set_enable_fullscreen(true);
    }
    input_order::install(&view);
    window.add(&view);
    // `--beside`: a second window with the same page and a row of its own; it says its state as `BESIDE`.
    let beside = std::env::args().nth(2).is_some_and(|word| word == "--beside").then(|| {
        let (other, second) = (gtk::Window::new(gtk::WindowType::Toplevel), WebView::new());
        other.set_default_size(850, 250);
        other.set_decorated(false);
        other.move_(0, 610);
        input_order::install(&second);
        other.add(&second);
        second.connect_title_notify(|view| println!("BESIDE {}", view.title().unwrap_or_default()));
        other.show_all();
        second.load_html(&std::fs::read_to_string(std::env::args().nth(1).expect("a page")).expect("a page"), Some("https://probe.invalid/"));
        second
    });

    let say = |what: &'static str| println!("ASKS {what}");
    view.connect_run_file_chooser(move |_, request| {
        say("file");
        request.cancel();
        true
    });
    view.connect_run_color_chooser(move |_, request| {
        say("color");
        request.finish();
        true
    });
    view.connect_show_option_menu(move |_, menu, _, _| {
        say("list");
        menu.close();
        true
    });
    view.connect_create(move |_, _| {
        say("window");
        None
    });
    view.connect_enter_fullscreen(move |_| {
        say("fullscreen");
        true
    });
    view.connect_permission_request(move |_, request| {
        say("permission");
        request.allow();
        true
    });
    // As a drop does, it comes in the same row of X events as the keys and tells the page something past them.
    view.connect_button_press_event(|view, event| {
        if event.button() != 9 {
            return gtk::glib::Propagation::Proceed;
        }
        // GDK sends one more event for a double click.
        if event.event_type() != gtk::gdk::EventType::ButtonPress {
            return gtk::glib::Propagation::Stop;
        }
        let page = view.clone();
        input_order::after_keys(view, move || {
            page.evaluate_javascript("log('call', by('a').value)", None, None, None::<&gtk::gio::Cancellable>, |_| {});
        });
        gtk::glib::Propagation::Stop
    });
    view.connect_button_release_event(|_, event| if event.button() == 9 { gtk::glib::Propagation::Stop } else { gtk::glib::Propagation::Proceed });
    view.connect_title_notify(|view| println!("SAYS {}", view.title().unwrap_or_default()));
    window.connect_destroy(|_| gtk::main_quit());
    window.show_all();
    if page.starts_with("http") {
        view.load_uri(&page);
    } else {
        view.load_html(&std::fs::read_to_string(page).expect("a page"), Some("https://probe.invalid/"));
    }

    let (send, receive) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if send.send(line).is_err() {
                return;
            }
        }
        std::process::exit(0);
    });
    let target = view.clone();
    gtk::glib::timeout_add_local(std::time::Duration::from_millis(5), move || {
        for script in receive.try_iter() {
            if script == "MODAL" {
                // A dialog of the program that takes all input, for a moment.
                let dialog = gtk::Dialog::new();
                dialog.set_modal(true);
                dialog.show();
                gtk::glib::timeout_add_local_once(std::time::Duration::from_millis(700), move || dialog.close());
                continue;
            }
            if let Some(second) = &beside {
                second.evaluate_javascript(&script, None, None, None::<&gtk::gio::Cancellable>, |_| {});
            }
            target.evaluate_javascript(&script, None, None, None::<&gtk::gio::Cancellable>, |_| {});
        }
        gtk::glib::ControlFlow::Continue
    });
    gtk::main();
}

#[cfg(not(target_os = "linux"))]
fn main() {}
