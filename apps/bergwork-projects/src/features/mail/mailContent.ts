// Mail-Inhalt beim Öffnen nachladen (graph/mail-view.ts) – mit Zwischenspeicher je Sitzung, damit Auf-/Zuklappen
// und Wechseln zwischen Konversationen nicht neu lädt. Dazu die gemerkten Absender für externe Bilder (je Gerät).
// Rückmeldung 24.11.2026 (das Anzeigen dauerte einige Sekunden): Inhalte der sichtbaren und der benachbarten
// Mails werden gedrosselt vorab geholt (`prefetchMailViews`), der Inhalt steht schon vor den eingebetteten Bildern da.

import { useEffect, useReducer } from "react";
import type { MailMessage, State } from "../../domain/types";
import { getState } from "../../store/store";
import { appLog, errorText } from "../../platform/applog";
import type { MailView } from "../../graph/mail-view";
import { cacheDelete, cacheGet, cachePut } from "../../platform/diskcache";
import { accountPrefs } from "../../domain/account-prefs";

const cache = new Map<string, MailView>();
const running = new Map<string, Promise<MailView | null>>();
/** Inhalt schon da, eingebettete Bilder bzw. Termindaten folgen */
const partial = new Map<string, MailView>();
/** nicht ladbar (ohne Microsoft 365, Fehler): keine Ladeanzeige, der Abgleichstext bleibt */
const failed = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
const emit = (id: string) => listeners.get(id)?.forEach((f) => f());

/** Postfach-Adresse für Graph: eigenes = „me“, sonst die Adresse (Firmenpostfach) */
export function mailboxAddress(s: State, mail: Pick<MailMessage, "mailboxId">): string | "me" {
  const box = s.mailboxes.find((b) => b.id === mail.mailboxId);
  return !box || (box.kind === "personal" && (box.ownerId === s.me || !box.ownerId)) ? "me" : box.address;
}

/** Lädt nur echte Outlook-Mails (Graph-ID, keine geteilten .eml-Kopien) */
export const loadsView = (m: MailMessage) => !!m.graph?.id && !m.shared && !m.isDraft;

const REPLY_TO_MS = 5000;

/** Alte Nachrichten ohne Reply-To. Ein gespeicherter Inhalt ohne dieses Feld genügt nicht. */
export function needsReplyTo(m: MailMessage, mode: string) {
  return (mode === "reply" || mode === "replyAll") && m.direction === "in" && m.replyTo === undefined && !!(m.graph?.id || m.shared?.file);
}

export function replyTarget(m: MailMessage): Promise<MailMessage> {
  // Bei langsamem oder gedrosseltem Netz nicht festhängen: nach fünf Sekunden gilt der Absender, sichtbar im Feld
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<MailMessage>((done) => (timer = setTimeout(() => done(m), REPLY_TO_MS)));
  return Promise.race([lookUpReplyTo(m), late]).finally(() => clearTimeout(timer));
}

async function lookUpReplyTo(m: MailMessage): Promise<MailMessage> {
  const id = m.graph?.id;
  const known = id && !m.shared ? (cache.get(id) ?? partial.get(id))?.replyTo : undefined;
  if (known) return { ...m, replyTo: known };
  try {
    const sync = (await import("../../graph/boot")).graphSync();
    if (!sync) return m;
    const s = getState();
    if (m.shared) {
      const [{ originalMailBytes }, { parseMime }] = await Promise.all([import("../../graph/mail-original"), import("../../graph/mime")]);
      const bytes = await originalMailBytes(s, m, sync.transport);
      // kodierung-ok: nur die Kopfzeile des Originals lesen
      return { ...m, replyTo: parseMime(new TextDecoder().decode(bytes)).replyTo };
    }
    const { loadReplyTo } = await import("../../graph/mail-view");
    return { ...m, replyTo: await loadReplyTo(sync.transport, mailboxAddress(s, m), id!) };
  } catch {
    // Offline oder Original nicht mehr verfügbar: bisheriger Absender
    return m;
  }
}

