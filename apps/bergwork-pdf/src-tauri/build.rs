fn main() {
    // Android phones may run with 16 KB memory pages; the default of NDK 27 is 4 KB. The build script checks the result
    // (packages/desktop-release/page-size.mjs).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
    }
    tauri_build::build();
}
