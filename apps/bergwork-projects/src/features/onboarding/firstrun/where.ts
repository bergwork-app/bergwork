// „Änderbar unter …“: Wege zu den Einstellungen, aus den Namen der Fenster und Abschnitte zusammengesetzt (ändert
// sich ein Abschnittsname, stimmt der Hinweis weiter).

import { t } from "../../../i18n";
import "../../../i18n/einstellungen";

export type Where = "newProjects" | "storage" | "team" | "modules" | "work" | "templates" | "mine" | "sidebar" | "access";

export function where(w: Where): string {
  const company = t("common.companySettings");
  switch (w) {
    case "newProjects":
      return `${company} › ${t("onboarding.newProjects")}`;
    case "storage":
      return `${company} › ${t("common.mainStorage")}`;
    case "team":
      return `${company} › ${t("setup.teamAndMailbox")}`;
    case "modules":
      return `${company} › ${t("modules.title")}`;
    case "work":
      return `${company} › ${t("work.title")}`;
    case "templates":
      return `${t("common.company")} › ${t("common.templates")}`;
    case "mine":
      return t("common.mySettings");
    case "sidebar":
      return t("firstRun.whereSidebar");
    case "access":
      return `${t("common.account")} › ${t("access.title")}`;
  }
}
