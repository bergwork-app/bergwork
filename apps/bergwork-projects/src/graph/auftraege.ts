// Aufträge an Microsoft 365 in Bürosprache (Rückmeldung 24.11.2026: in den Aktivitäten sehen, welche Änderung gerade
// von wo nach wo übertragen wird). Eine Quelle für zwei Anzeigen: die aufgeklappte Aktivität
// „Änderungen werden übertragen“ (shell/ActivityDetails.tsx, alle Aufträge gruppiert) und die Markierung am Objekt selbst
// („wird übertragen“ / „wartet: …“, `useAuftragFuer`). Gelesen wird nur die Warteschlange (graph/queue.ts: `ops`,
// `recent`, `subscribe`) und der Zustand – keine eigene Buchführung. Je Auftrag: was (Art + Name), von wo nach wo,
// Stand mit Grund, seit wann, wohin ein Klick springt. Keine IDs, generisches Maskulinum.
// Nur Typen aus queue.ts: das Modul darf in Listen eingebunden werden, ohne den Abgleich mitzuladen.

import { useSyncExternalStore } from "react";
import type { ID, Scope, State, TabId } from "../domain/types";
import type { QueuedOp } from "./queue";
import { graphSync } from "./boot";
import { projectTitle } from "../domain/selectors";
import { grundAusFehler, grundAusStatus } from "../platform/hinweise";
import { t } from "../i18n";
import "../i18n/aktivitaeten";
import "../i18n/hinweise";

export type AuftragStand = "running" | "waiting" | "next" | "done" | "failed";

export interface Auftrag {
  /** Auftrag (nur als React-Schlüssel, nie angezeigt) */
  id: string;
  /** Objekt, auf das er sich bezieht (Markierung am Objekt) */
  ref: ID;
  /** Art + Name, z. B. „Aufgabe <Titel>“, „Kontakt <Name>“, „Datei <Name>“ */
  was: string;
  /** was mit ihm geschieht: „neu“, „geändert“, „gelöscht“ … */
  aktion: string;
  /** von wo nach wo, z. B. „→ Planner <Projekt> · <Bucket>“, „Dieser PC → SharePoint · <Projekt>/<Ordner>“ */
  wohin: string;
  stand: AuftragStand;
  /** Stand in Worten: „läuft“, „wartet: keine Verbindung“, „Versuch 3 · neuer Versuch in 20 s“ */
  text: string;
  /** hängt (wartet mit Grund, Fehlversuche, Freigabe, Firmenteam) */
  haengt: boolean;
  /** seit wann (eingereiht bzw. erledigt) */
  seit: number;
  /** Sprung zum Objekt */
  ziel?: AuftragZiel;
}

export interface AuftragZiel {
  projectId?: ID;
  scope?: Scope;
  tab: TabId;
  item?: ID | null;
}

// ---------------------------------------------------------------- Zeit

/** Dauer kurz: „12 s“, „3 min“, „1:05 h“ */
export function dauer(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("ad.ago.s", { n: s });
  const min = Math.floor(s / 60);
  if (min < 60) return t("ad.ago.min", { n: min });
  return t("ad.ago.h", { h: Math.floor(min / 60), m: String(min % 60).padStart(2, "0") });
}

/** HTTP-Status aus dem Fehlertext der Warteschlange („PATCH /planner/tasks/…: 403 …“) */
export const statusAusText = (text: string | undefined): number | undefined => {
  const m = /:\s(\d{3})\b/.exec(text ?? "");
  return m ? Number(m[1]) : undefined;
};

/** Grund eines Fehlversuchs: „Microsoft 365 ist überlastet (429)“ bzw. „kein Zugriff“ */
export function grundVon(error: string): string {
  const status = statusAusText(error);
  if (status) return t("ad.q.status", { reason: t(`hw.warum.${grundAusStatus(status).grund}` as "hw.warum.unknown"), status });
  const g = grundAusFehler(error).grund;
  return t(`hw.warum.${g}` as "hw.warum.unknown");
}

// ---------------------------------------------------------------- Stand

