// Ansichten je Reiter und globale Dialoge. Jede Ansicht bekommt Kontext (persönlich/Unternehmen/Projekt)
// und optional das ausgewählte Objekt aus der URL.

import { viewTab } from "../platform/view-preload";
import type { ComponentType } from "react";
import { nachladen, type Nachgeladen } from "../ui/nachladen";
import type { ID, Scope, TabId } from "../domain/types";
import type { DialogRequest } from "../store/ui";

export interface ViewProps {
  scope: Scope;
  projectId: ID | null;
  item: ID | null;
}

export interface DialogProps<T extends DialogRequest = DialogRequest> {
  request: T;
  onClose: () => void;
}

type Loader = () => Promise<{ default: ComponentType<ViewProps> }>;

const VIEW_LOADERS: Record<TabId, Loader> = {
  projects: () => import("./projects/ProjectsView"),
  files: () => import("./files/FilesView"),
  mail: () => import("./mail/MailView"),
  tasks: () => import("./tasks/TasksView"),
  chat: () => import("./chat/ChatView"),
  calendar: () => import("./calendar/CalendarView"),
  contacts: () => import("./contacts/ContactsView"),
  notes: () => import("./notes/NotesView"),
  people: () => import("./company/PeopleView"),
  templates: () => import("./projects/TemplatesView"),
  insights: () => import("./insights/InsightsView"),
};

/** Modul der Ansicht der Startadresse schon holen (App.tsx beim Laden; sonst erst nach dem ersten Bild) – Reiter aus `#/<bereich>/<reiter>` bzw. `#/project/<id>/<reiter>` */
export function preloadView(hash: string) {
  const tab = viewTab(hash) as TabId;
  // Vorladen: ein Fehler zeigt sich erst beim Öffnen (neuer Versuch), hier nur im Protokoll
  void VIEWS[tab]?.laden();
}

/**
 * Häufige Reiter nach dem Start im Leerlauf vorladen – nacheinander, je ein Modul pro Leerlaufphase. Ihre Module liegen
 * bewusst nicht im Startpfad (scripts/bundle-budget.mjs); ohne Vorladen kostete der erste Wechsel z. B. in Dateien
 * ~110 ms mehr (Messung 0.1.15). Aufruf erst nach dem Parsen des Zustands (App.tsx), damit nichts um den Start kämpft.
 */
let warmed = false;
export function warmViews(order: TabId[] = ["files", "mail", "tasks", "calendar", "chat"]) {
  if (warmed || typeof window === "undefined") return;
  warmed = true;
  const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 5000 }) : setTimeout(fn, 200));
  const next = (i: number) => {
    const tab = order[i];
    if (!tab) return;
    idle(() => void VIEWS[tab].laden().finally(() => next(i + 1)));
  };
  next(0);
}

export const VIEWS = Object.fromEntries(
  Object.entries(VIEW_LOADERS).map(([tab, load]) => [tab, nachladen(`ansicht:${tab}`, load, { platzhalter: <div className="view-loading" />, beiFehler: "werfen" })]),
) as Record<TabId, Nachgeladen<ViewProps>>;

/** Fenster: scheitert das Laden, zeigt es die Fehlergrenze des Dialog-Hosts (shell/Overlays.tsx) */
const dialog = (type: string, load: () => Promise<{ default: ComponentType<DialogProps<never>> }>) => nachladen<DialogProps<never>>(`dialog:${type}`, load, { beiFehler: "werfen" });

export const DIALOGS: Record<string, Nachgeladen<DialogProps<never>>> = {
  "new-project": dialog("new-project", () => import("./projects/NewProjectDialog")),
  "save-template": dialog("save-template", () => import("./projects/SaveTemplateDialog")),
  "delete-project": dialog("delete-project", () => import("./projects/DeleteProjectDialog")),
  "project-settings": dialog("project-settings", () => import("./projects/ProjectSettingsDialog")),
  "company-setup": dialog("company-setup", () => import("./onboarding/CompanySetupDialog")),
  "setup-join": dialog("setup-join", () => import("./onboarding/JoinDialog")),
  "personal-setup": dialog("personal-setup", () => import("./onboarding/PersonalSetupDialog")),
  "project-folders": dialog("project-folders", () => import("./projects/ProjectFoldersDialog")),
  "rename-objects": dialog("rename-objects", () => import("./onboarding/RenameObjectsDialog")),
  "doc-from-template": dialog("doc-from-template", () => import("./files/FromTemplateDialog")),
  "company-preset": dialog("company-preset", () => import("./onboarding/PresetDialog")),
  "link-folder": dialog("link-folder", () => import("./files/LinkFolderDialog")),
  update: dialog("update", () => import("./update/UpdateDialog")),
  about: dialog("about", () => import("./about/AboutDialog")),
  // „Für Firmen“: Lizenzregeln, Preis auf Anfrage, Anfrage per Mail (packages/ui-bergwork/schliff/enterprise)
  enterprise: dialog("enterprise", () => import("./about/EnterpriseDialog")),
  // „Fehlerbericht erstellen…“: Issue-Text und Link aufs Issue-Formular (schliff/agents, wie die Schnittstelle bug_report)
  "bug-report": dialog("bug-report", () => import("./about/BugReportDialog")),
  // Überblick (#343): Gesamtzustand, Ablagen, Microsoft 365, Team, Verlauf. `ablagen` (#335, Sprung aus Hinweisen auf
  // eine Ablage) und `m365` (#329, Fachblatt Anfragen) öffnen denselben Dialog
  ueberblick: dialog("ueberblick", () => import("./ueberblick/UeberblickDialog")),
  ablagen: dialog("ablagen", () => import("./ueberblick/UeberblickDialog")),
  m365: dialog("m365", () => import("./ueberblick/UeberblickDialog")),
  automations: dialog("automations", () => import("./automations/AutomationsDialog")),
  // Rundgang und „Vollen Umfang freischalten“ liegen im Onboarding-Chunk (firstrun/Layer.tsx)
  tour: dialog("tour", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.TourDialog as ComponentType<DialogProps<never>> }))),
  "full-access": dialog("full-access", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.FullAccessDialog as ComponentType<DialogProps<never>> }))),
  // „Für deine IT“: jedes Recht mit Grund, Datenweg, Herausgeber – zum Weitergeben (Text, PDF)
  "it-info": dialog("it-info", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.ItInfoDialog as ComponentType<DialogProps<never>> }))),
  // Kontowechsel-Rückfrage (graph/sync.ts decideSwitch) – im Onboarding-Chunk
  "account-switch": dialog("account-switch", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.AccountSwitchDialog as ComponentType<DialogProps<never>> }))),
  // Abmelden mit Rückfrage, gesicherten Stand wieder anbieten (shell/sign-out.ts, graph/sync.ts decideRestore)
  "sign-out": dialog("sign-out", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.SignOutDialog as ComponentType<DialogProps<never>> }))),
  "account-restore": dialog("account-restore", () => import("./onboarding/firstrun/Layer").then((m) => ({ default: m.AccountRestoreDialog as ComponentType<DialogProps<never>> }))),
};
