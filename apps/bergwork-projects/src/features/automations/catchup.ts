// Nachholen „Mail eingegangen“ (Rückmeldung 21.11.2026: viele Mails nach langer Abwesenheit müssen sicher verarbeitet
// werden). Je Automation und Postfach ein dauerhafter Cursor (domain/automation-backlog.ts). Ein Durchgang:
//   1. Zählen, was ab dem Cursor noch offen ist (direkt aus dem Postfach, ohne Zeitgrenze). Mehr als AVALANCHE und
//      nicht freigegeben → warten auf Entscheidung (Vorschau im ⚡-Popup), nichts läuft, nichts wird verworfen.
//   2. Älteste zuerst, eine nach der anderen: Marke prüfen/setzen (erstes Gerät gewinnt) → Lauf → Ergebnis an die
//      Mail → Cursor weiter (sofort gespeichert). Abbruch (Signal, Absturz, Neustart) jederzeit; der nächste Durchgang
//      macht am Cursor weiter, schon markierte Mails werden übersprungen.
//   3. Drosselung: nacheinander, kurze Pause je Stapel; Graph-429 beachtet der Transport (Retry-After), bleibt es
//      dabei, endet der Durchgang mit Fehler und der Cursor wartet auf den nächsten.
// Ohne Microsoft-Konto (Beispieldaten, lokal) dieselbe Logik über die Mails im Zustand und lokale Marken.
//
// Zweite Spur je Postfach (#195, Rückmeldung 25.11.2026: dasselbe für den Ausgang bei gesendeten Mails): „Mail einem
// Projekt zugeordnet“ liest auch „Gesendete Elemente“ – jede gesendete Mail einer zugeordneten Konversation, aus
// berg:work wie aus Outlook gesendet, mit denselben Marken, demselben Lawinenschutz und eigenem Cursor (`sentLane`).

import type { ID, MailMessage, State } from "../../domain/types";
import { legtMailsAb, type AutomationEntry } from "../../domain/automations";
import { nichtVonSelbst } from "../../domain/mail-share";
import type { GraphTransport } from "../../graph/types";
import { mitQuelle } from "../../graph/quelle";
import type { GMessage } from "../../graph/pull";
import { vorWiederherstellung, AVALANCHE, COUNT_LIMIT, catchUpKey, cursorKey, cursorOf, endInflight, ensureCursor, eventKey, isDone, isPending, laneOf, markDone, patchCursor, advanceCursor, type MailCursor } from "../../domain/automation-backlog";
import { appLog, kurz } from "../../platform/applog";
import { claimMail, fetchMail, finishMail, isFinished, listIncoming, listSent, mailboxBase, type MailRef } from "./marks";

