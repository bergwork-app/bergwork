// Mitgelieferte Automationen: echter Code wie jede andere (zum Ansehen, Anpassen, als Beispiel für die KI). Wer nicht
// programmiert, füllt nur die Einstellungen aus. Texte in der App-Sprache, Code-Schlüssel englisch wie die API.

import { inLang, t, type Lang } from "../../i18n";
import "../../i18n/automation-readmes";
import { ATTACHMENTS_AUTOMATION, incomingPattern, token } from "../../domain/workspace";
import type { AutomationDef } from "../../domain/automations";

export interface Builtin {
  key: string;
  name: string;
  description: string;
  code: () => string;
  /** README (Markdown) in der App-Sprache; neben dem Code, nicht darin – zählt nicht zum Fingerabdruck */
  readme: () => string;
  /** frühere mitgelieferte Fassungen (wörtlich): gelten weiter als mitgeliefert und werden angehoben */
  previous?: () => string[];
}

const q = (s: string) => JSON.stringify(s);
/** Knöpfe, die mehrere READMEs nennen – mit derselben Beschriftung wie in der Oberfläche */
const common = () => ({ lUndo: t("automations.undoRun"), lRun: t("automations.runNow") });
/** Platzhalter der Vorlage „Konfigurationsdatei“ stehen wörtlich im Hinweis */
const PLACEHOLDERS = { number: "{number}", name: "{name}", title: "{title}" }; // i18n-ignore

