// Sieht ein Text wie ein Ort aus (Adresse, berg:work-Link, Laufwerks- oder Netzwerkpfad)? Winzig und nur mit der
// Plattform (ohnehin im Startpfad), damit Einfügen, Ziehen und Links ihn prüfen können, ohne die Ort-Logik
// (features/locate/goTo.ts) in den Startpfad zu ziehen.

import { isOwnWindow, platform } from "../../platform";
import { contentUrl, isWebUrl, openContentUrl } from "../../platform/external-link";

const strip = (text: string) => text.trim().replace(/^"(.*)"$/, "$1");

export function looksLikeLocation(text: string): boolean {
  const x = strip(text);
  return !!x && !/[\r\n]/.test(x) && (/^(https?|bergwork|tauri):\/\/\S+$/i.test(x) || /^[a-z]:[\\/]/i.test(x) || /^\\\\[^\\\s]+\\/.test(x));
}

/** Zum Ort gehen (lädt die Ort-Logik nach); liefert, ob berg:work ihn zeigen konnte */
export async function goTo(text: string, opts: { currentRootId?: string | null; outside?: "offer" | "quiet" } = {}): Promise<boolean> {
  const m = await import("./goTo");
  const r = await m.goToLocation(text, opts);
  return r === "project" || r === "root" || r === "container" || r === "link";
}

/**
 * Links vom Betriebssystem (Klick auf `bergwork://o/…` in Teams, Outlook, Browser; src-tauri/src/links.rs): beim Start
 * und bei jedem weiteren Link abholen und öffnen – nur im Hauptfenster. Einmal beim Start installieren.
 */
export function installObjectLinks(): () => void {
  const links = platform.links;
  if (!links || isOwnWindow) return () => undefined;
  // still: mobil gibt es den Befehl nicht; ein verlorener Link ist kein Fehler der App
  const drain = () => void links.take().then((urls) => urls.forEach((u) => void goTo(u, { outside: "quiet" })), () => undefined);
  drain();
  let off: (() => void) | null = null;
  let closed = false;
  void links.on(drain).then(
    (u) => (closed ? u() : (off = u)),
    () => undefined,
  );
  return () => {
    closed = true;
    off?.();
  };
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Strg V mit einem Pfad/Link irgendwo in der App (nicht in einem Eingabefeld, von niemandem sonst behandelt): dorthin
 * gehen – der Rückweg aus dem Explorer („Adresse kopieren“) und aus dem Browser. Einmal beim Start installieren.
 */
export function installLocationPaste(): () => void {
  const onPaste = (e: ClipboardEvent) => {
    if (e.defaultPrevented || typing(e.target) || typing(document.activeElement) || e.clipboardData?.files.length) return;
    if (document.querySelector("[role=dialog]")) return;
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!looksLikeLocation(text)) return;
    e.preventDefault();
    void goTo(text);
  };
  window.addEventListener("paste", onPaste);
  return () => window.removeEventListener("paste", onPaste);
}

// ---------------------------------------------------------------- Links in Inhalten (#297)

