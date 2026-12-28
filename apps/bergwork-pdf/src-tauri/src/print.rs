//! Print under Linux. `WebKitGTK` cannot do it: a frame with a PDF never loads, and with paper lying on its side it prints empty
//! sheets (2.54, any page). So the editor hands over each page as an image and GTK prints them: every page in its true size,
//! smaller only where the paper is smaller, on a sheet that lies the way the page does.

use crate::{
    transfer::{header, Transfers},
    Files,
};
use gtk::{cairo, prelude::*};
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    rc::Rc,
    sync::Mutex,
    time::Duration,
};
use tauri::{
    async_runtime::{channel, Sender},
    ipc::Request,
    Manager, State, WebviewWindow,
};

/// One page: its size in points and its picture (PNG, which cairo reads without the loaders of the system).
struct Sheet {
    width: f64,
    height: f64,
    picture: Vec<u8>,
}

/// The pages handed over so far, by window.
#[derive(Default)]
pub struct Sheets(Mutex<HashMap<String, Vec<Sheet>>>);

/// `"<index> <width> <height>"`, the size in points.
fn sheet_header(value: &str) -> Option<(usize, f64, f64)> {
    let mut parts = value.split(' ');
    let (index, width, height) = (parts.next()?.parse().ok()?, parts.next()?.parse::<f64>().ok()?, parts.next()?.parse::<f64>().ok()?);
    let sound = |length: f64| length.is_finite() && length > 0.0;
    (parts.next().is_none() && sound(width) && sound(height)).then_some((index, width, height))
}

/// Where a page lies on its paper: `(x, y, scale)`, in the middle and never larger than it is.
fn placed(page: (f64, f64), paper: (f64, f64)) -> (f64, f64, f64) {
    let scale = (paper.0 / page.0).min(paper.1 / page.1).min(1.0);
    ((paper.0 - page.0 * scale) / 2.0, (paper.1 - page.1 * scale) / 2.0, scale)
}

/// Takes the next page, a PNG the page sent before (header `x-bergwork-transfer`). The first one (index 0) begins a new print.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
pub fn print_sheet(
    window: WebviewWindow,
    request: Request<'_>,
    transfers: State<'_, Transfers>,
    sheets: State<'_, Sheets>,
) -> Result<(), String> {
    let (index, width, height) = sheet_header(header(&request, "x-bergwork-sheet")?).ok_or("Invalid page.")?;
    let mut picture = Vec::new();
    transfers
        .contents(window.label(), header(&request, "x-bergwork-transfer")?, |mut sent| sent.read_to_end(&mut picture))
        .and_then(|read| read)
        .map_err(|error| error.to_string())?;
    let mut all = sheets.0.lock().map_err(|error| error.to_string())?;
    let own = all.entry(window.label().to_string()).or_default();
    if index == 0 {
        own.clear();
    }
    if index != own.len() {
        return Err("A page is missing.".into());
    }
    own.push(Sheet { width, height, picture });
    Ok(())
}

