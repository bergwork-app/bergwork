// Aufträge an Microsoft 365, die nicht durchgehen, als gemeinsamer Hinweis (platform/hinweise.ts). Vorher stand nur eine
// Marke am Eintrag (`graph.conflict`, sichtbar fast nirgends) und eine Zeile im Mail-Abgleichsprotokoll: Eine abgelehnte
// Aufgabe, ein nicht gespeicherter Termin blieben still lokal. Jetzt je Bereich und Grund ein Hinweis mit Zähler und
// Auswegen: erneut versuchen (Auftrag wieder einreihen), in Outlook/Planner/Teams öffnen, Zugriff prüfen, neu laden.
//
// 0.1.21: 403 wird nicht mehr verworfen, sondern geparkt (Warteschlange `denied`): Hinweis „… · kein Zugriff, wartet auf
// Freigabe“ mit „Erneut versuchen“ (weckt) und „Änderung verwerfen“. Endgültig Unmögliches (404, 409/412, 400 …) bleibt
// als Hinweis mit Auswegen sichtbar – auch nach einem Neustart (Gerätespeicher, nicht teamweit). Jeder Hinweis nennt
// seine Einträge (`refs`): die Marke steht dann auch direkt an der Aufgabe, Mail, am Termin.

import type { ID, State } from "../domain/types";
import { behoben, getHinweise, grundAusStatus, melde, onHinweise, type HinweisAktion, type HinweisBereich, type HinweisInit, type ZielArt } from "../platform/hinweise";
import { ablagenAusweg } from "../platform/hinweis-melden";
import { appLog, kurz } from "../platform/applog";
import { projectRootId } from "../domain/files";
import { ordnerGeloescht, papierkorbUrl } from "../domain/ordner-geloescht";
import { projectTitle } from "../domain/selectors";
import { accountKey } from "./konto";
import type { QueuedOp } from "./queue";
import { ohneGastfreigabe, type GraphOp } from "./ops";
import type { AuftragGrund } from "./exec";
import { t } from "../i18n";
import "../i18n/hinweise";

type Ziel = { bereich: HinweisBereich; art: ZielArt | null; notSaved: `hw.sync.notSaved.${"mail" | "kalender" | "aufgaben" | "chat" | "dateien" | "notizen" | "kontakte" | "app" | "link" | "projekt"}` };

/** Bereich, Zielart und Text je Operationsart (`task.update` → Planner …) */
export function zielVon(s: State, op: QueuedOp): Ziel {
  // Ablagen fürs Team (.bergwork/ablagen.json, domain/ablagen.ts): Sache der Einrichtung
  // i18n-ignore (Bereichsschlüssel, kein Text)
  if (op.kind === "doc.ablagen") return { bereich: "einrichtung", art: null, notSaved: "hw.sync.notSaved.app" };
  const prefix = op.kind.split(".")[0]!;
  switch (prefix) {
    case "mail":
    case "mailFolder":
      return { bereich: "mail", art: "mail", notSaved: "hw.sync.notSaved.mail" };
    // Zuordnung fürs Team (.bergwork/mails.json, termine.json): in Outlook ist sie schon, nur das Team sieht sie nicht
    case "mailLink":
      return { bereich: "mail", art: "mail", notSaved: "hw.sync.notSaved.link" };
    case "eventLink":
      return { bereich: "kalender", art: "termin", notSaved: "hw.sync.notSaved.link" };
    case "event":
    case "segment":
    case "workSegment":
      return { bereich: "kalender", art: "termin", notSaved: "hw.sync.notSaved.kalender" };
    // Projektdateien (projekt.json, projekt-team.json: z. B. „von Hand erledigt“)
    case "project":
      return { bereich: "abgleich", art: "projekt", notSaved: "hw.sync.notSaved.projekt" };
    case "contact":
      return { bereich: "kontakte", art: "kontakt", notSaved: "hw.sync.notSaved.kontakte" };
    case "task":
    case "bucket":
      return { bereich: "aufgaben", art: "aufgabe", notSaved: "hw.sync.notSaved.aufgaben" };
    case "channel":
    case "chat":
    case "message":
      return { bereich: "chat", art: prefix === "channel" ? "kanal" : "chat", notSaved: "hw.sync.notSaved.chat" };
    case "notebook":
    case "section":
    case "page":
      return { bereich: "notizen", art: "notiz", notSaved: "hw.sync.notSaved.notizen" };
    case "file":
      return { bereich: "dateien", art: "datei", notSaved: "hw.sync.notSaved.dateien" };
    default:
      return { bereich: "abgleich", art: null, notSaved: "hw.sync.notSaved.app" };
  }
}

const COLLECTION: Partial<Record<string, keyof State>> = { project: "projects", mail: "mails", event: "events", contact: "contacts", task: "tasks", message: "chat", channel: "channels", page: "pages", file: "files", segment: "activities", workSegment: "work" };

export function itemOf(s: State, op: QueuedOp): { name?: string; webUrl?: string } {
  const key = COLLECTION[op.kind.split(".")[0]!];
  if (!key || !("ref" in op) || !op.ref) return {};
  const x = (s[key] as unknown as { id: ID; title?: string; subject?: string; name?: string; graph?: { webUrl?: string } }[]).find((i) => i.id === op.ref);
  return x ? { name: x.title ?? x.subject ?? x.name, webUrl: x.graph?.webUrl } : {};
}