export function builtins(): Builtin[] {
  return [
    {
      key: "config-file",
      name: t("automations.builtin.configName"),
      description: t("automations.builtin.configDescription"),
      readme: () => t("automations.readme.configFile", { ...common(), ...PLACEHOLDERS, lTemplate: t("automations.builtin.configTemplate"), lTarget: t("automations.builtin.configTarget"), lEntry: t("automations.builtin.configEntry"), lValue: t("automations.builtin.configValue") }),
      code: () => `// ${t("automations.builtin.configDescription")}
export const manifest = {
  id: "bergwork.config-file",
  version: "1.0.0",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.configName"))},
  description: ${q(t("automations.builtin.configDescription"))},
  trigger: { event: "project.created" },
  settings: {
    template: { type: "path", label: ${q(t("automations.builtin.configTemplate"))}, help: ${q(t("automations.builtin.configTemplateHelp"))}, default: ${q(t("automations.builtin.configTemplateDefault"))} },
    target: { type: "path", label: ${q(t("automations.builtin.configTarget"))}, default: ${q(t("automations.builtin.configTargetDefault"))} },
    entry: { type: "text", label: ${q(t("automations.builtin.configEntry"))}, help: ${q(t("automations.builtin.configEntryHelp"))}, default: "//Entry[@key='ProjectName']/@value" },
    value: { type: "text", label: ${q(t("automations.builtin.configValue"))}, help: ${q(t("automations.builtin.configValueHelp", PLACEHOLDERS))}, default: "{number} {name}" },
  },
  permissions: ["files.read:company,project", "files.write:project"],
};

export default async function (event, bw, settings) {
  const p = event.project;
  // ${t("automations.builtin.configStep1")}
  const parts = settings.target.split("/");
  const name = parts.pop();
  const copy = await bw.file_copy({ fromArea: "company", from: settings.template, projectId: p.id, to: parts.join("/"), name, ifExists: "skip" });
  // ${t("automations.builtin.configStep2")}
  const file = await bw.file_read({ projectId: p.id, path: settings.target });
  const value = settings.value.replace(/\\{(\\w+)\\}/g, (all, key) => (p[key] ?? all)).replace(/\\s+/g, " ").trim();
  const text = bw.xml.set(file.text, settings.entry, value);
  // ${t("automations.builtin.configStep3")}
  await bw.file_write({ projectId: p.id, path: settings.target, text });
  bw.log(${q(t("automations.builtin.configLog"))}, copy.path, value);
}
`,
    },
    {
      key: "project-folders",
      name: t("automations.builtin.foldersName"),
      description: t("automations.builtin.foldersDescription"),
      readme: () => t("automations.readme.projectFolders", { ...common(), lFolders: t("automations.builtin.foldersList") }),
      code: () => `export const manifest = {
  id: "bergwork.project-folders",
  version: "1.0.0",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.foldersName"))},
  description: ${q(t("automations.builtin.foldersDescription"))},
  trigger: { event: "project.created" },
  settings: {
    folders: { type: "text", label: ${q(t("automations.builtin.foldersList"))}, help: ${q(t("automations.builtin.foldersHelp"))}, default: ${q(t("automations.builtin.foldersDefault"))} },
  },
  permissions: ["files.write:project"],
};

export default async function (event, bw, settings) {
  for (const path of settings.folders.split(";").map((x) => x.trim()).filter(Boolean)) {
    await bw.folder_create({ projectId: event.project.id, path });
  }
}
`,
    },
    {
      key: "project-tasks",
      name: t("automations.builtin.tasksName"),
      description: t("automations.builtin.tasksDescription"),
      readme: () => t("automations.readme.projectTasks", { ...common(), lTasks: t("automations.builtin.tasksList"), lDays: t("automations.builtin.tasksDays") }),
      code: () => `export const manifest = {
  id: "bergwork.project-tasks",
  version: "1.0.0",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.tasksName"))},
  description: ${q(t("automations.builtin.tasksDescription"))},
  trigger: { event: "project.created" },
  settings: {
    tasks: { type: "text", label: ${q(t("automations.builtin.tasksList"))}, help: ${q(t("automations.builtin.foldersHelp"))}, default: ${q(t("automations.builtin.tasksDefault"))} },
    days: { type: "number", label: ${q(t("automations.builtin.tasksDays"))}, default: 7 },
  },
  permissions: ["tasks.write"],
};

export default async function (event, bw, settings) {
  const due = new Date(Date.now() + settings.days * 86400000).toISOString().slice(0, 10);
  for (const title of settings.tasks.split(";").map((x) => x.trim()).filter(Boolean)) {
    await bw.task_create({ projectId: event.project.id, title, assigneeIds: event.project.ownerId ? [event.project.ownerId] : [], due });
  }
}
`,
    },
    {
      // Etappe 7: ersetzt die Anhang-Regel als Einstellung; die Übernahme (engine.ts) setzt die bisherigen Werte ein.
      // 1.1.0 (Rückmeldung 22.11.2026): auf Wunsch die Mail selbst als .eml mit ablegen; installierte 1.0.0 hebt
      // engine.ts `upgradeBuiltins` an (Werte bleiben). 1.2.0 (Rückmeldung 23.11.2026: ein Platzhalter ist besser): Vorgabe
      // `*Eingang*/…` statt der Ordnerrolle `{Eingang}` (gespeicherte Werte mit Rolle gelten weiter). 1.3.0 (Büro
      // 24.11.2026): auch gesendete Mails, die man einem Projekt zuordnet, legen die .eml ab (in den Ausgang)
      key: "mail-attachments",
      name: t("automations.builtin.attachName"),
      description: t("automations.builtin.attachDescription"),
      readme: () =>
        t("automations.readme.mailAttachments", {
          ...common(),
          date: token("date"), year: token("year"), month: token("month"), sender: token("sender"), subject: token("subject"), incoming: token("incoming"), pattern: incomingPattern(),
          lPath: t("automations.builtin.attachPath"), lSkip: t("automations.builtin.attachSkip"), lEmpty: t("automations.builtin.attachEmpty"), lMail: t("automations.builtin.attachMail"),
          lOwn: t("automations.levelOwn"), lReset: t("automations.levelReset"),
        }),
      code: attachmentsCode,
      previous: () => [attachmentsCodeV1(), attachmentsCode("1.1.0"), attachmentsCode("1.2.0")],
    },
    {
      key: "weekly-list",
      name: t("automations.builtin.weeklyName"),
      description: t("automations.builtin.weeklyDescription"),
      readme: () => t("automations.readme.weeklyList", common()),
      code: () => `export const manifest = {
  id: "bergwork.weekly-list",
  version: "1.0.0",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.weeklyName"))},
  description: ${q(t("automations.builtin.weeklyDescription"))},
  trigger: { schedule: "0 7 * * 1" },
  permissions: ["tasks.read", "people.read", "projects.read", "mail.draft"],
};

export default async function (event, bw) {
  const { tasks } = await bw.tasks_list({ assignee: "me", status: "open", limit: 200 });
  const { people } = await bw.people_list({});
  const me = people.find((p) => p.me) ?? {};
  const projects = Object.fromEntries((await bw.projects_list({ scope: "company" })).projects.map((p) => [p.id, p.title]));
  const lines = tasks.map((t) => "• " + (projects[t.projectId] ? projects[t.projectId] + ": " : "") + t.title + (t.due ? " (" + t.due.slice(0, 10) + ")" : ""));
  await bw.mail_draft_create({ to: me.email ? [me.email] : [], subject: ${q(t("automations.builtin.weeklySubject"))}, body: lines.join("\\n") || ${q(t("automations.builtin.weeklyEmpty"))} });
  return lines.length;
}
`,
    },
  ];
}

