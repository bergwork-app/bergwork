// Drosselung sichtbar: solange Microsoft 365 einen Dienst bremst (graph/throttle.ts), steht in der gemeinsamen
// Aktivitäten-Stelle „Microsoft 365 bremst, weiter in N s“ (je Dienst eine Zeile, zählt herunter, verschwindet von selbst).
// Antwortet ein Dienst über 30 min nur gedrosselt bzw. 503 (möglicher Block durch Microsoft, #332), ein Hinweis, bis
// wieder eine Antwort durchkommt.

import { startActivity, type ActivityHandle } from "../platform/activity";
import { t } from "../i18n";
import { BLOCK_MS, onBlock, onThrottle, serviceOfGate, throttleNow, throttleState } from "./throttle";
import { behoben, melde } from "../platform/hinweise";
import "../i18n/hinweise";

const LABEL: Record<string, string> = { planner: "Planner", onenote: "OneNote", todo: "To Do", drive: "OneDrive/SharePoint", mail: "Outlook", calendar: "Outlook", teams: "Teams", contacts: "Outlook", graph: "Microsoft 365" };

const shown = new Map<string, ActivityHandle>();
let timer: ReturnType<typeof setInterval> | undefined;
let off: (() => void) | undefined;
let offBlock: (() => void) | undefined;
const blocked = new Set<string>();

function tick() {
  const left = throttleState();
  for (const [service, job] of [...shown]) {
    const ms = left[service];
    if (ms) job.wait(t("sync.throttled", { s: String(Math.max(1, Math.ceil(ms / 1000))) }));
    else {
      job.done();
      shown.delete(service);
    }
  }
  if (!shown.size) {
    clearInterval(timer);
    timer = undefined;
  }
}

/** Anzeige einhängen (einmal je Abgleich-Sitzung; wiederholter Aufruf ersetzt den vorigen) */
export function showThrottle(): () => void {
  off?.();
  off = onThrottle((service, until) => {
    // Sperren aufgehoben (Tests, Abmelden)
    if (!service) {
      for (const job of shown.values()) job.done();
      shown.clear();
      return;
    }
    let job = shown.get(service);
    if (!job) {
      job = startActivity({ key: `throttle:${service}`, kind: "sync", scope: LABEL[serviceOfGate(service)] ?? serviceOfGate(service), logArea: "drossel", showAfter: 0, stallMs: 10 * 60_000 });
      shown.set(service, job);
    }
    job.wait(t("sync.throttled", { s: String(Math.max(1, Math.ceil((until - throttleNow()) / 1000))) }));
    timer ??= setInterval(tick, 1000);
  });
  offBlock?.();
  offBlock = onBlock((service, since) => {
    if (!service) {
      for (const s of blocked) behoben(`drossel:block:${s}`);
      blocked.clear();
      return;
    }
    if (since === undefined) {
      blocked.delete(service);
      behoben(`drossel:block:${service}`);
      return;
    }
    blocked.add(service);
    const min = String(Math.max(Math.round(BLOCK_MS / 60_000), Math.round((throttleNow() - since) / 60_000)));
    melde({
      key: `drossel:block:${service}`,
      bereich: "abgleich",
      schwere: "warnung", // i18n-ignore (Fachwert)
      was: t("hw.sync.blocked", { dienst: LABEL[service] ?? service, min }),
      warum: t("hw.warum.busy"),
      wer: "it",
      vonSelbst: true,
    });
  });
  return () => {
    off?.();
    off = undefined;
    offBlock?.();
    offBlock = undefined;
  };
}