/** HTTP-Status aus dem Fehlertext der Warteschlange („PATCH /planner/tasks/…: 403 …“) */
export const statusAus = (text: string | undefined): number | undefined => {
  const m = /:\s(\d{3})\b/.exec(text ?? "");
  return m ? Number(m[1]) : undefined;
};

/** Was die Hinweise von der Warteschlange brauchen (graph/queue.ts OpQueue) */
export interface AuftragQueue {
  ops: QueuedOp[];
  enqueue(ops: GraphOp[], now?: number): number;
  requeue(ops: QueuedOp[]): Promise<void>;
  wake(kind: "member" | "denied", at: number, keys?: ReadonlySet<string>): number;
  discard(keys: ReadonlySet<string>): Promise<QueuedOp[]>;
  kick(): Promise<void>;
}

// ---------------------------------------------------------------- Verloren (endgültig abgelehnt)

/** Je Hinweis die gescheiterten Aufträge (höchstens 50) und der Hinweis selbst ohne Funktionen – überlebt den Neustart */
interface Verloren {
  init: Omit<HinweisInit, "erneut">;
  ops: QueuedOp[];
  seit: number;
}
const konten = new Map<string, Map<string, Verloren>>();
let verloren = new Map<string, Verloren>();
let aktiv: { konto: string; queue: AuftragQueue } | undefined;
let wechselt = false;
let sitzung = 0;
const STORE_KEY = "bw.hinweise.auftraege";
function speichern() {
  try {
    if (typeof localStorage === "undefined") return;
    const out = [...konten].flatMap(([konto, eintraege]) => [...eintraege].map(([key, v]) => ({
      konto, key, init: v.init, seit: v.seit, ops: v.ops.map(ohneGastfreigabe),
    })));
    if (!out.length) return void localStorage.removeItem(STORE_KEY);
    localStorage.setItem(STORE_KEY, JSON.stringify(out));
  } catch {
    /* ohne Speicher: Hinweis nur in dieser Sitzung */
  }
}

async function wiederEinreihen(key: string, queue: AuftragQueue) {
  const ops = verloren.get(key)?.ops ?? [];
  verloren.delete(key);
  speichern();
  // Hinweis weg; scheitern sie wieder, meldet die Warteschlange ihn neu
  behoben(key);
  if (ops.length) await queue.requeue(ops);
}

function zeigeVerloren(key: string, v: Verloren, queue: AuftragQueue) {
  const jetzt = sitzung;
  const erneut = () => jetzt === sitzung && verloren.get(key) === v ? wiederEinreihen(key, queue) : undefined;
  // Mail von jemandem in einen anderen Ordner gelegt bzw. mehrfach in Outlook: „Erneut versuchen“ änderte nichts – die
  // Person entscheidet bewusst („Trotzdem ins Projekt“ bzw. „Dieses Exemplar ins Projekt“: Auftrag mit der gemerkten
  // Kennung wieder einreihen; geht er durch, ist der Hinweis weg). Ohne wählbares Exemplar bleibt „In Outlook öffnen“.
  const bewusst = key.endsWith(":verschoben") ? "hw.aus.trotzdemProjekt" : key.endsWith(":mehrdeutig") ? "hw.aus.diesesExemplar" : null;
  if (bewusst || key.endsWith(":mehrdeutigOhneWahl")) {
    const wahl = bewusst && v.ops.length ? [{ label: t(bewusst), run: erneut }] : [];
    melde({ ...v.init, aktionen: [...(v.init.aktionen ?? []), ...wahl] }, { anzahl: Math.max(1, v.ops.length), seit: v.seit });
    return;
  }
  // nicht mehr da: erneut senden ändert nichts (der Auftrag sucht schon selbst neu) – nur Ausblenden
  const weg = /^auftrag:[^:]+:gone$/.test(key);
  melde({ ...v.init, ...(v.ops.length && !weg ? { erneut } : {}) }, { anzahl: Math.max(1, v.ops.length), seit: v.seit });
}

/**
 * Auftrag endgültig nicht übernommen (`failed`, `conflict`, zu lange auf einen Behälter gewartet): Hinweis je Bereich und
 * Grund, mit Zähler (je Auftrag). `text` ist der Fehlertext der Warteschlange (Protokoll).
 */
