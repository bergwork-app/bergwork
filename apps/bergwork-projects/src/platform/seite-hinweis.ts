// Hinweis einer irrtümlich abgelösten, sichtbaren Seite (#400, platform/seite.ts): erst im Fehlerfall geladen, damit der
// Teilkatalog nicht im Startpfad liegt
import "../i18n/hinweise";
import { t } from "../i18n";
import { toast } from "../store/ui";

export function seiteHinweis(): void {
  toast(t("hw.save.failed"), { label: t("fault.reload"), run: () => globalThis.location?.reload() });
}
