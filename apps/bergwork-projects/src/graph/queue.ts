// Ausgangs-Warteschlange: dauerhaft gespeichert (KeyValueStore), zusammengefasst je Schlüssel, in fester
// Reihenfolge (Behälter vor Inhalten), mit Wiederholung (Backoff, Retry-After), Warten auf Abhängigkeiten
// und Konfliktmarkierung am Eintrag (`graph.conflict`) samt Protokoll in `state.sync`.

import type { GraphRef, ID, State, SyncEvent } from "../domain/types";
import { occurrenceId } from "../domain/recurrence";
import { aufrufErledigt, zweiterLauf, executeOp, type ExecContext, type ExecResult } from "./exec";
import { NACHGEREIHT, PRIORITY, dateiFassung, isCancel, mergeOp, verbindeErsetzen, type CancelOp, type GraphOp } from "./ops";
import type { KeyValueStore } from "./types";
import { t } from "../i18n";
import "../i18n/anmeldung";
import { logOpResult } from "../platform/teamlog";
import { ORDNER_FEHLT_KEY, auftragDurch, meldeAuftrag, meldeGeparkt, meldeProjektordnerFehlt, meldeWarten, statusAus } from "./auftrag-hinweis";
import "../i18n/aufgaben-team";
import "../i18n/voraussetzungen";

export interface QueuedOp extends GraphOp {
  id: string;
  createdAt: number;
  attempts: number;
  /** wie oft auf eine Abhängigkeit gewartet wurde */
  waits: number;
  nextAt: number;
  error?: string;
  /** letzter Versuch ohne Antwort → vor Neuanlage prüfen */
  unknown?: boolean;
  /** lief beim Beenden der App gerade (Neustart): was der Lauf schon getan hat, ist unbekannt (Senden: erst suchen) */
  neustart?: boolean;
  /** läuft gerade (wird nicht mehr zusammengefasst) */
  started?: boolean;
  /** wie oft ohne Verbindung pausiert (zählt nie gegen die Versuche) */
  pauses?: number;
  /** wartet gerade: keine Verbindung bzw. Anmeldung nötig, Aufnahme ins Firmenteam (Planner 403), Wahl eines Firmenteams bzw. Freigabe (403) */
  paused?: "offline" | "auth" | "member" | "team" | "denied";
  /** Hinweis „versucht es weiter“ steht schon am Eintrag */
  stillTrying?: boolean;
}

export interface RunHooks {
  /** frischer Ausführungskontext (aktueller Zustand) */
  context(): Omit<ExecContext, "unknown" | "neustart" | "wieder" | "merke" | "merkerDauerhaft">;
  /** Ergebnis in den Zustand schreiben (ohne Undo, ohne erneuten Abgleich) */
  apply(fn: (draft: State) => void): void;
  /**
   * Zustand jetzt auf die Platte bringen: `true` erst, wenn er dort steht (graph/sync.ts StoreApi `persistDurably`).
   * Fehlt = dieser Speicher sagt das nicht zu (Web)
   */
  dauerhaft?: () => Promise<boolean>;
  now?: () => number;
}

export interface RunSummary {
  done: number;
  deferred: number;
  retried: number;
  conflicts: number;
  failed: number;
  /** Anmeldung nötig: Lauf abgebrochen, Ausstehendes wartet */
  auth?: string;
  /** keine Verbindung: Lauf abgebrochen, Ausstehendes wartet */
  offline?: string;
}

const KEY = "queue";
/** Kennungen zuletzt erledigter Aufträge mit Wirkung bei anderen (#401), eigener Schlüssel neben der Warteschlange */
const KEY_ERLEDIGT = "queueErledigt";
const ERLEDIGT_MAX = 500;
/** spätestens nach so vielen erledigten den Zustand sichern (sonst einmal am Ende des Laufs) */
const HALTEN_MAX = 20;
const FUER_ANDERE = /^(mail\.send|event\.|message\.|chat\.|task\.|(?:workSegment|segment)\.create$)/;
/**
 * Ab so vielen Fehlversuchen (429/5xx) steht am Eintrag „noch nicht übertragen – wird weiter versucht“. Verworfen wird
 * nur bei endgültiger Ablehnung des Servers (403, 404 …): Netz weg, Anmeldung abgelaufen oder Microsoft gestört
 * pausieren nur (Prüfung An-/Abmeldung 20.11.2026, Befund 1 – vorher nach 8 Versuchen ≈ 4 min verworfen, der nächste
 * Abgleich überschrieb die lokale Änderung).
 */