export function meldeAuftrag(s: State, op: QueuedOp, art: "failed" | "conflict" | "gone" | "dropped", text: string, queue: AuftragQueue, extra: { grund?: AuftragGrund; webUrl?: string; /** steht statt „nicht gespeichert · gleichzeitig anders geändert“ (z. B. ersetzte Datei im Papierkorb) */ hinweis?: { was: string; warum: string } } = {}) {
  if (op.konto && op.konto !== aktiv?.konto) return;
  const eigenerGrund = extra.grund;
  // Einrichtung (einrichtung.json): eigener Hinweis im Kontobanner (AccountNotice „setup“), nicht doppelt
  if (op.kind === "doc.setup") return;
  const z = zielVon(s, op);
  // „gibt es nicht mehr“ (404) ist nie „gleichzeitig anders geändert“ (412): eigene Art bzw. Status aus dem Text
  const status = eigenerGrund ? undefined : art === "gone" ? 404 : art === "conflict" ? 412 : statusAus(text);
  const g = art === "dropped" ? { grund: "unknown" as const, wer: "app" as const } : status ? grundAusStatus(status) : { grund: "rejected" as const, wer: undefined };
  // ohne HTTP-Status hat der Auftrag selbst einen lesbaren Grund geschrieben („Ordner gibt es nicht mehr“ …), ebenso „weg“
  const lesbar = text.length <= 120 && !/\/|\{|Error/.test(text);
  const eigen = eigenerGrund ? text : art === "gone" && lesbar ? text : !status && art !== "dropped" && lesbar ? text : undefined;
  const item = { ...itemOf(s, op), ...(extra.webUrl ? { webUrl: extra.webUrl } : {}) };
  const aktionen: HinweisAktion[] = [];
  // Planner, Kanäle, Team-Ablage: Zugriff gibt der Teambesitzer; Postfach, Kalender, Kontakte: die IT
  const team = z.bereich === "aufgaben" || z.bereich === "chat" || z.bereich === "dateien";
  // Einrichtung ohne HTTP-Grund (nicht Verwalter, Datei beschädigt): behebt der Verwalter
  const wer = g.grund === "denied" && team ? "teambesitzer" : (g.wer ?? (z.bereich === "einrichtung" ? "verwalter" : undefined));
  if (g.grund === "denied") aktionen.push(team ? { id: "firmenteam" } : { id: "zugriff" });
  // „Neu laden“ nur, wo es klärt: gleichzeitig anders geändert. Nicht mehr da bleibt auch nach dem Neuladen weg – kein
  // Ausweg außer Ausblenden; der Hinweis verschwindet von selbst, sobald der Abgleich den Eintrag entfernt hat
  if (g.grund === "clash") aktionen.push({ id: "neuLaden" });
  // Projekt ohne Ordner in Microsoft 365 (Netzlaufwerk, Sync-Ordner nicht zugeordnet): gilt nur hier, bis der Ort bekannt
  // ist – Ausweg ist die Ablage (Hauptablage in Microsoft 365 wählen bzw. prüfen); nachgetragen wird von selbst
  const ohneOrt = text.includes(t("termine.linkOnlyHere"));
  if (ohneOrt) aktionen.push({ id: "ablage" });
  // Zuordnungen und Projektstand getrennt von Änderungen in Outlook/Planner desselben Bereichs (anderer Text)
  const eigenerText = z.notSaved === "hw.sync.notSaved.link" || z.notSaved === "hw.sync.notSaved.projekt" ? `:${z.notSaved.split(".").pop()}` : "";
  const key = `auftrag:${z.bereich}:${eigenerGrund ?? (ohneOrt ? "ohneOrt" : g.grund)}${eigenerText}${extra.hinweis ? ":eigen" : ""}`;
  laden();
  // Nachprüfung (`mehrfachNachpruefen`) nicht mitspeichern: „Dieses Exemplar ins Projekt“ verschiebt dann wieder direkt
  if (op.fields && "pruefen" in op.fields) {
    const { pruefen: _p, ...fields } = op.fields;
    op = { ...op, fields };
  }
  // ein Auftrag steht nur in einem Hinweis: geänderter Grund (z. B. erst mehrfach, dann gelöscht) räumt den alten
  let umgezogen = false;
  for (const [k, v] of verloren) {
    if (k === key || !v.ops.some((o) => o.key === op.key)) continue;
    const left = v.ops.filter((o) => o.key !== op.key);
    umgezogen = true;
    if (left.length) verloren.set(k, { ...v, ops: left });
    else {
      verloren.delete(k);
      behoben(k);
    }
  }
  if (umgezogen) speichern();
  const before = verloren.get(key);
  const ops = [...(before?.ops ?? []).filter((o) => o.key !== op.key), op].slice(-50);
  const refs = [...new Set(ops.map((o) => o.ref).filter(Boolean))].slice(-50);
  const v: Verloren = {
    seit: before?.seit ?? Date.now(),
    ops,
    init: {
      key,
      bereich: z.bereich,
      was: extra.hinweis?.was ?? t(z.notSaved as "hw.sync.notSaved.app"),
      warum: extra.hinweis?.warum ?? eigen ?? t(`hw.warum.${g.grund}` as "hw.warum.unknown"),
      wer: eigenerGrund ? "du" : ohneOrt ? "verwalter" : g.grund === "gone" ? undefined : wer,
      ...(z.art ? { ziel: { art: z.art, ...item } } : {}),
      aktionen,
      refs,
      // i18n-ignore (Protokoll, nicht für Nutzer)
      detail: `${op.kind} ${art}: ${text}`,
    },
  };
  verloren.set(key, v);
  speichern();
  zeigeVerloren(key, v, queue);
}

// ---------------------------------------------------------------- Mehrfach in Outlook: nachprüfen

/** Je Hinweis „mehrfach vorhanden“ höchstens so oft still nachsehen (nach einem Abgleich) */
export const NACHPRUEFEN_MS = 5 * 60_000;
const nachgeprueft = new Map<string, number>();

/**
 * Nach einem Abgleich: Aufträge der Hinweise „in Outlook mehrfach vorhanden“ als Prüflauf wieder einreihen (`pruefen`:
 * erst neu suchen, nie die gemerkte Kennung direkt verschieben). In Outlook aufgeräumt – genau ein Exemplar am Ziel →
 * erledigt; genau eins im Posteingang bzw. bisherigen Ordner → still verschoben; der Hinweis verschwindet. Sonst bleibt
 * er (gleicher Schlüssel, kein neuer Zähler).
 */
export async function mehrfachNachpruefen(queue: AuftragQueue, now = Date.now()): Promise<void> {
  laden();
  const faellig: QueuedOp[] = [];
  for (const [key, v] of verloren) {
    if (!/:mehrdeutig(OhneWahl)?$/.test(key) || !v.ops.length) continue;
    // je Hinweis (Schlüssel + seit wann): ein neu entstandener wird gleich beim nächsten Abgleich nachgeprüft
    const id = `${key}@${v.seit}`;
    if (now - (nachgeprueft.get(id) ?? 0) < NACHPRUEFEN_MS) continue;
    nachgeprueft.set(id, now);
    for (const o of v.ops) faellig.push({ ...o, fields: { ...(o.fields ?? {}), pruefen: true } });
  }
  if (faellig.length) await queue.requeue(faellig);
}

// ---------------------------------------------------------------- Geparkt (kein Zugriff, wartet auf Freigabe)

/** Hinweis-Schlüssel → geparkte Aufträge (aus der Warteschlange; die ist selbst gespeichert) */
const geparkt = new Map<string, Set<string>>();

function zeigeGeparkt(s: State, key: string, op: QueuedOp, error: string, queue: AuftragQueue): string {
  const z = zielVon(s, op);
  const jetzt = sitzung;
  const keys = geparkt.get(key) ?? new Set<string>();
  keys.add(op.key);
  geparkt.set(key, keys);
  const team = z.bereich === "aufgaben" || z.bereich === "chat" || z.bereich === "dateien";
  const refs = [...new Set(queue.ops.filter((o) => keys.has(o.key)).map((o) => o.ref).concat(op.ref).filter(Boolean))];
  const was = t(z.notSaved as "hw.sync.notSaved.app");
  const warum = t("hw.warum.deniedWait");
  melde(
    {
      key,
      bereich: z.bereich,
      was,
      warum,
      wer: team ? "teambesitzer" : "it",
      ...(z.art ? { ziel: { art: z.art, ...itemOf(s, op) } } : {}),
      vonSelbst: true,
      refs,
      // „Erneut versuchen“: jetzt versuchen (z. B. gleich nach der Freigabe)
      erneut: async () => {
        if (jetzt !== sitzung) return;
        if (queue.wake("denied", Date.now(), geparkt.get(key))) await queue.kick();
      },
      aktionen: [
        team ? { id: "firmenteam" } : { id: "zugriff" },
        {
          label: t("hw.aus.verwerfen"),
          frage: t("hw.verwerfen.frage", { count: geparkt.get(key)?.size ?? 1 }),
          run: async () => {
            if (jetzt !== sitzung) return;
            const gone = await queue.discard(geparkt.get(key) ?? new Set());
            geparkt.delete(key);
            behoben(key);
            // i18n-ignore (Protokoll, nicht für Nutzer)
            if (gone.length) void import("../platform/applog").then((m) => m.appLog("info", "hinweis", `${gone.length} geparkte Änderungen verworfen (${key})`));
          },
        },
      ],
      // i18n-ignore (Protokoll, nicht für Nutzer)
      detail: `${op.kind} denied: ${error}`,
    },
    { anzahl: Math.max(1, keys.size) },
  );
  return `${was} · ${warum}`;
}

/** Auftrag geparkt (403): Hinweis mit Auswegen; liefert den Text für die Marke am Eintrag */
export function meldeGeparkt(s: State, op: QueuedOp, error: string, queue: AuftragQueue): string {
  return zeigeGeparkt(s, `auftrag:${zielVon(s, op).bereich}:zugriff`, op, error, queue);
}

/** Auftrag wartet lange (Microsoft gestört, Datei gesperrt): Hinweis, der von selbst verschwindet */
export function meldeWarten(s: State, op: QueuedOp, text: string) {
  const z = zielVon(s, op);
  const g = grundAusStatus(statusAus(text) ?? 503);
  melde({
    key: `auftrag:warten:${z.bereich}`,
    bereich: z.bereich,
    was: t("hw.sync.stillTrying"),
    warum: t(`hw.warum.${g.grund}` as "hw.warum.unknown"),
    wer: g.wer,
    vonSelbst: true,
    // i18n-ignore (Schwere, kein Text)
    schwere: "warnung",
    ...(z.art ? { ziel: { art: z.art, ...itemOf(s, op) } } : {}),
    ...("ref" in op && op.ref ? { refs: [op.ref] } : {}),
    // i18n-ignore (Protokoll, nicht für Nutzer)
    detail: `${op.kind}: ${text}`,
  });
}

// ---------------------------------------------------------------- Projektordner fehlt (#353)

/** Am Auftrag: seit wann er auf den Projektordner wartet (graph/exec.ts `FOLDER_WAIT_KEY`; hier ohne exec.ts im Chunk) */
const FOLDER_WAIT_KEY = "folderWait";
/** Am Auftrag: Projekt, dessen Ordner fehlt (Hinweis nach dem Neustart wieder zeigen) */
export const ORDNER_FEHLT_KEY = "ordnerFehlt";
/** Projekt → Aufträge, die auf seinen Ordner warten */
const ordnerFehlt = new Map<ID, Set<string>>();
const ordnerKey = (projectId: ID) => `projektordner:${projectId}`;

/**
 * Projektordner in Microsoft 365 fehlt: Anlegen scheiterte mit 404 bzw. ein Auftrag wartete länger als
 * `PROJECT_FOLDER_WAIT_MS` auf ihn (graph/exec.ts `waitProjectFolder`) bzw. der Ordner wurde in SharePoint gelöscht (#357,
 * graph/exec.ts `projektordnerGeloescht`). Ein Hinweis je Projekt, mit Zähler (je Auftrag); Auswege siehe `zeigeProjektordner`.
 * Verschwindet, sobald ein Auftrag in den Ordner durchgeht.
 */
export function meldeProjektordnerFehlt(s: State, projectId: ID, op: QueuedOp, queue: AuftragQueue) {
  const keys = ordnerFehlt.get(projectId) ?? new Set<string>();
  const neu = !keys.has(op.key);
  if (op.kind !== "project.folder") keys.add(op.key);
  ordnerFehlt.set(projectId, keys);
  const p = s.projects.find((x) => x.id === projectId);
  if (neu && !(p && ordnerGeloescht(p)))
    // i18n-ignore (Protokoll, nicht für Nutzer; ohne Namen und Pfade)
    appLog("warn", "ablage", `Projektordner ${kurz(projectId)} fehlt in Microsoft 365: ${op.kind} wartet nicht mehr (${op.kind === "project.folder" ? "Anlegen 404" : "Frist abgelaufen"}), ${keys.size} Aufträge offen`);
  zeigeProjektordner(s, projectId, queue, `${op.kind}: ${op.error ?? ""}`);
}

/** Aufträge, die auf den Ordner dieses Projekts warten */
const wartendAuf = (queue: Pick<AuftragQueue, "ops">, projectId: ID) => queue.ops.filter((o) => o.kind !== "project.folder" && (ordnerFehlt.get(projectId)?.has(o.key) || o.data?.[ORDNER_FEHLT_KEY] === projectId));

/** Wartende Aufträge sofort wieder versuchen, mit frischer Frist */
async function wecken(queue: AuftragQueue, projectId: ID) {
  for (const o of queue.ops)
    if (ordnerFehlt.get(projectId)?.has(o.key) || o.data?.[ORDNER_FEHLT_KEY] === projectId) {
      o.nextAt = Date.now();
      o.stillTrying = false;
      if (o.data) delete o.data[FOLDER_WAIT_KEY];
    }
  await queue.kick();
}

/**
 * Hinweis „Projektordner fehlt: <Projekt>“. Noch nie angelegt bzw. nicht gefunden (#353): „Erneut versuchen“ und „Im
 * Überblick zeigen“. In Microsoft 365 gelöscht (#357): „Wiederherstellen“ (Papierkorb der Website), „Neu anlegen“,
 * „Archivieren“ – wartende Aufträge bleiben, bis einer gewählt ist.
 */
function zeigeProjektordner(s: State, projectId: ID, queue: AuftragQueue, detail?: string) {
  const p = s.projects.find((x) => x.id === projectId);
  const jetzt = sitzung;
  const name = p ? projectTitle(p, s) : "";
  const rootId = projectRootId(projectId);
  const hatAblage = s.fileRoots.some((r) => r.id === rootId);
  const keys = ordnerFehlt.get(projectId) ?? new Set<string>();
  const basis = {
    key: ordnerKey(projectId),
    bereich: "dateien" as const,
    was: t("hw.projectFolder.missing", { name }),
    protokoll: t("hw.projectFolder.missing", { name: kurz(projectId) }),
    wer: "du" as const,
    ziel: { art: "projekt" as const, ...(name ? { name } : {}) },
    refs: [projectId],
    // i18n-ignore (Protokoll, nicht für Nutzer)
    ...(detail ? { detail } : {}),
  };
  if (p && ordnerGeloescht(p)) {
    geloeschtGezeigt.add(projectId);
    const n = wartendAuf(queue, projectId).length;
    const papierkorb = papierkorbUrl(p.graph?.webUrl ?? s.fileRoots.find((r) => r.id === rootId)?.graph?.webUrl);
    const aktionen: HinweisAktion[] = [
      ...(papierkorb ? [{ label: t("hw.aus.wiederherstellen"), run: () => void import("../platform/external-link").then((m) => m.openAppLink(papierkorb)) }] : []),
      { label: t("hw.aus.neuAnlegen"), run: () => jetzt === sitzung ? projektordnerNeuAnlegen(projectId) : undefined },
      { label: t("hw.aus.archivieren"), ...(n ? { frage: t("hw.archivieren.frage", { count: n }) } : {}), run: () => jetzt === sitzung ? projektordnerArchivieren(projectId) : undefined },
      // „Im Überblick zeigen“ (Zeile unter „Zu beheben“, #356)
      ...(hatAblage ? [ablagenAusweg(rootId)] : []),
    ];
    melde({ ...basis, warum: t("hw.warum.deletedM365"), aktionen }, { anzahl: Math.max(1, n) });
    return;
  }
  melde(
    {
      ...basis,
      warum: t("hw.warum.notFound"),
      erneut: async () => {
        if (jetzt !== sitzung) return;
        // wartende Aufträge sofort wieder versuchen, mit frischer Frist; Ordner neu anlegen, wenn niemand es tut
        if (!queue.ops.some((o) => o.kind === "project.folder" && o.ref === projectId)) queue.enqueue([{ key: `project.folder:${projectId}`, kind: "project.folder", ref: projectId }]);
        await wecken(queue, projectId);
      },
      aktionen: hatAblage ? [ablagenAusweg(rootId)] : [],
    },
    { anzahl: Math.max(1, keys.size) },
  );
}

// ---------------------------------------------------------------- Projektordner in Microsoft 365 gelöscht (#357)

/** Projekte, deren Hinweis „gelöscht“ steht */
const geloeschtGezeigt = new Set<ID>();
/** Warteschlange und Zustand des Abgleichs (graph/sync.ts `projektordnerAnbinden`) */
let anbindung: { queue: AuftragQueue; apply(fn: (d: State) => void): void; state(): State } | null = null;

export function projektordnerAnbinden(a: typeof anbindung) {
  anbindung = a;
}

/**
 * Nach dem Start und jedem übernommenen Abgleich: Projekte mit gelöschtem Ordner (graph/map.ts → `vanishedAt`) zeigen den
 * Hinweis; ist der Ordner wieder da (aus dem Papierkorb geholt, `folderBack`), verschwindet er und wartende Aufträge
 * laufen sofort hinein. Archiviert bzw. gelöst: Hinweis weg.
 */
export function projektordnerAbgleichen(s: State) {
  const queue = anbindung?.queue;
  if (!queue) return;
  for (const p of s.projects)
    if (ordnerGeloescht(p) && !geloeschtGezeigt.has(p.id)) {
      const n = wartendAuf(queue, p.id).length;
      // i18n-ignore (Protokoll, nicht für Nutzer; ohne Namen und Pfade)
      appLog("warn", "ablage", `Projektordner ${kurz(p.id)} in Microsoft 365 gelöscht: Projekt bleibt aktiv, ${n} Aufträge warten`);
      zeigeProjektordner(s, p.id, queue);
    }
  for (const pid of [...geloeschtGezeigt]) {
    const p = s.projects.find((x) => x.id === pid);
    if (p && ordnerGeloescht(p)) continue;
    geloeschtGezeigt.delete(pid);
    behoben(ordnerKey(pid));
    if (p && !p.archived) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "ablage", `Projektordner ${kurz(pid)} wieder da: ${wartendAuf(queue, pid).length} Aufträge laufen`);
      void wecken(queue, pid);
    }
  }
}

