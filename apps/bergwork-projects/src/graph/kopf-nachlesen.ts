// Antwort-Kopfzeilen gezielt und gedrosselt nachlesen (#371b, Rückmeldung 21.12.2026: ein Update darf im Büro nicht
// selbst eine Drosselung auslösen).
//
// Lehnt Microsoft $expand im Mail-Delta ab (Rückmeldung 17.12.: alle 31 Ordner, „Value cannot be null“), liefert der Abgleich
// Mails ohne In-Reply-To/References. Ohne sie findet eine Antwort, die Outlook in eine neue Unterhaltung legt, bzw. die
// spätere Antwort auf eine vom Kollegen zugeordnete Mail ihr Projekt nicht (`planMailLinks`: Schlüssel in References).
//
// Regeln:
// - Nur wo die Kopfzeilen etwas ändern können: eigene Mails in Ordnern ohne Eigenschaften, Unterhaltung keinem Projekt
//   zugeordnet, Kopfzeilen noch nicht gelesen. Antworten (Betreff mit Re:/AW:/WG: …) zuerst, dann die neuesten.
// - Je Schritt ein `$batch` mit höchstens `KOPF_PAKET` (4) Einzel-GETs: Outlook erlaubt 4 gleichzeitige Anfragen je App
//   und Postfach, ein `$batch` führt seine Teile gleichzeitig aus.
// - Höchstens `KOPF_JE_MINUTE` (60) je Minute und Postfach. Grenze bei Outlook: 10 000 Anfragen je 10 min je App und
//   Postfach (≈ 1000/min). Das Büro lag am 21.12. bei ≈ 90 Mail-Anfragen je Minute (Puls, Abgleich, 5286 in der
//   Stunde nach dem Start); mit 60 dazu bleibt es unter 16 % der Grenze. 932 Mails im Fenster: ≤ 16 min, im Hintergrund.
// - 429 (auch ein Teil): sofort anhalten, Pause nach Retry-After, mindestens 60 s; keine Wiederholung im Paket.
//   Gedrosselter Dienst (`throttledFor`): gar nicht senden.
// - Fortsetzbar: gelesene Mails tragen `kopfGelesen` im Zustand; ein Neustart macht dort weiter.
// - Läuft im Puls-Takt (graph/sync.ts), nie während eines vollen Abgleichs, beim Start nicht blockierend.

import type { ID, MailMessage, State } from "../domain/types";
import type { GraphTransport } from "./types";
import { batchGet, PROP_IN_REPLY_TO, PROP_REFERENCES } from "./util";
import { referencesOf } from "./map";
import { throttledFor } from "./throttle";
import { rawItems } from "../domain/draft";
import { appLog, logInfo } from "../platform/applog";

/** Einzel-GETs je `$batch` (Outlook: 4 gleichzeitige Anfragen je App und Postfach) */
export const KOPF_PAKET = 4;
/** höchstens so viele Einzel-GETs je Minute und Postfach */
export const KOPF_JE_MINUTE = 60;
/** Pause nach einer Drosselung mindestens */
export const KOPF_PAUSE_MS = 60_000;

const EXPAND_KOPF = `singleValueExtendedProperties($filter=id eq '${PROP_IN_REPLY_TO}' or id eq '${PROP_REFERENCES}')`;
const ANTWORT = /^\s*(re|aw|antw|wg|fw|fwd|sv|vs)\s*:/i;

export interface KopfHost {
  transport(): GraphTransport | null;
  state(): State;
  apply(fn: (d: State) => void): void;
  now(): number;
  /** Graph-IDs der Mailordner, deren Delta ohne Eigenschaften liest (aus dem letzten Abgleich) */
  ohne(): ReadonlySet<string>;
  /** nach übernommenen Kopfzeilen: Zuordnung über die Projektdaten anwenden */
  angewendet(n: number): void;
}

