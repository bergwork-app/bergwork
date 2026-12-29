// Hinweis unten für fertige Downloads (#298, wie Edge/Chrome ohne Overlay): ein Download = Dateiname mit „Öffnen“ und
// „Im Ordner zeigen“; mehrere aus einer Aktion bzw. kurz nacheinander = ein Hinweis „4 Dateien gespeichert“ mit „Im
// Ordner zeigen“. Ohne Datei auf dem Gerät (Browser) nur der Text. Rein, damit der Desktop-Weg prüfbar ist.

import type { Transfer } from "../platform/transfers";
import { t } from "../i18n";

/** So lange nach dem letzten fertigen Download zählt ein weiterer zum selben Hinweis */
export const GROUP_MS = 4000;

type Action = { label: string; run: () => void };

export const androidDownload = (path?: string) => !!path?.startsWith("bw-download:");

export function downloadNotice(items: Pick<Transfer, "name" | "path">[], open: (path: string, reveal: boolean) => void): { text: string; action?: Action; second?: Action } {
  if (items.length === 1) {
    const { name, path } = items[0]!;
    if (!path) return { text: name };
    return { text: name, action: { label: t("transfers.open"), run: () => open(path, false) }, second: { label: androidDownload(path) ? t("transfers.share") : t("transfers.showInFolder"), run: () => open(path, true) } };
  }
  const last = [...items].reverse().find((x) => x.path)?.path;
  return { text: t("transfers.savedFiles", { count: items.length }), ...(last ? { action: { label: t("transfers.showInFolder"), run: () => open(last, true) } } : {}) };
}