/** Aufträge, die auf den gelöschten Ordner warten (Überblick: Rückfrage vor „Archivieren“) */
export const projektordnerWartend = (projectId: ID) => (anbindung ? wartendAuf(anbindung.queue, projectId).length : 0);

/**
 * „Neu anlegen“: Projektordner an seinem Ort neu anlegen (`project.folder`), die wartenden Aufträge laufen hinein. Was im
 * gelöschten Ordner lag, bleibt im Papierkorb der Website.
 */
export async function projektordnerNeuAnlegen(projectId: ID): Promise<boolean> {
  const a = anbindung;
  if (!a) return false;
  a.apply((d) => {
    const y = d.projects.find((x) => x.id === projectId);
    if (!y) return;
    delete y.vanishedAt;
    delete y.vanishSeen;
    delete y.ordnerGeloeschtAt;
    // alte Ordner-ID gehört zum gelöschten Ordner: neu anlegen und dann dorthin schreiben
    if (y.graph?.extra) delete y.graph.extra.folderId;
    const r = d.fileRoots.find((x) => x.id === projectRootId(projectId));
    if (r) delete r.graph;
  });
  geloeschtGezeigt.delete(projectId);
  behoben(ordnerKey(projectId));
  // außenwirkung: legt den Projektordner in Microsoft 365 neu an (project.folder), wartende Aufträge schreiben hinein
  if (!a.queue.ops.some((o) => o.kind === "project.folder" && o.ref === projectId)) a.queue.enqueue([{ key: `project.folder:${projectId}`, kind: "project.folder", ref: projectId }]);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "ablage", `Projektordner ${kurz(projectId)}: neu anlegen gewählt, ${wartendAuf(a.queue, projectId).length} Aufträge warten darauf`);
  await wecken(a.queue, projectId);
  return true;
}

