// Beobachter für Systembenachrichtigungen (domain/notify.ts): hört nur auf Änderungen von außen (Abgleich mit
// Microsoft 365) und meldet Neues über das System – Windows: Toast unten rechts (src-tauri/src/toast.rs, #250), Handy:
// Tauri-Plugin, sonst die Notification-API der Webview (platform/notify.ts). Wird nur geladen, wenn jemand
// Benachrichtigungen eingeschaltet hat (App.tsx).
//
// Kein Sturm nach dem Hochfahren (#250): was vor dem Start dieser Sitzung eingegangen ist, meldet höchstens eine
// Sammelmeldung („n neue Mails“), einmal je Sitzung.

import { onStateChange } from "../../../store/store";
import { earlierEvent, notifyBatch } from "../../../domain/notify";
import { canNotify, systemNotify } from "../../../platform/notify";
import { platform } from "../../../platform";
import { getMainNav } from "../../../store/nav";
import { muted } from "../../chat/local";
import { appLog } from "../../../platform/applog";

let stop: (() => void) | null = null;

export function startNotify(): void {
  if (stop || !canNotify()) return;
  const since = new Date().toISOString();
  let summarized = false;
  stop = onStateChange((prev, next, source) => {
    if (source !== "external" || (!platform.notifications && Notification.permission !== "granted")) return;
    const nav = getMainNav();
    const focused = typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
    const batch = notifyBatch(prev, next, { since, muted: muted.get(), openChannel: focused && nav.tab === "chat" ? nav.item : null });
    const summary = !summarized ? earlierEvent(batch.earlier, batch.earlierMails) : null;
    if (summary) summarized = true;
    const all = summary ? [summary, ...batch.events] : batch.events;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (all.length || batch.earlier) appLog("info", "meldung", `Meldungen: ${all.length} gezeigt (${all.map((e) => e.kind).join(",") || "-"}), ${batch.earlier} von vor dem Start${summary ? " als Sammelmeldung" : summarized && batch.earlier ? " ohne Meldung (Sammelmeldung schon gezeigt)" : ""}`);
    // Chat (#278): ob Nachrichten von anderen ankamen und warum keine Meldung kam – nur Anzahlen
    const c = batch.chat;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (c?.fresh) appLog("info", "meldung", `Chat: ${c.fresh} neu von anderen, gemeldet in ${c.chats} Chats, stumm ${c.muted}, offen ${c.open}, vor dem Start ${c.earlier}${c.off ? ", Meldungen für Chat aus" : ""}${c.first ? ", erster Abgleich" : ""}`);
    for (const e of all) systemNotify({ tag: `bergwork-${e.kind}-${e.id}`, title: e.title, body: e.body, href: e.href });
  });
}

export function stopNotify(): void {
  stop?.();
  stop = null;
}