/**
 * „Mailanhänge ablegen“: Anhänge, auf Wunsch die Mail selbst als .eml in denselben Ordner. 1.2.0: Ordner per Muster
 * (`*Eingang*`); "1.1.0" erzeugt die Fassung bis 0.1.18 wörtlich (zum Wiedererkennen und Anheben).
 */
function attachmentsCode(version: "1.1.0" | "1.2.0" | "1.3.0" = "1.3.0"): string {
  const v11 = version === "1.1.0";
  const tokens = { date: token("date"), year: token("year"), month: token("month"), sender: token("sender"), subject: token("subject") };
  const help = v11 ? t("automations.builtin.attachPathHelp", { ...tokens, incoming: token("incoming") }) : t("automations.builtin.attachPathHelpPattern", { ...tokens, pattern: incomingPattern() });
  const path = v11 ? `${token("incoming")}/${token("date")} - ${token("sender")}` : `${incomingPattern()}/${token("date")} - ${token("sender")}`;
  return `// ${t("automations.builtin.attachDescription")}
export const manifest = {
  id: ${q(ATTACHMENTS_AUTOMATION)},
  version: "${version}",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.attachName"))},
  description: ${q(t("automations.builtin.attachDescription"))},
  trigger: { event: "mail.assigned" },
  settings: {
    path: { type: "folder", label: ${q(t("automations.builtin.attachPath"))}, help: ${q(help)}, default: ${q(path)} },
    skipInlineImages: { type: "boolean", label: ${q(t("automations.builtin.attachSkip"))}, default: true },
    emptyFolders: { type: "boolean", label: ${q(t("automations.builtin.attachEmpty"))}, help: ${q(t("automations.builtin.attachEmptyHelp"))}, default: true },
    saveMail: { type: "boolean", label: ${q(t("automations.builtin.attachMail"))}, default: false },
  },
  permissions: ["mail.read", "files.write:project"],
};

export default async function (event, bw, settings) {
  if (!event.mail || !event.project) return;
  const r = await bw.mail_attachments_file({ mailId: event.mail.id, path: settings.path, skipInlineImages: settings.skipInlineImages, emptyFolders: settings.emptyFolders });
  if (r.files) bw.log(${q(t("automations.builtin.attachLog"))}, r.files);
  // ${t("automations.builtin.attachMailStep")}
  if (settings.saveMail${version === "1.3.0" ? "" : ' && event.mail.direction === "in"'}) {
    const eml = await bw.mail_file_eml({ mailId: event.mail.id, path: settings.path });
    if (eml.name && !eml.already) bw.log(${q(t("automations.builtin.attachMailLog"))}, eml.name);
  }
}
`;
}