/**
 * „Archivieren“: bewusst archivieren (nur dieser Zustand – projekt.json liegt im gelöschten Ordner); die wartenden
 * Aufträge werden verworfen (die Oberfläche fragt vorher). Kommt der Ordner aus dem Papierkorb zurück, ist das Projekt
 * wieder aktiv (`folderBack`).
 */
export async function projektordnerArchivieren(projectId: ID): Promise<boolean> {
  const a = anbindung;
  if (!a) return false;
  const keys = new Set(wartendAuf(a.queue, projectId).map((o) => o.key));
  const weg = keys.size ? await a.queue.discard(keys) : [];
  a.apply((d) => {
    const y = d.projects.find((x) => x.id === projectId);
    if (!y) return;
    y.archived = true;
    // nicht zusätzlich im alten Hinweis „Ordner fehlt“ der Projektliste
    y.vanishSeen = true;
  });
  ordnerFehlt.delete(projectId);
  geloeschtGezeigt.delete(projectId);
  behoben(ordnerKey(projectId));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "ablage", `Projektordner ${kurz(projectId)} gelöscht: archiviert, ${weg.length} Aufträge verworfen`);
  return true;
}

/** Ordner da (ein Auftrag ging durch bzw. das Anlegen): Hinweis weg */
function projektordnerDa(op: QueuedOp) {
  for (const [pid, keys] of ordnerFehlt) {
    if (!keys.has(op.key) && !(op.kind === "project.folder" && op.ref === pid)) continue;
    ordnerFehlt.delete(pid);
    behoben(ordnerKey(pid));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "ablage", `Projektordner ${kurz(pid)} wieder erreichbar (${op.kind})`);
  }
}

