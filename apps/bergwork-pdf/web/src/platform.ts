/**
 * Where the page runs: the desktop app (Tauri on Windows, Linux, macOS), the Android app (Tauri on Android) or a
 * browser. The Android app runs the editor's phone UI like the web app; its files go through android-files.ts. The
 * desktop modules (desktopWindow, desktopDocuments, native-files, updates) see no Tauri there.
 */
const tauri = (globalThis as { __TAURI__?: unknown }).__TAURI__;

export const androidApp = Boolean(tauri) && /Android/i.test(navigator.userAgent);
/** Tauri's globals for the desktop modules: none in a browser and in the Android app */
export const desktopTauri: any = androidApp ? undefined : tauri;
export const inDesktopApp = Boolean(desktopTauri);
