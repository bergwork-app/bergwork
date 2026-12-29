// Ausführung der Automationen auf diesem Gerät (Modell: domain/automations.ts, Sandbox: sandbox.ts).
//
// - Mit wessen Konto (B1, 22.11.2026, wie Power Automate: ein geteilter Ablauf läuft mit der Verbindung dessen, der ihn
//   freigegeben hat): persönliche Automationen auf jedem eigenen Gerät. Geteilte (Unternehmen, Vorlage, Projekt) nur
//   mit einer eigenen Freigabe genau dieser Fassung in der eigenen einstellungen.json (`runsHere`) – Zeitpläne und
//   Ereignisse an Projekten, Aufgaben und Dateien nur auf den Geräten der freigebenden Person (auch für das, was
//   Kollegen tun: `scanShared`), Mails je Postfach mit der Freigabe des Inhabers, Läufe von Hand nach eigener Freigabe
//   (Unternehmen/Vorlage: eine Rückfrage beim ersten Mal). Sperren „welches Gerät“ liegen im eigenen App-Ordner.
// - Ereignisse: aus eigenen Änderungen auf diesem Gerät (Oberfläche, Schnittstelle, andere Automationen – höchstens
//   drei Stufen tief), aus Änderungen anderer (nur bei der freigebenden Person) und aus neuen Mails in den eigenen
//   Postfächern.
// - Jeder Aufruf geht durch `execute` (wie REST/MCP): Rechte, erlaubte Operationen, Microsoft-Berechtigungen. Jede
//   Änderung ist ein Rückgängig-Schritt; der Lauf merkt sich alle Gegenänderungen („Lauf rückgängig“).
// - Probelauf: dieselbe Ausführung auf einer Kopie des Zustands; nichts wird übernommen.

import type { FileNode, ID, State } from "../../domain/types";
import { applyExternal, getState, letzterSchritt, mutate, obenAuf, mutateSplit, onStateChange, persistNow, revertSteps, type ChangeSource, type SchrittMarke } from "../../store/store";
import { ablageSchutz, angelegteKnoten } from "../../domain/ablage-schutz";
import { applyPatches, diff, produce, type Patch } from "../../store/patches";
import { toast, openDialog } from "../../store/ui";
import { navigate } from "../../store/nav";
import { childrenOf } from "../../domain/files";
import { platform } from "../../platform";
import { uid } from "../../domain/id";
import { hasRight } from "../../domain/onboarding";
import { projectDetail, projectSummary, taskView, mailView } from "../../domain/api-views";
import { statePathOf } from "./paths";
import {
  addRun,
  allAutomations,
  activeSomewhere,
  adoptAttachmentRule,
  appliesTo,
  approvalOf,
  approveAutomation,
  approveForMe,
  approvedByMe,
  approvedBySelf,
  runsHere,
  waitingReason,
  myApprovalOf,
  fingerprint,
  stableJson,
  mayEditAutomations,
  backgroundWanted,
  projectsOf,
  effectiveEntry,
  codeHash,
  describeTrigger,
  detectEvents,
  jetztGeteilt,
  legtMailsAb,
  fileFilterMatches,
  findAutomation,
  isActive,
  markRunUndone,
  manifestProblems,
  needsApproval,
  nextRun,
  runsOf,
  saveAutomation,
  settingValues,
  runValues,
  recordValueApprovals,
  approveValues,
  contextValues,
  needsProject,
  projectMissing,
  haltOf,
  haltsOf,
  haltAfterFailure,
  repeatsLastError,
  clearHalt,
  README_MAX,
  type AutomationDef,
  type AutomationEntry,
  type AutomationEvent,
  type AutomationManifest,
  type AutomationRun,
  type AutomationScope,
  type DetectedEvent,
  triggerChangeProblem,
  triggerOf,
} from "../../domain/automations";
import { fmtDate } from "../../domain/dates";
import { execute, missingScopes, opByName, opPermission, OPS, type ApiClient, type OpContext } from "../api/ops";
import { grants, missingAccess, netAllowed } from "../../domain/permissions";
import { LIMITS, readManifest, runCode } from "./sandbox";
import { pumpMail, runQueuedMail, type CatchUpDeps } from "./catchup";
import { EARLY_MAX, takeEarly, type EarlyTake } from "./early";
import { addedEvents, explorerEvents, type ExplorerDeps } from "./explorer";
import { endLive, getActivity, setActivity, startLive, updateLive } from "../../store/automation-activity";
import { vorWiederherstellung, AVALANCHE, beginInflight, catchUpKey, cursorKey, cursorOf, sentLane, decideCatchUp, decideHeld, enqueueEvents, eventKey, dueNow, endInflight, finishEvent, GONE_TRIES, heldGroups, inflightOf, isDone, patchCursor, retryLater, type QueuedEvent } from "../../domain/automation-backlog";
import { markResumed } from "../../domain/resume";
import { myMailboxIds } from "../../domain/selectors";
import { roleFolderId } from "../../domain/folder-roles";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation, roleTokenNames } from "../../domain/workspace";
import { nichtVonSelbst } from "../../domain/mail-share";
import { relSegments } from "../../platform/localfs";
import { adoptFetchedMail } from "../../graph/map";
import type { GraphTransport } from "../../graph/types";
import { mitQuelle } from "../../graph/quelle";
import { inLang, t } from "../../i18n";
import { losslessText } from "../../domain/stored-content";
import { toBase64 } from "../../domain/text-encoding";
import { appLog, kurz } from "../../platform/applog";
import { builtins, ownReadme, previousLang, readmeOf, trustedBuiltin } from "./builtins";
import { reachKeysOf, valuesWaiting } from "./values";
import { OWN_LOCKS, SCAN_MAX_MS, sweepLocks, type SweepResult } from "./sperren";

export { trustedBuiltin };
export { mayApproveValues, reachKeysOf, valuesWaiting } from "./values";
import { confirmAction } from "../../store/ui";

/** Operationen, die Automationen nicht aufrufen (keine Automation startet oder ändert Automationen) */
const BLOCKED = (name: string) => name.startsWith("automation");
export const automationOps = () => OPS.filter((o) => !BLOCKED(o.name)).map((o) => o.name);

const MAX_DEPTH = 3;
const MAX_UNDO_BYTES = 1_000_000;

// ---------------------------------------------------------------- Berechtigungen

let grantedScopes: () => string[] | null = () => null;
// still: Anbindung nachladen: scheitert es, meldet der Start „Microsoft-Anbindung“
void import("../../graph/boot").then((m) => (grantedScopes = () => m.graphSync()?.status().account?.scopes ?? null)).catch(() => undefined);
export const granted = () => grantedScopes();