export async function fetchMailView(mail: MailMessage): Promise<MailView | null> {
  const id = mail.graph?.id;
  if (!id || !loadsView(mail)) return null;
  const hit = cache.get(id);
  if (hit) return hit;
  const busy = running.get(id);
  if (busy) return busy;
  failed.delete(id);
  const job = (async () => {
    try {
      const sync = (await import("../../graph/boot")).graphSync();
      if (!sync) return null;
      const { loadMailView } = await import("../../graph/mail-view");
      // Platte zuerst: der Inhalt einer empfangenen Mail ändert sich nicht (Einladungen ausgenommen – deren Status schon)
      const stored = await cacheGet<string>("mail", id).catch(() => undefined);
      if (stored) {
        const view = JSON.parse(stored) as MailView;
        cache.set(id, view);
        return view;
      }
      const started = Date.now();
      let first = 0;
      const view = await loadMailView(sync.transport, mailboxAddress(getState(), mail), id, (early) => {
        first = Date.now() - started;
        partial.set(id, early);
        emit(id);
      });
      cache.set(id, view);
      if (!view.meeting) void cachePut("mail", id, JSON.stringify(view));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "mail", `Vorschau geladen: ${view.contentType}, ${Math.round(view.content.length / 1024)} kB, ${Object.keys(view.inline).length} eingebettete Bilder${view.meeting ? `, Besprechung ${view.meeting.type}` : ""} in ${Date.now() - started} ms${first ? ` (Inhalt nach ${first} ms)` : ""}`);
      return view;
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "mail", `Vorschau nicht ladbar: ${errorText(error)}`);
      return null;
    } finally {
      running.delete(id);
      partial.delete(id);
      if (!cache.has(id)) failed.add(id);
      emit(id);
    }
  })();
  running.set(id, job);
  emit(id);
  return job;
}

// ---------------------------------------------------------------- Vorab holen (sichtbare und benachbarte Mails)

let queue: MailMessage[] = [];
let active = 0;
/** gleichzeitig höchstens so viele Vorab-Abrufe – das Öffnen selbst wartet nie auf die Schlange */
const PREFETCH_PARALLEL = 2;

function pump() {
  while (active < PREFETCH_PARALLEL && queue.length) {
    const mail = queue.shift()!;
    const id = mail.graph!.id;
    if (cache.has(id) || running.has(id)) continue;
    active += 1;
    void fetchMailView(mail).finally(() => {
      active -= 1;
      pump();
    });
  }
}

/**
 * Inhalte vorab holen, wichtigste zuerst (ersetzt die vorige Schlange: es zählt, was jetzt zu sehen ist). Nur echte
 * Outlook-Mails; Abrufen ändert in Outlook nichts (gelesen bleibt ungelesen).
 */
export function prefetchMailViews(mails: MailMessage[]) {
  queue = mails.filter((m) => loadsView(m) && !cache.has(m.graph!.id) && !running.has(m.graph!.id)).slice(0, 12);
  pump();
}

/** Nach einer Antwort auf eine Einladung: Zwischenspeicher verwerfen (Status neu lesen) */
export const forgetMailView = (graphId: string) => {
  cache.delete(graphId);
  void cacheDelete("mail", graphId);
};

/**
 * Hook: Inhalt nachladen, solange die Nachricht offen ist; `view` = (noch) nicht da bzw. nicht ladbar → null,
 * `loading` = Abruf läuft (auch: Inhalt da, eingebettete Bilder folgen).
 */
export function useMailView(mail: MailMessage, open: boolean): { view: MailView | null; loading: boolean; reload: () => void } {
  const id = mail.graph?.id;
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!id) return;
    let set = listeners.get(id);
    if (!set) listeners.set(id, (set = new Set()));
    set.add(bump);
    return () => void set!.delete(bump);
  }, [id]);
  useEffect(() => {
    if (!open || !id || !loadsView(mail) || cache.has(id)) return;
    void fetchMailView(mail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id, cache.has(id ?? "")]);
  const view = (id && (cache.get(id) ?? partial.get(id))) || null;
  return {
    view,
    loading: !!id && open && loadsView(mail) && !cache.has(id) && !failed.has(id),
    reload: () => {
      if (!id) return;
      cache.delete(id);
      failed.delete(id);
      bump();
    },
  };
}

// ---------------------------------------------------------------- Externe Bilder je Absender (folgt dem Konto)

export const remoteImagesAllowed = (sender: string) => !!sender && accountPrefs().get(`mail.images.${sender.toLowerCase()}`) === true;

export function setRemoteImagesAllowed(sender: string, on: boolean) {
  const key = `mail.images.${sender.toLowerCase()}`;
  if (on) accountPrefs().set(key, true);
  else accountPrefs().remove(key);
}
