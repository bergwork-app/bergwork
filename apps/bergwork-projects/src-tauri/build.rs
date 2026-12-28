fn main() {
    // Android ab 15 läuft auch mit Speicherseiten von 16 KB: die Bibliothek muss darauf ausgerichtet sein. NDK 27 nimmt
    // von sich aus noch 4 KB (ab NDK 28 Vorgabe). Auf Geräten mit 4 KB ändert das nichts (#438).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
    }
    tauri_build::build();
}
