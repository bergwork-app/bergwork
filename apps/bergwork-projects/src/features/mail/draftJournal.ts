// Mail-Entwurf speichert sich selbst (Nice-to-have M7, Rückmeldung 22.11.2026: ebenfalls umsetzen): nach kurzer
// Tipp-Pause sofort ins lokale Journal dieses Geräts (localStorage, synchron – übersteht einen Absturz in derselben
// Sekunde) und als Outlook-Entwurf in den Zustand (Journal des Zustands sofort, wie die Ereignisse der Automationen).
// Was beim Schließen eines Projektfensters oder bei einem Absturz nicht mehr im Zustand ankam, holt das Hauptfenster
// zurück: beim Start und wenn ein Projektfenster schließt (store/fenster-leiter.ts).
//
// Ein Eintrag lebt, solange sein Composer offen ist; Senden, Verwerfen, Schließen und Parken nehmen ihn weg, sobald
// der Zustand gespeichert ist. Wiederhergestellt wird nur, was neuer ist als der Entwurf im Zustand.

import type { ID } from "../../domain/types";
import { saveDraft, type DraftInput } from "../../domain/mail-actions";
import { kenntnisVon, type Kenntnis } from "../../domain/entwurf-kennt";
import { getMode, getState, mutate, persistNow } from "../../store/store";
import { toast } from "../../store/ui";
import { windowProject, windowScope } from "../../platform";
import { uid } from "../../domain/id";
import { t } from "../../i18n";
import "../../i18n/ansichten";

/** Tipp-Pause bis zum Speichern (wie der Chat-Entwurf, features/chat/Composer.tsx) */
export const AUTOSAVE_MS = 300;

const KEY = "bw.mail.draftJournal";

export interface DraftJournalEntry {
  key: string;
  /** Zeitpunkt des Speicherns (= Datum des Entwurfs im Zustand) */
  at: string;
  /** Konto und Modus: ein Eintrag gehört nie in einen anderen Stand */
  me: ID;
  mode: string;
  /** Fenster: Projekt-ID des Projektfensters, `bereich:personal|company` („Ich“/Unternehmen) bzw. „main“ (`journalOwner`) */
  owner: string;
  draft: DraftInput;
}

type Journal = Record<string, DraftJournalEntry>;

// localStorage teilen alle Fenster der App (gleiche Herkunft); ohne (Tests, privat) nur im Speicher
const memory = new Map<string, string>();
function store(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* gesperrt */
  }
  return { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) };
}

export function readJournal(): Journal {
  try {
    const raw = store().getItem(KEY);
    return raw ? (JSON.parse(raw) as Journal) : {};
  } catch {
    return {};
  }
}

function writeJournal(j: Journal) {
  try {
    if (Object.keys(j).length) store().setItem(KEY, JSON.stringify(j));
    else store().removeItem(KEY);
  } catch {
    /* voll oder gesperrt: der Zustand hat den Entwurf trotzdem */
  }
}

/**
 * Fenster eines Eintrags: Projektfenster = Projekt-ID, Fenster „Ich“/Unternehmen = `bereich:<Bereich>`, sonst „main“.
 * Auch der Leiter kennt ihn (Anmeldung, store/fenster-start.ts), damit er beim Schließen nur dessen Einträge zurückholt.
 */
export const journalOwner = (project: string | null = windowProject, scope: string | null = windowScope): string => project ?? (scope ? `bereich:${scope}` : "main");
const owner = () => journalOwner();

/** Eintrag schreiben (ersetzt den vorigen desselben Composers) */
export function journalPut(key: string, draft: DraftInput, at: Date) {
  const s = getState();
  writeJournal({ ...readJournal(), [key]: { key, at: at.toISOString(), me: s.me, mode: getMode(), owner: owner(), draft } });
}

export function journalDrop(key: string) {
  const j = readJournal();
  if (!(key in j)) return;
  delete j[key];
  writeJournal(j);
}

/** Erst wegnehmen, wenn der Zustand gespeichert ist (Absturz dazwischen: der Eintrag holt den Entwurf zurück) */
export function journalDropSaved(key: string) {
  kenntnisse.delete(key);
  void persistNow().finally(() => journalDrop(key));
}

export const newJournalKey = () => uid("entwurf");

/** Je offenem Composer: Stand der gespeicherten Mail, den er kennt (domain/entwurf-kennt.ts) */
const kenntnisse = new Map<string, Kenntnis>();

/** Composer geöffnet: Er zeigt den Entwurf, wie er jetzt gespeichert ist (geparkt: wie beim Parken) */
export function kenntEntwurf(key: string, draft: Pick<DraftInput, "id" | "kennt">) {
  const m = draft.id ? getState().mails.find((x) => x.id === draft.id && x.isDraft) : undefined;
  const k = draft.kennt ?? (m && kenntnisVon(m));
  if (k) kenntnisse.set(key, k);
}
/** Eingabe mit dem Stand, den der Composer kennt (Senden, Parken) */
export const mitKenntnis = (key: string, input: DraftInput): DraftInput => (kenntnisse.has(key) ? { ...input, kennt: kenntnisse.get(key)! } : input);

