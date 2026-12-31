//! Printing on macOS: the web view does nothing on `print()` of an embedded PDF, so the finished PDF goes to the print
//! dialog of the system (`bergwork_mac::print_pdf`).
use std::io::Read;

use tauri::ipc::Request;
use tauri::{State, WebviewWindow};

use crate::transfer::{header, Transfers};

/// Prints the PDF the page sent before (header `x-bergwork-transfer`); `x-bergwork-title`: its name, percent-encoded.
#[tauri::command(async)]
#[allow(clippy::needless_pass_by_value)] // Tauri hands command arguments over by value.
pub fn print_pdf(window: WebviewWindow, request: Request<'_>, transfers: State<'_, Transfers>) -> Result<(), String> {
    let title = crate::percent_decode(header(&request, "x-bergwork-title")?)?;
    let mut pdf = Vec::new();
    transfers
        .contents(window.label(), header(&request, "x-bergwork-transfer")?, |mut sent| sent.read_to_end(&mut pdf))
        .and_then(|read| read)
        .map_err(|error| error.to_string())?;
    let (tell, told) = std::sync::mpsc::channel();
    let host = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tell.send(bergwork_mac::print_pdf(&host, &title, &pdf));
        })
        .map_err(|error| error.to_string())?;
    told.recv().map_err(|error| error.to_string())?.map_err(|error| format!("print-failed: {error}"))
}
