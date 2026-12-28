// Verweise auf Projektobjekte im Chat (Aufgabe, Datei, Mail, Termin, Kontakt, Notizseite, Projekt).
// Ein Verweis ist ein normaler Link im Nachrichtentext: Teams und jede andere App sehen einen Link, Bergwork zeigt daraus
// eine kompakte Karte. Kein eigenes Feld, damit der Abgleich nichts Neues kennen muss. Seit 0.1.22 ist der Link
// `bergwork://o/<art>?…` mit geräteübergreifenden Kennungen (domain/object-link.ts); alte App-Links
// (`…#/project/<id>/tasks?item=<id>`) werden weiter erkannt und so gut es geht aufgelöst.

import type { ID, State, TabId } from "./types";
import { parseObjectLink } from "./object-link";

export type RefKind = "task" | "file" | "mail" | "event" | "contact" | "note" | "project";

export interface ChatRef {
  kind: RefKind;
  /** lokale ID; bei Verweisen aus einem Link erst nach dem Auflösen (`href`) gültig */
  id: ID;
  projectId: ID | null;
  scope: "personal" | "company";
  /** aus einem Link im Text gelesen: der Link (Auflösen über domain/object-link.ts `resolveAnyLink`) */
  href?: string;
}

const TAB: Record<RefKind, TabId> = { task: "tasks", file: "files", mail: "mail", event: "calendar", contact: "contacts", note: "notes", project: "files" };
const KIND: Partial<Record<string, RefKind>> = { tasks: "task", files: "file", mail: "mail", calendar: "event", contacts: "contact", notes: "note" };

/** Hash-Pfad des Objekts (ohne `#`), wie ihn die Navigation versteht */
export function refHash(ref: ChatRef): string {
  const where = ref.projectId ? `/project/${ref.projectId}` : `/${ref.scope}`;
  if (ref.kind === "project") return `${where}/files`;
  return `${where}/${TAB[ref.kind]}?item=${encodeURIComponent(ref.id)}`;
}

/** Verweis auf ein Objekt; null, wenn es das Objekt nicht gibt */
export function refFor(s: State, kind: RefKind, id: ID): ChatRef | null {
  const at = (projectId: ID | null | undefined, scope: "personal" | "company" = "personal"): ChatRef => ({ kind, id, projectId: projectId ?? null, scope });
  switch (kind) {
    case "task": {
      const t = s.tasks.find((x) => x.id === id && !x.deleted);
      return t ? at(t.projectId) : null;
    }
    case "file": {
      const f = s.files.find((x) => x.id === id);
      const root = f && s.fileRoots.find((r) => r.id === f.rootId);
      return f && root ? at(root.projectId, root.kind === "company" ? "company" : "personal") : null;
    }
    case "mail":
      return s.mails.some((m) => m.conversationId === id) ? at(s.conversations[id]) : null;
    case "event": {
      const base = id.split("@")[0];
      const e = s.events.find((x) => x.id === id || x.id === base);
      return e ? at(e.projectId) : null;
    }
    case "contact": {
      const c = s.contacts.find((x) => x.id === id);
      return c ? at(c.projectIds[0]) : null;
    }
    case "note": {
      const page = s.pages.find((p) => p.id === id);
      const section = page && s.sections.find((x) => x.id === page.sectionId);
      const book = section && s.notebooks.find((b) => b.id === section.notebookId);
      return page ? at(book?.projectId) : null;
    }
    case "project":
      return s.projects.some((p) => p.id === id) ? at(id) : null;
  }
}

const LINK = /(?:bergwork:\/\/o\/(task|file|mail|event|contact|note|project)\b|https:\/\/bergwork\.app\/o\/#(task|file|mail|event|contact|note|project)\b|\S*#\/(?:project\/([\w.:-]+)|(personal|company))\/(tasks|files|mail|calendar|contacts|notes))(?:\?[^\s]*)?/g;

/** Ein Link (neu oder alt) als Verweis (sonst null) */
export function parseRef(url: string): ChatRef | null {
  LINK.lastIndex = 0;
  const m = LINK.exec(url);
  if (!m || m.index !== 0 || m[0].length !== url.length) return null;
  return toRef(m);
}

function toRef(m: RegExpExecArray): ChatRef | null {
  const [href, appKind, webKind, projectId, scope, tab] = m;
  const kind = (appKind ?? webKind) as RefKind | undefined;
  if (kind) {
    const link = parseObjectLink(href);
    return link ? { kind, id: "", projectId: null, scope: link.s ?? "personal", href } : null;
  }
  const query = href.split("?")[1];
  const item = query ? new URLSearchParams(query).get("item") : null;
  if (!item) return projectId ? { kind: "project", id: projectId, projectId, scope: "personal", href } : null;
  const legacy = KIND[tab!];
  return legacy ? { kind: legacy, id: item, projectId: projectId ?? null, scope: scope === "company" ? "company" : "personal", href } : null;
}

/** Gleicher Verweis (Karten nicht doppelt) */
const sameRef = (a: ChatRef, b: ChatRef) => a.kind === b.kind && (a.href && b.href ? a.href === b.href : a.id === b.id);

export interface SplitText {
  /** Text ohne Zeilen, die nur aus Verweisen bestehen */
  text: string;
  /** Verweise, die als Karte unter dem Text stehen */
  cards: ChatRef[];
}

/** Zeilen, die nur aus App-Links bestehen, werden zu Karten; Links im Fließtext bleiben (inline als Verweis) */
export function splitRefs(text: string): SplitText {
  const cards: ChatRef[] = [];
  const keep: string[] = [];
  for (const line of text.split("\n")) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    const refs = words.map(parseRef);
    if (words.length && refs.every(Boolean)) {
      for (const r of refs) if (!cards.some((c) => sameRef(c, r!))) cards.push(r!);
    } else keep.push(line);
  }
  return { text: keep.join("\n").replace(/\n+$/, "").replace(/^\n+/, ""), cards };
}

/** Text in Stücke zerlegen: normaler Text und eingebettete App-Links */
export function inlineRefs(text: string): { text: string; ref?: ChatRef }[] {
  const out: { text: string; ref?: ChatRef }[] = [];
  let last = 0;
  LINK.lastIndex = 0;
  for (let m = LINK.exec(text); m; m = LINK.exec(text)) {
    const ref = toRef(m);
    if (!ref) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], ref });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Nachrichtentext mit angehängten Verweisen (je Verweis eine Zeile mit Link, domain/object-link.ts `shareLink`) */
export function withRefs(text: string, links: string[]): string {
  return [text.trim(), ...links].filter(Boolean).join("\n");
}
