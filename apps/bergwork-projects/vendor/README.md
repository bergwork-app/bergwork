# Fremdcode mit eigener Änderung

## wry 0.55.1 (Android-Hänger beim Neuerzeugen der Activity, #393/#399)

`wry-0.55.1/` ist das unveränderte crates.io-Paket wry 0.55.1 (Apache-2.0 OR MIT, Lizenztexte im Ordner) bis auf
`src/android/main_pipe.rs`. Der Unterschied steht lesbar in `wry-0.55.1-android-main-pipe.patch`. Eingebunden über
`[patch.crates-io]` in `src-tauri/Cargo.toml`.

**Warum:** wry schickt Aufträge an die WebView über einen Kanal mit 8 Plätzen, den nur der Haupt-Thread (Looper-Callback)
leert. Der Haupt-Thread sendet aber auch selbst hinein: `WryActivity.onDestroy` → `Rust.onWebviewDestroy`, Daten aus
Kotlin-Plugin-Kanälen (Deep-Link, Dialoge) und WebView-Callbacks (Seite geladen, Titel, Navigation). Ist der Kanal voll –
Rust-Threads schicken `eval`, während der Haupt-Thread z. B. die Activity neu erzeugt –, wartet der Haupt-Thread auf sich
selbst: „App reagiert nicht“. Im Emulator über ein Overlay (geänderte Asset-Pfade) in 2 von 5 Läufen.

**Unterschied:** Kanal ohne Obergrenze, Schreibende der Weck-Pipe nicht blockierend, `recv` arbeitet alles Anstehende mit
`try_recv` ab statt blockierend eine Nachricht je Weckbyte. Reihenfolge und Behandlung der Nachrichten bleiben gleich
(auch `OnDestroy`: echte Zerstörung räumt auf, Neuerzeugen behält die WebView-Daten wie bisher).

**Desktop:** unverändert. `src/android` baut wry nur unter `#[cfg(target_os = "android")]` (`src/lib.rs`).

**Fällt weg,** wenn wry den Kanal upstream nicht mehr vom Haupt-Thread aus blockierend füllen lässt (Stand 22.12.2026 auf
`dev` noch `bounded(8)`). Hebt tauri wry an, greift `[patch.crates-io]` nicht mehr; `scripts/wry-patch.test.mjs` schlägt
dann an – Patch auf die neue Version übertragen oder, wenn upstream behoben, Ordner und Patch-Eintrag löschen.

**Aktualisieren:** Paket aus `~/.cargo/registry/src/*/wry-<version>/` kopieren (ohne `.cargo-ok`), Patch anwenden
(`patch -p1 -d wry-<version> < wry-0.55.1-android-main-pipe.patch`), Pfad in `src-tauri/Cargo.toml` und im Schutztest
anpassen.
