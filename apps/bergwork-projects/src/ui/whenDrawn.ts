// Zeile einer gefensterten Liste ansprechen, sobald sie gezeichnet ist. Bisher fokussierten Mail- und Kontaktliste die
// Zielzeile erst im nächsten Bild und suchten nur eine Handvoll Male. Auf einem ausgelasteten Rechner war die Zeile nach
// Pos1/Ende dann noch nicht gezeichnet, als die Suche aufgab: Sie war ausgewählt, bekam aber nie den Fokus
// (scroll-springen.spec.ts:121 im vollen Lauf auf 9c7703f81). Jetzt gilt:
// - Ist die Zeile schon da, geschieht es sofort, nicht erst im nächsten Bild (sonst trifft ein schnelles Enter noch die
//   alte Zeile, #270).
// - Sonst wartet der Baustein, bis die Liste sie zeichnet, höchstens `limitMs`.
// - Kam sie bis dahin nie, schreibt er eine Protokollzeile ohne Namen.
// Ein neuer Aufruf für dieselbe Liste beendet das Warten des vorigen (schnelles ↓↓↓ oder Pos1 gleich nach Ende).

import { appLog } from "../platform/applog";

const pending = new WeakMap<Element, () => void>();

export const DRAWN_LIMIT_MS = 4000;

/**
 * `fn` mit der Zeile aufrufen, sobald `root.querySelector(selector)` sie findet – sofort oder nach dem Zeichnen.
 * `area`/`what` nur für die Protokollzeile (keine Namen, keine Kennungen).
 */
export function whenDrawn(root: HTMLElement | null | undefined, selector: string, fn: (row: HTMLElement) => void, log: { area: string; what: string }, limitMs = DRAWN_LIMIT_MS): void {
  if (!root) return;
  pending.get(root)?.();
  pending.delete(root);
  const now = root.querySelector<HTMLElement>(selector);
  if (now) return fn(now);
  const started = Date.now();
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    if (pending.get(root) === stop) pending.delete(root);
  };
  const observer = new MutationObserver(() => {
    const row = root.querySelector<HTMLElement>(selector);
    if (!row) return;
    stop();
    fn(row);
  });
  observer.observe(root, { childList: true, subtree: true });
  const timer = setTimeout(() => {
    stop();
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", log.area, `Fokus: ${log.what} nach ${Date.now() - started} ms nicht gezeichnet, Auswahl ohne Fokus`);
  }, limitMs);
  pending.set(root, stop);
}

/** Fokus nachziehen, ohne ihn zu stehlen: nur, wenn er noch in der Liste oder nirgends steht */
export function focusIfStill(root: HTMLElement | null | undefined, row: HTMLElement, opts?: FocusOptions): void {
  const active = document.activeElement;
  if (active && active !== document.body && root && !root.contains(active)) return;
  row.focus(opts);
}

/**
 * Soll der Fokus mit der Tastatur-Auswahl in die Liste gehen? Ja, wenn er schon in der Liste steht. Ebenso, wenn er
 * nirgends steht (`body` bzw. null): Dann bewegt die Liste die Auswahl ohnehin, und der Fokus kommt zurück
 * (`back`; scroll-springen.spec.ts:121, Fokus war auf `body` gefallen).
 * Nie, wenn er in einem anderen Element steht (Leser, Feld, Knopf), und nicht, wenn außerhalb der Liste Text markiert
 * ist: Text markieren im Leser löst nichts aus.
 */
export function listFocusFollow(list: HTMLElement | null | undefined): { follow: boolean; back: boolean } {
  const active = document.activeElement;
  if (list && active && list.contains(active)) return { follow: true, back: false };
  if (active && active !== document.body) return { follow: false, back: false };
  const sel = document.getSelection();
  const marked = !!sel && !sel.isCollapsed && !(list && sel.anchorNode && list.contains(sel.anchorNode));
  return marked ? { follow: false, back: false } : { follow: true, back: true };
}