export interface Stand {
  stand: AuftragStand;
  /** mit Zeitangaben („neuer Versuch in 20 s“) */
  text: string;
  haengt: boolean;
  /** Grund ohne Zeitangabe (Markierung am Objekt): „keine Verbindung“, „Microsoft 365 ist überlastet (429)“ */
  grund?: string;
}

/** Stand eines offenen Auftrags: läuft, als Nächstes, neuer Versuch in …, wartet auf Verbindung/Freigabe/Firmenteam … */
export function standVon(op: QueuedOp, now: number): Stand {
  if (op.started) return { stand: "running", text: op.unknown ? t("ad.q.unknown") : t("ad.q.running"), haengt: false };
  if (op.paused) return { stand: "waiting", text: t(`ad.q.${op.paused}`), haengt: true, grund: t(`ad.q.${op.paused}`) };
  const left = op.nextAt > now ? dauer(op.nextAt - now) : null;
  if (op.attempts > 0 && op.error) {
    const grund = grundVon(op.error);
    return { stand: "waiting", text: [grund, t("ad.q.attempt", { n: op.attempts }), left ? t("ad.q.retryIn", { in: left }) : t("ad.q.next")].join(" · "), haengt: true, grund };
  }
  if (op.waits > 0 && left) return { stand: "waiting", text: t("ad.q.after"), haengt: op.waits >= 10, grund: t("ad.q.after") };
  if (op.kind === "mail.send" && left) return { stand: "waiting", text: t("ad.q.sendIn", { in: left }), haengt: false };
  if (left) return { stand: "waiting", text: t("ad.q.retryIn", { in: left }), haengt: false };
  return { stand: "next", text: t("ad.q.next"), haengt: false };
}

// ---------------------------------------------------------------- was, von wo nach wo, Sprung

