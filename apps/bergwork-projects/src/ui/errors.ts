// Fehler in Alltagssprache statt roher Technik („os error 32“, Stacktraces, englische Systemtexte). Die Einzelheiten
// landen im Protokoll, damit ein Fehlerbericht sie weiter enthält.
import { t } from "../i18n";
import { appLog, errorText } from "../platform/applog";

const OS_CODES: Record<string, "errors.notFound" | "errors.denied" | "errors.inUse" | "errors.diskFull"> = {
  "2": "errors.notFound",
  "3": "errors.notFound",
  "5": "errors.denied",
  "13": "errors.denied",
  "32": "errors.inUse",
  "33": "errors.inUse",
  "112": "errors.diskFull",
  "28": "errors.diskFull",
};

/** Text, der schon für Menschen geschrieben ist (übersetzte Meldungen aus der App selbst) */
const plain = (text: string) =>
  text.length <= 200 && !/\n|os error|Error:|\{|\bat\s+\S+\s*\(|0x[0-9a-f]{4,}|errno/i.test(text) &&
  !/\bE[A-Z]{3,}\b|JSON|undefined|\bnull\b|NaN|is not a function|Cannot read|Unexpected token/.test(text);

/** Meldung für den Nutzer; `area` benennt im Protokoll, wo es geschah */
export function userError(error: unknown, area = "ui"): string {
  appLog("warn", area, errorText(error));
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : String(error ?? "");
  const code = /os error (\d+)/i.exec(text)?.[1];
  if (code && OS_CODES[code]) return t(OS_CODES[code]);
  if (/ENOENT|not found|cannot find|nicht gefunden|nicht finden/i.test(text)) return t("errors.notFound");
  if (/EACCES|EPERM|access is denied|permission denied|zugriff verweigert|\b403\b/i.test(text)) return t("errors.denied");
  if (/EBUSY|being used by another process|von einem anderen Prozess verwendet/i.test(text)) return t("errors.inUse");
  if (/ENOSPC|not enough space|nicht genügend speicher/i.test(text)) return t("errors.diskFull");
  if (/failed to fetch|networkerror|network error|offline|timed out|ETIMEDOUT|ECONNRE|dns/i.test(text)) return t("errors.offline");
  if (text && plain(text)) return text;
  // Microsoft-Anmeldung: der Code hilft der IT weiter, der englische Langtext dem Nutzer nicht
  const aad = /AADSTS\d+/.exec(text)?.[0];
  return aad ? `${t("errors.generic")} (${aad})` : t("errors.generic");
}

/**
 * Anmeldefehler bleiben wörtlich (Schlüsselbund-Grenze unter Windows, AADSTS-Codes): Hier braucht der Nutzer bzw. die
 * IT den genauen Grund, und die Texte kommen aus der App bzw. von Microsoft, nicht als Stacktrace.
 */
export const literalError = (error: unknown): string => String(error instanceof Error ? error.message : error);