const MAX_ATTEMPTS = 8;
const MAX_WAITS = 200;
/** Planner 403 (nicht im Team): spätestens so oft erneut versuchen; sonst weckt der Abgleich (`wakeMember`) */
const MEMBER_PAUSE_MS = 30 * 60_000;
/** 403 (kein Zugriff) außerhalb von Planner: geparkt; spätestens so oft erneut versuchen, sonst weckt `wake("denied")` */
export const DENIED_PAUSE_MS = 30 * 60_000;
/** Pause nach „Anmeldung nötig“, bevor ein Lauf es wieder versucht (sonst liefe er alle 0,5 s gegen Entra) */
export const AUTH_PAUSE_MS = 60_000;
/** Pause ohne Verbindung: 5 s, verdoppelt, höchstens 5 min */
export const offlinePause = (pauses: number) => Math.min(5 * 60_000, 5_000 * 2 ** Math.max(0, pauses - 1));

/** Sammlung, auf die sich eine Operation bezieht (für Konfliktmarken) */
const COLLECTION: Record<string, keyof State> = {
  mailFolder: "mailFolders",
  mail: "mails",
  event: "events",
  contact: "contacts",
  channel: "channels",
  chat: "channels",
  message: "chat",
  project: "projects",
  bucket: "buckets",
  task: "tasks",
  notebook: "notebooks",
  section: "sections",
  page: "pages",
  file: "files",
  segment: "activities",
  workSegment: "work",
};

const DIRECTION: Record<string, SyncEvent["direction"]> = { channel: "to-teams", chat: "to-teams", message: "to-teams", project: "provision" };

/** Zweiten Plan erst nach dieser Zeit löschen: Rückgängig bricht es bis dahin ganz ab (Doppelte Pläne zusammenführen) */
export const PLAN_DELETE_DELAY_MS = 60_000;

export const backoff = (attempts: number) => Math.min(15 * 60_000, 2_000 * 2 ** Math.max(0, attempts - 1));

let counter = 0;

/** Erledigtes bzw. endgültig Abgelehntes so lange zeigen (Aktivitäten: „fertig in den letzten Minuten“) */
export const RECENT_MS = 10 * 60_000;
const RECENT_MAX = 200;
/** Beobachter höchstens so oft benachrichtigen (Markierung am Objekt, aufgeklappte Aktivität) */
const NOTIFY_MS = 250;

export class OpQueue {
  ops: QueuedOp[] = [];
  /** zuletzt erledigt bzw. endgültig abgelehnt, neueste zuerst; nur im Speicher (graph/auftraege.ts) */
  recent: { op: QueuedOp; at: number; result: "done" | "failed"; text?: string }[] = [];
  private listeners = new Set<() => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<RunSummary> | null = null;
  /** in dieser Sitzung entstanden; alles andere sieht vor einer Wirkung nach außen erst nach (exec.ts `wieder`) */
  private frisch = new Set<string>();
  private erledigt: string[] = [];
  /**
   * Erledigt, aber der Zustand mit dem Ergebnis steht noch nicht sicher auf der Platte (#401): bleiben so lange als „läuft“
   * in der gespeicherten Warteschlange. Bis 0.1.101 verschwanden sie sofort, der Zustand folgte 400 ms später – nach einem
   * harten Ende dazwischen legte der nächste Start dasselbe noch einmal an
   */
  private halten: QueuedOp[] = [];

  constructor(
    private kv: KeyValueStore,
    private onChange: (pending: number) => void = () => {},
    /** Senden wartet so lange (Rückgängig bricht es in dieser Zeit wirklich ab, Mail #5) */
    private sendDelayMs = 0,
  ) {}

  /** Wartet das Senden dieser Mail noch (nicht begonnen)? Dann kann es abgebrochen werden */
  sendPending(mailId: ID): boolean {
    return this.ops.some((o) => o.key === `mail.send:${mailId}` && !o.started);
  }

  async load() {
    const saved = (await this.kv.get<QueuedOp[]>(KEY)) ?? [];
    this.erledigt = (await this.kv.get<string[]>(KEY_ERLEDIGT)) ?? [];
    // Abgebrochene Läufe: Ausgang unklar
    this.ops = this.ohneErledigte(saved).map((o) => (o.started ? { ...o, started: false, unknown: true, neustart: true } : o));
    this.onChange(this.ops.length);
  }