type Named = { id: ID; name?: string; title?: string; subject?: string; projectId?: ID };
const find = <T extends { id: ID }>(list: T[] | undefined, id: ID | undefined) => (id ? list?.find((x) => x.id === id) : undefined);
const projekt = (s: State, id: ID | undefined) => {
  const p = find(s.projects, id);
  return p ? projectTitle(p, s) : undefined;
};
const kurz = (text: string | undefined, max = 48) => {
  const one = (text ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one || undefined;
};

/** Pfad eines Ordners in seiner Ablage: „<Ablage>/<Ordner>/…“ */
function ordnerPfad(s: State, parentId: ID | null | undefined, rootLabel: string | undefined): string | undefined {
  const parts: string[] = [];
  for (let id = parentId, guard = 0; id && guard < 30; guard += 1) {
    const f = find(s.files, id);
    if (!f) break;
    parts.unshift(f.name);
    id = f.parentId;
  }
  return [rootLabel, ...parts].filter(Boolean).join("/") || undefined;
}

const AKTION: Record<string, Parameters<typeof t>[0]> = {
  create: "ad.a.new",
  post: "ad.a.new",
  put: "ad.a.new",
  draft: "ad.a.draft",
  folder: "ad.a.new",
  plan: "ad.a.new",
  upload: "ad.a.upload",
  delete: "ad.a.delete",
  cancelOccurrence: "ad.a.cancel",
  rename: "ad.a.rename",
  move: "ad.a.move",
  send: "ad.a.send",
  restore: "ad.a.restore",
  respond: "ad.a.respond",
  react: "ad.a.react",
  pin: "ad.a.pin",
  read: "ad.a.read",
};

/** Was, von wo nach wo und wohin ein Klick springt – je Art des Auftrags */
export function beschreibe(op: Pick<QueuedOp, "kind" | "ref" | "fields" | "data">, s: State): Pick<Auftrag, "was" | "aktion" | "wohin" | "ziel"> {
  const [prefix, verb = ""] = op.kind.split(".") as [string, string?];
  const aktion = t((AKTION[verb] ?? "ad.a.change") as "ad.a.change");
  const arrow = (to: string, from?: string) => (from ? `${from} → ${to}` : `→ ${to}`);
  const was = (noun: Parameters<typeof t>[0], name?: string) => [t(noun as "ad.n.task"), name].filter(Boolean).join(" ");
  const open = (projectId: ID | undefined, tab: TabId, item?: ID | null, scope: Scope = "personal"): AuftragZiel => (projectId && find(s.projects, projectId) ? { projectId, tab, item } : { scope, tab, item });
  switch (prefix) {
    case "contact": {
      const c = find(s.contacts, op.ref);
      return { was: was("ad.n.contact", c?.name), aktion, wohin: arrow(t("ad.to.contacts")), ziel: c ? open(c.projectIds?.[0], "contacts", c.id, "company") : undefined };
    }
    case "task": {
      const x = find(s.tasks, op.ref);
      const p = find(s.projects, x?.projectId);
      const todo = !!x?.graph?.extra?.todoListId || !p?.graph?.extra?.planId;
      const bucket = find(s.buckets, x?.bucketId)?.name;
      const to = todo ? t("ad.to.todo") : [t("ad.to.planner", { project: p ? projectTitle(p, s) : "" }).trim(), bucket].filter(Boolean).join(" · ");
      return { was: was("ad.n.task", x?.title), aktion, wohin: arrow(to), ziel: x ? open(x.projectId, "tasks", x.id) : undefined };
    }
    case "bucket":
    case "plan": {
      const b = prefix === "bucket" ? find(s.buckets, op.ref) : undefined;
      const pid = (b as Named | undefined)?.projectId ?? (prefix === "plan" ? op.ref : undefined);
      return { was: was(prefix === "bucket" ? "ad.n.bucket" : "ad.n.plan", b?.name ?? projekt(s, pid)), aktion, wohin: arrow(t("ad.to.planner", { project: projekt(s, pid) ?? "" }).trim()), ziel: pid ? open(pid, "tasks") : undefined };
    }
    case "event": {
      const e = find(s.events, op.ref);
      return { was: was("ad.n.event", e?.title), aktion, wohin: arrow(t("ad.to.calendar")), ziel: e ? open(e.projectId, "calendar", e.id) : undefined };
    }
    case "segment":
    case "workSegment": {
      const a = prefix === "segment" ? find(s.activities, op.ref) : undefined;
      return { was: was(prefix === "segment" ? "ad.n.segment" : "ad.n.work", a ? (a.title ?? projekt(s, a.projectId)) : undefined), aktion, wohin: arrow(t("ad.to.timeCalendar")), ziel: { scope: "personal", tab: "calendar", item: null } };
    }
    case "mail": {
      const m = find(s.mails, op.ref);
      const folder = find(s.mailFolders, m?.folderId);
      return { was: was("ad.n.mail", kurz(m?.subject)), aktion, wohin: arrow(verb === "move" && folder ? `${t("ad.to.outlook")} · ${folder.name}` : t("ad.to.outlook")), ziel: m ? open(folder?.projectId, "mail", m.id) : undefined };
    }
    case "mailFolder": {
      const f = find(s.mailFolders, op.ref);
      return { was: was("ad.n.mailFolder", f?.name), aktion, wohin: arrow(t("ad.to.outlook")), ziel: f?.projectId ? open(f.projectId, "mail") : { scope: "personal", tab: "mail" } };
    }
    case "mailShare": {
      const m = find(s.mails, op.ref);
      const pid = (op.data?.projectId as ID | undefined) ?? find(s.mailFolders, m?.folderId)?.projectId;
      return { was: was("ad.n.mail", kurz(m?.subject)), aktion, wohin: arrow(t("ad.to.projectFolder", { project: projekt(s, pid) ?? "" }).trim()), ziel: pid ? open(pid, "mail", m?.id ?? null) : undefined };
    }
    case "channel":
    case "chat":
    case "message": {
      const msg = prefix === "message" ? find(s.chat, op.ref) : undefined;
      const ch = find(s.channels, msg?.channelId ?? op.ref);
      const noun = prefix === "message" ? "ad.n.message" : ch?.kind === "chat" || prefix === "chat" ? "ad.n.chat" : "ad.n.channel";
      return { was: was(noun, prefix === "message" ? kurz(msg?.text, 40) : ch?.name), aktion, wohin: arrow([t("ad.to.teams"), ch?.name].filter(Boolean).join(" · ")), ziel: ch ? open(ch.projectId, "chat", ch.id) : undefined };
    }
    case "notebook":
    case "section":
    case "page": {
      const page = prefix === "page" ? find(s.pages, op.ref) : undefined;
      const sec = find(s.sections, page?.sectionId ?? (prefix === "section" ? op.ref : undefined));
      const nb = find(s.notebooks, sec?.notebookId ?? (prefix === "notebook" ? op.ref : undefined));
      const noun = prefix === "page" ? "ad.n.page" : prefix === "section" ? "ad.n.section" : "ad.n.notebook";
      return { was: was(noun, page?.title ?? sec?.name ?? nb?.name), aktion, wohin: arrow([t("ad.to.onenote"), nb?.name].filter(Boolean).join(" · ")), ziel: nb ? open(nb.projectId, "notes", page?.id ?? null) : undefined };
    }
    case "file": {
      const f = find(s.files, op.ref);
      const root = find(s.fileRoots, f?.rootId);
      const place = root?.storage?.kind === "onedrive" ? t("ad.to.onedrive") : root?.storage?.kind === "network" ? t("ad.to.network") : t("ad.to.sharepoint");
      const path = ordnerPfad(s, f?.parentId, root?.projectId ? (projekt(s, root.projectId) ?? root?.label) : root?.label);
      const noun = f?.kind === "folder" || verb === "create" ? "ad.n.folder" : "ad.n.file";
      return { was: was(noun, f?.name), aktion, wohin: arrow([place, path].filter(Boolean).join(" · "), verb === "upload" ? t("ad.from.pc") : undefined), ziel: f ? open(root?.projectId, "files", f.id, root?.kind === "company" ? "company" : "personal") : undefined };
    }
    case "project": {
      const name = projekt(s, op.ref);
      const target: Record<string, string> = { doc: `projekt.json · ${name ?? ""}`, team: `projekt-team.json · ${name ?? ""}` };
      const noun = verb === "doc" ? "ad.n.projectData" : verb === "team" ? "ad.n.projectTeam" : verb === "folder" ? "ad.n.projectFolder" : verb === "plan" ? "ad.n.plan" : "ad.n.project";
      const fallback = verb === "rename" || verb === "move" ? t("ad.to.projectAll") : t("ad.to.m365");
      return { was: was(noun, name), aktion, wohin: arrow((target[verb] ?? fallback).replace(/ · $/, "")), ziel: name ? open(op.ref, "files") : undefined };
    }
    case "eventLink":
    case "mailLink": {
      const pid = (op.data?.projectId as ID | undefined) ?? (find(s.projects, op.ref) ? op.ref : undefined);
      const file = prefix === "eventLink" ? "termine.json" : "mails.json";
      return { was: was(prefix === "eventLink" ? "ad.n.eventLink" : "ad.n.mailLink", projekt(s, pid)), aktion, wohin: arrow([file, projekt(s, pid)].filter(Boolean).join(" · ")), ziel: pid ? open(pid, prefix === "eventLink" ? "calendar" : "mail") : undefined };
    }
    case "doc": {
      // i18n-ignore (Dateinamen)
      const file: Record<string, string> = { setup: "einrichtung.json", personal: "einstellungen.json", time: "zeiten.json", prefs: "ansichten.json", ablagen: "ablagen.json" };
      const noun: Record<string, Parameters<typeof t>[0]> = { setup: "ad.n.doc.setup", personal: "ad.n.doc.personal", time: "ad.n.doc.time", prefs: "ad.n.doc.prefs", ablagen: "ad.n.doc.ablagen" };
      return { was: t((noun[verb] ?? "ad.n.settings") as "ad.n.settings"), aktion, wohin: arrow(file[verb] ?? t("ad.to.m365")) };
    }
    case "group":
      return { was: t("ad.n.group"), aktion, wohin: arrow(t("ad.to.sharepoint")) };
    default:
      return { was: t("ad.op.other"), aktion, wohin: arrow(t("ad.to.m365")) };
  }
}

/** Offener Auftrag in Bürosprache */
export function auftrag(op: QueuedOp, s: State, now: number): Auftrag {
  const st = standVon(op, now);
  return { id: op.id, ref: op.ref, ...beschreibe(op, s), stand: st.stand, text: st.text, haengt: st.haengt, seit: op.createdAt };
}

/** Erledigter bzw. endgültig abgelehnter Auftrag */
export function erledigt(r: { op: QueuedOp; at: number; result: "done" | "failed"; text?: string }, s: State): Auftrag {
  const failed = r.result === "failed";
  return { id: `${r.op.id}:${r.at}`, ref: r.op.ref, ...beschreibe(r.op, s), stand: failed ? "failed" : "done", text: failed ? t("ad.q.failed", { reason: r.text ? grundVon(r.text) : t("hw.warum.unknown") }) : t("ad.q.done"), haengt: failed, seit: r.at };
}

const PRIO_WAIT = (a: Auftrag) => (a.haengt ? 0 : a.stand === "next" ? 2 : 1);

export interface AuftragGruppen {
  laeuft: Auftrag[];
  wartet: Auftrag[];
  fertig: Auftrag[];
  /** davon hängen */
  haengen: number;
}

/** Alle Aufträge gruppiert: läuft gerade, wartet (Hängendes zuerst), fertig in den letzten Minuten (neueste zuerst) */
export function gruppiere(q: { ops: QueuedOp[]; recent?: { op: QueuedOp; at: number; result: "done" | "failed"; text?: string }[] }, s: State, now: number, filter: (op: QueuedOp) => boolean = () => true, recentMs = 10 * 60_000): AuftragGruppen {
  const open = q.ops.filter(filter).map((op) => auftrag(op, s, now));
  const wartet = open.filter((a) => a.stand !== "running").sort((a, b) => PRIO_WAIT(a) - PRIO_WAIT(b) || a.seit - b.seit);
  return {
    laeuft: open.filter((a) => a.stand === "running"),
    wartet,
    fertig: (q.recent ?? []).filter((r) => filter(r.op) && now - r.at < recentMs).map((r) => erledigt(r, s)),
    haengen: wartet.filter((a) => a.haengt).length,
  };
}

// ---------------------------------------------------------------- am Objekt (Markierung „wird übertragen“ / „wartet: …“)

export interface Marke {
  /** hängt (wartet mit Grund) bzw. wird gerade/gleich übertragen */
  haengt: boolean;
  /** „wird übertragen“ bzw. „wartet: keine Verbindung“ – ohne Zeitangabe, ändert sich nicht je Sekunde */
  text: string;
}

/** Markierung eines Objekts aus seinen offenen Aufträgen: hängt einer, zählt der; null = nichts offen */
export function markeFuer(ref: ID, ops: QueuedOp[] | undefined, now = Date.now()): Marke | null {
  const mine = (ops ?? []).filter((o) => o.ref === ref);
  if (!mine.length) return null;
  const stuck = mine.map((o) => standVon(o, now)).find((x) => x.haengt && x.grund);
  return stuck ? { haengt: true, text: t("ad.m.waiting", { reason: stuck.grund! }) } : { haengt: false, text: t("ad.m.sending") };
}

const noop = () => undefined;
const subscribeQueue = (l: () => void) => graphSync()?.queue.subscribe(l) ?? noop;

/**
 * Markierung am Objekt: „wird übertragen“ bzw. „wartet: keine Verbindung“, null = nichts offen. Neu gerechnet nur, wenn
 * sich die Warteschlange ändert (höchstens 4× je Sekunde); der Text enthält keine Zeit, die Zeile zeichnet sich also nur
 * bei einem anderen Stand neu.
 */
export function useAuftragFuer(ref: ID | null | undefined): Marke | null {
  const key = useSyncExternalStore(subscribeQueue, () => {
    if (!ref) return "";
    const m = markeFuer(ref, graphSync()?.queue.ops);
    return m ? `${m.haengt ? 1 : 0}${m.text}` : "";
  });
  return key ? { haengt: key[0] === "1", text: key.slice(1) } : null;
}
