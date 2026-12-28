// Links auf berg:work-Objekte, die auf jedem Gerät und bei jeder Person dasselbe Objekt treffen (docs/LINKS.md).
// Ein Link trägt nur geräteübergreifende Kennungen: Projektkennung aus projekt.json, Ordner in Microsoft 365
// (driveId + itemId), Planner-/To-Do-ID, internetMessageId, iCalUId, OneNote-Seiten-ID, Teams-Thread- und Nachrichten-ID,
// driveId + itemId einer Datei, zur Not der Pfad im Projektordner (für alle gleich). Nie lokale IDs oder Pfade dieses
// Geräts. Format `bergwork://o/<art>?<schlüssel>` (öffnet berg:work über das registrierte Schema, src-tauri/src/links.rs);
// sobald die Weiterleitungsseite auf bergwork.app steht (`LINK_WEB_BASE`), dieselben Schlüssel als
// `https://bergwork.app/o/#<art>?…` – im Fragment, damit der Server sie nie sieht.
// Alte Links (`http://tauri.localhost/#/project/<id>/tasks?item=<id>` usw.) werden weiter gelesen und so gut es geht
// aufgelöst (domain/object-link-resolve.ts): lokale ID, sonst Hash der Graph-ID, sonst wenigstens das Projekt.

import type { FileNode, ID, Project, State } from "./types";

/** Weiterleitungsseite (bergwork.app/o/) – erst setzen, wenn sie veröffentlicht ist (Florians Wort, docs/LINKS.md §4) */
export const LINK_WEB_BASE: string | null = null;

export type LinkKind = "project" | "task" | "mail" | "event" | "file" | "note" | "chat" | "contact";
const KINDS: readonly LinkKind[] = ["project", "task", "mail", "event", "file", "note", "chat", "contact"];

export interface ObjectLink {
  kind: LinkKind;
  /** Projektkennung aus projekt.json */
  p?: string;
  /** Projektordner in Microsoft 365: driveId, itemId */
  pd?: string;
  pi?: string;
  /** Name des Projektordners (Ordner-Projekt ohne projekt.json und ohne Graph; Anzeige „wird gesucht“) */
  pn?: string;
  /** ohne Projekt: persönlich oder Unternehmen */
  s?: "personal" | "company";
  /** Graph-ID des Objekts (Planner/To Do, OneNote-Seite, Teams-Nachricht, driveItem, Kontakt, Termin) */
  g?: string;
  /** Datei: driveId */
  d?: string;
  /** Datei: Pfad im Projektordner bzw. in der Ablage („Pläne/Grundriss.pdf“) */
  r?: string;
  /** Mail: internetMessageId (in jedem Postfach gleich) */
  im?: string;
  /** Termin: iCalUId (in jeder Kopie gleich), `at` = Tag eines Serientermins */
  ic?: string;
  at?: string;
  /** Teams: Thread-ID des Kanals bzw. Chats */
  c?: string;
  /** Projekt/Bereich: Reiter (`tasks`, `mail` …) */
  v?: string;
  /**
   * Nur dieses Gerät: lokale ID, ausschließlich solange das Objekt noch keine Kennung aus Microsoft 365 hat (Demo, vor
   * dem ersten Abgleich). Trifft nur auf dem Gerät, auf dem kopiert wurde; anderswo sagt der Hinweis, warum.
   */
  x?: string;
  /** Adresse in Microsoft 365 (Ausweg ohne berg:work) */
  w?: string;
}

// i18n-ignore (Schlüssel im Link, kein Text)
const KEYS = ["p", "pd", "pi", "pn", "s", "v", "g", "d", "r", "im", "ic", "at", "c", "x", "w"] as const;
type Key = (typeof KEYS)[number];

// ---------------------------------------------------------------- Text ↔ Link

const query = (l: ObjectLink) =>
  KEYS.filter((k) => l[k])
    .map((k) => `${k}=${encodeURIComponent(l[k]!)}`)
    .join("&");

/** `bergwork://o/<art>?…` */
export const appObjectLink = (l: ObjectLink) => `bergwork://o/${l.kind}${query(l) ? `?${query(l)}` : ""}`;