/**
 * Auftrag ging durch: „wartet“ bzw. „wartet auf Freigabe“ seines Bereichs verschwindet, sobald dort nichts mehr hängt;
 * ein früher gescheiterter Auftrag desselben Schlüssels (z. B. Zuordnung nachgetragen, sobald der Ort bekannt ist) nimmt
 * sich aus seinem Hinweis – der verschwindet, wenn keiner mehr fehlt
 */
export function auftragDurch(s: State, op: QueuedOp, rest: QueuedOp[]) {
  projektordnerDa(op);
  const z = zielVon(s, op);
  if (!rest.some((o) => o.stillTrying && o.paused !== "denied" && zielVon(s, o).bereich === z.bereich)) behoben(`auftrag:warten:${z.bereich}`);
  const key = `auftrag:${z.bereich}:zugriff`;
  const keys = geparkt.get(key);
  if (keys?.delete(op.key) && ![...keys].some((k) => rest.some((o) => o.key === k))) {
    geparkt.delete(key);
    behoben(key);
  }
  let changed = false;
  for (const [k, v] of verloren) {
    if (!v.ops.some((o) => o.key === op.key)) continue;
    const left = v.ops.filter((o) => o.key !== op.key);
    changed = true;
    if (left.length) verloren.set(k, { ...v, ops: left, init: { ...v.init, refs: [...new Set(left.map((o) => o.ref).filter(Boolean))].slice(-50) } });
    else {
      verloren.delete(k);
      behoben(k);
    }
  }
  if (changed) speichern();
}

