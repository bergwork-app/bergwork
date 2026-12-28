// Gemeinsamer App-Zwischenspeicher für Strg C / Strg X / Strg V / Strg D.
// Kopiert wird immer doppelt: als Objekt in den App-Zwischenspeicher (Aufgabe, Termin, Kontakt …) und als Text/Link
// in die System-Zwischenablage (Einfügen in Word, Teams, Mail …). Beim Einfügen erkennt eine Marke im HTML, ob die
// Systemablage noch unseren Inhalt trägt; sonst kommt fremder Text an die Ansicht (z. B. Zeilen → Aufgaben).
//
// Ansichten melden sich mit `useClipTarget` an. Objekte im DOM tragen `data-clip-kind` und `data-clip-id`;
// das fokussierte Objekt hat Vorrang vor der Auswahl der Ansicht (geöffnetes Objekt).

import { createElement, useEffect, useRef, useSyncExternalStore } from "react";
import type { FileNode, ID, State } from "../domain/types";
import { fileLinkFor, objectLinkFor, shareLink, viewLinkFor, type LinkKind } from "../domain/object-link";
import "../i18n/links";
import { uid } from "../domain/id";
import { toast } from "../store/ui";
import { getActivePane, usePane } from "../store/nav";
import { ClipboardPaste, Copy, CopyPlus, Scissors } from "./icons";
import { t as tr } from "../i18n";
import { kbd } from "../i18n/keys";
import { overlayOpen } from "./keys";

export type ClipKind = "task" | "event" | "contact" | "mail" | "note" | "project" | "file" | "chat";

/** Wie ein Objekt außerhalb der App aussieht */
export interface ClipText {
  /** „Aufgabe“, „2 Termine“ … für Hinweise */
  label: string;
  text: string;
  html?: string;
}

export interface ClipPayload extends ClipText {
  kind: ClipKind;
  mode: "copy" | "cut";
  ids: ID[];
  /** Herkunft (z. B. Projekt der Kontaktliste) für Ausschneiden */
  from?: ID | null;
  token: string;
}

/** Fremder Inhalt aus der System-Zwischenablage */
export interface ExternalClip {
  text: string;
  html: string;
}

export interface ClipTarget {
  kinds: ClipKind[];
  /** Aktuelle Auswahl der Ansicht, wenn kein Objekt fokussiert ist (z. B. die geöffnete Aufgabe) */
  selection?: () => { kind: ClipKind; ids: ID[] } | null;
  describe: (kind: ClipKind, ids: ID[], mode: "copy" | "cut") => ClipText | null;
  /** Herkunftskontext fürs Ausschneiden */
  from?: () => ID | null;
  /** `own` = App-Inhalt (Systemablage unverändert), sonst `external`. true = verarbeitet */
  paste?: (own: ClipPayload | null, external: ExternalClip) => boolean;
  duplicate?: (kind: ClipKind, ids: ID[]) => boolean;
}

// ---------------------------------------------------------------- Zwischenspeicher

let clip: ClipPayload | null = null;
const listeners = new Set<(c: ClipPayload | null) => void>();

export function getAppClipboard() {
  return clip;
}

export function setAppClipboard(next: ClipPayload | null) {
  clip = next;
  for (const l of listeners) l(clip);
}

