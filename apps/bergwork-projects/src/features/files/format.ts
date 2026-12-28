import { sameDay, addDays, fmtTime } from "../../domain/dates";
import { dateFormat } from "../../i18n/format";
import { t } from "../../i18n";


/** „Heute, 14:37“, „Gestern, 09:12“, sonst „03.11.2026 14:37“ (Formatierer zwischengespeichert, ≈ 1 ms je neuem) */
export function fmtDate(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const time = fmtTime(d);
  const now = new Date();
  if (sameDay(d, now)) return t("files.today", { time });
  if (sameDay(d, addDays(now, -1))) return t("files.yesterday", { time });
  // 12-Stunden-Uhr (en-US) ist länger: dann zweistelliges Jahr, damit die Spalte „Geändert“ nicht abschneidet
  const h12 = dateFormat({ hour: "numeric" }).resolvedOptions().hour12;
  return `${dateFormat({ day: "2-digit", month: "2-digit", year: h12 ? "2-digit" : "numeric" }).format(d)} ${time}`;
}

/** Spaltenbreite für `fmtDate`: längster Text („28.12.2026 18:48“ 124 px, „Yesterday, 10:48 AM“ 138 px) + 20 px Polster
 *  + Puffer für breitere Windows-Schriften */
export function dateColumnWidth(): string {
  return dateFormat({ hour: "numeric" }).resolvedOptions().hour12 ? "164px" : "148px";
}