/** Alte Desktop-Links (`http://tauri.localhost/#/…`) führen im Browser ins Leere: nie nach außen */
const appOrigin = (url: string) => /^https?:\/\/tauri\.localhost(?:[/:?#]|$)/i.test(url);

/**
 * Klick auf einen Link in Inhalten – Mail, Chat, Notiz, Aufgabe, Projekt-Eigenschaft, Termin, Kontakt (Rückmeldung
 * 03.12.2026: Links aus der App heraus öffnen sich nicht). Liegt das Ziel in berg:work (berg:work-Link,
 * SharePoint-Ordner, Teams-Kanal …), dort öffnen; sonst nach außen, enge Liste für fremden Inhalt
 * (platform/external-link.ts `openContentUrl`).
 * Scheitert das Suchen in berg:work, öffnet eine Web-Adresse trotzdem – ein Klick bleibt nie folgenlos.
 */
export function openContentLink(href: string): void {
  const url = href.trim();
  if (!url || url.startsWith("#")) return;
  // Mail, Telefon, OneNote: gleich das zuständige Programm (#282), nie in berg:work suchen. Office-, Teams- und
  // OneDrive-Schemata aus fremdem Inhalt öffnen nie (domain/external-url.ts, enge Liste)
  if (contentUrl(url) && !isWebUrl(url)) return void openContentUrl(url);
  // Web-Adresse, berg:work-Link, Pfad: zuerst in berg:work
  const outside = () => void (isWebUrl(url) && !appOrigin(url) && openContentUrl(url));
  goTo(url, { outside: "quiet" }).then((shown) => shown || outside(), outside);
}

/**
 * Beendet dieser Klick eine Markierung (Text im Link mit der Maus markiert)? Dann nicht öffnen – markierter Text muss
 * sich kopieren lassen (Rückmeldung 30.11.2026: markierter Text muss sich überall kopieren lassen).
 * Ein Klick ohne Ziehen setzt die Markierung beim Drücken zurück, sie ist dann leer.
 */
export function endsSelection(link: Element): boolean {
  const sel = link.ownerDocument?.getSelection?.();
  if (!sel || !sel.rangeCount) return false;
  // im Shadow-DOM der Mail-Karten gilt die Markierung dem Dokument als zusammengefallen (ui/textCopy.ts)
  const root = link.getRootNode();
  const composed = (sel as Selection & { getComposedRanges?: (o: { shadowRoots: ShadowRoot[] }) => StaticRange[] }).getComposedRanges;
  if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot && composed) {
    try {
      return composed.call(sel, { shadowRoots: [root] }).some((r) => !r.collapsed);
    } catch {
      /* ältere Engines: unten */
    }
  }
  return !sel.isCollapsed && sel.toString().trim().length > 0;
}

/** Link zum Ereignis (auch in Shadow-DOM der Mailansicht): erstes `a[href]` im Ereignispfad */
const linkOf = (e: Event): HTMLAnchorElement | null => {
  // nodeType statt instanceof: Knoten im iframe einer Mail stammen aus einem anderen Fenster
  for (const n of e.composedPath()) if ((n as Node).nodeType === 1 && (n as Element).localName === "a" && (n as Element).hasAttribute("href")) return n as HTMLAnchorElement;
  return null;
};

/**
 * Jeder Link in diesem Dokument (Hauptfenster, Projektfenster, iframe einer Mail), den keine Darstellung selbst
 * behandelt: nach außen über `openContentLink`, nie im App-Fenster navigieren. Interne Sprünge (`#/…`, gleiche Herkunft) und
 * Downloads bleiben, wie sie sind. Einmal je Dokument installieren; liefert das Abmelden.
 */
export function installLinkRouter(doc: Document = document): () => void {
  const onClick = (e: MouseEvent) => void followLink(e, doc === document);
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}

/**
 * Einen Klick auf einen Link behandeln (Dokument, iframe, Shadow-DOM der Mailansicht): `true` = es war ein Link, der
 * jetzt über `openContentLink` geht (oder nur markiert wurde). `inApp`: Links mit der Herkunft der App bleiben in der App.
 */
export function followLink(e: MouseEvent, inApp = true): boolean {
  if (e.defaultPrevented || e.button !== 0) return false;
  const a = linkOf(e);
  if (!a || a.hasAttribute("download")) return false;
  const raw = a.getAttribute("href") ?? "";
  if (!raw || raw.startsWith("#")) return false;
  // gleiche Herkunft wie die App (Ansichten, alte Desktop-Links unter Windows): bleibt in der App
  if (inApp && a.ownerDocument === document && a.origin === location.origin) return false;
  e.preventDefault();
  if (!endsSelection(a)) openContentLink(raw);
  return true;
}