export interface CatchUpDeps {
  state(): State;
  /** dauerhaft speichern, ohne Rückgängig-Schritt */
  update(fn: (d: State) => void): void;
  transport(): GraphTransport | null;
  deviceId: string;
  now(): Date;
  /**
   * Einzeln gelesene Mail in den Zustand holen (außerhalb des Abgleichsfensters oder vom Abgleich noch nicht gebracht;
   * bekannte: fehlende Anhänge nachtragen) – liefert die lokale ID. `folder`: Ordner, falls der Outlook-Ordner unbekannt ist.
   */
  ensureMail(mailboxId: ID, g: GMessage, folder?: "inbox" | "sent"): ID | null;
  /**
   * eine Automation für eine Mail ausführen; `key`: Marke des begonnenen Laufs (Absturzschutz, engine.ts `runDurable`),
   * fällt hier mit dem Cursor
   */
  run(entry: AutomationEntry, mailId: ID, info: { catchUp: boolean; key?: string; at?: string; frei?: boolean }): Promise<{ id: string; status: string }>;
  /** Kann diese Automation andere erreichen (engine.ts `wirktNachAussen`)? Dann nach einem Wiederherstellen erst fragen (#402) */
  nachAussen?(entry: AutomationEntry): boolean;
  /** jetzt dauerhaft speichern (nach Cursor und Marke; ohne: mit dem nächsten regulären Speichern) */
  persist?(): void;
  /** Pause zwischen Stapeln (Drosselung); Tests: 0 */
  pauseMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Start des Cursors: ab Freigabe bzw. Speichern der Automation – Altes nur auf ausdrücklichen Wunsch */
export const startOf = (entry: AutomationEntry) => entry.def.approved?.at ?? entry.def.updatedAt;

/** Freigabe jünger als das: die neue Spur „Gesendete Elemente“ beginnt bei ihr, sonst jetzt (wie `scanShared`) */
const FRESH_MS = 24 * 3_600_000;

/**
 * Start der Spur „Gesendete Elemente“: bei einer frischen Freigabe ab ihr, sonst ab jetzt – eine seit Wochen
 * freigegebene Automation legt nach dem Update nicht ungefragt alles ab, was seit der Freigabe gesendet wurde (ältere
 * gesendete Mails landen weiter, sobald man ihre Konversation zuordnet).
 */
export function sentStartOf(entry: AutomationEntry, now: Date): string {
  const start = startOf(entry);
  return now.getTime() - Date.parse(start) < FRESH_MS ? start : now.toISOString();
}

interface Source {
  /** offene Mails ab Cursor, älteste zuerst, seitenweise */
  pages(since: string): AsyncGenerator<MailRef[]>;
  claim(id: string): Promise<"claimed" | "finished" | "busy" | "gone">;
  local(id: string): Promise<ID | null>;
  finish(id: string, result: "done" | "failed" | "skipped", runId: string): Promise<void>;
}

/** Ergebnis an der Mail: ein hier nicht ausgeführter Lauf gibt sie frei (#276) – sonst legt sie nie jemand ab */
const markResult = (status: string): "done" | "failed" | "skipped" => (status === "error" ? "failed" : status === "skipped" ? "skipped" : "done");

function graphSource(deps: CatchUpDeps, t: GraphTransport, entry: AutomationEntry, mailboxId: ID, sent: boolean): Source | null {
  const s = deps.state();
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  if (!box) return null;
  const own = box.kind === "personal" && box.ownerId === s.me;
  const base = mailboxBase(box.address, own);
  const id = entry.def.id;
  return {
    async *pages(since) {
      let next: string | undefined;
      do {
        const page = sent ? await listSent(t, base, since, id, next) : await listIncoming(t, base, box.address, since, id, next);
        yield page.items;
        next = page.next;
      } while (next);
    },
    claim: (mailId) => claimMail(t, base, mailId, id, deps.deviceId, deps.now()),
    async local(mailId) {
      // bekannt und mit Anhängen: so nehmen; ohne Anhänge einmal nachlesen – kam die Mail über das Nachholen oder fehlte
      // dem Abgleich die Anhangsliste, wüsste die Ablage sonst nichts von ihnen (Rückmeldung 25.11.: nur die .eml)
      const known = deps.state().mails.find((m) => m.mailboxId === mailboxId && m.graph?.id === mailId);
      if (known?.attachments.length) return known.id;
      return deps.ensureMail(mailboxId, await fetchMail(t, base, mailId), sent ? "sent" : "inbox");
    },
    finish: (mailId, result, runId) => {
      const local = deps.state().mails.find((m) => m.mailboxId === mailboxId && m.graph?.id === mailId);
      return finishMail(t, base, mailId, id, result, runId, deps.now(), local ? deps.state().conversations[local.conversationId] : undefined);
    },
  };
}

/** Ohne Microsoft-Konto: Mails im Zustand, Marken lokal (automationDone) */
function stateSource(deps: CatchUpDeps, entry: AutomationEntry, mailboxId: ID, sent: boolean): Source {
  const trigger = entry.def.trigger ?? entry.def.manifest.trigger;
  // gleicher Schlüssel wie die Warteschlange (Konversation von Hand zugeordnet): eine Mail läuft nur einmal
  const key = (mailId: string) => eventKey(entry.def.id, "event" in trigger ? trigger.event : "mail.received", mailId);
  const incoming = (m: MailMessage) => m.mailboxId === mailboxId && m.direction === (sent ? "out" : "in") && !m.isDraft && !m.shared && !m.folderId.endsWith(":trash");
  return {
    async *pages(since) {
      const s = deps.state();
      const list = s.mails
        .filter((m) => incoming(m) && new Date(m.date).toISOString() >= since)
        .map((m) => ({ id: m.id, at: new Date(m.date).toISOString(), subject: m.subject, mark: isDone(s, key(m.id)) ? "done:local" : undefined, conv: m.conversationId }))
        .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
      for (let i = 0; i < list.length; i += 50) yield list.slice(i, i + 50);
    },
    claim: async (mailId) => (isDone(deps.state(), key(mailId)) ? "finished" : "claimed"),
    local: async (mailId) => mailId,
    finish: async (mailId, result) => void (result !== "skipped" && deps.update((d) => markDone(d, key(mailId)))),
  };
}

/** Anfragen dieser Automation: im Anfrage-Rekorder mit ihr als Auslöser (Überblick, #348) */
const quelle = (t: GraphTransport | null, automationId: ID) => (t ? mitQuelle(t, automationId) : null);

export type PumpResult = "idle" | "waiting" | "busy" | "aborted" | "error";

/** „Mail einem Projekt zugeordnet“ (statt „Mail eingegangen“): zählt nur Mails in Projekt-Gesprächen */
const assignedTrigger = (entry: AutomationEntry) => {
  const tr = entry.def.trigger ?? entry.def.manifest.trigger;
  return "event" in tr && tr.event === "mail.assigned";
};
/** Gehört die Mail in ein zugeordnetes Gespräch? (Konversation aus Outlook = `MailMessage.conversationId`) */
const inProject = (s: State, m: Pick<MailRef, "conv">) => !!m.conv && !!s.conversations[m.conv];
/** eben eingegangen ohne Projekt: so lange noch einmal prüfen, ob die Zuordnung nachkommt */
export const LATE_MS = 30 * 60_000;
const LATE_MAX = 200;
// i18n-ignore (Protokoll, nicht für Nutzer)
const laneName = (sent: boolean) => (sent ? "Gesendet" : "Eingang");

/**
 * Ein Durchgang für eine Automation und ein Postfach. `mailboxId`: Postfach (Eingang) oder `sentLane(postfach)` für
 * „Gesendete Elemente“ – Cursor, Entscheidung und Anhalten gelten je Spur.
 *
 * „Mail einem Projekt zugeordnet“ (#241, Rückmeldung 27.11.2026: der Anhang wurde nicht abgelegt): Arbeit sind nur
 * Mails in Gesprächen, die einem Projekt zugeordnet sind – eine Antwort in ein zugeordnetes Gespräch läuft genau einmal,
 * Mails ohne Projekt zählen nicht (bis 0.1.43 zählten sie mit: nach 50 Mails ohne Projekt wartete der Cursor auf eine
 * Entscheidung, und es lief still gar nichts mehr), bekommen keine Marke und keinen Lauf. Ordnet man sie später von Hand
 * zu, läuft sie über die Warteschlange (engine.ts, mit derselben Marke: `runQueuedMail`). Kommt die Zuordnung mit dem
 * nächsten Abgleich (Kollege, neue Outlook-Konversation), prüft der Durchgang sie bis 30 min lang noch einmal (`late`).
 * Begonnen wird ab dem Update bzw. einer frischen Freigabe, nie rückwirkend (`assignedStart`).
 */
export async function pumpMail(deps: CatchUpDeps, entry: AutomationEntry, mailboxId: ID, signal?: AbortSignal): Promise<PumpResult> {
  const id = entry.def.id;
  const lane = laneOf(mailboxId);
  const assigned = assignedTrigger(entry);
  const where = `${laneName(lane.sent)} ${kurz(id)}`;
  deps.update((d) => {
    const c = ensureCursor(d, id, mailboxId, assigned || lane.sent ? sentStartOf(entry, deps.now()) : startOf(entry), deps.now());
    if (assigned) limitOldCursor(c, sentStartOf(entry, deps.now()), where, deps.now());
  });
  const cursor = () => cursorOf(deps.state(), id, mailboxId)!;
  if (cursor().preview) return "waiting";
  const t = quelle(deps.transport(), id);
  const src = t ? graphSource(deps, t, entry, lane.mailboxId, lane.sent) : stateSource(deps, entry, lane.mailboxId, lane.sent);
  if (!src) return "idle";
  // „nur für mich“: wie ohne Projekt – keine Marke, kein Lauf; später geteilt, läuft sie über die Warteschlange (engine.ts)
  const privat = legtMailsAb(entry.def) ? nichtVonSelbst(deps.state()) : () => false;
  const ausgelassen = new Set<string>();
  const frei = (m: Pick<MailRef, "id" | "conv">) => !(!!m.conv && privat(m.conv) && ausgelassen.add(m.id));
  const imProjekt = (m: Pick<MailRef, "id" | "conv">) => inProject(deps.state(), m) && frei(m);
  const relevant = (m: MailRef) => (assigned ? imProjekt(m) : frei(m));
  try {
    // 0. eben ohne Projekt Eingegangenes: inzwischen zugeordnet → jetzt; zu alt → aus der Liste
    if (assigned && cursor().late?.length) {
      const now = deps.now().getTime();
      const late = cursor().late!;
      const due = late.filter(imProjekt);
      const expired = late.filter((m) => !due.includes(m) && now - Date.parse(m.at) > LATE_MS);
      deps.update((d) => patchCursor(d, id, mailboxId, { late: late.filter((m) => !due.includes(m) && !expired.includes(m)) }, deps.now()));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (due.length || expired.length) appLog("info", "automation", `Nachholen ${where}: ${due.length} später zugeordnete Mails jetzt, ${expired.length} blieben ohne Projekt`);
      for (const [i, m] of due.entries()) {
        if (signal?.aborted) return stop("aborted");
        const r = await one(m);
        if (r === "busy" || r === "gone") {
          // nicht gelaufen: diese und die übrigen wieder in die Liste – sonst wären sie ohne Lauf weg (#293)
          const rest = due.slice(i);
          deps.update((d) => patchCursor(d, id, mailboxId, { late: [...(d.automationCursors?.[cursorKey(id, mailboxId)]?.late ?? []), ...rest] }, deps.now()));
          return stop("busy");
        }
      }
    }
    // 1. Zählen (bis COUNT_LIMIT); freigegeben ist, was bis `allowedUntil` eingegangen ist
    deps.update((d) => patchCursor(d, id, mailboxId, { status: "counting", error: undefined }, deps.now()));
    let count = 0;
    let alte = 0;
    let seen = 0;
    let more = false;
    let oldest = "";
    let newest = "";
    const subjects: string[] = [];
    const start = cursor();
    outer: for await (const page of src.pages(start.since)) {
      for (const m of page) {
        if (!isPending(start, m) || isFinished(m.mark)) continue;
        seen += 1;
        if (!relevant(m)) continue;
        if (count >= COUNT_LIMIT) {
          more = true;
          break outer;
        }
        count += 1;
        if (vorWiederherstellung(deps.state(), m.at)) alte += 1;
        oldest ||= m.at;
        newest = m.at;
        if (subjects.length < 5) subjects.push(m.subject);
      }
      if (signal?.aborted) return "aborted";
    }
    // Spur im Protokoll (Rückmeldung 27.11.: ohne Zeile war nicht zu sehen, dass nichts angestoßen wurde) – nur Anzahlen
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (assigned && seen) appLog("info", "automation", `Nachholen ${where}: ${seen} neu, ${count} im Projekt${count > AVALANCHE && !start.allowedUntil ? `, mehr als ${AVALANCHE} – wartet auf Entscheidung` : count ? " – laufen" : ""}`);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (ausgelassen.size) appLog("info", "automation", `Nachholen ${where}: ${ausgelassen.size} ausgelassen, „nur für mich“`);
    if (!count && !seen) {
      deps.update((d) => patchCursor(d, id, mailboxId, { status: "idle", progress: undefined, allowedUntil: undefined }, deps.now()));
      return "idle";
    }
    const allowed = start.allowedUntil;
    const unapproved = allowed ? 0 : count;
    const fragen = !allowed && alte > 0 && !!deps.nachAussen?.(entry);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (fragen) appLog("info", "automation", `Nachholen ${where}: ${alte} Mails von vor dem Wiederherstellen – wartet auf Entscheidung`);
    if (unapproved > AVALANCHE || fragen) {
      deps.update((d) => patchCursor(d, id, mailboxId, { status: "waiting", preview: { count, more, oldest, newest, subjects }, progress: undefined }, deps.now()));
      return "waiting";
    }
    // 2. Abarbeiten, älteste zuerst
    deps.update((d) => patchCursor(d, id, mailboxId, { status: "running", progress: { done: 0, total: count, ...(more ? { more } : {}) } }, deps.now()));
    let inBatch = 0;
    for await (const page of src.pages(cursor().since)) {
      for (const m of page) {
        if (signal?.aborted) return stop("aborted");
        const c = cursor();
        if (!isPending(c, m)) continue;
        if (isFinished(m.mark)) {
          deps.update((d) => advanceCursor(d, id, mailboxId, m, deps.now()));
          continue;
        }
        if (!relevant(m)) {
          // ohne Projekt: keine Marke, kein Lauf; eben eingegangen → noch eine Weile beobachten
          const young = deps.now().getTime() - Date.parse(m.at) < LATE_MS;
          deps.update((d) => {
            advanceCursor(d, id, mailboxId, m, deps.now());
            const cur = d.automationCursors?.[cursorKey(id, mailboxId)];
            if (cur && young && assigned && !cur.late?.some((x) => x.id === m.id)) cur.late = [...(cur.late ?? []), { id: m.id, at: m.at, ...(m.conv ? { conv: m.conv } : {}) }].slice(-LATE_MAX);
          });
          continue;
        }
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (assigned) appLog("info", "automation", `Nachholen ${where}: Mail ${kurz(m.id)} im Projekt-Gespräch – Lauf`);
        const r = await one(m);
        if (r === "busy") return stop("busy"); // anderes Gerät arbeitet daran – später weiter, Reihenfolge bleibt
        // unter dieser ID nicht mehr da: Cursor bleibt davor, der nächste Durchgang liest die Liste neu (#293)
        if (r === "gone") return stop("busy");
        if (++inBatch >= 25) {
          inBatch = 0;
          if (deps.pauseMs) await sleep(deps.pauseMs);
        }
      }
    }
    return stop("idle");
  } catch (error) {
    deps.update((d) => patchCursor(d, id, mailboxId, { status: "error", error: error instanceof Error ? error.message : String(error) }, deps.now()));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "automation", `Nachholen ${where}: Fehler ${error instanceof Error ? error.message.slice(0, 120) : "?"}`);
    return "error";
  }

