// Ladeleiste (#291): dünner Balken am unteren Rand der Reiterleiste bzw. oben in der Projektleiste, solange die Bereiche
// ihren Stand aus Microsoft 365 lesen (store/laden.ts: erster Abgleich der Sitzung, „Neu aus Microsoft 365 laden“). Der
// bisherige Stand bleibt darunter sichtbar; der Balken wächst mit dem Schritt des Abrufs (graph/progress.ts). Ohne
// Text; Tooltip und Screenreader nennen den Anlass.

import { useLaden } from "../store/laden";
import { useSyncProgress, type SyncStep } from "../graph/progress";
import { t } from "../i18n";

/** Reihenfolge der Schritte im Abruf (graph/pull.ts) – Anteil der Leiste */
const ORDER: SyncStep[] = ["account", "mail", "sharedMail", "calendar", "contacts", "teams", "tasks", "notes", "projects", "files", "apply", "save"];

export function Ladeleiste(props: { className?: string }) {
  const anlass = useLaden();
  const p = useSyncProgress();
  if (!anlass) return null;
  const i = p.step ? ORDER.indexOf(p.step) : -1;
  const percent = Math.round(((i + 1) / (ORDER.length + 1)) * 100);
  const label = anlass === "rebuild" ? t("help.rebuild") : t("common.loading");
  return (
    <span className={`app-ladeleiste${props.className ? ` ${props.className}` : ""}`} role="progressbar" aria-label={label} data-tip={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} data-laden={anlass}>
      <span style={{ width: `${Math.max(6, percent)}%` }} />
    </span>
  );
}