// ---------------------------------------------------------------- Neu bewerten

/**
 * Besteht der Grund des gescheiterten Auftrags noch? Nein, wenn sein Eintrag weg bzw. gelöscht ist – oder, nach einem
 * übernommenen Abgleich (`gelesen`), wenn der übertragene Eintrag ohne Marke „älterer Stand“ schon so ist, wie der
 * Auftrag ihn haben wollte (z. B. Mail liegt im Zielordner). Mit Marke bzw. ohne Kennung hält der lokale Stand nur den
 * eigenen Wunsch fest, nicht Microsoft 365.
 * Unbekanntes gilt als bestehend.
 */
function besteht(s: State, op: QueuedOp, gelesen: boolean): boolean {
  const key = COLLECTION[op.kind.split(".")[0]!];
  if (!key || !op.ref) return true;
  const x = (s[key] as unknown as ({ id: ID; deleted?: boolean; graph?: { id?: string; conflict?: unknown } | null } & Record<string, unknown>)[]).find((i) => i.id === op.ref);
  if (!x || x.deleted) return false;
  const fields = Object.entries(op.fields ?? {});
  // nur, was aus Microsoft 365 gelesen ist (Kennung da, keine Marke), sagt etwas über Outlook/Planner; Neuanlagen nie
  if (!gelesen || !x.graph?.id || x.graph.conflict || !fields.length || op.kind.endsWith(".create")) return true;
  return fields.some(([k, v]) => JSON.stringify(x[k]) !== JSON.stringify(v));
}

/**
 * Hinweis, den „Neu aus Microsoft 365 laden“ klärt: gleichzeitig anders geändert (es gilt der Stand von Microsoft 365) –
 * auch aus älteren Fassungen, die 404 noch so meldeten. „Gibt es nicht mehr“ klärt sich nur, wenn der Eintrag weg ist.
 */
const klaertNeuLaden = (key: string, v: Verloren) => !/:gone$/.test(key) && ((v.init.aktionen ?? []).some((a) => a.id === "neuLaden") || /^auftrag:[^:]+:clash(:|$)/.test(key));

/** Eintrag eines Hinweises ohne gemerkte Aufträge (zu groß, ältere Fassung) noch da? */
const vorhanden = (s: State, ref: ID) => MARKED_IN.some((key) => (s[key] as unknown as { id: ID; deleted?: boolean }[]).some((x) => x.id === ref && !x.deleted));
const MARKED_IN = [...new Set(Object.values(COLLECTION))] as (keyof State)[];

/**
 * Gemerkte Hinweise gegen den aktuellen Stand prüfen (#291: „gleichzeitig anders geändert“ aus 0.1.59 stand nach dem
 * Neuladen weiter da). Beim Start und nach jedem übernommenen Abgleich:
 * - Auftrag wieder in der Warteschlange: gehört nicht mehr zum Hinweis (die Warteschlange meldet selbst)
 * - Eintrag weg bzw. (nach einem Abgleich) schon im gewünschten Stand: erledigt
 * - `neuGeladen` (vollständig aus Microsoft 365 neu gelesen): „gleichzeitig anders geändert“ ist geklärt – es gilt der
 *   Stand von Microsoft 365
 * Ohne verbleibenden Auftrag verschwindet der Hinweis. Liefert die Zahl verschwundener Hinweise.
 */