  /** eine Mail: Marke (erstes Gerät gewinnt) → Lauf → Ergebnis an die Mail → Cursor weiter */
  async function one(m: Pick<MailRef, "id" | "at" | "conv">): Promise<"done" | "finished" | "busy" | "gone"> {
    const claim = await src!.claim(m.id);
    if (claim === "busy") return "busy";
    if (claim === "gone") {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "automation", `Nachholen ${where}: Mail ${kurz(m.id)} unter dieser ID nicht mehr da (404) – nicht erledigt, später erneut`);
      return "gone";
    }
    let local: ID | null = null;
    if (claim === "claimed") {
      local = await src!.local(m.id);
      let result: "done" | "failed" | "skipped" = "failed";
      let runId = "missing";
      if (local) {
        const run = await deps.run(entry, local, { catchUp: false, key: catchUpKey(id, local), at: m.at, frei: !!cursor().allowedUntil });
        runId = run.id;
        result = markResult(run.status);
      }
      await src!.finish(m.id, result, runId);
    }
    const ran = local;
    deps.update((d) => {
      const cur = d.automationCursors?.[cursorKey(id, mailboxId)];
      if (cur && isPending(cur, m)) advanceCursor(d, id, mailboxId, m, deps.now());
      if (ran) endInflight(d, catchUpKey(id, ran));
    });
    if (ran) deps.persist?.();
    return claim === "claimed" ? "done" : "finished";
  }

  function stop(result: PumpResult): PumpResult {
    deps.update((d) => patchCursor(d, id, mailboxId, result === "idle" ? { status: "idle", progress: undefined, allowedUntil: undefined } : { status: "idle" }, deps.now()));
    return result;
  }
}