  /** Schon Erledigtes, das eine ältere Warteschlange zurückbringt (#400), fällt heraus */
  private ohneErledigte(ops: QueuedOp[]): QueuedOp[] {
    const weg = new Set(this.erledigt);
    return ops.filter((o) => {
      if (!weg.has(o.id)) return true;
      zweiterLauf(o, "Auftrag schon erledigt, kam aus einer älteren Warteschlange zurück"); // i18n-ignore (Protokoll)
      return false;
    });
  }

  /** Gehaltenes gebündelt freigeben: einmal den Zustand auf die Platte, dann die Warteschlange */
  private async freigeben(hooks: RunHooks) {
    if (!this.halten.length) return;
    const fertig = this.halten;
    if (hooks.dauerhaft && !(await hooks.dauerhaft().catch(() => false))) return;
    this.halten = this.halten.filter((o) => !fertig.includes(o));
    this.erledigt = [...this.erledigt, ...fertig.map((o) => o.id)].slice(-ERLEDIGT_MAX);
    await this.kv.set(KEY_ERLEDIGT, this.erledigt);
    await this.persist();
  }

  private persist() {
    this.onChange(this.ops.length);
    this.changed();
    return this.kv.set(KEY, this.halten.length ? [...this.halten, ...this.ops] : this.ops);
  }

  /** Änderungen der Aufträge beobachten (gedrosselt, graph/auftraege.ts) */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private changed() {
    if (!this.listeners.size) return;
    this.notifyTimer ??= setTimeout(() => {
      this.notifyTimer = undefined;
      for (const l of [...this.listeners]) l();
    }, NOTIFY_MS);
  }

  /** Erledigtes merken (ohne Inhalt, nur der Auftrag selbst); Älteres fällt heraus */
  private remember(op: QueuedOp, result: "done" | "failed", text?: string, at = Date.now()) {
    this.recent = [{ op, at, result, ...(text ? { text } : {}) }, ...this.recent.filter((r) => r.op.id !== op.id && at - r.at < RECENT_MS)].slice(0, RECENT_MAX);
  }

  enqueue(ops: (GraphOp | CancelOp)[], now = Date.now()): number {
    let added = 0;
    for (const op of ops) {
      if (isCancel(op)) {
        this.ops = this.ops.filter((q) => q.key !== op.cancel || q.started);
        continue;
      }
      const before = this.ops.length;
      const id = `op-${now.toString(36)}-${(counter += 1)}`;
      if (!op.data?.[NACHGEREIHT]) this.frisch.add(id);
      this.ops = mergeOp(this.ops, op, (o) => ({ ...o, id, createdAt: now, attempts: 0, waits: 0, nextAt: now + (o.kind === "mail.send" ? this.sendDelayMs : o.kind === "plan.delete" ? PLAN_DELETE_DELAY_MS : 0) }));
      if (this.ops.length > before) added += 1;
    }
    void this.persist();
    return added;
  }

  /** lokale IDs mit offener Operation (Microsoft 365 darf sie beim Lesen nicht überschreiben) */
  pendingRefs(): Set<ID> {
    const refs = new Set(this.ops.map((o) => o.ref));
    // Nach verlorener Antwort kann der Abruf die Ausnahme vor dem Auftrag sehen, mit einer neuen ID.
    for (const o of this.ops) if (o.kind === "event.detach" && o.data?.masterId && o.data.day) refs.add(occurrenceId(o.data.masterId, o.data.day));
    for (const op of this.ops) if (op.data?.ersatz) refs.add(op.data.ersatz.ref);
    return refs;
  }

  clear() {
    this.ops = [];
    this.halten = [];
    return this.persist();
  }

  /** Beiseitegelegte Einträge wieder aufnehmen (gleiches Konto, Stand wiederhergestellt) – Ausgang unklar wie nach Neustart */
  restore(ops: QueuedOp[], now = Date.now()) {
    const known = new Set(this.ops.map((o) => o.key));
    for (const o of ops) this.frisch.delete(o.id);
    this.ops = [...this.ops, ...this.ohneErledigte(ops.filter((o) => !known.has(o.key))).map((o) => ({ ...o, started: false, unknown: o.unknown || o.started, neustart: o.neustart || o.started, nextAt: now }))];
    return this.persist();
  }

