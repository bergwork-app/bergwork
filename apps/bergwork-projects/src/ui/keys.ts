// Gemeinsame Regeln für Tastaturkürzel der Ansichten (Mail, Kalender, Aufgaben …), statt je Ansicht eigener Listen.

/** Offene Fenster, Menüs und Popover (auch die Befehlspalette): Ansichten lassen dann ihre Kürzel und ihr Esc */
export const OVERLAYS = ".app-dialog-backdrop, .app-dialog, .ui-menu, .app-popover, .tk-popover";
export const overlayOpen = (): boolean => !!document.querySelector(OVERLAYS);

/** Bereiche der Hülle: Fokus dort gehört nicht der Ansicht (Seitenleiste, Titel-, Reiter-, Zeitleiste) */
const SHELL = ".sidebar, .sidebar-slot, .drawer-backdrop, .titlebar, .tabs, .timebar";

/**
 * Einzeltasten-Kürzel einer Ansicht (↓, E, Entf, M …) nur, wenn der Fokus in ihr steht oder nirgends – nicht, wenn er
 * auf einer Projektzeile der Seitenleiste oder einem Reiter liegt (WCAG 2.1.4, Outlook/VS Code: Kürzel gelten im
 * fokussierten Bereich).
 */
export function inShell(e: KeyboardEvent): boolean {
  const t = e.target;
  return t instanceof Element && t !== document.body && !!t.closest(SHELL);
}

/**
 * Tastatur für Elemente mit role="button" (Zeilen, Termin-Blöcke): Enter UND Leertaste lösen aus wie ein echter Knopf –
 * aber nur das Element selbst, nicht ein Knopf darin („…“ öffnet sein Menü, nicht zusätzlich die Zeile).
 */
export function onActivate(fn: () => void) {
  return (e: { key: string; target: EventTarget; currentTarget: EventTarget; preventDefault: () => void; repeat?: boolean }) => {
    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    if (!e.repeat) fn();
  };
}

/**
 * Tasten, die in der Desktop-App die WebView statt der App treffen würden (Windows/WebView2, Linux/WebKitGTK):
 * F5 und Strg R laden die Oberfläche neu (offene Fenster, Entwürfe weg), Strg P druckt die Oberfläche. Wie Outlook
 * und Teams: kein Neuladen; Drucken nur, wo eine Ansicht es selbst anbietet (Mail druckt die Konversation).
 */
export function webviewAction(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): "reload" | "print" | null {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (key === "f5" || key === "browserrefresh" || (mod && !e.altKey && key === "r")) return "reload";
  if ((mod && !e.altKey && key === "p") || key === "print") return "print";
  return null;
}

/** Desktop: die Standardwirkung dieser Tasten abschalten. Ansichten bekommen die Taste weiter (Mail: Strg P, Strg R). */
export function blockWebviewKeys() {
  window.addEventListener("keydown", (e) => {
    if (webviewAction(e)) e.preventDefault();
  }, true);
}