/** Wer braucht Kopfzeilen? Antworten zuerst, dann die neuesten */
export function kopfKandidaten(s: State, ohne: ReadonlySet<string>): MailMessage[] {
  if (!ohne.size) return [];
  const folders = new Set(s.mailFolders.filter((f) => f.graph?.id && ohne.has(f.graph.id)).map((f) => f.id));
  if (!folders.size) return [];
  const list = rawItems(s.mails).filter((m) => !!m.graph?.id && !m.isDraft && !m.shared && !m.kopfGelesen && m.references === undefined && folders.has(m.folderId) && !s.conversations[m.conversationId]);
  return list.sort((a, b) => Number(ANTWORT.test(b.subject)) - Number(ANTWORT.test(a.subject)) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** Ergebnis eines Schritts (Kennungen, keine Texte): nichts mehr offen, Budget/Transport fehlt, ein Paket gelesen, gedrosselt */
export type KopfSchritt = "idle" | "wait" | "read" | "throttled";

export function createKopfLeser(host: KopfHost) {
  /** je Postfach (Basis) die Zeiten der gesendeten Einzel-GETs der letzten Minute */
  const sent = new Map<string, number[]>();
  const pauseUntil = new Map<string, number>();
  let busy = false;
  /** Fortschritt fürs Protokoll (nur Anzahlen) */
  let run: { total: number; done: number; mitKopf: number; loggedAt: number } | null = null;

  const baseOf = (s: State, m: MailMessage): string | null => {
    const box = s.mailboxes.find((b) => b.id === m.mailboxId);
    if (!box) return null;
    return box.kind === "personal" && box.ownerId === s.me ? "/me" : `/users/${encodeURIComponent(box.address)}`;
  };

  const log = (force: boolean, extra = "") => {
    if (!run) return;
    const now = host.now();
    if (!force && now - run.loggedAt < 60_000) return;
    run.loggedAt = now;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("abgleich", `Mail-Merkmale nachgelesen ${run.done} von ${run.total}, davon mit Antwort-Kopfzeilen ${run.mitKopf}${extra}`);
  };

  /** ein Schritt: höchstens ein `$batch` mit `KOPF_PAKET` Mails, wenn das Minutenbudget und keine Drosselung es erlauben */
  async function schritt(): Promise<KopfSchritt> {
    if (busy) return "wait";
    const t = host.transport();
    if (!t) return "wait";
    const s = host.state();
    const all = kopfKandidaten(s, host.ohne());
    if (!all.length) {
      if (run) log(true, " – fertig");
      run = null;
      return "idle";
    }
    run ??= { total: all.length, done: 0, mitKopf: 0, loggedAt: host.now() };
    // Neue Kandidaten im Lauf (neue Mails): zählen mit
    if (run.done + all.length > run.total) run.total = run.done + all.length;
    const base = baseOf(s, all[0]!);
    if (!base) return "wait";
    const now = host.now();
    if ((pauseUntil.get(base) ?? 0) > now || throttledFor(`${base}/messages/x`) > 0) return "throttled";
    const recent = (sent.get(base) ?? []).filter((x) => now - x < 60_000);
    sent.set(base, recent);
    if (recent.length + KOPF_PAKET > KOPF_JE_MINUTE) return "wait";
    const batch = all.filter((m) => baseOf(s, m) === base).slice(0, KOPF_PAKET);
    busy = true;
    try {
      recent.push(...batch.map(() => now));
      const statuses: number[] = [];
      // ohne Warten im Paket (maxWaitMs 0): gedrosselte Teile werden ausgelassen, nicht wiederholt
      const quiet: GraphTransport = { ...t, maxWaitMs: 0, request: (req) => t.request({ ...req, maxWaitMs: 0 }) };
      const got = await batchGet<{ id: string; internetMessageId?: string; singleValueExtendedProperties?: { id: string; value: string }[] }>(
        quiet,
        batch.map((m) => `${base}/messages/${m.graph!.id}?$select=id,internetMessageId&$expand=${EXPAND_KOPF}`),
        undefined,
        undefined,
        statuses,
      ).catch(() => null);
      const throttled = !got || statuses.some((x) => x === 429 || x === 503);
      const read: { id: ID; refs?: string[] }[] = [];
      batch.forEach((m, i) => {
        const g = got?.[i];
        // gelesen (auch ohne Treffer) bzw. weg (404): nicht noch einmal fragen
        if (g) read.push({ id: m.id, refs: referencesOf({ ...g, internetMessageId: g.internetMessageId ?? m.internetMessageId }) });
        else if (statuses[i] === 404) read.push({ id: m.id });
      });
      if (read.length) {
        host.apply((d) => {
          const byId = new Map(read.map((r) => [r.id, r]));
          for (const m of d.mails) {
            const r = byId.get(m.id);
            if (!r) continue;
            m.kopfGelesen = true;
            if (r.refs?.length && m.references === undefined) m.references = r.refs;
          }
        });
        const mit = read.filter((r) => r.refs?.length).length;
        run.done += read.length;
        run.mitKopf += mit;
        if (mit) host.angewendet(mit);
      }
      if (throttled) {
        pauseUntil.set(base, host.now() + Math.max(KOPF_PAUSE_MS, throttledFor(`${base}/messages/x`)));
        log(true, `, gedrosselt – Pause ${Math.round(Math.max(KOPF_PAUSE_MS, throttledFor(`${base}/messages/x`)) / 1000)} s`);
        return "throttled";
      }
      log(false);
      return "read";
    } catch (e) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "abgleich", `Mail-Merkmale nachlesen: ${e instanceof Error ? e.message.slice(0, 120) : "?"}`);
      pauseUntil.set(base, host.now() + KOPF_PAUSE_MS);
      return "throttled";
    } finally {
      busy = false;
    }
  }

  return { schritt };
}