/**
 * Cursor von „zugeordnet“ aus 0.1.43 und älter (begann bei der Freigabe, zählte Mails ohne Projekt): einmal auf den
 * Start nach dem Update begrenzen – nichts rückwirkend (#241); eine wartende Entscheidung über alte Mails entfällt
 */
function limitOldCursor(c: MailCursor, start: string, where: string, now: Date) {
  if (c.v === 2) return;
  c.v = 2;
  if (c.since >= start && !c.preview) return;
  const from = c.since;
  if (c.since < start) {
    c.since = start;
    c.boundary = [];
  }
  delete c.preview;
  delete c.allowedUntil;
  c.status = "idle";
  c.updatedAt = now.toISOString();
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "automation", `Nachholen ${where}: begrenzt – Start ${from.slice(0, 16)} → ${c.since.slice(0, 16)}, ältere Mails werden nicht nachgeholt (Zuordnen von Hand legt sie weiter ab)`);
}

/**
 * Lauf aus der Warteschlange für eine Mail (Gespräch von Hand bzw. per Regel zugeordnet, engine.ts) – mit derselben Marke
 * an der Mail wie das Nachholen: läuft je Mail genau einmal über alle Geräte desselben Postfachs. „finished“ = schon
 * erledigt (anderes Gerät, Nachholen), „busy“ = ein anderes Gerät arbeitet gerade daran.
 */
