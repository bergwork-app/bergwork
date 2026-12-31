# @bergwork/host-tauri

Shared native file handling for berg:work Image and PDF.

Include `src/atomic_file.rs` by path with serde, serde_json and tempfile, plus rustix (fs) on Linux
and windows-sys (Win32_Foundation, Win32_Security, Win32_Storage_FileSystem) on Windows.
Run `clean_after_crash` once after single-instance startup with the app's local receipt directory.

Use one `Saves` per process. For whole files, call `replace_file` inside `Saves::in_turn`.
For streaming, keep the turn from `Saves::reserve` until `AtomicFile` has published or aborted.
Waiting for the turn is blocking, so the previous writer must still be able to finish.

Include `src/clipboard_guard.rs` by path on Linux and call `install()` first in `run`. It needs no dependency. It keeps
WebKitGTK from ending the app when someone pastes while the clipboard is empty. It only works while the program exports
the symbol, so `scripts/check-clipboard-guard.mjs` runs as `beforeBundleCommand` on Linux and fails the build without it.

Include `src/dialog_folder.rs` by path on Linux (needs `rustix` with `fs`, and `tempfile` for its tests) and start every
file dialog in the folder it returns. GTK would otherwise start in the working directory, which in an AppImage is the
program's own folder. Never change the working directory instead: the bundled WebKit depends on it.

Include `src/input_order.rs` by path on Linux (needs `gtk` and `webkit2gtk` in the versions wry uses) and call `install(&view.inner())` in
`with_webview` right after a window is built. Keys and clicks then reach the page in the order they were made; WebKitGTK alone lets a click overtake letters
the page has not had yet. It works at the door of the program (`gdk_event_handler_set`), so nobody else may set that handler. `BERGWORK_INPUT_ORDER=off` switches it off.
What the app tells the page about a dropped or opened file goes through `after_keys(&view.inner(), call)`, or it overtakes the letters too.
Test with real input: `apps/bergwork-pdf/tests/input-order/run.py`.
