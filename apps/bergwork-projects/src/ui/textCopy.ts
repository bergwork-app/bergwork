// Markierten Text kopieren (#286, Rückmeldung 30.11.2026: markierter Text muss sich überall kopieren lassen). Eigene Kontextmenüs ersetzen das Menü des Browsers und damit dessen „Kopieren“: liegt an der Klickstelle
// eine Markierung (auch im Shadow-Root der Mail-Karten), steht „Kopieren“ oben im Menü (ui/menu.tsx).

/** Markierung zum Zeitpunkt des Rechtsklicks (das Menü kann sie danach verschieben) */
export interface TextCopy {
  text: string;
  html: string;
}

const shadowRootsOf = (path: EventTarget[]): ShadowRoot[] => path.filter((n): n is ShadowRoot => typeof ShadowRoot !== "undefined" && n instanceof ShadowRoot);

/** Bereiche der Markierung, auch innerhalb offener Shadow-Roots auf dem Ereignisweg */
function selectedRanges(doc: Document, roots: ShadowRoot[]): Range[] {
  const sel = doc.getSelection();
  // nicht `isCollapsed`: eine Markierung im Shadow-Root gilt dem Dokument als zusammengefallen (Anker am Host)
  if (!sel || !sel.rangeCount) return [];
  const composed = (sel as Selection & { getComposedRanges?: (o: { shadowRoots: ShadowRoot[] }) => StaticRange[] }).getComposedRanges;
  if (composed) {
    try {
      const out = composed.call(sel, { shadowRoots: roots }).map((s) => {
        const r = doc.createRange();
        r.setStart(s.startContainer, s.startOffset);
        r.setEnd(s.endContainer, s.endOffset);
        return r;
      });
      if (out.length) return out;
    } catch {
      // ältere Engines: getRangeAt unten
    }
  }
  const out: Range[] = [];
  for (let i = 0; i < sel.rangeCount; i++) out.push(sel.getRangeAt(i));
  return out;
}

/** Liegt `node` in `owner` – über Shadow-Grenzen hinweg? */
function composedContains(owner: Node, node: Node | null): boolean {
  for (let n: Node | null = node; n; ) {
    if (owner.contains(n)) return true;
    const root = n.getRootNode();
    n = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

const inside = (r: DOMRect, x: number, y: number, pad = 2) => r.width + r.height > 0 && x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;

function htmlOf(ranges: Range[], doc: Document): string {
  const box = doc.createElement("div");
  for (const r of ranges) box.appendChild(r.cloneContents());
  return box.innerHTML;
}

/**
 * Markierter Text an der Stelle des Kontextmenüs: Zeigerstelle innerhalb der Markierung bzw. (Tastatur, ohne Stelle)
 * Markierung im fokussierten Element. Sonst null.
 */
export function selectionAt(e: { clientX: number; clientY: number; target?: EventTarget | null; composedPath?: () => EventTarget[] }, focused?: Element | null): TextCopy | null {
  if (typeof document === "undefined") return null;
  const path = e.composedPath?.() ?? [];
  const target = (path[0] ?? e.target ?? null) as Node | null;
  // Markierung in einem Eingabefeld (Checkliste, Titel …): steht nicht in der Dokument-Markierung
  const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
  if (field) {
    let from: number | null = null;
    let to: number | null = null;
    try {
      from = field.selectionStart;
      to = field.selectionEnd;
    } catch {
      // Feldart ohne Auswahl
    }
    const text = from !== null && to !== null && to > from && field.type !== "password" ? field.value.slice(from, to) : "";
    return text.trim() ? { text, html: "" } : null;
  }
  const doc = target?.ownerDocument ?? document;
  const ranges = selectedRanges(doc, shadowRootsOf(path)).filter((r) => !r.collapsed);
  if (!ranges.length) return null;
  // Text der ganzen Markierung (auch über Shadow-Grenzen), die Bereiche nur für Stelle und HTML
  const text = doc.getSelection()?.toString() ?? "";
  if (!text.trim()) return null;
  const pointer = !!(e.clientX || e.clientY);
  const hit = ranges.some((r) =>
    pointer
      ? inside(r.getBoundingClientRect(), e.clientX, e.clientY) || [...r.getClientRects()].some((c) => inside(c, e.clientX, e.clientY))
      : !!focused && (composedContains(focused, r.startContainer) || composedContains(focused, r.endContainer)),
  );
  if (!hit) return null;
  const html = htmlOf(ranges, doc);
  return { text, html: html.trim() ? html : "" };
}

/**
 * In die Systemablage: Text und HTML. Zuerst über das Kopieren-Ereignis (synchron in der Klick-Geste, wie Strg C),
 * sonst über die Clipboard-API.
 */
export function copySelection(c: TextCopy): void {
  let done = false;
  const onCopy = (ev: ClipboardEvent) => {
    if (!ev.clipboardData) return;
    ev.clipboardData.setData("text/plain", c.text);
    if (c.html) ev.clipboardData.setData("text/html", c.html);
    ev.preventDefault();
    ev.stopImmediatePropagation();
    done = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    document.execCommand("copy");
  } catch {
    // kein execCommand: Clipboard-API unten
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
  if (done) return;
  const nav = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!nav) return;
  const plain = () => nav.writeText(c.text).catch(() => undefined);
  if (typeof ClipboardItem !== "undefined" && nav.write && c.html)
    void nav.write([new ClipboardItem({ "text/plain": new Blob([c.text], { type: "text/plain" }), "text/html": new Blob([c.html], { type: "text/html" }) })]).catch(plain);
  else void plain();
}
