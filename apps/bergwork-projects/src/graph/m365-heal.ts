// Heilung: Verweise, die ein Gerät kennt, projekt.json aber nicht (Rückmeldung 24.11.2026). Bis 0.1.20 schrieben `channel.create`,
// `notebook.create`, `section.create` und `mailFolder.create` die neue ID nur in den eigenen Zustand; Kollegen fanden den
// Kanal höchstens über den gleichen Namen und boten „Kanal anlegen“ an. Jedes Gerät, das so eine Verknüpfung kennt,
// trägt sie nach (exec.ts `healM365`: je Eintrag, nur wo die Datei keinen hat, „none“ bleibt, ETag/412).
//
// Nachgetragen wird nur, was über den Namen nicht ohnehin jeder findet: eine Verknüpfung, die nur aus dem gleichen
// Namen abgeleitet ist, bleibt Ableitung (sichtbar „gleicher Name · ändern“) und wird nicht still zur gespeicherten Wahl.
// `extra` steht für den gelesenen Stand der Datei (map.ts setzt es bei jedem Lesen aus `m365`).

import type { ID, State } from "../domain/types";
import { projectChannel } from "../domain/chat";
import { projectTitle } from "../domain/selectors";
import type { GraphOp } from "./ops";

/**
 * `plans`: Pläne, die der letzte Abgleich in Planner gelesen hat. Die planId wird nur für einen Plan nachgetragen, den es
 * gibt – nie für einen, den ein anderes Gerät gerade gelöscht oder zusammengeführt hat (Büro-Tag BT12: eine 0.1.19-
 * projekt.json ohne den neuen Plan, danach fehlte planId dauerhaft).
 */
export function m365Heals(s: State, pending: Set<ID>, plans?: Set<string>): { projectId: ID; heal: M365Heal }[] {
  const out: { projectId: ID; heal: M365Heal }[] = [];
  for (const p of s.projects) {
    const x = p.graph?.extra;
    // nur Projekte mit gelesener projekt.json; mit eigener Änderung unterwegs schreibt diese ohnehin
    if (!p.graph?.id || !x?.folderId || p.folderOnly || pending.has(p.id)) continue;
    // was die Datei beim letzten Lesen nannte (map.ts `m365ReadOf`); ältere gespeicherte Stände ohne Marke: `extra`
    const read = x.m365Read !== undefined ? new Set(x.m365Read.split(",").filter(Boolean)) : undefined;
    const inDoc = (k: string) => (read ? read.has(k) : !!x[k]);
    const label = projectTitle(p, s);
    const heal: M365Heal = {};
    if (!inDoc("planId") && x.planId && plans?.has(x.planId)) heal.planId = x.planId;
    const ch = projectChannel(s, p.id);
    // gleicher Name findet jede App-Fassung selbst; die Beschreibung „Projekt …“ dagegen erst ab 0.1.22 – und die setzt
    // nur berg:work beim Anlegen für genau dieses Projekt, sie gilt hier als eigene Kennung, nicht als Ableitung
    if (!inDoc("channelId") && ch?.kind === "channel" && ch.graph?.id && ch.name !== label) heal.channelId = ch.graph.id;
    const sec = p.noteSectionId ? s.sections.find((y) => y.id === p.noteSectionId) : undefined;
    const nb = p.notebookId ? s.notebooks.find((y) => y.id === p.notebookId) : undefined;
    if (!inDoc("sectionId") && sec?.graph?.id) {
      heal.sectionId = sec.graph.id;
      if (!inDoc("notebookId") && nb?.graph?.id) heal.notebookId = nb.graph.id;
    } else if (!inDoc("notebookId") && !inDoc("sectionId") && nb?.graph?.id && nb.scope !== "personal" && nb.name !== label) heal.notebookId = nb.graph.id;
    for (const fid of p.outlookFolderIds) {
      const f = s.mailFolders.find((y) => y.id === fid);
      const box = f && s.mailboxes.find((m) => m.id === f.mailboxId);
      const key = box && `outlook:${box.address.toLowerCase()}`;
      if (f?.graph?.id && key && !inDoc(key)) heal[key] = f.graph.id;
    }
    if (Object.keys(heal).length) out.push({ projectId: p.id, heal });
  }
  return out;
}

/** Fehlende Verweise einer projekt.json: `channelId` …, Outlook-Ordner je Postfach als `outlook:<adresse>` (wie `extra`) */
export type M365Heal = Record<string, string>;
const HEAL = "m365:";
/**
 * Auftrag „Verweise in projekt.json nachtragen“: eigener Schlüssel neben dem gewöhnlichen project.doc (sonst nähme das
 * Zusammenführen der Warteschlange ihm die Felder), Einträge flach in `data`, damit sich zwei Nachträge vereinen.
 */
export function m365HealOp(projectId: ID, heal: M365Heal): GraphOp {
  return { key: `project.doc:${projectId}:m365`, kind: "project.doc", ref: projectId, data: Object.fromEntries(Object.entries(heal).map(([k, v]) => [`${HEAL}${k}`, v])) };
}
export function healOf(op: GraphOp): M365Heal | undefined {
  const out: M365Heal = {};
  for (const [k, v] of Object.entries(op.data ?? {})) if (k.startsWith(HEAL) && typeof v === "string" && v) out[k.slice(HEAL.length)] = v;
  return Object.keys(out).length ? out : undefined;
}

/** Verweise, die eine projekt.json nennt, als Liste für `extra.m365Read` (Outlook-Ordner je Postfach `outlook:<adresse>`) */
export function m365ReadOf(m365: unknown): string {
  if (!m365 || typeof m365 !== "object" || Array.isArray(m365)) return "";
  const m = m365 as Record<string, unknown>;
  const keys = Object.entries(m).filter(([, v]) => typeof v === "string" && v).map(([k]) => k);
  const folders = m.outlookFolders && typeof m.outlookFolders === "object" ? (m.outlookFolders as Record<string, unknown>) : {};
  for (const [addr, fid] of Object.entries(folders)) if (typeof fid === "string" && fid) keys.push(`outlook:${addr.toLowerCase()}`);
  return keys.join(",");
}