/** Operationen, die der Code aufruft (`bw.name(` bzw. `bw.call("name"`) */
export function usedOps(code: string): string[] {
  const names = new Set<string>();
  for (const m of code.matchAll(/\bbw\s*\.\s*([a-z][a-z0-9_]*)\s*\(/g)) names.add(m[1]!);
  for (const m of code.matchAll(/\bbw\s*\.\s*call\s*\(\s*["'`]([a-z][a-z0-9_]*)["'`]/g)) names.add(m[1]!);
  return [...names].filter((n) => !!opByName(n)).sort();
}

/**
 * Kann dieser Code andere erreichen (Mail, Teams-Nachricht, Netz)? Berechnete Namen zählen als ja. Termine und Zuweisungen
 * nicht: dort fragt der Abgleich ohnehin vor jeder Einladung (graph/sync.ts `holdAussen`)
 */
export function wirktNachAussen(code: string): boolean {
  if (/\bbw\s*\.\s*http\s*\(|\bbw\s*\[|\bbw\s*\.\s*call\s*\(\s*[^"'`\s]/.test(code)) return true;
  return usedOps(code).some((n) => !!opByName(n)?.aussen);
}

/** Fehlende Microsoft-Berechtigungen für das, was die Automation aufruft bzw. darf */
export function missingFor(def: AutomationDef, scopes = granted()): string[] {
  const granted = def.manifest.permissions;
  const ops = OPS.filter((o) => usedOps(def.code).includes(o.name) || (granted && grants(granted, { permission: opPermission(o) })));
  return [...new Set(ops.flatMap((o) => missingScopes(o, scopes)))];
}

// ---------------------------------------------------------------- Wer führt aus (B1)


/** Wartende Werte für mich freigeben (nur wer die Automation selbst freigegeben hat bzw. persönliche) */
export function approveValuesMine(id: ID) {
  const e = findAutomation(getState(), id);
  if (!e) return;
  mutate(t("automations.valuesApproved", { name: e.def.manifest.name }), (d) => approveValues(d, id));
  publishProblems();
}


/**
 * Neue mitgelieferte Fassung für unverändert installierte frühere (z. B. „Mailanhänge ablegen“ 1.0.0 → 1.1.0 mit „Mail
 * selbst als .eml mitablegen“): Code und Kopf ersetzt, Werte, Auslöser, an/aus und Abweichungen der Vorlagen und
 * Projekte bleiben, neue Einstellungen gelten mit ihrer Vorgabe. Wie `refreshBuiltinApprovals` nur auf dem Gerät der
 * Person, die freigegeben hat (persönliche: der eigenen), und nur, wenn der Code wörtlich eine frühere mitgelieferte
 * Fassung ist – geänderter Code bleibt, wie er ist. Danach gilt die Freigabe für die neue Fassung (mitgeliefert).
 */
let upgrading = false;
export async function upgradeBuiltins(): Promise<number> {
  if (upgrading) return 0;
  upgrading = true;
  try {
    const s = getState();
    const list = builtins();
    const todo: { id: ID; from: string; code: string }[] = [];
    for (const e of allAutomations(s)) {
      const b = e.def.builtin ? list.find((x) => x.key === e.def.builtin) : undefined;
      if (!b?.previous || e.def.code === b.code()) continue;
      if (e.scope !== "personal" && !approvedBySelf(s, e.def)) continue;
      const lang = previousLang(b, e.def.code);
      if (lang) todo.push({ id: e.def.id, from: e.def.code, code: inLang(lang, () => b.code()) });
    }
    if (!todo.length) return 0;
    const manifests = new Map<ID, AutomationManifest>();
    for (const x of todo) manifests.set(x.id, (await readManifest(x.code)).manifest as AutomationManifest);
    let n = 0;
    const now = new Date();
    store("", (d) => {
      for (const x of todo) {
        const e = findAutomation(d, x.id);
        // inzwischen von jemandem geändert: nicht anfassen
        if (!e || e.def.code !== x.from) continue;
        const manifest = manifests.get(x.id)!;
        const values = Object.fromEntries(Object.entries(e.def.values ?? {}).filter(([k]) => k in (manifest.settings ?? {})));
        const def: AutomationDef = { ...e.def, code: x.code, manifest, updatedAt: now.toISOString() };
        if (Object.keys(values).length) def.values = values;
        else delete def.values;
        if (def.trigger && triggerChangeProblem(manifest, def.trigger)) delete def.trigger;
        saveAutomation(d, e.scope, def, e.ownerId);
        if (e.scope !== "personal") approveAutomation(d, x.id, now);
        n += 1;
      }
    });
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (n) console.info(`Automationen: ${n} mitgelieferte auf die neue Fassung gehoben`);
    return n;
  } catch (error) {
    // z. B. QuickJS nicht ladbar: frühere Fassung läuft weiter (zählt als mitgeliefert), nächster Start versucht es neu
    console.warn("Automationen: neue mitgelieferte Fassung", error);
    return 0;
  } finally {
    upgrading = false;
  }
}

/** Gibt es installierte frühere mitgelieferte Fassungen, die ich anheben darf? (billig, vor `upgradeBuiltins`) */
function upgradeDue(s: State): boolean {
  return allAutomations(s).some((e) => {
    if (!e.def.builtin || (e.scope !== "personal" && !approvedBySelf(s, e.def))) return false;
    const b = builtins().find((x) => x.key === e.def.builtin);
    return !!b?.previous && e.def.code !== b.code() && !!previousLang(b, e.def.code);
  });
}

const isMailEvent = (trigger: string) => trigger === "mail.received" || trigger === "mail.assigned";
/** Mails: je Postfach mit der Freigabe des Inhabers; alles andere im Hintergrund nur bei der freigebenden Person */
const howFor = (trigger: string): "background" | "mine" => (isMailEvent(trigger) ? "mine" : "background");

/** Läuft sie auf diesem Gerät mit meinem Konto (Hintergrund bzw. Mails/von Hand)? */
export const runsHereNow = (s: State, e: AutomationEntry, how: "background" | "mine") => runsHere(s, e, how, trustedBuiltin(e.def));

/**
 * Warum sie nicht läuft (⚡-Menü, Liste): Freigabe fehlt/geändert, Konto weg, meine eigene Freigabe fehlt, oder sie
 * braucht ein Projekt und steht auf einer Ebene ohne (#190)
 */
export function waitingOf(s: State, e: AutomationEntry): "approval" | "changed" | "gone" | "mine" | "project" | null {
  const why = waitingReason(s, e, trustedBuiltin(e.def));
  if (why) return why;
  if (e.def.enabled && projectMissing(e)) return "project";
  if (e.scope === "personal" || !e.def.enabled) return null;
  // Mails meiner Postfächer: wartet auf meine eigene Freigabe (Rückfrage beim ersten Mal)
  const tr = triggerOf(e.def);
  if ("event" in tr && isMailEvent(tr.event) && !runsHereNow(s, e, "mine")) return "mine";
  return null;
}

// ---------------------------------------------------------------- Sicht für Schnittstelle und Popup

export function automationView(s: State, id: ID) {
  const e = findAutomation(s, id);
  if (!e) return null;
  const { def, scope } = e;
  const last = runsOf(s, id)[0];
  const trigger = triggerOf(def);
  const next = "schedule" in trigger ? nextRun(trigger.schedule, new Date()) : null;
  return {
    id: def.id,
    name: def.manifest.name,
    description: def.manifest.description ?? "",
    readme: readmeOf(def),
    scope,
    ...(e.ownerId ? { ownerId: e.ownerId, ownerName: e.scope === "template" ? (s.templates.find((x) => x.id === e.ownerId)?.name ?? "") : (s.projects.find((x) => x.id === e.ownerId)?.name ?? "") } : {}),
    projects: scope === "personal" ? null : projectsOf(s, e).length,
    approvedBy: approvalOf(s, def, e)?.name ?? null,
    approvedByMe: scope === "personal" || approvedByMe(s, def) || trustedBuiltin(def),
    waiting: waitingOf(s, e),
    halted: haltsOf(s, def)[0] ?? null,
    heldFiles: heldGroups(s).filter((g) => g.automationId === def.id).map((g) => ({ group: g.group, count: g.count, at: g.at })),
    enabled: def.enabled,
    active: isActive(e),
    needsApproval: needsApproval(e),
    trigger,
    triggerText: describeTrigger(trigger),
    nextRun: next?.toISOString() ?? null,
    packageId: def.manifest.id ?? null,
    version: def.manifest.version ?? null,
    publisher: def.manifest.publisher ?? null,
    permissions: def.manifest.permissions ?? null,
    uses: usedOps(def.code),
    missingPermissions: missingFor(def),
    settings: def.manifest.settings ?? {},
    values: settingValues(def),
    valuesWaiting: valuesWaiting(s, e, null).keys,
    lastRun: last ? { at: last.at, status: last.status, error: last.error } : null,
    updatedAt: def.updatedAt,
  };
}

export const automationsView = (s: State) => allAutomations(s).map((e) => automationView(s, e.def.id));

// ---------------------------------------------------------------- Speichern aus Code

export interface SaveInput {
  id?: ID;
  code: string;
  scope: AutomationScope;
  /** Vorlage bzw. Projekt (bei `scope` template/project) */
  ownerId?: ID;
  enabled: boolean;
  values?: AutomationDef["values"];
  builtin?: string;
  /** README (Markdown); fehlt = die bisherige bleibt, leer = keine eigene. Zählt nicht zum Fingerabdruck. */
  readme?: string;
  label?: (label: string) => string;
}

/** Code prüfen (Kopf, Funktion), speichern; Unternehmen/Vorlage mit Recht „Vorlagen bearbeiten“, Projekt Team/Verwaltung; Speichern = Freigabe */
export async function saveFromCode(input: SaveInput): Promise<{ def: AutomationDef } | { problems: string[] }> {
  let info: Awaited<ReturnType<typeof readManifest>>;
  try {
    info = await readManifest(input.code);
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)] };
  }
  const problems = manifestProblems(info.manifest);
  if (!info.hasDefault) problems.push(t("automations.noDefault"));
  if (input.readme && input.readme.length > README_MAX) problems.push(t("automations.readmeTooLong", { max: README_MAX }));
  if (problems.length) return { problems };
  const s = getState();
  if ((input.scope === "template" || input.scope === "project") && !input.ownerId) return { problems: [t("automations.noOwner")] };
  if (!mayEditAutomations(s, input.scope, input.ownerId)) return { problems: [input.scope === "project" ? t("automations.noProjectRight") : t("automations.noCompanyRight")] };
  const meta = info.manifest as AutomationManifest;
  // braucht ein Projekt, Ebene und Auslöser bringen keins: hier nicht anbieten (#190)
  if (projectMissing({ scope: input.scope, def: { manifest: meta } })) return { problems: [t("automations.needsProjectLevel")] };
  // gleiche Paket-ID (manifest.id) = dieselbe Automation: neue Fassung ersetzt die alte (wie ein App-Update)
  const existing = input.id ? findAutomation(s, input.id)?.def : meta.id ? findAutomation(s, meta.id)?.def : undefined;
  const now = new Date().toISOString();
  const keep = Object.fromEntries(Object.entries(input.values ?? existing?.values ?? {}).filter(([k]) => k in (meta.settings ?? {})));
  // geänderter Auslöser bleibt, solange die neue Fassung ihn noch erlaubt
  const trigger = existing?.trigger && !triggerChangeProblem(meta, existing.trigger) ? existing.trigger : undefined;
  const def: AutomationDef = {
    id: existing?.id ?? input.id ?? meta.id ?? uid("auto"),
    code: input.code,
    manifest: meta,
    enabled: input.enabled,
    ...(Object.keys(keep).length ? { values: keep } : {}),
    ...(trigger ? { trigger } : {}),
    createdBy: existing?.createdBy ?? s.me,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(input.builtin ?? existing?.builtin ? { builtin: input.builtin ?? existing?.builtin } : {}),
  };
  const readme = input.readme !== undefined ? ownReadme(def.builtin, input.readme) : existing?.readme;
  if (readme) def.readme = readme;
  const label = t("automations.saved", { name: meta.name });
  mutate(input.label ? input.label(label) : label, (d) => {
    saveAutomation(d, input.scope, def, input.ownerId);
    // Unternehmen, Vorlage, Projekt: wer speichern darf, gibt diese Fassung damit frei – samt den Werten im Formular
    if (input.scope !== "personal") approveAutomation(d, def.id, undefined, "own");
  });
  return { def: findAutomation(getState(), def.id)!.def };
}

// ---------------------------------------------------------------- Ausführen

export type RunTarget = { kind: "project" | "mail" | "file" | "task"; id: ID };

let depth = 0;
let suppress = 0;

/**
 * Zuordnen und Ablegen in einem Strg Z (#407): Rückgängig-Schritt der Änderung, die ein „zugeordnet“-Ereignis auslöste
 * (je Ereignis-Schlüssel). Der Lauf hängt seine Änderungen an diesen Schritt, solange er noch der oberste ist.
 */
const folgen = new Map<string, SchrittMarke>();
const FOLGEN_MAX = 200;
/** Angelegte Dateien aller Läufe, die an denselben Schritt anhängen (ein Schutz für alle, domain/ablage-schutz.ts) */
const ablagen = new WeakMap<SchrittMarke, { angelegt: FileNode[]; schutz: ReturnType<typeof ablageSchutz> }>();
const ablageFuer = (marke: SchrittMarke) => {
  let a = ablagen.get(marke);
  if (!a) {
    const angelegt: FileNode[] = [];
    ablagen.set(marke, (a = { angelegt, schutz: ablageSchutz(angelegt) }));
  }
  return a;
};
let queue: Promise<unknown> = Promise.resolve();

function payload(s: State, kind: RunTarget["kind"], id: ID): { data: Record<string, unknown>; subject?: string } {
  if (kind === "project") {
    const p = s.projects.find((x) => x.id === id);
    return p ? { data: { project: projectDetail(s, p) }, subject: projectSummary(s, p).title } : { data: {} };
  }
  if (kind === "task") {
    const task = s.tasks.find((x) => x.id === id);
    const p = task && s.projects.find((x) => x.id === task.projectId);
    return task ? { data: { task: taskView(s, task), ...(p ? { project: projectSummary(s, p) } : {}) }, subject: task.title } : { data: {} };
  }
  if (kind === "mail") {
    const m = s.mails.find((x) => x.id === id);
    const pid = m && s.conversations[m.conversationId];
    const p = pid ? s.projects.find((x) => x.id === pid) : undefined;
    return m ? { data: { mail: mailView(s, m, true), ...(p ? { project: projectSummary(s, p) } : {}) }, subject: m.subject } : { data: {} };
  }
  const f = s.files.find((x) => x.id === id);
  if (!f) return { data: {} };
  const root = s.fileRoots.find((r) => r.id === f.rootId);
  const p = root?.projectId ? s.projects.find((x) => x.id === root.projectId) : undefined;
  return {
    data: {
      file: { id: f.id, name: f.name, path: statePathOf(s, f.id), size: f.size ?? 0, mime: f.mime, projectId: root?.projectId, area: root?.kind === "project" ? undefined : root?.kind },
      ...(p ? { project: projectSummary(s, p) } : {}),
    },
    subject: f.name,
  };
}

const KIND_OF: Record<AutomationEvent, RunTarget["kind"]> = { "project.created": "project", "task.created": "task", "task.completed": "task", "file.created": "file", "mail.received": "mail", "mail.assigned": "mail" };

/** Projekt, um das es bei einem Ziel geht (Projekt, Aufgabe, Mail der Konversation, Datei der Projektablage) */
export function projectOfTarget(s: State, target?: RunTarget): ID | null {
  if (!target) return null;
  if (target.kind === "project") return target.id;
  if (target.kind === "task") return s.tasks.find((x) => x.id === target.id)?.projectId ?? null;
  if (target.kind === "mail") {
    const m = s.mails.find((x) => x.id === target.id);
    return (m && s.conversations[m.conversationId]) || null;
  }
  const f = s.files.find((x) => x.id === target.id);
  return (f && s.fileRoots.find((r) => r.id === f.rootId)?.projectId) || null;
}

/** Was für dieses Ziel gilt (Vorlage/Projekt nur in ihren Projekten; Werte, An/Aus, Auslöser geerbt); null = gilt hier nicht */
export function forTarget(s: State, entry: AutomationEntry, target?: RunTarget): AutomationEntry | null {
  const projectId = projectOfTarget(s, target);
  if (!appliesTo(s, entry, projectId)) return null;
  return effectiveEntry(s, entry, projectId ? { kind: "project", id: projectId } : null);
}

interface RunOptions {
  trigger: string;
  target?: RunTarget;
  preview?: boolean;
  /** wer ausgelöst hat (z. B. Name des Schnittstellen-Zugangs) */
  via?: string;
  /** Stufe der Kette (Ereignis aus einer Automation) */
  depth?: number;
  quiet?: boolean;
  /** mit wessen Freigabe (`runsHere`): Hintergrund nur bei der freigebenden Person, Mails/von Hand mit eigener */
  how?: "background" | "mine";
  /** kommt in dieselbe Änderung wie Lauf und Protokoll (Warteschlange: Ereignis erledigt) */
  alsoCommit?: (d: State) => void;
  /** Lauf-ID vorab vergeben (`runDurable`: vor dem Start gespeichert, nach einem Absturz dieselbe) */
  runId?: ID;
  /** Wiederholung nach einem Absturz: Dateien/Ordner übernehmen statt doppelt anlegen (domain/resume.ts) */
  resume?: boolean;
  /** von der Person gestartet (Jetzt ausführen, Erneut ausführen): jeder Fehler meldet sich */
  byUser?: boolean;
  /** Wann das Ereignis geschah (#402: vor einem Wiederherstellen → nachfragen); `frei`: Entscheidung ist gefallen */
  von?: string;
  frei?: boolean;
  /** mit `resume`: auch nicht prüfbare Aufrufe ausführen (die Person hat „Erneut ausführen“ gewählt) */
  allowUnchecked?: boolean;
  /** Rückgängig-Schritt des Auslösers (#407): noch oberster Schritt → die Änderungen des Laufs kommen hinein */
  folgtAuf?: SchrittMarke;
}

/** Eine Automation ausführen (nacheinander, nie zwei gleichzeitig) */
export function runAutomation(entry: AutomationEntry, options: RunOptions): Promise<AutomationRun> {
  const job = queue.then(() => runNow(entry, options));
  // still: Fehler eines Laufs meldet runNow selbst (⚡-Menü); die Kette darf nicht abreißen
  queue = job.catch(() => undefined);
  return job;
}

const declared = new Map<string, string>();

/** Manifest, wie es im Code steht (JSON, Schlüssel sortiert); je Code einmal gelesen (Nachholen: tausende Läufe) */
async function declaredManifest(code: string): Promise<string> {
  let out = declared.get(code);
  if (out === undefined) {
    out = stableJson((await readManifest(code)).manifest);
    if (declared.size > 100) declared.clear();
    declared.set(code, out);
  }
  return out;
}

/**
 * Werte eines Laufs mit meinem Konto (#354): die gespeicherte Automation mit den Abweichungen des Projekts, weit wirkende
 * Werte wie von mir freigegeben. Was wartet bzw. ungültig ist, steht im Protokoll des Laufs.
 */
function effectiveValues(s: State, entry: AutomationEntry, projectId: ID | null, run: AutomationRun): Record<string, string | number | boolean> {
  const base = findAutomation(s, entry.def.id);
  // nicht (mehr) gespeichert: weit wirkende Werte nur aus dem Code (nichts ist freigegeben)
  const r = base ? runValues(s, base, projectId ? { kind: "project", id: projectId } : null, myApprovalOf(s, entry.def.id)?.values, reachKeysOf(base.def)) : runValues(s, entry, null, {}, reachKeysOf(entry.def));
  if (r.pending.length) run.logs.push(t("automations.valuePendingLog", { keys: r.pending.join(", ") }));
  if (r.invalid.length) run.logs.push(t("automations.valueInvalidLog", { keys: r.invalid.join(", ") }));
  return r.values;
}

/** Abgelehnt, ohne Code auszuführen (steht im Protokoll, damit es sichtbar bleibt) */
function refused(entry: AutomationEntry, options: RunOptions, error: string): AutomationRun {
  const run: AutomationRun = { id: options.runId ?? uid("run"), automationId: entry.def.id, name: entry.def.manifest.name, scope: entry.scope, trigger: options.preview ? "preview" : options.trigger, at: new Date().toISOString(), ms: 0, status: "error", calls: [], logs: [], error };
  if (!options.preview) {
    store("", (d) => addRun(d, run));
    protokolliere(run, !options.byUser && repeatsLastError(getState(), run));
  }
  return run;
}

async function runNow(entry: AutomationEntry, options: RunOptions): Promise<AutomationRun> {
  const { def, scope } = entry;
  const started = Date.now();
  const s0 = getState();
  const event = options.target ? payload(s0, options.target.kind, options.target.id) : { data: {} };
  const run: AutomationRun = {
    id: options.runId ?? uid("run"),
    automationId: def.id,
    name: def.manifest.name,
    scope,
    trigger: options.preview ? "preview" : options.trigger,
    ...(event.subject ? { subject: event.subject } : {}),
    ...(projectOfTarget(s0, options.target) ? { projectId: projectOfTarget(s0, options.target)! } : {}),
    ...(options.target ? { target: { kind: options.target.kind, id: options.target.id } } : {}),
    at: new Date(started).toISOString(),
    ms: 0,
    status: options.preview ? "preview" : "ok",
    calls: [],
    logs: options.via ? [t("automations.startedBy", { name: options.via })] : [],
  };
  const trusted = trustedBuiltin(def);
  const mine = runsHere(s0, entry, options.how ?? "mine", trusted);
  const projectId = projectOfTarget(s0, options.target);
  // braucht ein Projekt (Kontextvariable `required`), dieser Lauf hat keins: Code läuft nicht (#190)
  if (needsProject(def.manifest) && !projectId) return refused(entry, options, t("automations.needsProjectRun"));
  // Eine Stelle für alle Wege (Ereignis, Zeitplan, Nachholen, Rechtsklick, Schnittstelle): fremde Fassungen laufen nie mit
  // meinem Konto. Probelauf geht auch ohne eigene Freigabe (zum Prüfen vor dem Freigeben), dann ohne Netz.
  if (!options.preview && !mine) return refused(entry, options, t("automations.notApprovedByMe"));
  // Rechte nur so, wie sie im Code stehen: ein von Hand geändertes Manifest in einer geteilten Datei zählt nicht
  try {
    if ((await declaredManifest(def.code)) !== stableJson(def.manifest)) return refused(entry, options, t("automations.manifestMismatch"));
  } catch (error) {
    return refused(entry, options, error instanceof Error ? error.message : String(error));
  }
  const netOk = !options.preview || mine;
  const undo: Patch[][] = [];
  let sim: State | null = options.preview ? s0 : null;
  let lastLabel: string | undefined;
  // Änderungen eines Laufs werden gesammelt und am Ende mit Protokoll und Warteschlange in EINER Änderung geschrieben:
  // jede eigene Änderung kostet ein Neuzeichnen samt Beobachtern (Mail zuordnen 0.1.16: vier statt einer, ab dem
  // zweiten Zuordnen ~280 statt ~140 ms; interne Notiz measurement-mail-assign-0116). Vor Platten-Zugriffen
  // (`ctx.files`) wird geschrieben, damit der Dateiabgleich die neuen Knoten schon kennt.
  let staged: State | null = null;
  let stagedFrom: State | null = null;
  let stagedLabel: string | undefined;
  let eigeneAblage: ReturnType<typeof ablageFuer> | undefined;
  /** angelegt von diesem Lauf (für „Lauf rückgängig“ mit Schutz) */
  const laufAngelegt: FileNode[] = [];
  const flush = (untracked?: (d: State, undo: Patch[]) => void) => {
    const forward = staged && stagedFrom && staged !== stagedFrom ? diff(stagedFrom, staged) : [];
    const label = stagedLabel ?? def.manifest.name;
    // Wiederholung nach Absturz: neu angelegte Knoten für die Abgleiche merken (vorhandene gleiche Datei übernehmen)
    if (options.resume && forward.length && staged && stagedFrom) {
      const had = new Set((stagedFrom as State).files.map((f) => f.id));
      markResumed((staged as State).files.filter((f) => !had.has(f.id)).map((f) => f.id));
    }
    staged = stagedFrom = null;
    stagedLabel = undefined;
    if (!forward.length && !untracked) return;
    // eigene Änderungen lösen Ketten-Ereignisse aus (Stufe +1), reines Protokoll nicht
    if (forward.length) depth = (options.depth ?? 0) + 1;
    else suppress++;
    try {
      // an den Schritt des Auslösers nur, solange er oben liegt (sonst eigener Schritt, eigener Schutz)
      const marke = options.folgtAuf && obenAuf(options.folgtAuf) ? options.folgtAuf : undefined;
      const ablage = marke ? ablageFuer(marke) : (eigeneAblage ??= ablageFuer({}));
      const neu = angelegteKnoten(forward);
      ablage.angelegt.push(...neu);
      laufAngelegt.push(...neu);
      const patches = mutateSplit(label, (d) => void (forward.length && applyPatches(d, forward)), (d, p) => untracked?.(d, p), { folgtAuf: marke, schutz: ablage.schutz });
      if (patches.length) undo.push(patches);
    } finally {
      if (forward.length) depth = 0;
      else suppress--;
    }
  };
  const files = platform.files;
  const client: ApiClient = { id: `automation:${def.id}`, name: def.manifest.name, scopes: ["read", "write"], confirm: "none" };
  const ctx: OpContext = {
    client,
    state: () => sim ?? staged ?? getState(),
    mutate: (label, fn) => {
      lastLabel = label;
      if (sim) {
        sim = produce(sim, fn).next as State;
        return;
      }
      if (!staged) {
        stagedFrom = staged = getState();
        stagedLabel = label;
      }
      staged = produce(staged, fn).next as State;
    },
    confirm: async () => true,
    ...(options.resume ? { resume: true } : {}),
    flush: () => flush(),
    files: files && new Proxy(files, { get: (target, key) => {
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (...args: unknown[]) => (flush(), (value as (...a: unknown[]) => unknown).apply(target, args)) : value;
    } }),
    now: () => new Date(),
    granted,
    permits: (needs) => {
      const blocked = needs.filter((n) => n.permission.startsWith("automations."));
      if (blocked.length) return blocked.map((n) => n.permission);
      return def.manifest.permissions ? missingAccess(def.manifest.permissions, needs) : [];
    },
  };
  const ctl = new AbortController();
  if (!options.preview) {
    controllers.set(run.id, ctl);
    startLive({ id: run.id, automationId: def.id, name: def.manifest.name, subject: event.subject, startedAt: started, kind: "run" });
  }
  const host = {
    signal: ctl.signal,
    ops: automationOps(),
    log: (line: string) => {
      if (run.logs.length < LIMITS.logLines) run.logs.push(line.slice(0, 2000));
    },
    notify: (text: string, options: unknown) => {
      run.notice = noticeOf(getState(), text, options);
      if (run.logs.length < LIMITS.logLines) run.logs.push(t("automations.noticeLog", { text: run.notice.text }));
    },
    call: async (name: string, args: unknown) => {
      if (run.calls.length >= LIMITS.calls) throw new Error(t("automations.tooManyCalls", { n: LIMITS.calls }));
      // Wiederholung nach Absturz: was sich nicht prüfen lässt, nie blind ein zweites Mal (`resumable` prüft vorab)
      if (options.resume && !options.allowUnchecked && !checkable(name)) {
        run.interrupted = true;
        throw new Error(t("automations.interruptedUnchecked", { op: name }));
      }
      if (name === "bw.http") {
        const req = (args ?? {}) as HttpArgs;
        try {
          if (!netOk) throw new Error(t("automations.netDenied", { host: hostOf(req.url) }));
          const result = await httpCall(def, req, !!options.preview);
          run.calls.push({ op: `http ${(req.method ?? "GET").toUpperCase()} ${hostOf(req.url)}`, ok: true });
          return result;
        } catch (error) {
          run.calls.push({ op: `http ${hostOf(req.url)}`, ok: false, error: error instanceof Error ? error.message : String(error) });
          throw error;
        }
      }
      const op = opByName(name);
      if (!op || BLOCKED(name)) throw new Error(t("automations.unknownOp", { name }));
      lastLabel = undefined;
      try {
        const result = await execute(ctx, op, (args ?? {}) as Record<string, unknown>);
        run.calls.push({ op: name, ok: true, ...(lastLabel ? { label: stripClient(lastLabel, client.name) } : {}) });
        // zuletzt getan, für die aufgeklappte Automation (nur bei neuem Text: kein Neuzeichnen je Aufruf)
        if (lastLabel && !options.preview) {
          const step = stripClient(lastLabel, client.name);
          if (getActivity().running.find((r) => r.id === run.id)?.step !== step) updateLive(run.id, { step });
        }
        // Ableitungen der Operation (Ablage: Ordner angelegt, Rolle gesetzt, `*`-Treffer) sichtbar im Protokoll
        const notes = (result as { notes?: unknown } | null)?.notes;
        if (Array.isArray(notes)) for (const n of notes) if (typeof n === "string" && !run.logs.includes(n) && run.logs.length < LIMITS.logLines) run.logs.push(n.slice(0, 2000));
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        run.calls.push({ op: name, ok: false, error: message });
        throw error;
      }
    },
  };
  try {
    // Kontextvariablen aus der Zuordnung: Projekt dieses Laufs bzw. null (über alle Projekte)
    // Werte, die über das Projekt hinaus wirken, nur wie freigegeben (mit meinem Konto: meine Freigabe); Pfade im
    // Projekt ohne `..`/Laufwerk (#354). Probelauf: wie eingestellt (ohne Netz, ohne Wirkung)
    const values = options.preview ? settingValues(def) : effectiveValues(s0, entry, projectId, run);
    const result = await runCode(def.code, { type: options.trigger, at: run.at, ...event.data }, { ...values, ...contextValues(def.manifest, projectId) }, host);
    if (result !== undefined && result !== null) run.logs.push(t("automations.result", { value: typeof result === "string" ? result : JSON.stringify(result) }).slice(0, 2000));
  } catch (error) {
    run.status = "error";
    run.error = ctl.signal.aborted ? t("automations.abortedRun") : error instanceof Error ? error.message : String(error);
  } finally {
    controllers.delete(run.id);
    endLive(run.id);
  }
  // nicht prüfbarer Aufruf in einer Wiederholung aufgehalten (auch wenn der Code den Fehler selbst abfängt): nachfragen
  if (run.interrupted && run.status !== "error") {
    run.status = "error";
    run.error = t("automations.interrupted");
  }
  run.ms = Date.now() - started;
  // Gesammeltes + Protokoll (+ Warteschlange) in einer Änderung
  flush((d, last) => {
    const steps = last.length ? [...undo, last] : undo;
    // als eigene Kopie ablegen: Patches teilen sonst Objekte mit dem Zustand (Listen, Einträge)
    const undoJson = steps.length ? JSON.stringify(steps) : "";
    if (undoJson && undoJson.length <= MAX_UNDO_BYTES) {
      run.undo = JSON.parse(undoJson) as Patch[][];
      // die letzte Änderung steht schon drin (vor `mutateSplit` gesammelt)
      if (laufAngelegt.length) run.angelegt = laufAngelegt.map(({ id, rootId, parentId, name, kind, createdAt, modifiedAt, modifiedBy }) => ({ id, rootId, parentId, name, kind, createdAt, modifiedAt, modifiedBy }));
    }
    addRun(d, run);
    options.alsoCommit?.(d);
  });
  // derselbe Fehler wie im Lauf davor: steht im Protokoll, aber kein neuer roter Hinweis (einmal melden, #190)
  const repeated = !options.preview && !options.byUser && repeatsLastError(getState(), run);
  if (!options.preview) protokolliere(run, ctl.signal.aborted || repeated);
  if (!options.quiet && !options.preview && !repeated) report(entry, run);
  if (run.status === "error" && !ctl.signal.aborted && !options.preview) pauseOnRepeatedErrors(entry, run);
  publishProblems();
  return run;
}

// ---------------------------------------------------------------- Netz (`bw.http`, §1f)

interface HttpArgs {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

const hostOf = (url: unknown) => {
  try {
    return new URL(String(url)).host;
  } catch {
    return String(url).slice(0, 80);
  }
};

/** Antwort wie auf dem Desktop (src-tauri/src/net.rs): Text nur, wenn verlustfrei UTF-8, sonst base64 – eine heruntergeladene
 * windows-1252-Datei käme sonst mit EF BF BD in `file_write` an */
export function httpBody(bytes: Uint8Array): { body: string; base64: boolean } {
  const text = losslessText(bytes);
  return text !== null ? { body: text, base64: false } : { body: toBase64(bytes), base64: true };
}

/** Eine Anfrage, nur zu Hosts aus `net:<host>` im Manifest; im Probelauf nur lesend (GET/HEAD) */
async function httpCall(def: AutomationDef, req: HttpArgs, preview: boolean) {
  const url = String(req.url ?? "");
  if (!netAllowed(def.manifest.permissions ?? [], url)) throw new Error(t("automations.netDenied", { host: hostOf(url) }));
  const method = (req.method ?? "GET").toUpperCase();
  if (preview && method !== "GET" && method !== "HEAD") return { status: 0, ok: false, headers: {}, text: "", preview: true };
  const body = req.body === undefined || req.body === null ? undefined : typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  const headers = Object.entries(req.headers ?? {}).map(([k, v]) => [k, String(v)] as [string, string]);
  if (body !== undefined && typeof req.body !== "string" && !headers.some(([k]) => k.toLowerCase() === "content-type")) headers.push(["content-type", "application/json"]);
  const res = platform.net
    ? await platform.net.fetch({ url, method, headers, body })
    : await fetch(url, { method, headers, body, redirect: "manual", credentials: "omit" }).then(async (r) => ({ status: r.status, headers: [...r.headers.entries()] as [string, string][], ...httpBody(new Uint8Array(await r.arrayBuffer())) }));
  return { status: res.status, ok: res.status >= 200 && res.status < 300, headers: Object.fromEntries(res.headers.map(([k, v]) => [k.toLowerCase(), v])), text: res.body, ...(res.base64 ? { base64: true } : {}) };
}

const controllers = new Map<ID, AbortController>();

/** Laufenden Lauf abbrechen (⚡-Menü); was er schon geändert hat, nimmt „Lauf rückgängig“ zurück */
export function abortRun(runId: ID) {
  controllers.get(runId)?.abort();
}

const stripClient = (label: string, client: string) => (label.endsWith(` (${client})`) ? label.slice(0, -client.length - 3) : label);

const NOTICE_MAX = 300;

/** `bw.notify(text, { level: "error", folder: { projectId?, area?, path } })` → Meldung des Laufs. Nur Text; der Ordner
 * zählt nur, wenn es ihn in einer Ablage gibt, die der Nutzer in der App sieht (öffnen = in der App hinspringen). */
export function noticeOf(s: State, text: string, options: unknown): NonNullable<AutomationRun["notice"]> {
  const o = (options && typeof options === "object" ? options : {}) as { level?: unknown; folder?: unknown };
  const clean = String(text).replace(/\s+/g, " ").trim();
  const notice: NonNullable<AutomationRun["notice"]> = { text: clean.length > NOTICE_MAX ? `${clean.slice(0, NOTICE_MAX - 1)}…` : clean };
  if (o.level === "error") notice.error = true;
  const folder = noticeFolder(s, typeof o.folder === "string" ? { path: o.folder } : o.folder);
  if (folder) notice.folder = folder;
  return notice;
}

function noticeFolder(s: State, raw: unknown): { rootId: ID; folderId: ID | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const f = raw as { projectId?: unknown; area?: unknown; path?: unknown };
  if (typeof f.path !== "string") return null;
  const root =
    typeof f.projectId === "string"
      ? s.fileRoots.find((r) => r.kind === "project" && r.projectId === f.projectId)
      : s.fileRoots.find((r) => (f.area === "personal" ? r.kind === "personal" && (!r.ownerId || r.ownerId === s.me) : r.kind === "company"));
  if (!root) return null;
  let folderId: ID | null = null;
  for (const part of f.path.replace(/\\/g, "/").split("/").filter((x) => x && x !== ".")) {
    const next: FileNode | undefined = childrenOf(s, root.id, folderId).find((n) => n.kind === "folder" && !n.trashedAt && n.name.toLowerCase() === part.toLowerCase());
    if (!next) return null;
    folderId = next.id;
  }
  const node = folderId ? s.files.find((n) => n.id === folderId) : undefined;
  return { rootId: node?.rootId ?? root.id, folderId };
}

function openNoticeFolder(folder: { rootId: ID; folderId: ID | null }) {
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === folder.rootId);
  if (!root) return;
  const item = folder.folderId ?? undefined;
  if (root.projectId) navigate({ projectId: root.projectId, tab: "files", item });
  else navigate({ scope: root.kind === "personal" ? "personal" : "company", tab: "files", item });
}

/**
 * Jeder Lauf steht im Protokoll (Rückmeldung 24.11.2026: .eml nicht abgelegt, im Protokoll keine einzige Zeile): Ziel, Aufrufe,
 * Ergebnis. Ein Abbruch (Fehler) kommt zusätzlich als Hinweis mit „Erneut ausführen“ (`rerunFailed`), auch wenn der Lauf
 * still lief (Nachholen, Hintergrund). `ohneHinweis`: Unterbrochen/Abgebrochen hat seinen eigenen Hinweis bzw. war gewollt.
 */
export function protokolliere(run: AutomationRun, ohneHinweis = false) {
  // i18n-ignore-start (Protokoll, nicht für Nutzer)
  const calls = run.calls.map((c) => `${c.op}${c.ok ? "" : "✗"}`).join(",") || "keine Aufrufe";
  const ziel = run.target ? `${run.target.kind} ${kurz(run.target.id)}` : "ohne Ziel";
  // i18n-ignore-end
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (run.status !== "error") return void appLog("info", "automation", `${kurz(run.automationId)} ${run.trigger} ${ziel}: ok in ${run.ms} ms (${calls})${run.logs.length ? `; ${run.logs.length} Meldungen` : ""}`);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "automation", `${kurz(run.automationId)} ${run.trigger} ${ziel}: abgebrochen nach ${run.ms} ms (${calls}) – ${run.error ?? "ohne Grund"}`);
  if (ohneHinweis) return;
  void import("../../platform/hinweis-melden").then((m) =>
    m.meldeLaut({
      key: `automation:abbruch:${run.automationId}`,
      bereich: "automation",
      was: t("automations.failedNotice", { name: run.name }),
      protokoll: t("automations.failedNotice", { name: kurz(run.automationId) }),
      warum: run.error || t("automations.failedWhy"),
      wer: "du",
      aktionen: [{ label: t("automations.rerun"), run: () => rerunFailed(run.id) }],
    }),
  );
}

function report(entry: AutomationEntry, run: AutomationRun) {
  const name = entry.def.manifest.name;
  const open = { label: t("automations.show"), run: () => openDialog({ type: "automations", select: entry.def.id }) };
  const notice = run.notice;
  const folder = notice?.folder ? { label: t("automations.openFolder"), run: () => openNoticeFolder(notice.folder!) } : undefined;
  const undo = run.undo?.length ? { label: t("automations.undoRun"), run: () => undoRun(run.id) } : undefined;
  if (run.status === "error") {
    const why = notice?.text || run.error;
    toast(why ? t("automations.failedNoticeToast", { name, text: why }) : t("automations.failedToast", { name }), open, folder);
  } else if (notice?.text) {
    const [first, second] = [folder, undo, open].filter((x): x is NonNullable<typeof x> => !!x);
    toast(t(notice.error ? "automations.noticeErrorToast" : "automations.noticeToast", { name, text: notice.text }), first, second);
  } else if (undo) toast(t("automations.doneToast", { name, count: run.undo!.length }), undo, open);
}

/**
 * Bleibender Fehler (#190, Rückmeldung 25.11.2026: der gleiche Fehler kam alle 5 Minuten rot): dreimal derselbe Fehler oder
 * fünf Fehler in Folge → auf diesem Gerät angehalten, dauerhaft (übersteht den Neustart), bis sich Code, Werte,
 * Auslöser, An/Aus oder eine Abweichung ändern – oder jemand „Fortsetzen“ wählt. Ein Hinweis, kein Abschalten.
 */
function pauseOnRepeatedErrors(entry: AutomationEntry, run: AutomationRun) {
  let halt: ReturnType<typeof haltAfterFailure> = null;
  store("", (d) => {
    // wie gespeichert (nicht die in einem Projekt wirksame Fassung): daran hängt das Anhalten
    const def = findAutomation(d, entry.def.id)?.def;
    if (def) halt = haltAfterFailure(d, def, run);
  });
  if (!halt) return;
  const { count, error } = halt as NonNullable<typeof halt>;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "automation", `${kurz(entry.def.id)}: angehalten nach ${count} Fehlern – ${error || "ohne Grund"}`);
  toast(t("automations.pausedToast", { name: entry.def.manifest.name, count }), { label: t("automations.show"), run: () => openDialog({ type: "automations", select: entry.def.id }) });
}

/** Auf diesem Gerät angehalten (bleibender Fehler, nichts geändert seitdem)? */
export const isPaused = (id: ID) => {
  const e = findAutomation(getState(), id);
  return !!e && haltsOf(getState(), e.def).length > 0;
};
/** Angehalten – ganz bzw. (Zeitplan einer Vorlage/eines Projekts) für dieses Projekt; geprüft an der gespeicherten Fassung */
function halted(s: State, e: AutomationEntry, projectId: ID | null = null): boolean {
  if (!s.automationHalts) return false;
  const base = findAutomation(s, e.def.id);
  return !!base && (!!haltOf(s, base.def) || (!!projectId && !!haltOf(s, base.def, projectId)));
}

/** „Fortsetzen“ nach dem Anhalten (⚡-Fenster) */
export function resumeAutomation(id: ID) {
  store("", (d) => clearHalt(d, id));
  publishProblems();
  schedulePump(0);
}

/** Alle Änderungen eines Laufs zurücknehmen (auch später; was seitdem von außen kam, bleibt) */
export function undoRun(runId: ID): boolean {
  const run = getState().automationRuns?.find((r) => r.id === runId);
  if (!run?.undo?.length || run.undoneAt) return false;
  suppress++;
  try {
    // dieselbe Regel wie Strg Z (#407): Bearbeitetes und Ordner mit anderem Inhalt bleiben
    revertSteps(t("automations.runUndone", { name: run.name }), JSON.parse(JSON.stringify(run.undo)) as Patch[][], run.angelegt?.length ? ablageSchutz(run.angelegt as FileNode[]) : undefined);
    mutate("", (d) => markRunUndone(d, runId, new Date()), { undoable: false });
  } finally {
    suppress--;
  }
  toast(t("automations.runUndone", { name: run.name }));
  return true;
}

/** Von Hand (Popup, Schnittstelle, später Kontextmenüs); auch inaktive dürfen von Hand laufen bzw. probelaufen */
export async function runManually(id: ID, target?: RunTarget, options: { preview?: boolean; via?: string } = {}): Promise<AutomationRun | null> {
  const found = findAutomation(getState(), id);
  if (!found) return null;
  const entry = forTarget(getState(), found, target);
  if (!entry) return { id: uid("run"), automationId: id, name: found.def.manifest.name, scope: found.scope, trigger: "manual", at: new Date().toISOString(), ms: 0, status: "error", calls: [], logs: [], error: t("automations.notHere") };
  if (!options.preview && needsApproval(entry)) {
    const run: AutomationRun = { id: uid("run"), automationId: id, name: entry.def.manifest.name, scope: entry.scope, trigger: "manual", at: new Date().toISOString(), ms: 0, status: "error", calls: [], logs: [], error: t("automations.notApproved") };
    return run;
  }
  // mit meinem Konto nur nach meiner eigenen Freigabe dieser Fassung (Rückfrage: `runWithConsent`)
  if (!options.preview && !runsHereNow(getState(), entry, "mine")) {
    return { id: uid("run"), automationId: id, name: entry.def.manifest.name, scope: entry.scope, trigger: "manual", at: new Date().toISOString(), ms: 0, status: "error", calls: [], logs: [], error: t("automations.notApprovedByMe") };
  }
  return runAutomation(entry, { trigger: "manual", target, preview: options.preview, via: options.via, quiet: !!options.via, how: "mine", byUser: true });
}

/**
 * Ziel eines früheren Laufs: gespeichert (ab 0.1.19), sonst bei Mail-Ereignissen die Mail des Projekts mit diesem
 * Betreff, die zuletzt vor dem Lauf einging (Läufe bis 0.1.18 merkten sich nur Betreff und Projekt).
 */
function targetOfRun(s: State, run: AutomationRun): RunTarget | null {
  if (run.target) return run.target;
  if (!run.trigger.startsWith("mail.") || !run.projectId || !run.subject) return null;
  const mail = s.mails
    .filter((m) => m.subject === run.subject && s.conversations[m.conversationId] === run.projectId && m.date <= run.at)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return mail ? { kind: "mail", id: mail.id } : null;
}

/**
 * „Erneut ausführen“ am fehlgeschlagenen Lauf (Rückmeldung 23.11.2026): genau einmal, mit dem Ziel und dem Auslöser von
 * damals und den heutigen Einstellungen. Der alte Lauf merkt sich den neuen (`retriedBy`). null = geht nicht (mehr).
 */
export async function rerunFailed(runId: ID): Promise<AutomationRun | null> {
  const s = getState();
  const old = s.automationRuns?.find((r) => r.id === runId);
  if (!old || old.status !== "error" || old.retriedBy || old.undoneAt) return null;
  const found = findAutomation(s, old.automationId);
  const target = targetOfRun(s, old);
  if (!found || (!target && old.trigger.startsWith("mail."))) return null;
  const entry = forTarget(s, found, target ?? undefined);
  if (!entry || !runsHereNow(s, entry, "mine")) return null;
  // vorher markieren: ein zweiter Klick (oder das automatische Nachholen) startet keinen zweiten Lauf
  const pending = uid("run");
  store("", (d) => {
    const r = d.automationRuns?.find((x) => x.id === runId);
    if (r) r.retriedBy = pending;
  });
  // durch einen Absturz unterbrochen: prüfend wiederholen (Dateien/Ordner übernehmen), das Übrige hat die Person gewählt
  const run = await runAutomation(entry, { trigger: old.trigger, ...(target ? { target } : {}), how: "mine", byUser: true, ...(old.interrupted ? { resume: true, allowUnchecked: true } : {}) });
  store("", (d) => {
    const r = d.automationRuns?.find((x) => x.id === runId);
    if (r) r.retriedBy = run.id;
  });
  if (old.interrupted) void import("../../platform/hinweise").then((m) => m.behoben(interruptedKey(runId)));
  return run;
}

/** Fehler von 0.1.18, an denen eine Ablage heute nicht mehr scheitert („Unbekannter Platzhalter {…}“) */
const PATH_FAILURE = /^(Unbekannter Platzhalter|Unknown placeholder) \{/; // i18n-ignore (gespeicherte Fehlertexte)

/**
 * Nach dem Update einmal nachholen: Läufe der letzten 7 Tage, die nur am Pfad scheiterten (Florians Mail von 07:06),
 * laufen einmal neu – mit den heutigen Einstellungen; das Protokoll zeigt beide Läufe.
 */
export async function retryPathFailures(now = new Date()): Promise<number> {
  const from = now.getTime() - 7 * 86_400_000;
  const due = (getState().automationRuns ?? []).filter((r) => r.status === "error" && !r.retriedBy && !r.undoneAt && Date.parse(r.at) >= from && PATH_FAILURE.test(r.error ?? ""));
  let n = 0;
  for (const r of due.reverse()) if (await rerunFailed(r.id)) n += 1;
  return n;
}

/** Braucht ein Lauf von Hand erst meine eigene Freigabe? */
export function needsMyApproval(id: ID): boolean {
  const e = findAutomation(getState(), id);
  return !!e && e.scope !== "personal" && !needsApproval(e) && !runsHereNow(getState(), e, "mine");
}

/** Für mich freigeben (diese Fassung, mein Konto) */
export function approveMine(id: ID) {
  const e = findAutomation(getState(), id);
  if (!e) return;
  mutate(t("automations.approvedForMe", { name: e.def.manifest.name }), (d) => approveForMe(d, id));
  publishProblems();
  schedulePump(0);
}

/**
 * Zeile der Rückfrage „… mit deinem Konto ausführen?“: wer freigegeben hat – oder, wenn diese Fassung nicht die
 * freigegebene ist (Code oder Rechte danach geändert) bzw. nie freigegeben wurde, genau das (Rückmeldung 22.11.2026).
 */
export function consentBodyOf(s: State, e: AutomationEntry): string {
  const rights = e.def.manifest.permissions?.join(", ") ?? t("automations.mayCallAll");
  const why = waitingReason(s, e);
  // eigene frühere Freigabe einer anderen Fassung: geändert, auch wenn der geteilte Verweis (nachrechenbar) passt
  const mine = myApprovalOf(s, e.def.id);
  if (why === "changed" || (why === "approval" && e.def.approved) || (mine && mine.fp !== fingerprint(e.def))) return t("automations.consentBodyChanged", { date: fmtDate(new Date(e.def.updatedAt)), rights });
  if (why === "approval") return t("automations.consentBodyNew", { rights });
  return t("automations.consentBody", { name: approvalOf(s, e.def, e)?.name ?? "—", rights });
}

/**
 * Von Hand aus der Oberfläche (Rechtsklick, Popup): ohne eigene Freigabe bei Unternehmen/Vorlage eine Rückfrage beim
 * ersten Mal; Projekt-Automationen (jedes Teammitglied kann sie schreiben) erst nach Freigabe im Popup mit Code.
 */
export function runWithConsent(id: ID, target?: RunTarget, done?: (run: AutomationRun | null) => void): void {
  const e = findAutomation(getState(), id);
  if (!e) return done?.(null);
  if (!needsMyApproval(id)) {
    void runManually(id, target).then((r) => done?.(r));
    return;
  }
  if (e.scope === "project") {
    openDialog({ type: "automations", select: id });
    return done?.(null);
  }
  const body = consentBodyOf(getState(), e);
  confirmAction(t("automations.consentTitle", { name: e.def.manifest.name }), t("automations.consentRun"), () => {
    approveMine(id);
    void runManually(id, target).then((r) => done?.(r));
  }, { body });
}

// ---------------------------------------------------------------- Ereignisse, Nachholen und Zeitpläne

function eventEntries(s: State) {
  return allAutomations(s).filter((e) => activeSomewhere(s, e) && !halted(s, e) && [...eventsOf(s, e)].length > 0);
}

/** Wartet sie hier auf dieses Ereignis (und darf sie hier mit meinem Konto laufen)? */
const nurFuerMich = (s: State, mailId: ID) => {
  const m = s.mails.find((x) => x.id === mailId);
  return !!m && nichtVonSelbst(s)(m.conversationId);
};

const waitsHere = (s: State, e: AutomationEntry, ev: AutomationEvent) => eventsOf(s, e).has(ev) && runsHereNow(s, e, howFor(ev));

const eventOf = (e: AutomationEntry) => (triggerOf(e.def) as { event: AutomationEvent }).event;

/** Ereignisse, auf die sie irgendwo wartet (Vorgabe bzw. geändert, auch in Vorlagen/Projekten abweichend) */
function eventsOf(s: State, e: AutomationEntry): Set<AutomationEvent> {
  const own = triggerOf(e.def);
  const out = new Set<AutomationEvent>("event" in own ? [own.event] : []);
  for (const owner of [...s.templates, ...s.projects]) {
    const tr = owner.automationOverrides?.[e.def.id]?.trigger;
    if (tr && "event" in tr) out.add(tr.event);
  }
  return out;
}

/**
 * Eigene Änderungen (Projekt, Aufgabe, Datei) kommen in die dauerhafte Warteschlange; „Mail eingegangen“ läuft über
 * den Nachhol-Cursor (catchup.ts) – live wie nach dem Urlaub derselbe Weg.
 */
function onChange(prev: State, next: State, source: ChangeSource) {
  if (suppress || !next.signedIn || (source !== "mutate" && source !== "external")) return;
  const entries = eventEntries(next);
  // Spur je neu eingegangener Mail in ein Projekt-Gespräch (#241: ohne Zeile war nicht zu sehen, dass nichts angestoßen
  // wurde) – nur bei Änderungen aus dem Abgleich, nur Kennungen
  if (source === "external" && prev.mails !== next.mails) traceIncoming(prev, next, entries);
  if (!entries.length) return;
  if (prev.mails !== next.mails && entries.some((e) => waitsHere(next, e, "mail.received") || waitsHere(next, e, "mail.assigned"))) schedulePump(2_000);
  // Änderungen anderer (Abgleich): bei der freigebenden Person auf Projekte/Aufgaben prüfen
  if (source !== "mutate") {
    if (prev.projects !== next.projects || prev.tasks !== next.tasks) scheduleScan(3_000);
    return;
  }
  const chainDepth = depth;
  if (chainDepth >= MAX_DEPTH) return;
  const wanted = new Set<AutomationEvent>(entries.flatMap((e) => [...eventsOf(next, e)].filter((ev) => runsHereNow(next, e, howFor(ev)))).filter((ev) => ev !== "mail.received"));
  if (!wanted.size) return;
  const events: DetectedEvent[] = detectEvents(prev, next, wanted);
  const geteilt = wanted.has("mail.assigned") ? jetztGeteilt(prev, next) : [];
  if (!events.length && !geteilt.length) return;
  const at = new Date().toISOString();
  const queued: QueuedEvent[] = [];
  for (const ev of events) for (const e of entries) if (waitsHere(next, e, ev.type)) queued.push({ key: eventKey(e.def.id, ev.type, ev.id), automationId: e.def.id, trigger: ev.type, target: { kind: KIND_OF[ev.type], id: ev.id }, at, depth: chainDepth });
  for (const ev of geteilt) for (const e of entries) if (legtMailsAb(e.def) && waitsHere(next, e, ev.type)) queued.push({ key: eventKey(e.def.id, ev.type, ev.id), automationId: e.def.id, trigger: ev.type, target: { kind: "mail", id: ev.id }, at, depth: chainDepth });
  // Zuordnen: Ablegen & Co. kommen in denselben Rückgängig-Schritt (#407)
  const marke = letzterSchritt();
  if (marke)
    for (const q of queued)
      if (q.trigger === "mail.assigned") {
        folgen.delete(q.key);
        folgen.set(q.key, marke);
        if (folgen.size > FOLGEN_MAX) folgen.delete(folgen.keys().next().value!);
      }
  // Eintragen sofort und dauerhaft (Florian: Auslöser verlieren nichts, auch nicht bei einem Absturz) – nach dem
  // laufenden `mutate` (im Beobachter darf der Zustand nicht geändert werden), ohne Neuzeichnen, nur ein Journal-Eintrag.
  // Ausführen erst im Leerlauf: Lauf und Neuzeichnen lagen sonst direkt hinter der Eingabe – Mail zuordnen ab dem
  // 2. Mal ~280 statt ~140 ms seit 0.1.16 (interne Notiz measurement-mail-assign-0116).
  queueMicrotask(() => {
    store("", (d) => enqueueEvents(d, queued), "silent");
    void persistNow();
    whenIdle(() => void drainQueue());
  });
}

/** Neue eingehende Mails in zugeordneten Gesprächen: ob eine Mail-Automation sie nachholt bzw. warum nicht (Protokoll) */
function traceIncoming(prev: State, next: State, entries: AutomationEntry[]) {
  const boxes = new Set(myMailboxIds(next));
  let before: Set<ID> | undefined;
  let lines = 0;
  for (let i = next.mails.length - 1; i >= 0 && lines < 5; i--) {
    const m = next.mails[i]!;
    if (prev.mails[i] === m || m.direction !== "in" || m.isDraft || m.shared || !boxes.has(m.mailboxId) || !next.conversations[m.conversationId]) continue;
    before ??= new Set(prev.mails.map((x) => x.id));
    if (before.has(m.id)) continue;
    lines += 1;
    const mailAutos = entries.filter((e) => eventsOf(next, e).has("mail.assigned") || eventsOf(next, e).has("mail.received"));
    const here = mailAutos.filter((e) => forTarget(next, e, { kind: "mail", id: m.id }));
    const ready = here.filter((e) => isActive(e) && runsHereNow(next, e, "mine"));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    const why = !mailAutos.length ? "keine Mail-Automation eingerichtet" : !here.length ? "keine gilt in diesem Projekt" : !ready.length ? "abgeschaltet bzw. nicht von mir freigegeben" : "";
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "automation", `Mail ${kurz(m.id)} neu im Projekt-Gespräch: ${ready.length ? `${ready.length} Mail-Automationen holen sie nach (${ready.map((e) => kurz(e.def.id)).join(", ")})` : `keine angestoßen, ${why}`}`);
  }
}

/**
 * Eigene Änderungen von vor dem Start der Engine wie gerade geschehen behandeln (Ereignisse in die Warteschlange). Mit
 * Protokoll (Rückmeldung 26.11.: Lücken im Protokoll mitprotokollieren): Dauer erstes Bild → Engine hört zu, Anzahl, verworfene
 */
export function replayEarly(take: EarlyTake) {
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (take.sinceMs !== null) appLog("info", "automation", `Start: Engine hört zu ${take.sinceMs} ms nach dem ersten Bild, ${take.changes.length} eigene Änderungen davor nachgespielt`);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (take.dropped) appLog("warn", "automation", `Start: ${take.dropped} eigene Änderungen vor dem Start verworfen (Deckel ${EARLY_MAX}) – ihre Automationen liefen nicht`);
  for (const [prev, next] of take.changes) onChange(prev, next, "mutate");
}

/** Spätestens dann laufen Ereignis-Automationen, auch wenn die App beschäftigt bleibt */
const IDLE_MAX_MS = 1000;

/**
 * `fn`, sobald die App frei ist (nach dem Bild der Eingabe und was danach kommt), spätestens nach IDLE_MAX_MS; ohne
 * `requestIdleCallback` (WebKit) nach einem Bild + Takt, verborgen (Infobereich, Tests) im nächsten Takt.
 * Reihenfolge bleibt (Rückrufe laufen der Reihe nach).
 */
function whenIdle(fn: () => void) {
  const visible = typeof requestAnimationFrame === "function" && typeof document !== "undefined" && document.visibilityState === "visible";
  if (!visible) setTimeout(fn, 0);
  else if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: IDLE_MAX_MS });
  else requestAnimationFrame(() => setTimeout(fn, 0));
}

/**
 * Dauerhaft speichern ohne Rückgängig-Schritt und ohne neue Ereignisse; nur Buchhaltung: höchstens einmal je Bild neu
 * zeichnen (`"silent"`: gar nicht, die nächste Änderung zeigt es mit)
 */
function store(label: string, fn: (d: State) => void, quiet: true | "silent" = true) {
  suppress++;
  try {
    mutate(label, fn, { undoable: false, quiet });
  } finally {
    suppress--;
  }
}

/**
 * Nur ein Gerät führt aus (Sperre im eigenen App-Ordner – es konkurrieren nur meine eigenen Geräte): Datei aus dem
 * Explorer je Datei und Automation; geteilte Automationen auch je Ereignis (eigene Änderung auf dem einen Gerät, dasselbe
 * über den Abgleich auf dem anderen).
 */
async function lockEvent(entry: AutomationEntry, item: QueuedEvent): Promise<boolean> {
  const shared = entry.scope !== "personal" && !isMailEvent(item.trigger);
  if (!item.lock && !shared) return true;
  const s = getState();
  const t0 = s.graph?.account ? transport() : null;
  if (!t0) return true;
  const t = mitQuelle(t0, entry.def.id);
  try {
    const name = item.lock ? `datei-${codeHash(`${entry.def.id}|${item.lock}`)}.json` : `ereignis-${codeHash(item.key)}.json`;
    return await takeNamedLock(t, OWN_LOCKS, name, { device: platform.info.deviceId, by: s.me });
  } catch (error) {
    console.warn("Automationen: Sperre", error);
    return true;
  }
}

/** Datei-Auslöser mit Ordner/Dateimuster (in der Oberfläche einstellbar): passt die Datei? */
function passesFilter(s: State, entry: AutomationEntry, item: QueuedEvent): boolean {
  const trigger = triggerOf(entry.def);
  if (!("event" in trigger) || (!trigger.folder && !trigger.pattern) || item.target.kind !== "file") return true;
  const node = s.files.find((f) => f.id === item.target.id);
  if (!node) return false;
  const projectId = s.fileRoots.find((r) => r.id === node.rootId)?.projectId;
  const roles: Record<string, string> = {};
  if (projectId) {
    for (const role of ["incoming", "outgoing"] as const) {
      const id = roleFolderId(s, projectId, role);
      const folder = id ? s.files.find((f) => f.id === id) : undefined;
      if (folder) for (const name of roleTokenNames(role)) roles[name] = relSegments(s, folder).join("/");
    }
  }
  return fileFilterMatches(trigger, relSegments(s, node).join("/"), roles);
}

// ------------------------------------------------ Absturzschutz: begonnene Läufe (domain/automation-backlog.ts)

/** Schreibende Operationen, die ein wiederholter Lauf prüft (Vorhandenes gleichen Namens und Inhalts übernehmen) */
const RESUMABLE = new Set(["mail_attachments_file", "mail_file_eml", "folder_create", "file_write"]);

/** Darf ein wiederholter Lauf diesen Aufruf ausführen? Lesen immer; Schreiben nur, wenn es Vorhandenes erkennt. */
export function checkable(name: string): boolean {
  const op = name === "bw.http" ? undefined : opByName(name);
  return !!op && (op.scope === "read" || RESUMABLE.has(name));
}

/**
 * Lässt sich ein unterbrochener Lauf dieser Automation ohne Doppel wiederholen? Nur, wenn jeder Aufruf im Code prüfbar
 * ist (Mail senden, Aufgabe anlegen, Netz … nicht: dort fragt die App nach). Aufrufe mit berechnetem Namen zählen als
 * nicht prüfbar; was der Blick in den Code verfehlt, hält `checkable` beim Aufruf auf.
 */
export function resumable(code: string): boolean {
  if (/\bbw\s*\.\s*http\s*\(|\bbw\s*\[|\bbw\s*\.\s*call\s*\(\s*[^"'`\s]/.test(code)) return false;
  return usedOps(code).every(checkable);
}

/**
 * Lauf für ein Ereignis (Warteschlange, Nachholen) mit Absturzschutz: Die Lauf-ID wird vor dem Start gespeichert und
 * fällt erst mit der Buchhaltung des Aufrufers (Ereignis erledigt, Cursor weiter). Steht sie beim nächsten Mal noch da:
 * Lauf schon im Protokoll → nur die Buchhaltung fehlte; sonst prüfend wiederholen (gleiche ID) bzw. – nicht prüfbar –
 * nicht blind wiederholen, sondern als unterbrochen eintragen und nachfragen.
 */
async function runDurable(entry: AutomationEntry, options: RunOptions, key: string): Promise<AutomationRun> {
  // letzte Schranke; gesammelt fragen vorher `haltAlte` und das Nachholen
  if (options.von && !options.frei && vorWiederherstellung(getState(), options.von) && wirktNachAussen(entry.def.code)) return interrupted(entry, options, uid("run"), true);
  const prior = inflightOf(getState(), key);
  if (prior) {
    const done = getState().automationRuns?.find((r) => r.id === prior.runId);
    if (done) {
      if (options.alsoCommit) store("", (d) => options.alsoCommit!(d));
      return done;
    }
    if (!resumable(entry.def.code)) return interrupted(entry, options, prior.runId);
    const run = await runAutomation(entry, { ...options, runId: prior.runId, resume: true });
    if (run.interrupted) noticeInterrupted(run);
    return run;
  }
  const runId = uid("run");
  // still (ohne Neuzeichnen): reine Buchhaltung im Leerlauf, der Lauf selbst bleibt eine Änderung
  store("", (d) => beginInflight(d, key, { runId, automationId: entry.def.id, at: new Date().toISOString() }), "silent");
  await persistNow();
  return runAutomation(entry, { ...options, runId });
}

/** Unterbrochen, nicht prüfbar wiederholbar: im Protokoll als Fehler (mit „Erneut ausführen“) und als Hinweis */
function interrupted(entry: AutomationEntry, options: RunOptions, runId: ID, wiederhergestellt = false): AutomationRun {
  const s = getState();
  const event = options.target ? payload(s, options.target.kind, options.target.id) : { data: {} };
  const projectId = projectOfTarget(s, options.target);
  const run: AutomationRun = {
    id: runId,
    automationId: entry.def.id,
    name: entry.def.manifest.name,
    scope: entry.scope,
    trigger: options.trigger,
    ...(event.subject ? { subject: event.subject } : {}),
    ...(projectId ? { projectId } : {}),
    ...(options.target ? { target: { kind: options.target.kind, id: options.target.id } } : {}),
    at: new Date().toISOString(),
    ms: 0,
    status: "error",
    calls: [],
    logs: [],
    error: t(wiederhergestellt ? "automations.restored" : "automations.interrupted"),
    interrupted: true,
  };
  store("", (d) => {
    addRun(d, run);
    options.alsoCommit?.(d);
  });
  protokolliere(run, true);
  noticeInterrupted(run, wiederhergestellt);
  return run;
}

const interruptedKey = (runId: ID) => `automation:unterbrochen:${runId}`;

function noticeInterrupted(run: AutomationRun, wiederhergestellt = false) {
  const was = wiederhergestellt ? "automations.restoredNotice" : "automations.interruptedNotice"; // i18n-ignore (Textschlüssel)
  void import("../../platform/hinweis-melden").then((m) =>
    m.meldeLaut({
      key: interruptedKey(run.id),
      bereich: "automation",
      was: t(was, { name: run.name }),
      protokoll: t(was, { name: kurz(run.automationId) }),
      ...(wiederhergestellt ? {} : { warum: t("automations.interruptedWhy") }),
      wer: "du",
      aktionen: [{ label: t("automations.rerun"), run: () => rerunFailed(run.id) }],
    }),
  );
}

/**
 * Älterer Stand wiederhergestellt (#402): Ereignisse von davor können schon Post ausgelöst haben. Automationen, die andere
 * erreichen, warten dafür gesammelt auf eine Entscheidung (wie der Lawinenschutz, ⚡-Menü); alle übrigen laufen weiter
 */
function haltAlte() {
  const s = getState();
  const seit = s.wiederhergestellt;
  if (!seit || !s.automationQueue?.length) return;
  const alt = new Set(
    s.automationQueue
      .filter((q) => !q.held && !q.frei && vorWiederherstellung(s, q.von ?? q.at))
      .filter((q) => {
        const code = findAutomation(s, q.automationId)?.def.code;
        return !!code && wirktNachAussen(code);
      })
      .map((q) => q.key),
  );
  if (!alt.size) return;
  store("", (d) => {
    for (const q of d.automationQueue ?? [])
      if (alt.has(q.key)) {
        q.held = `restored|${q.automationId}|${seit}`;
        endInflight(d, q.key);
      }
  });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "automation", `${alt.size} Ereignisse von vor dem Wiederherstellen zurückgehalten – warten auf Entscheidung`);
  void persistNow();
  publishProblems();
}

/** Warum eine Gruppe auf die Entscheidung wartet (⚡-Menü, Einzelheiten) */
export function heldText(g: { group: string; count: number }): string {
  const key = g.group.startsWith("restored|") ? "automations.heldRestored" : g.group.startsWith("items|") ? "automations.heldItems" : "automations.heldFiles"; // i18n-ignore (Textschlüssel)
  return t(key, { count: g.count });
}

let draining: Promise<void> | null = null;

/** Warteschlange abarbeiten (auch nach Neustart: was vor dem Absturz nicht fertig wurde) */
export function drainQueue(): Promise<void> {
  // Erst nach einem Takt weiter: sonst liefe ein Durchgang über die leere Warteschlange synchron bis `finally` – und
  // `??=` setzte danach das schon erledigte Versprechen, das jeden späteren Aufruf schluckte (Windows-Nachweis 21.11.)
  draining ??= (async () => {
    await null;
    try {
      for (;;) {
        haltAlte();
        // zurückgehaltene (Lawinenschutz) warten auf die Entscheidung
        const item = getState().automationQueue?.find((q) => dueNow(q, new Date()));
        if (!item) return;
        const found = findAutomation(getState(), item.automationId);
        // was in diesem Projekt gilt (Vorlage/Projekt, abgeschaltet, andere Werte/Auslöser)
        const entry = found ? forTarget(getState(), found, item.target) : null;
        const tr = entry ? triggerOf(entry.def) : null;
        const how = howFor(item.trigger);
        // Ereignis erledigt in derselben Änderung wie der Lauf (sonst eigene, stille Änderung)
        let finished = false;
        const alsoCommit = (d: State) => {
          finished = true;
          finishEvent(d, item.key);
        };
        // begonnen und unterbrochen (Absturz): die Sperre gehört schon diesem Gerät
        const resumed = !!inflightOf(getState(), item.key);
        // nicht ausgeführt: mit Grund ins Protokoll (Rückmeldung 24.11.2026: stiller Ausfall ohne Spur)
        // i18n-ignore (Protokoll, nicht für Nutzer)
        const why = !entry ? "gilt hier nicht" : !tr || !("event" in tr) || tr.event !== item.trigger ? "anderer Auslöser" : !isActive(entry) ? "abgeschaltet" : !runsHereNow(getState(), entry, how) ? "nicht von mir freigegeben" : halted(getState(), entry) ? "angehalten nach Fehlern" : needsProject(entry.def.manifest) && !projectOfTarget(getState(), item.target) ? "braucht ein Projekt" : !passesFilter(getState(), entry, item) ? "Filter trifft nicht" : "";
        // „nur für mich“: aus der Warteschlange, nicht „erledigt“ – später geteilt, kommt sie wieder (`jetztGeteilt`)
        if (!why && isMailEvent(item.trigger) && legtMailsAb(entry!.def) && nurFuerMich(getState(), item.target.id)) {
          folgen.delete(item.key);
          store("", (d) => void (d.automationQueue = (d.automationQueue ?? []).filter((q) => q.key !== item.key)));
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("info", "automation", `${kurz(item.automationId)} ${item.trigger}: 1 Mail ausgelassen, „nur für mich“`);
          continue;
        }
        const folgtAuf = folgen.get(item.key);
        folgen.delete(item.key);
        const run = () => runDurable(entry!, { trigger: item.trigger, target: item.target, depth: item.depth, how, alsoCommit, von: item.von ?? item.at, ...(item.frei ? { frei: true } : {}), ...(folgtAuf ? { folgtAuf } : {}) }, item.key);
        // Mail (Gespräch von Hand bzw. per Regel zugeordnet): mit derselben Marke an der Mail wie das Nachholen – je Mail
        // genau ein Lauf über alle Geräte desselben Postfachs (#241: sonst legte das zweite Gerät beim Nachholen erneut ab)
        let gone = false;
        if (!why && (resumed || (await lockEvent(entry!, item)))) {
          if (isMailEvent(item.trigger) && item.target?.kind === "mail" && !resumed) gone = (await runQueuedMail({ ...catchUpDeps(), run: () => run() }, entry!, item.target.id)) === "gone";
          else await run();
        }
        // i18n-ignore (Protokoll, nicht für Nutzer)
        else if (why && why !== "anderer Auslöser" && why !== "gilt hier nicht") appLog("info", "automation", `${kurz(item.automationId)} ${item.trigger} ${item.target ? `${item.target.kind} ${kurz(item.target.id)}` : ""}: nicht ausgeführt, ${why}`);
        if (gone) {
          // nichts lief (Mail unter ihrer Outlook-ID nicht da): nie „erledigt“, später erneut (#293)
          let again = false;
          store("", (d) => void (again = retryLater(d, item.key, new Date())));
          // i18n-ignore (Protokoll, nicht für Nutzer)
          if (!again) appLog("warn", "automation", `${kurz(item.automationId)} ${item.trigger} mail ${kurz(item.target.id)}: Mail nach ${GONE_TRIES} Versuchen nicht auffindbar – nicht ausgeführt, nicht als erledigt vermerkt`);
          // wieder dran nach GONE_RETRY_MS: der 30-s-Takt (`tick`, unten) arbeitet die Warteschlange dann ab
          void persistNow();
          continue;
        }
        if (!finished) store("", (d) => finishEvent(d, item.key));
        // erledigt sofort dauerhaft (Florian: Abstürze immer abgesichert): sonst liefe der Lauf nach einem Absturz
        // im Speicher-Fenster (~0,4 s, unter Last länger) ein zweites Mal
        void persistNow();
      }
    } finally {
      draining = null;
    }
  })();
  return draining;
}

// ------------------------------------------------ Mail eingegangen: Nachholen über Cursor (catchup.ts)

const pumpControllers = new Map<string, AbortController>();
let pumping: Promise<void> | null = null;
let pumpAgain = false;
let pumpTimer: ReturnType<typeof setTimeout> | undefined;

function schedulePump(ms: number) {
  clearTimeout(pumpTimer);
  pumpTimer = setTimeout(() => void pumpAll(), ms);
}

let transport: () => GraphTransport | null = () => null;
// still: Anbindung nachladen: scheitert es, meldet der Start „Microsoft-Anbindung“
void import("../../graph/boot").then((m) => (transport = () => m.graphSync()?.transport ?? null)).catch(() => undefined);

export function catchUpDeps(liveId?: string): CatchUpDeps {
  return {
    state: getState,
    update: (fn) => {
      store("", fn);
      if (!liveId) return;
      const [automationId, mailboxId] = liveId.slice(8).split("|") as [string, string];
      const c = cursorOf(getState(), automationId, mailboxId);
      if (c?.status === "running" && c.progress) {
        if (!getActivity().running.some((r) => r.id === liveId)) startLive({ id: liveId, automationId, name: findAutomation(getState(), automationId)?.def.manifest.name ?? automationId, subject: t("automations.catchingUpLive"), startedAt: Date.now(), kind: "catchup", progress: c.progress });
        else updateLive(liveId, { progress: c.progress });
      }
    },
    transport: () => (getState().graph?.account ? transport() : null),
    deviceId: platform.info.deviceId,
    now: () => new Date(),
    ensureMail(mailboxId, g, kind = "inbox") {
      let id: ID | null = null;
      applyExternal((d) => {
        const folder = d.mailFolders.find((f) => f.mailboxId === mailboxId && f.graph?.id === g.parentFolderId) ?? d.mailFolders.find((f) => f.id === `${mailboxId}:${kind}`);
        id = adoptFetchedMail(d, mailboxId, folder?.id, g);
      });
      return id;
    },
    run: (entry, mailId, info) => {
      // Vorlage/Projekt: nur Mails ihrer Projekte; im Projekt abgeschaltet = erledigt ohne Lauf
      const here = forTarget(getState(), entry, { kind: "mail", id: mailId });
      // nicht ausgeführt: steht mit Grund im Protokoll (Rückmeldung 24.11.2026: stiller Ausfall ohne Spur)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const why = !here ? "gilt hier nicht" : !isActive(here) ? "abgeschaltet" : !runsHereNow(getState(), here, "mine") ? "nicht von mir freigegeben" : needsProject(here.def.manifest) && !projectOfTarget(getState(), { kind: "mail", id: mailId }) ? "braucht ein Projekt" : "";
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (why) return (appLog("info", "automation", `${kurz(entry.def.id)} Mail ${kurz(mailId)}: nicht ausgeführt, ${why}`), Promise.resolve({ id: "skipped", status: "skipped" }));
      const ev = eventOf(here!);
      // „zugeordnet“: Mails ohne Projekt zählen als erledigt (ordnet man sie später zu, läuft sie dort über die Warteschlange)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (ev === "mail.assigned" && !projectOfTarget(getState(), { kind: "mail", id: mailId })) return (appLog("info", "automation", `${kurz(entry.def.id)} Mail ${kurz(mailId)}: nicht ausgeführt, Gespräch ohne Projekt`), Promise.resolve({ id: "skipped", status: "skipped" }));
      return runDurable(here!, { trigger: ev, target: { kind: "mail", id: mailId }, quiet: info.catchUp, how: "mine", ...(info.at ? { von: info.at } : {}), ...(info.frei ? { frei: true } : {}) }, info.key ?? catchUpKey(entry.def.id, mailId));
    },
    nachAussen: (entry) => wirktNachAussen(entry.def.code),
    persist: () => void persistNow(),
    pauseMs: 250,
  };
}

/** Alle Mail-Automationen aller eigenen Postfächer nachholen (nacheinander) */
export function pumpAll(): Promise<void> {
  if (pumping) {
    pumpAgain = true;
    return pumping;
  }
  pumping = (async () => {
    await null; // wie bei drainQueue: nie synchron bis `finally`
    try {
      do {
        pumpAgain = false;
        const s = getState();
        if (!s.signedIn) return;
        // nur mit meiner eigenen Freigabe: meine Postfächer, mein Konto; „zugeordnet“ auch über „Gesendete Elemente“
        // (#195: jede gesendete Mail einer Projektkonversation, aus berg:work oder Outlook)
        for (const e of eventEntries(s).filter((x) => (eventOf(x) === "mail.received" || eventOf(x) === "mail.assigned") && runsHereNow(s, x, "mine"))) {
          for (const mailboxId of myMailboxIds(s).flatMap((b) => (eventOf(e) === "mail.assigned" ? [b, sentLane(b)] : [b]))) {
            if (cursorOf(getState(), e.def.id, mailboxId)?.paused) continue;
            const before = runsOf(getState(), e.def.id).length;
            const key = cursorKey(e.def.id, mailboxId);
            const ctl = new AbortController();
            pumpControllers.set(key, ctl);
            const liveId = `catchup:${key}`;
            const result = await pumpMail(catchUpDeps(liveId), e, mailboxId, ctl.signal).finally(() => {
              pumpControllers.delete(key);
              endLive(liveId);
            });
            const ran = runsOf(getState(), e.def.id).length - before;
            if (ran > 1) toast(t("automations.caughtUp", { name: e.def.manifest.name, count: ran }), { label: t("automations.show"), run: () => openDialog({ type: "automations", select: e.def.id }) });
            const wartet = cursorOf(getState(), e.def.id, mailboxId)?.preview?.count ?? 0;
            if (result === "waiting") toast(wartet > AVALANCHE ? t("automations.waitingToast", { name: e.def.manifest.name }) : `${e.def.manifest.name} – ${t("automations.waitingShort", { count: wartet })}`, { label: t("automations.show"), run: () => openDialog({ type: "automations", select: e.def.id }) });
          }
        }
      } while (pumpAgain);
    } finally {
      pumping = null;
    }
  })();
  return pumping;
}

/** Nachholen anhalten (⚡-Menü): stoppt nach der laufenden Mail, Cursor bleibt, bis „Fortsetzen“ */
export function pauseCatchUp(automationId: ID, mailboxId: ID) {
  store("", (d) => patchCursor(d, automationId, mailboxId, { paused: true }));
  pumpControllers.get(cursorKey(automationId, mailboxId))?.abort();
  publishProblems();
}

export function resumeCatchUp(automationId: ID, mailboxId: ID) {
  store("", (d) => patchCursor(d, automationId, mailboxId, { paused: undefined }));
  publishProblems();
  schedulePump(0);
}

/** Hinweiszahl für den Punkt am ⚡-Symbol: fehlende Rechte, Freigabe, angehalten, letzter Lauf gescheitert, Rückfrage */
export function publishProblems() {
  const s = getState();
  let n = 0;
  for (const e of allAutomations(s)) {
    const cursors = Object.values(s.automationCursors ?? {}).filter((c) => c.automationId === e.def.id);
    const last = runsOf(s, e.def.id).find((r) => r.status !== "preview");
    const held = heldGroups(s).some((g) => g.automationId === e.def.id);
    if (held || needsApproval(e) || waitingOf(s, e) || missingFor(e.def).length || haltsOf(s, e.def).length > 0 || (last?.status === "error" && !last.undoneAt) || cursors.some((c) => c.preview || c.status === "error")) n++;
  }
  if (n !== getActivity().problems) setActivity({ problems: n });
}

/** Entscheidung zum Lawinenschutz (Popup); danach geht es weiter */
export function decide(automationId: ID, mailboxId: ID, how: "all" | "from" | "skip", from?: string) {
  const c = cursorOf(getState(), automationId, mailboxId);
  if (!c?.preview) return;
  const name = findAutomation(getState(), automationId)?.def.manifest.name ?? automationId;
  store("", (d) => {
    decideCatchUp(d, automationId, mailboxId, how, from);
    if (how === "skip") addRun(d, { id: uid("run"), automationId, name, scope: findAutomation(d, automationId)?.scope ?? "personal", trigger: "skip", subject: t("automations.skippedRun", { count: c.preview!.count }), at: new Date().toISOString(), ms: 0, status: "ok", calls: [], logs: [t("automations.skippedLog", { count: c.preview!.count, oldest: c.preview!.oldest.slice(0, 10), newest: c.preview!.newest.slice(0, 10) })] });
  });
  schedulePump(0);
}

// ------------------------------------------------ Zeitpläne: Sperrdatei in Microsoft 365, erstes Gerät gewinnt

// Sperrdateien „welches Gerät führt aus“ im eigenen App-Ordner (B1, `OWN_LOCKS` in sperren.ts): geteilte Automationen
// laufen nur auf Geräten der freigebenden Person, also konkurrieren nur deren Geräte – und niemand sonst kann dort Sperren
// setzen. Abgelaufene räumt `sweepOwnLocks` gedrosselt weg (#354).

/** Läuft der Zeitplan dieser Automation auf diesem Gerät? Persönlich: jedes eigene Gerät; geteilt: nur bei der freigebenden Person */
export function schedulesHere(s: State, e: AutomationEntry): boolean {
  return runsHereNow(s, e, "background");
}

/** Sperrdatei anlegen – nur, wenn es sie noch nicht gibt. false = anderes Gerät war schneller (409) */
export function takeLock(t: GraphTransport, folder: string, automationId: string, slot: Date, holder: Record<string, string>): Promise<boolean> {
  return takeNamedLock(t, folder, `${automationId.replace(/[^A-Za-z0-9._-]/g, "_")}-${slot.toISOString().replace(/[:.]/g, "-")}.json`, holder);
}

export async function takeNamedLock(t: GraphTransport, folder: string, name: string, holder: Record<string, string>): Promise<boolean> {
  // außenwirkung: niemand (eigener App-Ordner) – Sperre „dieses Gerät führt aus“ vor einem Lauf bzw. dem Aufräumen
  const res = await t.request({ method: "PUT", path: `${folder}/${name}:/content?@microsoft.graph.conflictBehavior=fail`, bodyText: JSON.stringify({ ...holder, at: new Date().toISOString() }), contentType: "application/json" });
  if (res.status === 409) return false;
  if (res.status >= 400 || res.status === 0) throw new Error(`Graph ${res.status}`);
  return true;
}

async function takeSlot(s: State, e: AutomationEntry, slot: Date, projectId: ID | null = null): Promise<boolean> {
  const t = s.graph?.account ? transport() : null;
  if (!t) return true;
  return takeLock(mitQuelle(t, e.def.id), OWN_LOCKS, projectId ? `${e.def.id}.${projectId}` : e.def.id, slot, { device: platform.info.deviceId, by: s.me });
}

// ------------------------------------------------ Sperren aufräumen (#354): einmal am Tag, bei Rückstand stündlich

const HOUR = 3_600_000;
let sweepTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSweep(ms: number, followUp = false) {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => void sweepOwnLocks(new Date(), followUp), ms);
}

/**
 * Abgelaufene Sperren im eigenen App-Ordner löschen (sperren.ts). Nur ein eigenes Gerät je Tag (bzw. je Stunde, solange
 * Abgelaufenes übrig ist) – dafür selbst eine Sperre `aufraeumen-<termin>`. Ohne Sperrordner: nichts anlegen.
 */
export async function sweepOwnLocks(now = new Date(), followUp = false): Promise<SweepResult | null> {
  const s = getState();
  const t0 = s.signedIn && s.graph?.account ? transport() : null;
  if (!t0) return null;
  const t = mitQuelle(t0, "sperren");
  try {
    const folder = await t.request({ method: "GET", path: `${OWN_LOCKS}?$select=id` });
    if (folder.status === 404) return (scheduleSweep(24 * HOUR), null);
    if (folder.status < 200 || folder.status >= 300) return (scheduleSweep(24 * HOUR), null);
    const slot = new Date(now);
    if (followUp) slot.setUTCMinutes(0, 0, 0);
    else slot.setUTCHours(0, 0, 0, 0);
    // außenwirkung: niemand (eigener App-Ordner) – Absprache der eigenen Geräte beim Aufräumen im Hintergrund
    if (!(await takeLock(t, OWN_LOCKS, "aufraeumen", slot, { device: platform.info.deviceId, by: s.me }))) return (scheduleSweep(24 * HOUR), null);
    const r = await sweepLocks(t, now);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (r.deleted || r.stopped) appLog("info", "automation", `Sperren aufgeräumt: ${r.deleted} gelöscht, ${r.listed} gelesen${r.stopped ? ", unterbrochen" : ""}${r.more ? ", Rest folgt" : ""}`);
    scheduleSweep(r.more ? HOUR : 24 * HOUR, r.more);
    return r;
  } catch (error) {
    console.warn("Automationen: Sperren aufräumen", error);
    scheduleSweep(24 * HOUR);
    return null;
  }
}

const checked = new Map<ID, number>();

async function tick(now = new Date()) {
  const s = getState();
  if (!s.signedIn) return;
  scanShared(now);
  // Vorlage/Projekt: je Projekt ein eigener Zeitplan (mit `event.project`), Werte und Auslöser wie dort eingestellt
  const instances = allAutomations(s).flatMap((base) =>
    base.scope === "template" || base.scope === "project" ? projectsOf(s, base).map((p) => ({ e: effectiveEntry(s, base, { kind: "project", id: p.id }), projectId: p.id as ID | null })) : [{ e: base, projectId: null as ID | null }],
  );
  for (const { e, projectId } of instances) {
    const trigger = triggerOf(e.def);
    // braucht ein Projekt, Ebene ohne Projekt: läuft nicht (steht als „braucht ein Projekt“ in der Liste, #190)
    if (!("schedule" in trigger) || !isActive(e) || halted(s, e, projectId) || (needsProject(e.def.manifest) && !projectId) || !schedulesHere(s, e)) continue;
    const key = projectId ? `${e.def.id}|${projectId}` : e.def.id;
    const lastRun = runsOf(s, e.def.id).find((r) => r.trigger === "schedule" && (r.projectId ?? null) === projectId);
    // ohne Zeitgrenze: verpasste Läufe (Rechner aus) werden einmal nachgeholt, nicht jeder einzeln
    const since = Math.max(checked.get(key) ?? 0, lastRun ? Date.parse(lastRun.at) : Date.parse(myApprovalOf(s, e.def.id)?.at ?? e.def.approved?.at ?? e.def.updatedAt));
    const due = nextRun(trigger.schedule, new Date(since));
    if (!due || due > now) continue;
    checked.set(key, now.getTime());
    // Schlüssel: letzter fälliger Termin – alle Geräte, die denselben verpassten Termin nachholen, treffen dieselbe Sperre
    let slot = due;
    for (let n = nextRun(trigger.schedule, due); n && n <= now; n = nextRun(trigger.schedule, n)) slot = n;
    try {
      if (!(await takeSlot(s, e, slot, projectId))) continue;
    } catch (error) {
      checked.delete(key);
      console.warn("Automationen: Sperre", error);
      continue;
    }
    // verpasster Termin von vor dem Wiederherstellen (#402): er kann schon gelaufen sein
    if (vorWiederherstellung(getState(), slot.toISOString()) && wirktNachAussen(e.def.code)) {
      interrupted(e, { trigger: "schedule", how: "background", ...(projectId ? { target: { kind: "project" as const, id: projectId } } : {}) }, uid("run"), true);
      continue;
    }
    void runAutomation(e, { trigger: "schedule", how: "background", ...(projectId ? { target: { kind: "project" as const, id: projectId } } : {}) });
  }
}

// ------------------------------------------------ Änderungen anderer: nur bei der freigebenden Person (B1)

const SCAN_EVENTS = ["project.created", "task.created", "task.completed"] as const;
/** Uhren der Geräte gehen nicht gleich: so weit zurück wird erneut geprüft (Doppelte fängt der Erledigt-Schlüssel) */
const SKEW_MS = 10 * 60_000;
/** Freigabe jünger als das: ab der Freigabe prüfen; sonst ist es ein neues Gerät und es beginnt beim heutigen Stand */
const FRESH_MS = 24 * 3_600_000;
let scanTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleScan(ms: number) {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => scanShared(), ms);
}

/**
 * Was Kollegen tun (Projekt angelegt, Aufgabe angelegt/erledigt), läuft nicht mehr auf ihrem Gerät mit ihrem Konto, sondern
 * hier – auf den Geräten der freigebenden Person. Auch nach Urlaub/Neustart: alles seit dem zuletzt geprüften Zeitpunkt
 * (anfangs: seit der eigenen Freigabe), viele erst nach Rückfrage; zwischen den eigenen Geräten entscheidet die Sperre.
 */
export function scanShared(now = new Date()) {
  const s = getState();
  if (!s.signedIn) return;
  const events: QueuedEvent[] = [];
  const marks: Record<ID, string> = {};
  const at = now.toISOString();
  for (const e of eventEntries(s)) {
    if (e.scope === "personal") continue;
    const wanted = SCAN_EVENTS.filter((ev) => waitsHere(s, e, ev));
    if (!wanted.length) continue;
    const last = s.automationScan?.[e.def.id];
    const approvedAt = myApprovalOf(s, e.def.id)?.at ?? e.def.approved?.at;
    // erster Blick auf diesem Gerät: ab der eigenen Freigabe, wenn sie frisch ist (sonst alles seit Monaten), ohne Spielraum
    const from0 = last ? new Date(Date.parse(last) - SKEW_MS).toISOString() : approvedAt && now.getTime() - Date.parse(approvedAt) < FRESH_MS ? approvedAt : at;
    // höchstens `SCAN_MAX_MS` zurück: so lange stehen die Sperren gegen doppelte Läufe zwischen meinen Geräten (sperren.ts)
    const floor = new Date(now.getTime() - SCAN_MAX_MS).toISOString();
    const from = from0 < floor ? floor : from0;
    const push = (type: AutomationEvent, id: ID, von: string) => events.push({ key: eventKey(e.def.id, type, id), automationId: e.def.id, trigger: type, target: { kind: KIND_OF[type], id }, at, von, depth: 0 });
    if (wanted.includes("project.created")) for (const p of s.projects) if (p.createdAt >= from && p.createdAt <= at && appliesTo(s, e, p.id)) push("project.created", p.id, p.createdAt);
    if (wanted.includes("task.created") || wanted.includes("task.completed")) {
      for (const task of s.tasks) {
        if (task.deleted || !appliesTo(s, e, task.projectId)) continue;
        if (wanted.includes("task.created") && task.createdAt >= from && task.createdAt <= at) push("task.created", task.id, task.createdAt);
        if (wanted.includes("task.completed") && task.completedAt && task.completedAt >= from && task.completedAt <= at) push("task.completed", task.id, task.completedAt);
      }
    }
    marks[e.def.id] = at;
  }
  if (!Object.keys(marks).length) return;
  store("", (d) => {
    d.automationScan = { ...d.automationScan, ...marks };
    if (events.length) enqueueEvents(d, holdAvalanche(events, d, "items"));
  });
  if (events.length) {
    publishProblems();
    void drainQueue();
  }
}

/** Lawinenschutz für nachgeholte Dateien: mehr als AVALANCHE je Automation → zurückgehalten bis zur Entscheidung */
export function holdAvalanche(events: QueuedEvent[], s: State, kind: "files" | "items" = "files"): QueuedEvent[] {
  const fresh = events.filter((e) => !isDone(s, e.key) && !(s.automationQueue ?? []).some((q) => q.key === e.key));
  const per = new Map<ID, number>();
  for (const e of fresh) per.set(e.automationId, (per.get(e.automationId) ?? 0) + 1);
  const at = new Date().toISOString();
  return fresh.map((e) => ((per.get(e.automationId) ?? 0) > AVALANCHE ? { ...e, held: `${kind}|${e.automationId}|${at}` } : e));
}

/** Entscheidung im ⚡-Menü: alle nachgeholten Dateien laufen lassen oder überspringen */
export function decideFiles(group: string, how: "all" | "skip") {
  const g = heldGroups(getState()).find((x) => x.group === group);
  if (!g) return;
  const entry = findAutomation(getState(), g.automationId);
  store("", (d) => {
    decideHeld(d, group, how);
    if (how === "skip") addRun(d, { id: uid("run"), automationId: g.automationId, name: entry?.def.manifest.name ?? g.automationId, scope: entry?.scope ?? "personal", trigger: "skip", subject: t("automations.skippedFiles", { count: g.count }), at: new Date().toISOString(), ms: 0, status: "ok", calls: [], logs: [] });
  });
  publishProblems();
  void drainQueue();
}

async function watchExplorer() {
  const files = platform.files;
  if (!files?.onChange || !files.index) return;
  const fs = await import("../../platform/filesync");
  const { localRoots } = await import("../../platform/localfs");
  const deps: ExplorerDeps = {
    state: getState,
    // wie an Rust gemeldet (umbenannter Projektordner: der bisherige, bis der neue auf der Platte liegt, #281)
    rootPath: (rootId) => fs.localRootMap().get(rootId) ?? localRoots(getState(), platform.info.deviceId).get(rootId) ?? null,
    // still: Index nicht bereit: die Automation sieht den Zustand, der nächste Lauf liest neu
    list: async (rootId, rel) => (await files.index!.list(rootId, rel, { limit: 5000 }).catch(() => null))?.items ?? [],
    materialize: fs.materialize,
    // still: Index nicht bereit: die Automation sieht den Zustand, der nächste Lauf liest neu
    stats: async (rootId, rels) => (await files.index!.stats(rootId, rels).catch(() => [])) ?? [],
    automations: () => eventEntries(getState()).filter((e) => waitsHere(getState(), e, "file.created")).map((e) => ({ id: e.def.id, scope: e.scope })),
    now: () => Date.now(),
  };
  // Neustart/Urlaub bzw. „alles neu“: seit dem gespeicherten Stand hinzugekommene Dateien – viele erst nach Rückfrage
  const added = (batch: { rootId: string; rels: string[] }) => {
    if (!deps.automations().length) return;
    void addedEvents(deps, batch.rootId, batch.rels).then((events) => {
      if (!events.length) return;
      store("", (d) => enqueueEvents(d, holdAvalanche(events, d)));
      publishProblems();
      void drainQueue();
    });
  };
  await files.onAdded?.(added);
  // still: Index nicht bereit: die Automation sieht den Zustand, der nächste Lauf liest neu
  for (const batch of (await files.takeAdded?.().catch(() => [])) ?? []) added(batch);
  await files.onChange((changes) => {
    if (!deps.automations().length) return;
    void explorerEvents(deps, changes).then((events) => {
      if (!events.length) return;
      store("", (d) => enqueueEvents(d, events));
      void drainQueue();
    });
  });
}

let started = false;

/** Einmal nach dem Start (platform/session.ts). Mobil: nur Läufe von Hand. */
export function startAutomations(options: { background: boolean }) {
  if (started) return;
  started = true;
  const early = takeEarly();
  // Freigaben von vor #354: die heutigen Werte einmal festhalten (danach gilt ein fremder neuer Wert erst nach Freigabe)
  if (getState().signedIn) store("", (d) => void recordValueApprovals(d));
  if (!options.background) return;
  onStateChange(onChange);
  // eigene Änderungen vor dem Start (Zuordnen in den ersten Sekunden): einmal nachspielen (features/automations/early.ts)
  replayEarly(early);
  // Punkt am ⚡-Symbol aktuell halten (nur wenn sich Automationen, Läufe oder Cursor ändern)
  onStateChange((prev, next) => {
    if (prev.setup?.automations !== next.setup?.automations || prev.personalSetup !== next.personalSetup || prev.automationRuns !== next.automationRuns || prev.automationCursors !== next.automationCursors || prev.templates !== next.templates || prev.projects !== next.projects || prev.people !== next.people) queueMicrotask(publishProblems);
  });
  setTimeout(publishProblems, 3_000);
  // Infobereich und Autostart (src-tauri/src/background.rs) nur, solange Ereignis-/Zeitplan-Automationen laufen
  onStateChange((prev, next) => {
    if (prev.setup?.automations !== next.setup?.automations || prev.personalSetup !== next.personalSetup || prev.automationBackground !== next.automationBackground) queueMicrotask(syncBackground);
  });
  setTimeout(syncBackground, 2_000);
  // Einstellung „Anhänge ablegen“ → Automation (sobald jemand mit dem Recht die App öffnet; auch nach dem Einrichten)
  setTimeout(() => void adoptLegacyRules().then(() => upgradeBuiltins()).then(() => refreshBuiltinApprovals()).then(() => retryPathFailures()), 4_000);
  // neue mitgelieferte Fassung auch, wenn die Einrichtung erst mit dem Abgleich kommt
  onStateChange((prev, next) => {
    if ((prev.setup?.automations !== next.setup?.automations || prev.personalSetup !== next.personalSetup) && upgradeDue(next)) queueMicrotask(() => void upgradeBuiltins());
  });
  onStateChange((prev, next) => {
    // nur wenn die Einrichtung neu entsteht (nicht bei jeder Änderung – das stört Eingaben im Einrichtungsfenster)
    if (!prev.setup && next.setup && !attachmentsAutomation(next)) queueMicrotask(() => void adoptLegacyRules());
  });
  // Was vor dem letzten Beenden/Absturz offen blieb, zuerst
  setTimeout(() => void drainQueue(), 5_000);
  setTimeout(() => void pumpAll(), 15_000);
  setTimeout(() => void tick(), 20_000);
  // abgelaufene Sperren: nicht im Startgedränge
  scheduleSweep(10 * 60_000);
  // Dateien aus dem Explorer (Ort-Register, kein eigener Wächter)
  void watchExplorer();
  setInterval(() => {
    void tick();
    // Einträge mit Wartezeit (Mail unter ihrer Outlook-ID gerade nicht da, #293), die jetzt fällig sind
    if (getState().automationQueue?.some((q) => q.retryAt && dueNow(q, new Date()))) void drainQueue();
  }, 30_000);
  setInterval(() => void pumpAll(), 60_000);
}

/**
 * Anhang-Regel → mitgelieferte Automation „Mailanhänge ablegen“ (einmal, durch jemanden mit dem Vorlagen-Recht; bis
 * dahin legt der bisherige Weg ab). Bisherige Werte samt Vorlagen/Projekten werden übernommen.
 */
let adopting = false;
export async function adoptLegacyRules(): Promise<boolean> {
  const s = getState();
  if (adopting || !s.signedIn || !s.setup || attachmentsAutomation(s) || !hasRight(s, "editTemplates")) return false;
  adopting = true;
  try {
    const { builtins } = await import("./builtins");
    const code = builtins().find((b) => b.key === "mail-attachments")!.code();
    const info = await readManifest(code);
    const now = new Date();
    const def: AutomationDef = { id: ATTACHMENTS_AUTOMATION, code, manifest: info.manifest as AutomationManifest, enabled: true, createdBy: s.me, createdAt: now.toISOString(), updatedAt: now.toISOString(), builtin: "mail-attachments" };
    if (attachmentsAutomation(getState())) return false;
    mutate(t("automations.adoptedRule"), (d) => adoptAttachmentRule(d, def, now), { undoable: false });
    return true;
  } catch (error) {
    // z. B. QuickJS nicht ladbar: bisheriger Weg legt weiter ab, nächster Start versucht es neu
    console.warn("Automationen: Übernahme der Anhang-Regel", error);
    return false;
  } finally {
    adopting = false;
  }
}

/**
 * Freigaben mitgelieferter Automationen auf den neuen Fingerabdruck heben (B1): nur für eigene Freigaben (Verweis nennt
 * mich) und nur, wenn der Code genau der mitgelieferte ist – kein fremder Code wird so freigegeben.
 */
export function refreshBuiltinApprovals(): number {
  const s = getState();
  const stale = allAutomations(s).filter((e) => e.scope !== "personal" && approvedBySelf(s, e.def) && trustedBuiltin(e.def) && (needsApproval(e) || !approvedByMe(s, e.def)));
  if (!stale.length) return 0;
  store("", (d) => {
    for (const e of stale) approveAutomation(d, e.def.id);
  });
  return stale.length;
}

let lastBackground = "";
function syncBackground() {
  const api = platform.background;
  if (!api) return;
  const w = backgroundWanted(getState());
  const key = `${w.keep}|${w.autostart}`;
  if (key === lastBackground) return;
  lastBackground = key;
  void api.set(w.keep, w.autostart).then(
    () => void import("../../platform/hinweise").then((m) => m.behoben("automation:hintergrund")),
    (error) => {
      lastBackground = "";
      console.warn("Hintergrundbetrieb", error);
      void import("../../platform/hinweis-melden").then((m) => m.meldeHintergrund(error, syncBackground));
    },
  );
}

/** Für Tests: Beobachter direkt anstoßen */
export const __test = { onChange, tick, scanShared, reset: () => (checked.clear(), getState().automationHalts && store("", (d) => void delete d.automationHalts)) };

export { codeHash };