/**
 * Entwurf jetzt speichern: lokal sofort, dann als Outlook-Entwurf (ohne Rückgängig-Schritt, ohne sofortiges
 * Neuzeichnen) und das Journal des Zustands gleich mit. Liefert die Entwurfs-ID.
 */
export function saveDraftNow(key: string, input: DraftInput, label = t("mail.draftSaved"), now = new Date()): ID {
  input = mitKenntnis(key, input);
  journalPut(key, input, now);
  let id: ID = input.id ?? "";
  mutate(label, (s) => {
    id = saveDraft(s, input, now);
  }, { undoable: false, quiet: true });
  // ab jetzt kennt er, was er gespeichert hat – nicht, was der Abgleich dabei aus Outlook dazugelegt hat
  kenntnisse.set(key, kenntnisVon(input));
  if (id !== input.id) journalPut(key, { ...input, id, kennt: kenntnisVon(input) }, now);
  void persistNow();
  return id;
}

// ---------------------------------------------------------------- Offene Composer beim Schließen eines Fensters

const flushers = new Set<() => void>();

/** Composer meldet „jetzt speichern“ an (Fenster schließt, App geht in den Hintergrund) */
export function onFlushDrafts(fn: () => void): () => void {
  flushers.add(fn);
  return () => void flushers.delete(fn);
}

export function flushOpenDrafts() {
  for (const fn of flushers) fn();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushOpenDrafts);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushOpenDrafts());
}

// ---------------------------------------------------------------- Wiederherstellen

const addrs = (list: { email: string }[] | undefined) => (list ?? []).map((a) => a.email.toLowerCase()).join(",");
function sameAs(m: { mailboxId: ID; to: { email: string }[]; cc: { email: string }[]; bcc?: { email: string }[]; subject: string; body: string; html?: string; attachments: { id: ID }[] }, d: DraftInput) {
  return m.mailboxId === d.mailboxId && m.subject === d.subject && m.body === d.body && (m.html ?? "") === (d.html ?? "") && addrs(m.to) === addrs(d.to) && addrs(m.cc) === addrs(d.cc) && addrs(m.bcc) === addrs(d.bcc) && m.attachments.map((a) => a.id).join() === d.attachments.map((a) => a.id).join();
}

/**
 * Einträge, deren Stand der Zustand nicht hat, als Entwurf zurückholen (gleiche ID). `skipOwner`: Einträge dieses
 * Fensters bleiben (seine Composer sind offen). `onlyOwner`: nur Einträge dieses (gerade geschlossenen) Fensters – die
 * anderer noch offener Fenster nicht anfassen (ihr Speichern kann gerade unterwegs sein, sonst doppelter Entwurf).
 * Liefert die Zahl der zurückgeholten Entwürfe.
 */
export function recoverDrafts(options: { skipOwner?: string; onlyOwner?: string } = {}): number {
  const j = readJournal();
  const keys = Object.keys(j);
  if (!keys.length) return 0;
  const s = getState();
  const mode = getMode();
  const restore: DraftJournalEntry[] = [];
  const done: string[] = [];
  for (const key of keys) {
    const e = j[key]!;
    if (e.me !== s.me || e.mode !== mode || e.owner === options.skipOwner || (options.onlyOwner !== undefined && e.owner !== options.onlyOwner)) continue;
    done.push(key);
    const m = e.draft.id ? s.mails.find((x) => x.id === e.draft.id) : undefined;
    // gesendet, im Zustand neuer (z. B. in Outlook weitergeschrieben) oder gleich: nichts zu tun
    if (m && (!m.isDraft || m.date > e.at || sameAs(m, e.draft))) continue;
    if (!s.mailboxes.some((b) => b.id === e.draft.mailboxId)) continue;
    restore.push(e);
  }
  if (restore.length) {
    mutate(t("mail.draftSaved"), (d) => {
      for (const e of restore) {
        const at = new Date(e.at);
        const id = e.draft.id;
        if (id && d.mails.some((x) => x.id === id)) saveDraft(d, e.draft, at);
        else {
          // nie im Zustand angekommen: mit der ID anlegen, die der Composer kannte
          const fresh = saveDraft(d, { ...e.draft, id: undefined }, at);
          const m = d.mails.find((x) => x.id === fresh);
          if (m && id) m.id = id;
        }
      }
    }, { undoable: false });
  }
  // erledigte Einträge weg – nur, wenn kein Composer sie inzwischen neu geschrieben hat
  const dropDone = () => {
    const cur = readJournal();
    for (const key of done) if (cur[key]?.at === j[key]!.at) delete cur[key];
    writeJournal(cur);
  };
  if (restore.length) {
    toast(restore.length === 1 ? t("mail.draftRestored", { subject: restore[0]!.draft.subject || t("common.noSubject") }) : t("mail.draftsRestored", { count: restore.length }));
    void persistNow().finally(dropDone);
  } else if (done.length) dropDone();
  return restore.length;
}