  get size() {
    return this.ops.length;
  }

  /** Nächster Zeitpunkt, an dem etwas fällig ist */
  nextDue(): number | null {
    return this.ops.length ? Math.min(...this.ops.map((o) => o.nextAt)) : null;
  }

  /** Hooks des letzten Laufs (Wiedereinreihen aus einem Hinweis, graph/auftrag-hinweis.ts) */
  private lastHooks: RunHooks | null = null;

  /** Jetzt abarbeiten, was fällig ist (nach „Erneut versuchen“ am Hinweis) */
  async kick() {
    if (this.lastHooks) await this.run(this.lastHooks);
  }

  /** Gescheiterte Aufträge wieder einreihen (frische Versuche) und gleich abarbeiten – „Erneut versuchen“ am Hinweis */
  async requeue(ops: QueuedOp[]) {
    await this.restore(ops.map((op) => ({ ...op, attempts: 0, waits: 0, stillTrying: false, paused: undefined, error: undefined })));
    this.onChange(this.ops.length);
    if (this.lastHooks) await this.run(this.lastHooks);
  }

  /** Arbeitet gerade Aufträge ab (Puls hält dann Outlook-Anfragen zurück: höchstens 4 gleichzeitig je Postfach) */
  get busy(): boolean {
    return !!this.running;
  }