/** Fassung 1.0.0 (bis 0.1.16) wörtlich – nur zum Wiedererkennen unveränderter Installationen */
function attachmentsCodeV1(): string {
  return `// ${t("automations.builtin.attachDescription")}
export const manifest = {
  id: ${q(ATTACHMENTS_AUTOMATION)},
  version: "1.0.0",
  publisher: "berg:work",
  name: ${q(t("automations.builtin.attachName"))},
  description: ${q(t("automations.builtin.attachDescription"))},
  trigger: { event: "mail.assigned" },
  settings: {
    path: { type: "folder", label: ${q(t("automations.builtin.attachPath"))}, help: ${q(t("automations.builtin.attachPathHelp", { date: token("date"), year: token("year"), month: token("month"), sender: token("sender"), subject: token("subject"), incoming: token("incoming") }))}, default: ${q(`${token("incoming")}/${token("date")} - ${token("sender")}`)} },
    skipInlineImages: { type: "boolean", label: ${q(t("automations.builtin.attachSkip"))}, default: true },
    emptyFolders: { type: "boolean", label: ${q(t("automations.builtin.attachEmpty"))}, help: ${q(t("automations.builtin.attachEmptyHelp"))}, default: true },
  },
  permissions: ["mail.read", "files.write:project"],
};

export default async function (event, bw, settings) {
  if (!event.mail || !event.project) return;
  const r = await bw.mail_attachments_file({ mailId: event.mail.id, path: settings.path, skipInlineImages: settings.skipInlineImages, emptyFolders: settings.emptyFolders });
  if (r.files) bw.log(${q(t("automations.builtin.attachLog"))}, r.files);
}
`;
}

/**
 * README, die gilt: die eigene, sonst bei einer mitgelieferten Automation deren README in der App-Sprache (unabhängig
 * von der Fassung des Codes – auch eine noch nicht angehobene 1.0.0 hat sie, ohne neue Freigabe); sonst leer.
 */
export function readmeOf(def: Pick<AutomationDef, "readme" | "builtin">): string {
  if (def.readme?.trim()) return def.readme;
  return (def.builtin && builtins().find((b) => b.key === def.builtin)?.readme()) || "";
}

/**
 * Was beim Speichern als eigene README bleibt: unverändert die mitgelieferte (deutsch oder englisch) = keine eigene,
 * damit sie mit der App-Sprache und späteren App-Fassungen mitgeht.
 */
export function ownReadme(builtin: string | undefined, text: string): string {
  const trimmed = text.trim();
  const b = builtin ? builtins().find((x) => x.key === builtin) : undefined;
  if (b && (["de", "en"] as const).some((l) => inLang(l, () => b.readme()).trim() === trimmed)) return "";
  return trimmed;
}

/** Leerer Anfang für eigenen Code */
export function blankCode(): string {
  return `export const manifest = {
  name: ${q(t("automations.blankName"))},
  description: "",
  version: "1.0.0",
  trigger: { manual: "project" },
  permissions: ["projects.read"],
};

export default async function (event, bw, settings) {
  bw.log(event.project ? event.project.title : "—");
}
`;
}

/**
 * Mitgelieferter Code dieser App-Fassung (kein fremder Code, deutsch oder englisch): zählt wie eine eigene Freigabe.
 * Frühere mitgelieferte Fassungen (wörtlich) auch – bis `upgradeBuiltins` sie beim Freigebenden anhebt, laufen sie
 * auf den anderen Geräten weiter wie bisher.
 */
export function trustedBuiltin(def: Pick<AutomationDef, "builtin" | "code">): boolean {
  if (!def.builtin) return false;
  const b = builtins().find((x) => x.key === def.builtin);
  if (!b) return false;
  return b.code() === def.code || (["de", "en"] as const).some((l) => inLang(l, () => b.code()) === def.code) || !!previousLang(b, def.code);
}

/** Sprache, in der `code` eine frühere mitgelieferte Fassung von `b` ist (sonst null) */
export function previousLang(b: Builtin, code: string): Lang | null {
  if (!b.previous) return null;
  return (["de", "en"] as const).find((l) => inLang(l, () => b.previous!()).includes(code)) ?? null;
}