/** Der Link zum Weitergeben: https über bergwork.app, sobald die Seite steht, sonst das App-Schema */
export const shareLink = (l: ObjectLink, base: string | null = LINK_WEB_BASE) => (base ? `${base.replace(/\/+$/, "")}/o/#${l.kind}${query(l) ? `?${query(l)}` : ""}` : appObjectLink(l));

const fromParams = (kind: string, params: URLSearchParams): ObjectLink | null => {
  if (!KINDS.includes(kind as LinkKind)) return null;
  const l: ObjectLink = { kind: kind as LinkKind };
  for (const k of KEYS) {
    const v = params.get(k);
    if (v) (l as unknown as Record<Key, string>)[k] = v;
  }
  if (l.s && l.s !== "personal" && l.s !== "company") delete l.s;
  return l;
};

const strip = (text: string) => text.trim().replace(/^[<"(]+|[>")\].,;:!?]+$/g, "");

/** `bergwork://o/…` oder `https://bergwork.app/o/#…` → Link; sonst null */
export function parseObjectLink(text: string): ObjectLink | null {
  const raw = strip(text);
  const app = raw.match(/^bergwork:\/\/o\/([a-z]+)\/?(?:\?(.*))?$/i);
  if (app) return fromParams(app[1]!.toLowerCase(), new URLSearchParams(app[2] ?? ""));
  const web = raw.match(/^https:\/\/(?:www\.)?bergwork\.app\/o\/?(?:#|\?k=)([a-z]+)(?:[?&](.*))?$/i);
  if (web) return fromParams(web[1]!.toLowerCase(), new URLSearchParams(web[2] ?? ""));
  return null;
}

/** Alter App-Link (vor 0.1.22): Hash-Pfad `/project/<id>/<reiter>?item=<id>` aus `http://tauri.localhost/#…` usw. */
export function parseLegacyLink(text: string): string | null {
  const raw = strip(text);
  const m = raw.match(/^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|https:\/\/bergwork\.app\/demo\/projects)\/?(?:index\.html)?#(\/(?:project\/[\w.:-]+|personal|company)\/[a-z]+(?:\?\S*)?)$/i);
  return m ? m[1]! : null;
}

/** Sieht ein Text wie ein berg:work-Link aus (neu oder alt)? */
export const isBergworkLink = (text: string) => !!parseObjectLink(text) || !!parseLegacyLink(text);

// ---------------------------------------------------------------- Objekt → Link

const projectKeys = (p: Project | undefined): Partial<ObjectLink> => {
  if (!p) return {};
  const x = p.graph?.extra;
  const out: Partial<ObjectLink> = {};
  // Projektkennung nur, wenn sie in projekt.json steht (Ordner-Projekte haben je Gerät eigene IDs)
  if (!p.folderOnly) out.p = p.id;
  if (x?.driveId && x.folderId) Object.assign(out, { pd: x.driveId, pi: x.folderId });
  if (!out.p && !out.pi) out.pn = p.name;
  return out;
};

const at = (s: State, projectId: ID | null | undefined, scope: "personal" | "company" = "personal"): Partial<ObjectLink> => {
  const p = projectId ? s.projects.find((x) => x.id === projectId) : undefined;
  return p ? projectKeys(p) : { s: scope };
};

/** Pfad eines Knotens in seiner Ablage („Ordner/Datei.pdf“); undefined, wenn die Kette der Ordner nicht vollständig da ist */
function pathOf(s: State, node: FileNode): string | undefined {
  const parts: string[] = [];
  let n: FileNode | undefined = node;
  for (let guard = 0; n && guard < 64; guard += 1) {
    parts.unshift(n.name);
    if (!n.parentId) return parts.join("/");
    const parentId: ID = n.parentId;
    n = s.files.find((f) => f.id === parentId);
  }
  return undefined;
}

/** Link auf eine Datei bzw. einen Ordner (auch Knoten, die nur in der Liste stehen) */
export function fileLinkFor(s: State, f: FileNode): ObjectLink | null {
  const root = s.fileRoots.find((r) => r.id === f.rootId);
  if (!root) return null;
  const l: ObjectLink = { kind: "file", ...at(s, root.projectId, root.kind === "company" ? "company" : "personal"), g: f.graph?.id, d: f.graph?.extra?.driveId, r: pathOf(s, f), w: f.graph?.webUrl };
  return sharedKey(l) ? l : { ...l, x: f.id };
}

/** Link auf einen Reiter eines Projekts bzw. des persönlichen/Unternehmens-Bereichs */
export function viewLinkFor(s: State, projectId: ID | null, scope: "personal" | "company", tab: string): ObjectLink | null {
  const p = projectId ? s.projects.find((x) => x.id === projectId) : undefined;
  if (projectId && !p) return null;
  return { kind: "project", ...(p ? projectKeys(p) : { s: scope }), v: tab };
}

/** Trägt der Link eine Kennung, die auch auf anderen Geräten gilt? */
export const sharedKey = (l: ObjectLink) => !!(l.g || l.im || l.ic || l.c || l.r || (l.kind === "project" && (l.p || l.pi || l.pn || l.s)));

/** Link auf ein Objekt dieses Geräts (lokale ID) – null, wenn es das Objekt nicht gibt */
export function objectLinkFor(s: State, kind: LinkKind, id: ID): ObjectLink | null {
  const l = linkOf(s, kind, id);
  // noch ohne Kennung aus Microsoft 365: wenigstens auf diesem Gerät treffen (`x`)
  return l && !sharedKey(l) ? { ...l, x: id } : l;
}

function linkOf(s: State, kind: LinkKind, id: ID): ObjectLink | null {
  switch (kind) {
    case "project": {
      const p = s.projects.find((x) => x.id === id);
      return p ? { kind, ...projectKeys(p), w: p.graph?.webUrl } : null;
    }
    case "task": {
      const t = s.tasks.find((x) => x.id === id && !x.deleted);
      if (!t) return null;
      const web = !t.graph ? undefined : t.graph.extra?.todoListId ? `https://to-do.office.com/tasks/id/${encodeURIComponent(t.graph.id)}/details` : s.company.domain ? `https://tasks.office.com/${s.company.domain}/Home/Task/${encodeURIComponent(t.graph.id)}` : undefined;
      return { kind, ...at(s, t.projectId), g: t.graph?.id, w: web };
    }
    case "mail": {
      // Verweise auf Mails sind Unterhaltungen (`conversationId`); die erste Mail mit internetMessageId trägt den Link
      const mails = s.mails.filter((m) => (m.conversationId === id || m.id === id) && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date));
      const m = mails.find((x) => x.internetMessageId) ?? mails[0];
      return m ? { kind, ...at(s, s.conversations[m.conversationId] ?? m.shared?.projectId), im: m.internetMessageId, g: m.graph?.id } : null;
    }
    case "event": {
      const [base, day] = id.split("@");
      const e = s.events.find((x) => x.id === id) ?? s.events.find((x) => x.id === base);
      return e ? { kind, ...at(s, e.projectId), ic: e.linkKey, g: e.graph?.id, ...(day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { at: day } : {}) } : null;
    }
    case "file": {
      const f = s.files.find((x) => x.id === id);
      return f ? fileLinkFor(s, f) : null;
    }
    case "note": {
      const page = s.pages.find((p) => p.id === id);
      const section = page && s.sections.find((x) => x.id === page.sectionId);
      const book = section && s.notebooks.find((b) => b.id === section.notebookId);
      return page ? { kind, ...at(s, book?.projectId), g: page.graph?.id, w: page.graph?.webUrl } : null;
    }
    case "chat": {
      // Nachricht (lokale Nachrichten-ID) oder ganzer Kanal/Chat (lokale Kanal-ID)
      const m = s.chat.find((x) => x.id === id);
      const c = s.channels.find((x) => x.id === (m?.channelId ?? id));
      if (!c) return null;
      return { kind, ...at(s, c.kind === "channel" ? c.projectId : null, c.kind === "channel" && !c.projectId ? "company" : "personal"), c: c.graph?.id, g: m?.graph?.id, w: c.graph?.webUrl };
    }
    case "contact": {
      const c = s.contacts.find((x) => x.id === id);
      return c ? { kind, ...at(s, c.projectIds[0]), g: c.graph?.id } : null;
    }
  }
}