  run(hooks: RunHooks): Promise<RunSummary> {
    this.lastHooks = hooks;
    this.running ??= this.loop(hooks)
      .finally(() => this.freigeben(hooks))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async loop(hooks: RunHooks): Promise<RunSummary> {
    const now = hooks.now ?? Date.now;
    const sum: RunSummary = { done: 0, deferred: 0, retried: 0, conflicts: 0, failed: 0 };
    // Alte Warteschlangen enthielten noch zwei unabhängige Aufträge für „Ersetzen“.
    this.ops = verbindeErsetzen(this.ops, hooks.context().state);
    // Vor der ersten Umbenennung auch für alte Aufträge die noch vorhandene Fassung festhalten.
    const uploads = new Map(this.ops.filter((op) => op.kind === "file.upload" && !("etag" in (op.base ?? {}))).map((op) => [op.ref, op]));
    if (uploads.size && this.ops.some((op) => op.kind === "file.patch" && uploads.has(op.ref))) {
      for (const f of hooks.context().state.files) {
        const op = uploads.get(f.id);
        if (op && f.graph) op.base = dateiFassung(f);
      }
    }
    const skip = new Set<string>();
    const details: NonNullable<ExecContext["plannerLoeschen"]>["details"] = new Map();
    const gelesen: NonNullable<ExecContext["papierkorb"]>["gelesen"] = new Map();
    for (;;) {
      const bereit = this.ops
        .filter((o) => o.nextAt <= now() && !skip.has(o.id))
        .sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.createdAt - b.createdAt);
      const due = bereit[0];
      if (!due) break;
      due.started = true;
      await this.persist();
      let result: ExecResult;
      const sucht = !!hooks.context().state.graph?.aufrufe?.[due.key];
      const opStarted = Date.now();
      try {
        result = await executeOp(due, {
          ...hooks.context(),
          plannerLoeschen: due.kind === "task.delete" && due.base ? { gruppe: bereit.filter((o) => o.kind === "task.delete" && o.base).slice(0, 20), details } : undefined,
          ...(due.kind === "mail.delete" && due.data?.permanent ? { papierkorb: { faellig: bereit, gelesen } } : {}),
          unknown: due.unknown,
          neustart: due.neustart,
          wieder: !this.frisch.has(due.id),
          merkerDauerhaft: !!hooks.dauerhaft,
          // Warteschlange (localStorage) und Zustand; dauerhaft zugesagt nur über den Zustand (Rust schreibt mit fsync)
          merke: async (p) => {
            if (p.data) due.data = { ...due.data, ...p.data };
            if (p.apply) hooks.apply(p.apply);
            await this.persist();
            if (p.nurAuftrag) return false;
            return hooks.dauerhaft ? hooks.dauerhaft().catch(() => false) : false;
          },
        });
      } catch (error) {
        result = { status: "retry", error: String(error) };
      }
      // Merker „Aufruf abgesetzt“ (exec.ts `merkeAufruf`): bleibt nur bei unklarem Ausgang; bei „done“ geht er mit dem Ergebnis
      // Ein Fehler beim Nachsehen sagt nichts über den vorigen POST. Auch nach Ablauf der
      // Frist muss der Merker im Zustand bleiben: Der Start reiht offene Neuanlagen wieder ein.
      const offen = (sucht && result.status !== "done") || ((result.status === "retry" || result.status === "offline") && !!result.unknown);
      if (!offen && hooks.context().state.graph?.aufrufe?.[due.key]) {
        if (result.status === "done") {
          const ergebnis = result.apply;
          result = { ...result, apply: (d) => (ergebnis?.(d), aufrufErledigt(d, due.key)) };
        } else hooks.apply((d) => aufrufErledigt(d, due.key));
      }
      // Protokoll (platform/teamlog.ts): Erledigtes zusammengefasst, alles andere mit Grund, Versuch und gekürzter ID
      logOpResult(due, result as { status: string }, Date.now() - opStarted);
      due.started = false;
      if (result.status !== "offline" && result.status !== "auth") delete due.paused;
      switch (result.status) {
        case "done":
          this.frisch.delete(due.id);
          if (FUER_ANDERE.test(due.kind)) this.halten.push({ ...due, started: true });
          this.remove(due);
          this.remember(due, "done");
          // „wartet“-/„wartet auf Freigabe“-Hinweise seines Bereichs lösen sich, sobald dort nichts mehr hängt
          auftragDurch(hooks.context().state, due, this.ops);
          if (result.follow?.length) this.enqueue(result.follow, now());
          // wartete etwas auf diesen Eintrag (Behälter), kommt es im nächsten Lauf gleich dran
          for (const o of this.ops) if (o.waits && o.nextAt > now() && o.kind !== "plan.delete") o.nextAt = now();
          if (result.apply || result.log)
            hooks.apply((d) => {
              result.apply?.(d);
              if (result.log) log(d, due, result.log);
              if (due.ref && !result.keepMark) clearMark(d, due);
            });
          sum.done += 1;
          break;
        case "defer":
          due.waits += 1;
          due.error = result.reason;
          // nicht im 0,5-s-Takt erneut fragen (sonst wäre MAX_WAITS bei gestörtem Behälter in Minuten erreicht)
          due.nextAt = now() + (result.afterMs ?? Math.min(60_000, 500 * due.waits));
          skip.add(due.id);
          sum.deferred += 1;
          // verwerfen nur, wenn nichts anderes mehr wartet (der Behälter könnte pausiert sein)
          if (due.waits > MAX_WAITS && !this.ops.some((o) => o.id !== due.id && (o.attempts > 0 || (o.pauses ?? 0) > 0 || o.paused === "member" || o.paused === "team" || o.paused === "denied"))) {
            this.remove(due);
            this.remember(due, "failed", result.reason);
            hooks.apply((d) => {
              mark(d, due, t("sync.notSynced", { reason: result.reason }));
              // Chat-Nachricht aufgegeben: „Nicht gesendet“ mit „Erneut senden“ statt ewig „Wird gesendet …“
              const m = due.kind === "message.post" ? d.chat.find((x) => x.id === due.ref && !x.graph) : undefined;
              if (m) m.sendError = { at: new Date().toISOString(), text: result.reason };
            });
            meldeAuftrag(hooks.context().state, due, "dropped", result.reason, this);
            sum.failed += 1;
          }
          break;
        case "retry":
          if (result.apply) hooks.apply(result.apply);
          due.attempts += 1;
          due.unknown = due.unknown || !!result.unknown;
          due.error = result.error;
          due.nextAt = now() + (result.afterMs ?? backoff(due.attempts));
          sum.retried += 1;
          if (result.ordnerFehlt) {
            // Projektordner fehlt (#353): eigener Hinweis mit Auswegen statt „wird weiter versucht“; Auftrag bleibt
            // einmal je Auftrag melden (Ausblenden hält, bis „Erneut versuchen“ bzw. ein Neustart)
            if (!due.stillTrying) meldeProjektordnerFehlt(hooks.context().state, result.ordnerFehlt, due, this);
            due.stillTrying = true;
            due.data = { ...due.data, [ORDNER_FEHLT_KEY]: result.ordnerFehlt };
          } else if (due.attempts >= MAX_ATTEMPTS && !due.stillTrying) {
            // nicht verwerfen: sichtbar machen und weiter versuchen (höchstens alle 15 min, backoff)
            due.stillTrying = true;
            const error = result.error;
            hooks.apply((d) => mark(d, due, t("anm.queue.stillTrying", { error })));
            meldeWarten(hooks.context().state, due, error);
          }
          break;
        case "offline":
          due.pauses = (due.pauses ?? 0) + 1;
          due.unknown = due.unknown || !!result.unknown;
          due.error = result.error;
          due.nextAt = now() + offlinePause(due.pauses);
          due.paused = "offline";
          await this.persist();
          return { ...sum, offline: result.error };
        case "member": {
          // nie verwerfen: wartet sichtbar (Chip „Nicht im Firmenteam“), `wake` holt nach, sobald Planner lesbar ist.
          // Danach erst nachsehen, ob es schon da ist (gleichnamiger Plan/Bucket des Kollegen) – nichts doppelt
          const noTeam = !!result.noTeam;
          due.paused = noTeam ? "team" : "member";
          due.unknown = true;
          due.error = result.error;
          due.nextAt = now() + MEMBER_PAUSE_MS;
          skip.add(due.id);
          sum.deferred += 1;
          if (!due.stillTrying) {
            due.stillTrying = true;
            // ins Protokoll, ohne „Konflikt:“ – es ist keiner; der Chip in Aufgaben nennt den Weg
            hooks.apply((d) => log(d, due, noTeam ? t("vor.sync.waitTeam") : t("team.sync.waitMember")));
          }
          break;
        }
        case "denied":
          // nie verwerfen (Fehlermeldungen 0.1.21): wartet sichtbar auf die Freigabe; Hinweis mit „Zugriff prüfen“,
          // „Erneut versuchen“ und „Änderung verwerfen“. Nicht ausgeführt (403), also kein „Ausgang unklar“
          due.paused = "denied";
          due.error = result.error;
          due.nextAt = now() + DENIED_PAUSE_MS;
          skip.add(due.id);
          sum.deferred += 1;
          if (!due.stillTrying) {
            due.stillTrying = true;
            const text = meldeGeparkt(hooks.context().state, due, result.error, this);
            hooks.apply((d) => markWait(d, due, text));
          }
          break;
        case "conflict":
          this.remove(due);
          this.remember(due, "failed", result.text);
          hooks.apply((d) => {
            result.apply?.(d);
            mark(d, due, result.text);
          });
          meldeAuftrag(hooks.context().state, due, "conflict", result.text, this, result.hinweis ? { hinweis: result.hinweis } : {});
          sum.conflicts += 1;
          break;
        case "gone":
          // in Microsoft 365 nicht mehr da: Marke am Eintrag, Hinweis „gibt es nicht mehr“ (kein „gleichzeitig geändert“)
          this.remove(due);
          this.remember(due, "failed", result.text);
          // Bei einem entfallenen Serientag fehlt nur das Vorkommen, die Serie selbst bleibt konfliktfrei.
          hooks.apply((d) => due.kind === "event.cancelOccurrence" ? log(d, due, result.text) : mark(d, due, result.text));
          meldeAuftrag(hooks.context().state, due, "gone", result.text, this);
          sum.failed += 1;
          break;
        case "failed":
          this.remove(due);
          // Erst am Hinweis, nie am noch laufenden Auftrag: ein Absturz ist keine Zustimmung.
          if (result.nachfragen) due.data = { ...due.data, nachgefragt: true };
          this.remember(due, "failed", result.text);
          hooks.apply((d) => {
            result.apply?.(d);
            mark(d, due, result.text);
          });
          // Projektordner ließ sich nicht anlegen, weil sein Ort in Microsoft 365 fehlt (404): derselbe Hinweis wie für
          // die Aufträge, die auf ihn warten (#353)
          if (due.kind === "project.folder" && statusAus(result.text) === 404) meldeProjektordnerFehlt(hooks.context().state, due.ref, due, this);
          else meldeAuftrag(hooks.context().state, due, "failed", result.text, this, { grund: result.grund, webUrl: result.webUrl });
          sum.failed += 1;
          break;
        case "auth":
          due.error = result.error;
          due.nextAt = now() + AUTH_PAUSE_MS;
          due.paused = "auth";
          await this.persist();
          return { ...sum, auth: result.error };
      }
      await this.persist();
      if (this.halten.length >= HALTEN_MAX) await this.freigeben(hooks);
    }
    return sum;
  }

