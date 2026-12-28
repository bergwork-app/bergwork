// Warum sich eine Installation nicht selbst aktualisiert, in Alltagssprache (`update_status` in src-tauri/src/update.rs:
// dev, config, package, platform). Nachgeladen mit platform/update.ts und dem Dialog „Über“, nicht im Startpfad.

import { t } from "../i18n";
import "../i18n/about";

export function reasonText(reason: string | undefined): string {
  switch (reason) {
    case "dev":
      return t("update.reasonDev");
    case "config":
      return t("update.reasonConfig");
    case "package":
      return t("update.reasonPackage");
    case "platform":
      return t("update.reasonPlatform");
    default:
      return t("update.reasonUnknown");
  }
}