export async function runQueuedMail(deps: CatchUpDeps, entry: AutomationEntry, mailId: ID): Promise<"ran" | "finished" | "busy" | "gone"> {
  const s = deps.state();
  const m = s.mails.find((x) => x.id === mailId);
  const box = m && s.mailboxes.find((b) => b.id === m.mailboxId);
  const t = quelle(deps.transport(), entry.def.id);
  if (!m?.graph || !box || !t) {
    await deps.run(entry, mailId, { catchUp: false });
    return "ran";
  }
  const base = mailboxBase(box.address, box.kind === "personal" && box.ownerId === s.me);
  // ausdrücklich zugeordnet: erledigt nur, wenn der Lauf für dieses Projekt war (#276)
  const projectId = s.conversations[m.conversationId];
  const since = projectId && m.internetMessageId ? s.mailLinks?.[projectId]?.entries[m.internetMessageId]?.at : undefined;
  const claim = await claimMail(t, base, m.graph.id, entry.def.id, deps.deviceId, deps.now(), projectId, since);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (claim !== "claimed") return appLog("info", "automation", `${kurz(entry.def.id)} Mail ${kurz(mailId)}: ${claim === "finished" ? "schon erledigt (Marke), kein zweiter Lauf" : claim === "gone" ? "unter dieser Outlook-ID nicht mehr da (404), nicht erledigt – später erneut" : "ein anderes Gerät arbeitet daran, kein zweiter Lauf"}`), claim;
  const run = await deps.run(entry, mailId, { catchUp: false });
  await finishMail(t, base, m.graph.id, entry.def.id, markResult(run.status), run.id, deps.now(), deps.state().conversations[m.conversationId] ?? projectId);
  return "ran";
}