  /** Wartet auf eine äußere Voraussetzung: Aufnahme ins Firmenteam bzw. Wahl eines Firmenteams (Anzahl je Grund) */
  waits(): { member?: number; team?: number } {
    const member = this.ops.filter((o) => o.paused === "member").length;
    const team = this.ops.filter((o) => o.paused === "team").length;
    return { ...(member ? { member } : {}), ...(team ? { team } : {}) };
  }

  /** Planner wieder lesbar (Aufnahme ins Team bzw. Team gewählt): Wartendes sofort nachholen */
  wakeMember(at: number): number {
    return this.wake("member", at);
  }

  /** Geparktes dieser Art sofort wieder versuchen (Freigabe kam, „Erneut versuchen“ am Hinweis); `keys`: nur diese Aufträge */
  wake(kind: "member" | "denied", at: number, keys?: ReadonlySet<string>): number {
    let n = 0;
    for (const o of this.ops)
      if ((o.paused === kind || (kind === "member" && o.paused === "team")) && (!keys || keys.has(o.key))) {
        delete o.paused;
        o.stillTrying = false;
        o.nextAt = at;
        n += 1;
      }
    return n;
  }

  /** Geparkte Aufträge bewusst verwerfen („Änderung verwerfen“ am Hinweis); der nächste Abgleich holt den Stand aus Microsoft 365 */
  async discard(keys: ReadonlySet<string>): Promise<QueuedOp[]> {
    const gone = this.ops.filter((o) => keys.has(o.key) && !o.started);
    if (!gone.length) return [];
    this.ops = this.ops.filter((o) => !gone.includes(o));
    this.lastHooks?.apply((d) => {
      for (const o of gone) clearMark(d, o);
    });
    await this.persist();
    return gone;
  }