export function onAppClipboard(listener: (c: ClipPayload | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppClipboard(): ClipPayload | null {
  return useSyncExternalStore(onAppClipboard, getAppClipboard, getAppClipboard);
}

/** Ist dieses Objekt gerade ausgeschnitten? (zum Abblenden) */
export function useIsCut(kind: ClipKind, id: ID): boolean {
  const c = useAppClipboard();
  return !!c && c.mode === "cut" && c.kind === kind && c.ids.includes(id);
}

const escapeHtml = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
const MARK = "data-bergwork-clip";

/** HTML-Fassung für die Systemablage (mit Marke, damit Einfügen den App-Inhalt wiedererkennt) */
function htmlOf(p: ClipPayload) {
  const body = p.html ?? escapeHtml(p.text).replace(/\n/g, "<br>");
  return `<span ${MARK}="${p.token}">${body}</span>`;
}

export const linkHtml = (href: string, text: string) => `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;

/**
 * Link zum Weitergeben (Teams, Mail, Word, Kollegen): geräteübergreifende Kennungen statt lokaler IDs und statt
 * `location.origin` (`http://tauri.localhost`, auf keinem anderen Gerät erreichbar) – domain/object-link.ts, docs/LINKS.md.
 * Leer, wenn es das Objekt nicht gibt.
 */
export function objectLink(s: State, kind: LinkKind, id: ID): string {
  const l = objectLinkFor(s, kind, id);
  return l ? shareLink(l) : "";
}

/** Link auf eine Datei bzw. einen Ordner der Liste */
export function fileLink(s: State, node: FileNode): string {
  const l = fileLinkFor(s, node);
  return l ? shareLink(l) : "";
}

/** Link auf einen Reiter (Projekt oder Bereich) */
export function viewLink(s: State, projectId: ID | null, scope: "personal" | "company", tab: string): string {
  const l = viewLinkFor(s, projectId, scope, tab);
  return l ? shareLink(l) : "";
}

const M365_APP: Partial<Record<LinkKind, string>> = { task: "Planner", file: "SharePoint", note: "OneNote", chat: "Teams", project: "SharePoint" };

/**
 * HTML: Titel als berg:work-Link, dahinter der Weg in Microsoft 365 (`w`), solange der Link kein https ist – Teams und
 * Outlook machen nur Web-Adressen klickbar, Kollegen ohne berg:work und das Handy kommen so trotzdem hin.
 */
export function objectLinkHtml(s: State, kind: LinkKind, id: ID, title: string): string {
  const l = objectLinkFor(s, kind, id);
  if (!l) return escapeHtml(title);
  const href = shareLink(l);
  const app = l.w && /^https:\/\//i.test(l.w) && !/^https:/i.test(href) ? (/to-do\.office/.test(l.w) ? "To Do" : /-my\.sharepoint\.com/i.test(l.w) ? "OneDrive" : M365_APP[l.kind]) : undefined;
  return linkHtml(href, title) + (app ? ` (${linkHtml(l.w!, tr("link.alsoIn", { app }))})` : "");
}

// ---------------------------------------------------------------- Ziele

const targets: { id: number; t: ClipTarget; pane: string | null }[] = [];
/**
 * Angemeldete Ziele, zuletzt angemeldetes zuerst – nur die der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts):
 * Strg C/V wirkt dort, wo man zuletzt geklickt hat
 */
const ordered = () => {
  const pane = getActivePane()?.id ?? null;
  return [...targets].reverse().filter((x) => x.pane === pane);
};
let nextTarget = 0;

/** Ansicht als Ziel für Kopieren/Einfügen anmelden (die zuletzt angemeldete gewinnt) */
export function useClipTarget(target: ClipTarget) {
  const pane = usePane()?.id ?? null;
  const ref = useRef(target);
  ref.current = target;
  useEffect(() => {
    const id = (nextTarget += 1);
    const proxy: ClipTarget = {
      get kinds() {
        return ref.current.kinds;
      },
      selection: () => ref.current.selection?.() ?? null,
      describe: (k, ids, mode) => ref.current.describe(k, ids, mode),
      from: () => ref.current.from?.() ?? null,
      paste: (own, ext) => ref.current.paste?.(own, ext) ?? false,
      duplicate: (k, ids) => ref.current.duplicate?.(k, ids) ?? false,
    };
    targets.push({ id, t: proxy, pane });
    return () => {
      const i = targets.findIndex((x) => x.id === id);
      if (i >= 0) targets.splice(i, 1);
    };
  }, []);
}

/** Fokussiertes Objekt (`data-clip-kind`/`data-clip-id`) oder Auswahl der obersten Ansicht */
function currentSelection(): { kind: ClipKind; ids: ID[]; target: ClipTarget } | null {
  const el = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>("[data-clip-kind][data-clip-id]");
  if (el) {
    const kind = el.dataset.clipKind as ClipKind;
    const target = ordered().find((x) => x.t.kinds.includes(kind))?.t;
    if (target) {
      // fokussiertes Objekt gehört zur Mehrfachauswahl der Ansicht: alle (Explorer, Outlook)
      const sel = target.selection?.();
      if (sel && sel.kind === kind && sel.ids.length > 1 && sel.ids.includes(el.dataset.clipId!)) return { ...sel, target };
      return { kind, ids: [el.dataset.clipId!], target };
    }
  }
  for (const { t } of ordered()) {
    const sel = t.selection?.();
    if (sel?.ids.length) return { ...sel, target: t };
  }
  return null;
}

const topPaste = () => ordered().find((x) => x.t.paste)?.t;

// ---------------------------------------------------------------- Befehle (auch für Menüs und mobil)

function capture(mode: "copy" | "cut", sel = currentSelection()): ClipPayload | null {
  if (!sel) return null;
  const text = sel.target.describe(sel.kind, sel.ids, mode);
  if (!text) return null;
  return { ...text, kind: sel.kind, ids: sel.ids, mode, from: sel.target.from?.() ?? null, token: uid("clip") };
}

function announce(p: ClipPayload) {
  toast(`${p.label} ${p.mode === "cut" ? "ausgeschnitten" : tr("common.copied")}`);
}

/** Systemablage asynchron beschreiben (Menüs, mobil, Rückfall ohne Copy-Ereignis) */
function writeSystem(p: ClipPayload): Promise<void> {
  const nav = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!nav) return Promise.resolve();
  const Item = typeof ClipboardItem !== "undefined" ? ClipboardItem : undefined;
  // still: Systemablage verweigert: die App-Zwischenablage hat es trotzdem (Einfügen in der App geht)
  const plain = () => nav.writeText(p.text).catch(() => undefined);
  if (Item && nav.write)
    return nav
      .write([new Item({ "text/plain": new Blob([p.text], { type: "text/plain" }), "text/html": new Blob([htmlOf(p)], { type: "text/html" }) })])
      .catch(plain);
  return plain();
}

/** Ansicht mit eigener Zwischenablage (Dateien): Objekt in den gemeinsamen Speicher und als Text ins System (fertig,
 * wenn die Systemablage beschrieben ist – danach darf z. B. die Dateiliste für den Explorer sie ersetzen) */
export function publishClip(kind: ClipKind, mode: "copy" | "cut", ids: ID[], text: ClipText): Promise<void> {
  const p: ClipPayload = { ...text, kind, mode, ids, token: uid("clip") };
  setAppClipboard(p);
  return writeSystem(p);
}

/** Bestimmte Objekte kopieren/ausschneiden (Kontextmenü) */
export function copyItems(mode: "copy" | "cut", kind: ClipKind, ids: ID[]) {
  const target = ordered().find((x) => x.t.kinds.includes(kind))?.t;
  if (!target || !ids.length) return;
  const p = capture(mode, { kind, ids, target });
  if (!p) return;
  setAppClipboard(p);
  writeSystem(p);
  announce(p);
}

/** App-Zwischenspeicher einfügen (Kontextmenü, mobil) */
export function pasteNow(): boolean {
  const target = topPaste();
  if (!target) return false;
  return target.paste!(clip, { text: "", html: "" });
}

/** Duplizieren (Kontextmenü) */
export function duplicateItems(kind: ClipKind, ids: ID[]) {
  const target = ordered().find((x) => x.t.kinds.includes(kind))?.t;
  target?.duplicate?.(kind, ids);
}

/** Ausschneiden ist erledigt (nach dem Einfügen wie im Explorer leeren) */
export function consumeCut() {
  if (clip?.mode === "cut") setAppClipboard(null);
}

// ---------------------------------------------------------------- Tastatur und System-Ereignisse

const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']");
const textSelected = () => {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  // nicht `isCollapsed`: Markierung im Shadow-Root (Mail-Karten) gilt dem Dokument als zusammengefallen, toString hat sie (#286)
  return !!sel && sel.rangeCount > 0 && sel.toString().trim().length > 0;
};
/** Ein Dialog, Menü oder Popover hat gerade die Tastatur */
const blocked = () => overlayOpen();

let pendingCopy: ClipPayload | null = null;
let pendingPaste = false;

function onCopyEvent(e: ClipboardEvent, mode: "copy" | "cut") {
  if (e.defaultPrevented || typing(e.target) || textSelected()) return;
  const p = pendingCopy ?? capture(mode);
  pendingCopy = null;
  if (!p || !e.clipboardData) return;
  e.preventDefault();
  e.clipboardData.setData("text/plain", p.text);
  e.clipboardData.setData("text/html", htmlOf(p));
  if (clip?.token !== p.token) {
    setAppClipboard(p);
    announce(p);
  }
}

function onPasteEvent(e: ClipboardEvent) {
  if (e.defaultPrevented || typing(e.target) || blocked()) return;
  pendingPaste = false;
  const target = topPaste();
  if (!target) return;
  const html = e.clipboardData?.getData("text/html") ?? "";
  const text = e.clipboardData?.getData("text/plain") ?? "";
  // Dateien behandelt der Dateien-Reiter selbst
  if (e.clipboardData?.files.length) return;
  const token = html.match(new RegExp(`${MARK}="([^"]+)"`))?.[1];
  const own = clip && ((token && token === clip.token) || (!text && !html)) ? clip : null;
  if (target.paste!(own, own ? { text: "", html: "" } : { text, html })) e.preventDefault();
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || typing(e.target) || blocked()) return;
  const key = e.key.toLowerCase();
  if ((key === "c" || key === "x") && !e.shiftKey) {
    if (textSelected()) return;
    const p = capture(key === "c" ? "copy" : "cut");
    if (!p) return;
    // Das Copy-Ereignis des Browsers folgt und füllt die Systemablage; bleibt es aus, schreiben wir selbst
    pendingCopy = p;
    setAppClipboard(p);
    announce(p);
    setTimeout(() => {
      if (pendingCopy?.token === p.token) {
        pendingCopy = null;
        writeSystem(p);
      }
    }, 60);
  } else if (key === "v" && !e.shiftKey) {
    if (!topPaste()) return;
    pendingPaste = true;
    setTimeout(() => {
      if (!pendingPaste) return;
      pendingPaste = false;
      if (clip) topPaste()?.paste!(clip, { text: "", html: "" });
    }, 80);
  } else if (key === "d" && !e.shiftKey) {
    const sel = currentSelection();
    if (!sel?.target.duplicate) return;
    e.preventDefault();
    sel.target.duplicate(sel.kind, sel.ids);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("copy", (e) => onCopyEvent(e, "copy"));
  document.addEventListener("cut", (e) => onCopyEvent(e, "cut"));
  document.addEventListener("paste", onPasteEvent);
  window.addEventListener("keydown", onKey);
}

/** Gemeinsame Kontextmenü-Einträge (mit Tastenkürzel-Hinweis) */
export function clipEntries(kind: ClipKind, ids: ID[], opts: { cut?: boolean; duplicate?: boolean; paste?: boolean } = {}) {
  const icon = (c: typeof Copy) => createElement(c, { size: 16 });
  return [
    { label: tr("common.copy"), icon: icon(Copy), shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", kind, ids) },
    opts.cut !== false && { label: tr("common.cut"), icon: icon(Scissors), shortcut: kbd("Mod X"), onSelect: () => copyItems("cut", kind, ids) },
    opts.paste && clip && { label: tr("common.paste", { label: clip.label }), icon: icon(ClipboardPaste), shortcut: kbd("Mod V"), onSelect: () => pasteNow() },
    opts.duplicate !== false && { label: tr("common.duplicate"), icon: icon(CopyPlus), shortcut: kbd("Mod D"), onSelect: () => duplicateItems(kind, ids) },
  ].filter(Boolean) as { label: string; icon: JSX.Element; shortcut: string; onSelect: () => void }[];
}

/** Reinen Text in die Systemablage (Link/Pfad kopieren) */
export function copyText(text: string, done = tr("files.copied")) {
  const nav = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!nav) return toast(tr("common.clipboardNotAvailable"));
  void nav.writeText(text).then(
    () => toast(done),
    () => toast(tr("common.clipboardNotAvailable")),
  );
}