impl Sheets {
    /// Lets the pages of a window go: the preparation was cancelled, or the window is closed.
    pub fn forget(&self, label: &str) {
        if let Ok(mut all) = self.0.lock() {
            all.remove(label);
        }
    }
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn print_discard(window: WebviewWindow, sheets: State<'_, Sheets>) {
    sheets.forget(window.label());
}

/// Opens the print dialog for the pages handed over. `false`: cancelled.
#[tauri::command]
pub async fn print_sheets(
    window: WebviewWindow,
    title: String,
    sheets: State<'_, Sheets>,
    files: State<'_, Files>,
) -> Result<bool, String> {
    let own = sheets.0.lock().map_err(|error| error.to_string())?.remove(window.label()).unwrap_or_default();
    if own.is_empty() {
        return Err("There is no page to print.".into());
    }
    let (done, mut answer) = channel(1);
    let folder = files.dialog_folder(window.app_handle(), None, true);
    let parent = window.clone();
    window.run_on_main_thread(move || run(&parent, &title, &folder, own, &done)).map_err(|error| error.to_string())?;
    answer.recv().await.unwrap_or_else(|| Err("The print ended without an answer.".into()))
}

/// What the dialog starts with. "Print to File" would write into the working directory, in an `AppImage` the read-only folder of
/// the program; and GTK chooses "Print to LPR" where no printer is set up, which prints nowhere.
fn settings(title: &str, folder: &Path) -> gtk::PrintSettings {
    if let Some(all) = gtk::Settings::default() {
        all.set_gtk_print_backends(Some("cups,file"));
    }
    let settings = gtk::PrintSettings::new();
    settings.set(gtk::PRINT_SETTINGS_OUTPUT_DIR, folder.to_str());
    settings.set(gtk::PRINT_SETTINGS_OUTPUT_BASENAME, Some(&output_name(title)));
    settings
}

/// Not the name of the document itself: the print must never offer to write over it.
fn output_name(title: &str) -> String {
    let name = Path::new(title).file_stem().map_or_else(String::new, |stem| stem.to_string_lossy().replace('/', "-"));
    format!("{} print", if name.is_empty() { "PDF" } else { &name })
}

fn run(window: &WebviewWindow, title: &str, folder: &Path, sheets: Vec<Sheet>, done: &Sender<Result<bool, String>>) {
    let operation = gtk::PrintOperation::new();
    operation.set_n_pages(i32::try_from(sheets.len()).unwrap_or(i32::MAX));
    operation.set_job_name(title);
    operation.set_print_settings(Some(&settings(title, folder)));
    operation.set_unit(gtk::Unit::Points);
    // The whole paper: GTK's margins would cost A4 on A4 six percent. What a printer cannot reach stays white.
    operation.set_use_full_page(true);
    operation.set_embed_page_setup(true);
    operation.set_allow_async(true);
    let sheets = Rc::new(sheets);
    let sizes = Rc::clone(&sheets);
    operation.connect_request_page_setup(move |_, _, number, setup| {
        if let Some(sheet) = usize::try_from(number).ok().and_then(|number| sizes.get(number)) {
            setup.set_orientation(if sheet.width > sheet.height { gtk::PageOrientation::Landscape } else { gtk::PageOrientation::Portrait });
        }
    });
    let fault = Rc::new(std::cell::RefCell::new(None::<String>));
    let noted = Rc::clone(&fault);
    operation.connect_draw_page(move |operation, context, number| {
        let Some(sheet) = usize::try_from(number).ok().and_then(|number| sheets.get(number)) else { return };
        if let Err(error) = draw(sheet, context) {
            noted.borrow_mut().get_or_insert(format!("Page {} could not be printed: {error}", number + 1));
            operation.cancel();
        }
    });
    let answer = done.clone();
    operation.connect_done(move |operation, result| {
        let outcome = match (fault.borrow_mut().take(), result) {
            (Some(fault), _) => Err(fault),
            (None, gtk::PrintOperationResult::Error) => Err(operation.error().map_or_else(|| "The printer reported an error.".into(), |error| error.to_string())),
            (None, gtk::PrintOperationResult::Cancel) => Ok(false),
            _ => Ok(true),
        };
        let _ = answer.try_send(outcome);
    });
    if let Err(error) = operation.run(gtk::PrintOperationAction::PrintDialog, window.gtk_window().ok().as_ref()) {
        let _ = done.try_send(Err(error.to_string())); // the first answer counts
    }
    answer_for_a_lost_dialog(&operation, done);
}

/// Closed, cancelled or confirmed, the dialog tells the print. Gone without any of them, GTK never reports an end, and no
/// further print would start until the app does.
fn answer_for_a_lost_dialog(operation: &gtk::PrintOperation, done: &Sender<Result<bool, String>>) {
    for dialog in gtk::Window::list_toplevels() {
        if dialog.type_().name() != "GtkPrintUnixDialog" {
            continue;
        }
        let (operation, done) = (operation.clone(), done.clone());
        dialog.connect_destroy(move |_| {
            let (operation, done) = (operation.clone(), done.clone());
            gtk::glib::timeout_add_local_once(Duration::from_secs(2), move || {
                if operation.status() == gtk::PrintStatus::Initial {
                    let _ = done.try_send(Ok(false));
                }
            });
        });
    }
}

fn draw(sheet: &Sheet, context: &gtk::PrintContext) -> Result<(), Box<dyn std::error::Error>> {
    let picture = cairo::ImageSurface::create_from_png(&mut sheet.picture.as_slice())?;
    let (x, y, scale) = placed((sheet.width, sheet.height), (context.width(), context.height()));
    let paper = context.cairo_context().ok_or("no paper to draw on")?;
    paper.translate(x, y);
    paper.scale(sheet.width * scale / f64::from(picture.width()), sheet.height * scale / f64::from(picture.height()));
    paper.set_source_surface(&picture, 0.0, 0.0)?;
    paper.paint()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_keeps_its_size_and_shrinks_only_to_fit() {
        let a4 = (595.0, 842.0);
        assert_eq!(placed(a4, a4), (0.0, 0.0, 1.0));
        assert_eq!(placed((297.5, 421.0), a4), (148.75, 210.5, 1.0));
        let (x, y, scale) = placed((842.0, 1191.0), a4);
        assert!((scale - 595.0 / 842.0).abs() < 0.001 && x.abs() < 0.5 && y.abs() < 0.5);
    }

    #[test]
    fn a_print_to_file_is_never_named_like_the_document() {
        assert_eq!(output_name("Plan 7.pdf"), "Plan 7 print");
        assert_eq!(output_name(""), "PDF print");
    }

    #[test]
    fn a_page_without_a_sound_size_is_refused() {
        assert_eq!(sheet_header("2 595.28 841.89"), Some((2, 595.28, 841.89)));
        for wrong in ["", "0 595", "0 0 10", "0 NaN 10", "0 10 10 10", "-1 10 10"] {
            assert_eq!(sheet_header(wrong), None, "{wrong}");
        }
    }
}