  private remove(op: QueuedOp) {
    this.ops = this.ops.filter((o) => o.id !== op.id);
  }
}

function itemOf(d: State, op: GraphOp): { graph?: GraphRef } | undefined {
  const key = COLLECTION[op.kind.split(".")[0]!];
  if (!key) return undefined;
  return (d[key] as unknown as { id: ID; graph?: GraphRef }[]).find((x) => x.id === op.ref);
}

function log(d: State, op: GraphOp, text: string) {
  const prefix = op.kind.split(".")[0]!;
  d.sync.push({ id: `sync-${Date.now().toString(36)}${(counter += 1)}`, at: new Date().toISOString(), direction: DIRECTION[prefix] ?? "to-outlook", text });
  if (d.sync.length > 200) d.sync.splice(0, d.sync.length - 200);
}

/** Konflikt/Fehler am Eintrag markieren und protokollieren */
function mark(d: State, op: GraphOp, text: string) {
  const item = itemOf(d, op);
  // Nur übertragene Einträge tragen die Marke (ohne Graph-ID bleibt der Eintrag lokal und steht im Protokoll)
  if (item?.graph) item.graph.conflict = { at: new Date().toISOString(), text };
  if (op.kind.startsWith("doc.")) d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, error: text };
  // Einrichtung nicht gespeichert (kein Verwalter, keine Schreibrechte, gleichzeitig geändert): beim nächsten Abgleich
  // den gespeicherten Stand neu lesen, auch bei gleichem ETag – sonst bliebe die Änderung nur auf diesem Gerät
  const ref = op.kind === "doc.setup" ? d.graph?.docs?.setup : undefined;
  if (ref) ref.extra = { ...(ref.extra ?? {}), stale: "1" };
  // Firmen-/eigene Dateien: der Text erklärt selbst, was passiert ist (kein „Konflikt:“ davor, Prüfung Übernahme 21.11.2026)
  log(d, op, op.kind.startsWith("doc.") ? text : t("sync.conflict", { text }));
}

/** Wartet (geparkt): Marke am Eintrag und Protokollzeile ohne „Konflikt:“ – es ist keiner */
function markWait(d: State, op: GraphOp, text: string) {
  const item = itemOf(d, op);
  if (item?.graph) item.graph.conflict = { at: new Date().toISOString(), text };
  log(d, op, text);
}

function clearMark(d: State, op: GraphOp) {
  const item = itemOf(d, op);
  if (item?.graph?.conflict) delete item.graph.conflict;
}