export function hinweiseNeuBewerten(s: State, queue: Pick<AuftragQueue, "ops">, opts: { gelesen?: boolean; neuGeladen?: boolean } = {}): number {
  laden(s.graph?.account && accountKey(s.graph.account));
  if (!verloren.size) return 0;
  const waiting = new Set(queue.ops.map((o) => o.key));
  let weg = 0;
  let changed = false;
  for (const [key, v] of [...verloren]) {
    const geklaert = !!opts.neuGeladen && klaertNeuLaden(key, v);
    const left = geklaert ? [] : v.ops.filter((o) => !waiting.has(o.key) && besteht(s, o, !!opts.gelesen));
    const refs = v.init.refs ?? [];
    const erledigt = geklaert || (v.ops.length ? !left.length : refs.length > 0 && !refs.some((r) => vorhanden(s, r)));
    if (erledigt) {
      verloren.delete(key);
      behoben(key);
      weg += 1;
      changed = true;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      void import("../platform/applog").then((m) => m.appLog("info", "hinweis", `${key}: erledigt (${geklaert ? "neu aus Microsoft 365 geladen" : v.ops.length ? `${v.ops.length} Aufträge nicht mehr nötig` : "Einträge nicht mehr da"})`));
      continue;
    }
    if (v.ops.length && left.length < v.ops.length) {
      const next: Verloren = { ...v, ops: left, init: { ...v.init, refs: [...new Set(left.map((o) => o.ref).filter(Boolean))].slice(-50) } };
      verloren.set(key, next);
      changed = true;
      zeigeVerloren(key, next, queue as AuftragQueue);
    }
  }
  if (changed) speichern();
  return weg;
}

// ---------------------------------------------------------------- Nach dem Start

let restored = false;

/** Gemerkte verlorene Änderungen aus dem Gerätespeicher holen (einmal, vor dem ersten Schreiben) */
function laden(alt?: string) {
  if (restored) return;
  restored = true;
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORE_KEY) : null;
    for (const e of (raw ? JSON.parse(raw) : []) as ({ konto?: string; key: string } & Verloren)[]) {
      if (!e?.key || !e.init) continue;
      const konto = e.konto ?? e.ops?.[0]?.konto ?? alt ?? "";
      const liste = konten.get(konto) ?? new Map<string, Verloren>();
      konten.set(konto, liste);
      liste.set(e.key, { init: e.init, ops: (e.ops ?? []).map((o) => ({...o, konto: o.konto ?? konto})), seit: e.seit ?? Date.now() });
    }
  } catch {
    /* unlesbar: dann eben ohne */
  }
}

/** Vor dem Wechsel: alte Auswege entkräften, den Inhalt des bisherigen Kontos behalten. */
export function hinweiseTrennen(alt?: string, entfernen = false) {
  laden(alt);
  sitzung++;
  aktiv = undefined;
  verloren = new Map();
  if (entfernen && alt) konten.delete(alt);
  speichern();
  geparkt.clear();
  ordnerFehlt.clear();
  geloeschtGezeigt.clear();
  nachgeprueft.clear();
  anbindung = null;
  behoben("auftrag:*");
  behoben("projektordner:*");
}

/** Die Hinweise werden beim Start schon vor der Anbindung der Projektordner geladen. */
export function hinweiseGebunden(queue: AuftragQueue) {
  return aktiv?.queue === queue;
}

let watching = false;

/**
 * Nach dem Laden der Warteschlange (graph/sync.ts): verlorene Änderungen aus dem Gerätespeicher wieder zeigen, Geparktes
 * aus der Warteschlange. Ausgeblendete bzw. behobene Hinweise werden danach aus dem Speicher genommen.
 */
export function hinweiseNachStart(s: State, queue: AuftragQueue) {
  const konto = s.graph?.account && accountKey(s.graph.account);
  laden(konto);
  if (!konto) return;
  if (aktiv && (aktiv.konto !== konto || aktiv.queue !== queue)) hinweiseTrennen(aktiv.konto);
  aktiv = { konto, queue };
  verloren = konten.get(konto) ?? new Map();
  konten.set(konto, verloren);
  wechselt = true;
  // Ein frischer Stand ist vor dem ersten Abruf noch leer, kein Beleg für eine Löschung.
  if (s.graph?.lastSync || s.me) hinweiseNeuBewerten(s, queue);
  for (const [key, v] of verloren) zeigeVerloren(key, v, queue);
  for (const o of queue.ops) if (o.paused === "denied") zeigeGeparkt(s, `auftrag:${zielVon(s, o).bereich}:zugriff`, o, o.error ?? "", queue);
  for (const o of queue.ops) if (typeof o.data?.[ORDNER_FEHLT_KEY] === "string") meldeProjektordnerFehlt(s, o.data[ORDNER_FEHLT_KEY], o, queue);
  wechselt = false;
  if (watching) return;
  watching = true;
  // ausgeblendet bzw. behoben: nicht mehr merken
  onHinweise(() => {
    if (wechselt) return;
    const da = new Set(getHinweise().map((h) => h.key));
    let changed = false;
    for (const key of [...verloren.keys()]) if (!da.has(key)) (verloren.delete(key), (changed = true));
    if (changed) speichern();
  });
}

/** Nur für Tests */
export function resetAuftragHinweise() {
  konten.clear();
  aktiv = undefined;
  sitzung++;
  verloren = new Map();
  geparkt.clear();
  ordnerFehlt.clear();
  geloeschtGezeigt.clear();
  anbindung = null;
  restored = false;
}
