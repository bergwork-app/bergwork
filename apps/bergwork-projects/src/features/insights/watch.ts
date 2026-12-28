// Hinweis, wenn der Abgleich mit Outlook ein Zeitsegment entfernt oder einen Konflikt meldet – mit
// „Wiederherstellen“ (eigene Aktion, eigener Undo-Schritt). Änderungen aus Microsoft 365 selbst kommen nie in den Verlauf.

import { getState, mutate, onStateChange, warmWhenIdle } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";

// graph/timecal (mit der Abrechnung) erst beim Klick laden: liegt sonst im Startpfad
const restore = (id: string) => import("../../graph/timecal").then(({ restoreNotice }) => mutate(t("insights.segmentRestored"), (d) => void restoreNotice(d, id)));

onStateChange((prev, next, source) => {
  if (source !== "external" || prev.timeNotices === next.timeNotices) return;
  const known = new Set((prev.timeNotices ?? []).map((n) => n.id));
  for (const n of next.timeNotices ?? []) {
    if (known.has(n.id)) continue;
    toast(n.text, n.activity || n.work ? { label: t("common.restore"), run: () => void restore(n.id) } : undefined);
  }
});

// Unternehmensauswertung: Sätze, Beginn und Ende je Zeitsegment im Leerlauf nach dem Start vorrechnen (sonst bezahlt
// das erste Öffnen die Satzsuche für Zehntausende Segmente, docs/PERFORMANCE.md „Phase D3“)
warmWhenIdle(() => import("../../domain/insights").then((m) => m.warmInsights(getState())));
