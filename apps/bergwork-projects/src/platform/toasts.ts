// Windows-Benachrichtigungen unten rechts (#250, src-tauri/src/toast.rs): die Notification-API der Webview kommt unter
// WebView2 nicht an. Von App.tsx nach dem ersten Bild geladen (nur Hauptfenster, nur Windows) – nicht im Startpfad
// (scripts/bundle-budget.mjs). Bis dahin meldet nichts; der Beobachter (features/onboarding/firstrun/notifyWatch.ts)
// fragt `platform.notifications` erst beim Melden ab.
// Klick öffnet `bergwork://n/<Kennung>` (Rust bringt die App nach vorn bzw. startet sie), die Seite öffnet das gemerkte
// Ziel (platform/notify.ts `openTarget`). Erinnerungen
// plant am Desktop niemand vor (die App läuft, Outlook erinnert an Termine).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { platform } from "./index";
import { openTarget } from "./notify";
import { appLog } from "./applog";

let started = false;

export function startToasts(): void {
  if (started || platform.kind !== "tauri" || platform.caps.mobile || platform.info.platform !== "win32") return;
  started = true;
  platform.notifications = {
    permission: async () => {
      const r = await invoke<string>("toast_permission");
      return r === "granted" ? "granted" : r === "denied" ? "denied" : "default";
    },
    show: (n) => invoke<void>("toast_show", { id: n.id, title: n.title, body: n.body }),
    schedule: async () => 0,
    // angeklickte Meldung, mit der die App gestartet wurde (src-tauri/src/links.rs `toast_take`)
    take: () => invoke<number | null>("toast_take"),
  };
  // still: ohne Ereignis-Kanal öffnet ein Klick nur die App
  void listen<number>("bergwork-notify-open", (e) => void invoke<number | null>("toast_take").then(() => openTarget(e.payload))).catch(() => undefined);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "meldung", "Windows-Toasts bereit");
  // App durch den Klick erst gestartet: Ziel jetzt öffnen
  void invoke<number | null>("toast_take").then((id) => id != null && openTarget(id)).catch(() => undefined);
}
