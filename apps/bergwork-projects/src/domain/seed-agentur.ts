// Zweiter Beispielmandant (`?seed=agentur`): „Studio Nordlicht“, eine Werbeagentur mit sechs Personen.
// Bewusst in allem anders als die Standard-Beispieldaten, damit feste Annahmen auffallen (docs/VERALLGEMEINERUNG.md §5.1):
// eigene Status-Abläufe (Briefing → Konzept → Freigabe Kunde → Umsetzung → Abgerechnet, „Verworfen“ zählt nicht),
// anderes Nummernschema (NL-2026-041, ein Projekt ohne Nummer), andere Ordner (Briefing/Kunde statt Eingang/Ausgang),
// andere Rollen und Projekteigenschaften (Budget, Kampagnenstart, Kanäle), ein englischsprachiger Kunde, kein OneNote,
// Teams-Kanäle nur bei manchen Projekten, Stempeluhr nur bei zwei Personen, andere Arbeitszeiten (Mo–Do, ab 10 Uhr).
// Alle Personen, Firmen und Adressen sind erfunden (Domains *.example).

import type { ActivityInterval, Attachment, FileContent, FileNode, ID, MailMessage, OutlookCategory, ProjectLinkOptions, ProjectTemplate, State, StatusDef, TemplateFolder } from "./types";
import { at, pastBase, workday } from "./dates";
import { instantiate } from "./templates";
import { archiveIncoming, folderId, suggestContact } from "./mail";
import { childStorage, defaultSetup, oneDriveStorage, setRootStorage, sharePointLibrary } from "./workspace";
import { adoptCandidatesAsInRealUse } from "./folder-projects";
import { HIDE_ASSIGNED_IN_INBOX, MAILS_COUNT_AS_OPEN, TASK_FROM_MAIL_COMPLETES_MAIL } from "./behavior";
import { inLang } from "../i18n";

const D = "studio-nordlicht.example";
const f = (name: string, ...children: TemplateFolder[]): TemplateFolder => ({ name, children });
/** Ordner mit Rolle – hier nur „Eingang“, eine Ausgangsrolle gibt es in der Agentur nicht */

/** Eigene Outlook-Hauptkategorien der Agentur */
const CATEGORIES: OutlookCategory[] = [
  { displayName: "Freigabe nötig", color: "preset1" },
  { displayName: "Kunde wartet", color: "preset0" },
  { displayName: "Pitch", color: "preset5" },
  { displayName: "Buchhaltung", color: "preset4" },
  { displayName: "Freelancer", color: "preset9" },
  { displayName: "Auszeit", color: "preset7" },
];

/** Standardablauf des Unternehmens (Projekte ohne Vorlage) */
const WORKFLOW: StatusDef[] = [
  { name: "Neu", kind: "open", isDefault: true, icon: "inbox" },
  { name: "In Arbeit", kind: "active" },
  { name: "Beim Kunden", kind: "waiting", icon: "send", color: "orange" },
  { name: "Fertig", kind: "done" },
];

function templates(): ProjectTemplate[] {
  return [
    {
      id: "tpl-kampagne",
      name: "Kampagne",
      description: "Print, Social und Funk – vom Briefing bis zur Abrechnung",
      icon: "megaphone",
      iconColor: "pink",
      version: 4,
      createdAt: at(-200, "10:00"),
      createdBy: "u-sina",
      active: true,
      folders: [f("Briefing", f("Kunde"), f("Intern")), f("Assets", f("Fotos"), f("Logos"), f("Schriften")), f("Entwürfe", f("Motion")), f("Final", f("Print"), f("Digital")), f("Rechnung")],
      buckets: [
        { name: "Briefing", kind: "open", isDefault: true, icon: "inbox" },
        { name: "Konzept", kind: "active", icon: "lightbulb", color: "yellow" },
        { name: "Freigabe Kunde", kind: "waiting", icon: "hourglass", color: "orange" },
        { name: "Umsetzung", kind: "active", icon: "pen-tool", color: "blue" },
        // Druck läuft extern: nichts zu tun, das Projekt wartet deswegen aber nicht
        { name: "In Produktion", kind: "active", actionable: false, icon: "package", color: "brown" },
        { name: "Freigegeben", kind: "done", icon: "badge-check" },
        { name: "Abgerechnet", kind: "done", icon: "archive", color: "grey" },
        { name: "Verworfen", kind: "canceled" },
      ],
      tasks: [
        { title: "Briefing aufnehmen", bucket: 0, color: "default", notes: "", assigneeRole: "lead" },
        { title: "Moodboard", bucket: 0, color: "default", notes: "", assigneeRole: "artdirection" },
        { title: "Konzept präsentieren", bucket: 0, color: "default", notes: "", assigneeRole: "lead" },
        { title: "Reinzeichnung", bucket: 0, color: "default", notes: "", assigneeRole: "artdirection" },
        { title: "Druckdaten an Produktion", bucket: 0, color: "default", notes: "", assigneeRole: "produktion" },
      ],
      variables: [
        { key: "marke", label: "Marke", type: "text", value: "" },
        { key: "budget", label: "Budget", type: "money", value: "", required: true },
        { key: "kampagnenstart", label: "Kampagnenstart", type: "date", value: "" },
        { key: "kanaele", label: "Kanäle", type: "text", value: "Print, Social" },
      ],
      roles: [
        { key: "kunde", label: "Kunde", required: true },
        { key: "artdirection", label: "Art Direction", kind: "person" },
        { key: "freelancer", label: "Freelancer", kind: "person" },
        { key: "fotografie", label: "Fotografie" },
        { key: "produktion", label: "Produktion" },
      ],
      mailDrafts: [
        {
          to: "f{rollen.kunde.email}",
          subject: "Briefing-Bestätigung f{projekt.name}",
          body: "Hallo f{rollen.kunde.name},\n\ndanke für das Briefing zu f{variablen.marke}. Wir starten mit dem Moodboard und melden uns mit einem ersten Konzept.\n\nKampagnenstart: f{variablen.kampagnenstart}\n\nHerzliche Grüße\nf{ich.name}\nf{unternehmen.name}",
        },
      ],
      // Ordner je Mail nur, wenn etwas angehängt ist
      attachmentRule: { enabled: true, path: "Briefing/Kunde/{Datum} {Absender}", skipInlineImages: true, emptyFolders: false },
      links: { outlook: "team", sharedMailbox: false, channel: true, notes: "none" },
      budget: { hours: 120 },
    },
    {
      id: "tpl-social",
      name: "Social-Media-Betreuung",
      description: "Monatliche Betreuung mit Redaktionsplan",
      icon: "heart",
      iconColor: "purple",
      version: 2,
      createdAt: at(-150, "11:00"),
      createdBy: "u-lea",
      active: true,
      folders: [f("Redaktionsplan"), f("Assets"), f("Posts"), f("Reporting")],
      buckets: [
        // Ideen sammeln, ohne dass sie in „Meine Aufgaben“ auftauchen
        { name: "Ideen", kind: "open", actionable: false, icon: "lightbulb", color: "grey" },
        { name: "Geplant", kind: "open", isDefault: true, icon: "calendar-days" },
        { name: "In Produktion", kind: "active" },
        { name: "Beim Kunden", kind: "waiting", icon: "send", color: "orange" },
        { name: "Live", kind: "done", icon: "rocket", color: "green" },
      ],
      tasks: [
        { title: "Redaktionsplan Monat", bucket: 1, color: "default", notes: "" },
        { title: "Reporting Vormonat", bucket: 1, color: "default", notes: "" },
      ],
      variables: [
        { key: "kanaele", label: "Kanäle", type: "text", value: "Instagram" },
        { key: "posts", label: "Posts pro Woche", type: "number", value: "3" },
      ],
      roles: [{ key: "kunde", label: "Kunde", required: true }],
      mailDrafts: [],
      links: { outlook: "owner", sharedMailbox: false, channel: false, notes: "none" },
    },
  ];
}

const att = (name: string, mime: string, size: number, content?: FileContent): Attachment => ({ id: `att-${name}-${size}`, name, mime, size, content });
const pdf = (seed: number, title: string): FileContent => ({ type: "generated", preview: "pdf", seed, title });
const photo = (seed: number): FileContent => ({ type: "generated", preview: "photo", seed });
const sheet = (seed: number, title: string): FileContent => ({ type: "generated", preview: "sheet", seed, title });
const doc = (seed: number, title: string): FileContent => ({ type: "generated", preview: "doc", seed, title });
const text = (t: string): FileContent => ({ type: "text", text: t });

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><circle cx="20" cy="20" r="14" fill="#2b6fc0"/><text x="42" y="26" font-family="Arial" font-size="14">Alpenmilch</text></svg>\n';

function pastClock() {
  const base = pastBase();
  return { at: (day: number, time: string) => at(day, time, base), W: (offset: number) => workday(offset, base) };
}

const dayKey = (days: number) => at(days, "12:00").slice(0, 10);

/** Werbeagentur-Beispieldaten – immer deutsch (Mails eines englischen Kunden englisch) */
export function seedAgentur(): State {
  return inLang("de", build);
}

function build(): State {
  const s: State = {
    version: 3,
    me: "u-sina",
    signedIn: true,
    company: { id: "co", name: "Studio Nordlicht", domain: D, sharedMailboxId: "mb-hallo", teamName: "Studio Nordlicht", address: { street: "Am Nordhang 4", postalCode: "87436", city: "Bergach", country: "DE" } },
    people: [
      { id: "u-sina", name: "Sina Albrecht", initials: "SA", email: `sina.albrecht@${D}`, title: "Agentur-Lead, Creative Direction", phone: "+49 89 99998 020", msRoles: ["team-owner", "shared-mailbox-full-access", "shared-mailbox-send-as"] },
      { id: "u-ben", name: "Ben Okafor", initials: "BO", email: `ben.okafor@${D}`, title: "Art Direction", phone: "+49 89 99998 022", msRoles: ["team-member"] },
      { id: "u-paula", name: "Paula Reiter", initials: "PR", email: `paula.reiter@${D}`, title: "Kundenberatung", phone: "+49 89 99998 021", msRoles: ["team-member", "shared-mailbox-full-access", "shared-mailbox-send-as"] },
      { id: "u-lea", name: "Lea Brunner", initials: "LB", email: `lea.brunner@${D}`, title: "Text & Konzept (Teilzeit)", msRoles: ["team-member"] },
      { id: "u-jonas", name: "Jonas Wilde", initials: "JW", email: `jonas.wilde@${D}`, title: "Freelancer Motion Design", phone: "+49 176 0406 9010", msRoles: ["team-member"] },
      { id: "u-marc", name: "Marc Lindqvist", initials: "ML", email: `marc.lindqvist@${D}`, title: "Geschäftsführung", phone: "+49 89 99998 010", msRoles: ["global-admin", "team-owner", "exchange-admin", "shared-mailbox-full-access"] },
    ],
    projects: [],
    buckets: [],
    tasks: [],
    fileRoots: [],
    files: [],
    mailboxes: [],
    mailFolders: [],
    mails: [],
    conversations: {},
    channels: [],
    chat: [],
    events: [],
    work: [],
    activities: [],
    timerMemory: null,
    contacts: [],
    notebooks: [],
    sections: [],
    pages: [],
    templates: templates(),
    sync: [],
    demoFlavor: "agentur",
  };

  setup(s);
  for (const p of s.people) addMailbox(s, `mb-${p.id.slice(2)}`, "personal", p.name, p.email, p.id);
  addMailbox(s, "mb-hallo", "shared", "Studio Nordlicht", `hallo@${D}`);
  contacts(s);
  projects(s);
  files(s);
  mails(s);
  chat(s);
  calendar(s);
  time(s);
  s.sync = s.sync.slice(-12);
  return s;
}

// ---------------------------------------------------------------- Einrichtung

function setup(s: State) {
  s.setup = {
    ...defaultSetup(s),
    // Beispielbüro zeigt geteilte Projektmails (neue echte Büros starten mit „aus“)
    shareProjectMails: true,
    completedAt: at(-300, "16:00"),
    completedBy: "u-marc",
    consentAt: at(-300, "15:40"),
    consentBy: "u-marc",
    // Nummern „NL-2026-041“ (nur als Feld, nicht im Ordnernamen), Ordner ohne Vorlage ohne Ausgang, Mailanhänge legt
    // nur die Kampagnen-Vorlage ab, OneNote nutzt niemand (kein Notes-Reiter), Aufgabe aus Mail lässt die Mail offen
    numberScheme: "NL-{JJJJ}-{NNN}",
    modules: { notes: false },
    folders: [f("Briefing"), f("Entwürfe"), f("Final")],
    // Eingang ist hier das Briefing (Muster des Unternehmens statt „*Eingang*“)
    inboxPattern: "Briefing",
    // Mails sind Kommunikation, Arbeit steht in Aufgaben: Mails zählen nicht als offen, Posteingang zeigt alles
    behavior: { [TASK_FROM_MAIL_COMPLETES_MAIL]: { enabled: false }, [MAILS_COUNT_AS_OPEN]: { enabled: false }, [HIDE_ASSIGNED_IN_INBOX]: { enabled: false } },
    // Vertrauensarbeitszeit: keine Pausenprüfung; Abwesenheit über die Outlook-Kategorie „Auszeit“; Newsletter nie als Kontakt
    region: { country: "none" },
    currency: "EUR",
    absenceCategories: ["Auszeit"],
    contactSuggestions: { enabled: true, excludeDomains: ["mailing.example", "news.example"] },
    attachmentRule: { enabled: false, path: "Briefing/{Datum} {Absender}", skipInlineImages: true },
    links: { outlook: "owner", sharedMailbox: true, channel: true, notes: "none" },
    createProjects: "selected",
    createProjectsIds: ["u-sina", "u-paula"],
    editTemplates: "selected",
    editTemplatesIds: ["u-sina"],
    workflow: WORKFLOW,
    kindLabels: { waiting: "Beim Kunden", done: "Fertig" },
    billing: {
      serviceTypes: [
        { id: "svc-konzept", name: "Konzeption", code: "KO", billable: true },
        { id: "svc-gestaltung", name: "Gestaltung", code: "GE", billable: true, costCenter: "Kampagnen" },
        { id: "svc-text", name: "Text", code: "TX", billable: true },
        { id: "svc-pm", name: "Projektmanagement", code: "PM", billable: true },
        { id: "svc-intern", name: "Agentur intern", code: "INT", billable: false, costCenter: "Intern" },
      ],
      rates: [
        { id: "rate-2026", kind: "sell", amount: 115, validFrom: "2026-01-01" },
        { id: "rate-cd", kind: "sell", amount: 145, validFrom: "2026-01-01", serviceTypeId: "svc-konzept" },
        { id: "rate-cost", kind: "cost", amount: 58, validFrom: "2026-01-01" },
      ],
      costCenters: ["Kampagnen", "Digital", "Intern"],
      defaultBillable: true,
    },
  };
  const personal = (userId: ID, timeTracking: boolean, extra: Partial<NonNullable<State["personalSetup"]>[ID]> = {}) => {
    const own = `mb-${userId.slice(2)}`;
    const full = s.people.find((p) => p.id === userId)?.msRoles?.includes("shared-mailbox-full-access");
    return { completedAt: at(-280, "10:00"), oneDriveConfirmed: true, mailboxIds: full ? [own, "mb-hallo"] : [own], calendarIds: [userId], timeTracking, timeClock: { on: timeTracking, at: at(-280, "10:00") }, ...extra };
  };
  s.personalSetup = {
    // Vier-Tage-Woche, 32 Stunden, Zeitsegmente nicht im Outlook-Kalender
    "u-sina": personal("u-sina", true, { weekHours: 32, workDays: [1, 2, 3, 4], timeCalendar: false }),
    "u-ben": personal("u-ben", true),
    // Kundenberatung arbeitet nach „Inbox Zero“: Aufgabe aus Mail erledigt die Mail (persönliche Abweichung)
    "u-paula": personal("u-paula", false, { calendarIds: ["u-paula", "u-sina"], behavior: { [TASK_FROM_MAIL_COMPLETES_MAIL]: { enabled: true }, [MAILS_COUNT_AS_OPEN]: { enabled: true }, [HIDE_ASSIGNED_IN_INBOX]: { enabled: true } } }),
    "u-lea": personal("u-lea", false, { weekHours: 20, workDays: [2, 3, 4] }),
    "u-jonas": personal("u-jonas", false),
    "u-marc": personal("u-marc", false),
  };
  const projects = s.setup.projectsStorage;
  const { at: pastAt } = pastClock();
  s.devices = [
    { id: "dev-sina-mac", userId: "u-sina", name: "MacBook Pro", platform: "mac", syncs: [{ url: projects.url, localPath: "/Users/sina/Library/CloudStorage/OneDrive-StudioNordlicht/Projekte - Dokumente" }], lastSeen: pastAt(0, "08:52") },
    { id: "dev-sina-phone", userId: "u-sina", name: "iPhone", platform: "ios", syncs: [], lastSeen: pastAt(0, "07:30") },
    { id: "dev-ben-imac", userId: "u-ben", name: "iMac Studio", platform: "mac", syncs: [{ url: projects.url, localPath: "/Users/ben/Library/CloudStorage/OneDrive-StudioNordlicht/Projekte - Dokumente" }], lastSeen: pastAt(0, "09:05") },
    { id: "dev-paula-laptop", userId: "u-paula", name: "Surface Laptop", platform: "windows", syncs: [], lastSeen: pastAt(-1, "17:40") },
    { id: "dev-jonas-mac", userId: "u-jonas", name: "MacBook (privat)", platform: "mac", syncs: [], lastSeen: pastAt(-2, "22:10") },
  ];
}

function addMailbox(s: State, id: ID, kind: "personal" | "shared", name: string, address: string, ownerId?: ID) {
  // Outlook-Arbeitszeit der Agentur 9:30–17:30 Mo–Fr (persönliche Einrichtung kann abweichen)
  s.mailboxes.push({ id, kind, name, address, ownerId, categories: CATEGORIES.map((c) => ({ ...c })), ...(kind === "personal" ? { workingHours: { days: [1, 2, 3, 4, 5], start: "09:30", end: "17:30" } } : {}) });
  const folders: [string, State["mailFolders"][number]["kind"]][] = [
    ["Posteingang", "inbox"],
    ["Entwürfe", "drafts"],
    ["Gesendet", "sent"],
    ["Archiv", "archive"],
    ["Gelöschte Elemente", "trash"],
    ["Projekte", "projects"],
  ];
  for (const [n, k] of folders) s.mailFolders.push({ id: `${id}:${k}`, mailboxId: id, parentId: null, name: n, kind: k });
}

// ---------------------------------------------------------------- Kontakte

function contacts(s: State) {
  const contact = (id: ID, name: string, organization: string, email: string, extra: Partial<State["contacts"][number]> = {}) =>
    s.contacts.push({ id, name, organization, emails: [email], phones: [], status: "confirmed", projectIds: [], source: "manual", createdAt: at(-120, "10:00"), ...extra });
  contact("c-lindner", "Vera Lindner", "Alpenmilch eG", "vera.lindner@alpenmilch.example", { phones: ["+49 89 99998 012"], address: "Molkereiweg 2, 87436 Bergach", jobTitle: "Marketingleitung" });
  contact("c-weiss", "Tim Weiss", "Druckerei Weiss & Söhne", "produktion@druckerei-weiss.example", { phones: ["+49 89 99998 077"], jobTitle: "Produktion" });
  contact("c-sorensen", "Mila Sørensen", "Fotografie Sørensen", "mila@sorensen-foto.example", { phones: ["+49 171 3920 010"], jobTitle: "Fotografin" });
  contact("c-becker", "Tom Becker", "Kranich Reisen GmbH", "t.becker@kranich-reisen.example", { phones: ["+49 89 99998 053"], jobTitle: "Online-Marketing" });
  contact("c-clarke", "Emma Clarke", "Northwind Coffee Ltd.", "emma.clarke@northwind-coffee.example", { phones: ["+44 20 7946 0321"], address: "5 Harbour Lane, Ashcombe AS1 7QD, United Kingdom", jobTitle: "Head of Brand" });
  contact("c-korn", "Hanna Korn", "Bäckerei Korn", "hallo@baeckerei-korn.example", { phones: ["+49 89 99998 019"], jobTitle: "Inhaberin" });
  contact("c-ammann", "Reto Ammann", "Holzmanufaktur Ammann AG", "reto.ammann@holz-ammann.example", { address: "Werkstrasse 4, 9000 St. Gallen, Schweiz", jobTitle: "Geschäftsführer" });
  contact("c-graf", "Nele Graf", "Freie Illustratorin", "nele@nelegraf.example", { jobTitle: "Illustration", ownerId: "u-sina" });
}

// ---------------------------------------------------------------- Projekte und Aufgaben

function projects(s: State) {
  const created = (d: number) => new Date(at(d, "10:30"));
  const NONE: ProjectLinkOptions = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" };
  instantiate(s, {
    id: "p-alpenmilch", templateId: "tpl-kampagne", name: "Herbstkampagne Alpenmilch", number: "NL-2026-041", icon: "megaphone", ownerId: "u-sina", memberIds: ["u-ben", "u-lea", "u-jonas", "u-paula"],
    variables: { marke: "Alpenmilch Bergbauern", budget: "48000", kampagnenstart: dayKey(18), kanaele: "Plakat, Social, Funk" },
    roleContacts: { kunde: ["c-lindner"], fotografie: ["c-sorensen"], produktion: ["c-weiss"] },
    rolePeople: { artdirection: ["u-ben"], freelancer: ["u-jonas"] },
    now: created(-34),
  });
  instantiate(s, {
    id: "p-kranich", templateId: "tpl-kampagne", name: "Website-Relaunch Kranich Reisen", number: "NL-2026-038", icon: "plane", ownerId: "u-paula", memberIds: ["u-sina", "u-ben"],
    variables: { marke: "Kranich Reisen", budget: "22000", kampagnenstart: dayKey(40), kanaele: "Web" },
    roleContacts: { kunde: ["c-becker"] },
    rolePeople: { artdirection: ["u-ben"] },
    now: created(-52),
  });
  instantiate(s, {
    id: "p-northwind", templateId: "tpl-kampagne", name: "Brand Refresh Northwind Coffee", number: "NL-2026-040", icon: "coffee", ownerId: "u-sina", memberIds: ["u-ben", "u-lea"],
    variables: { marke: "Northwind Coffee", budget: "35000", kampagnenstart: dayKey(60), kanaele: "Packaging, Social" },
    roleContacts: { kunde: ["c-clarke"] },
    rolePeople: { artdirection: ["u-ben"] },
    now: created(-12),
  });
  instantiate(s, {
    id: "p-korn", templateId: "tpl-social", name: "Social Media Bäckerei Korn", number: "NL-2026-044", icon: "heart", ownerId: "u-lea", memberIds: ["u-sina"],
    variables: { kanaele: "Instagram, Facebook", posts: "3" },
    roleContacts: { kunde: ["c-korn"] },
    now: created(-6),
  });
  instantiate(s, {
    id: "p-ammann", templateId: "tpl-kampagne", name: "Messestand Holzmanufaktur Ammann", number: "NL-2026-029", icon: "box", ownerId: "u-ben", memberIds: ["u-sina"],
    variables: { marke: "Ammann Holz", budget: "16000", kampagnenstart: dayKey(-30), kanaele: "Messe" },
    roleContacts: { kunde: ["c-ammann"], produktion: ["c-weiss"] },
    rolePeople: { artdirection: ["u-ben"] },
    now: created(-90),
  });
  // Internes Projekt: ohne Nummer, ohne Vorlage, ohne Outlook-Ordner und Kanal
  instantiate(s, { id: "p-website", templateId: null, name: "Agentur-Website", number: "", icon: "globe", ownerId: "u-sina", memberIds: ["u-ben", "u-marc"], links: NONE, now: created(-20) });
  // Entwürfe der Vorlage sind bei älteren Projekten längst verschickt
  s.mails = s.mails.filter((m) => !m.isDraft || s.conversations[m.conversationId] === "p-korn");

  // Status über den Namen aus der Vorlage (Beispieldaten; die App rechnet nur über die Grundart)
  const B = (projectId: ID, name: string) => s.buckets.find((b) => b.projectId === projectId && b.name === name)!;
  const done = (projectId: ID, status: string) => ["done", "canceled"].includes(B(projectId, status).kind);
  const set = (projectId: ID, title: string, status: string, patch: Partial<State["tasks"][number]> = {}) => {
    const t = s.tasks.find((x) => x.projectId === projectId && x.title === title)!;
    t.bucketId = B(projectId, status).id;
    if (done(projectId, status)) t.completedAt = at(-4, "17:00");
    Object.assign(t, patch);
  };
  const add = (projectId: ID, title: string, status: string, patch: Partial<State["tasks"][number]> = {}) =>
    s.tasks.push({ id: `t-${projectId}-${s.tasks.length}`, projectId, bucketId: B(projectId, status).id, title, notes: "", assigneeIds: [], color: "default", order: 20 + s.tasks.length, checklist: [], createdAt: at(-6, "11:00"), ...(done(projectId, status) ? { completedAt: at(-4, "17:00") } : {}), ...patch });

  // Alpenmilch: mitten in der Umsetzung, Konzept liegt beim Kunden, Plakat im Druck
  set("p-alpenmilch", "Briefing aufnehmen", "Freigegeben", { assigneeIds: ["u-sina", "u-paula"] });
  set("p-alpenmilch", "Moodboard", "Freigegeben", { assigneeIds: ["u-ben"] });
  set("p-alpenmilch", "Konzept präsentieren", "Freigabe Kunde", { assigneeIds: ["u-sina"], externalIds: ["c-lindner"], notes: "Zwei Claims, Kundin stimmt mit dem Vorstand ab" });
  set("p-alpenmilch", "Reinzeichnung", "Umsetzung", {
    assigneeIds: ["u-ben"], due: dayKey(4), color: "blue",
    checklist: [
      { id: "cl-a1", text: "Plakat 18/1", done: true },
      { id: "cl-a2", text: "Anzeige 1/1 Seite", done: false },
      { id: "cl-a3", text: "Social-Formate 4:5 und 9:16", done: false },
    ],
  });
  set("p-alpenmilch", "Druckdaten an Produktion", "Briefing", { assigneeIds: ["u-ben"], due: dayKey(8) });
  add("p-alpenmilch", "Plakat 18/1 drucken", "In Produktion", { assigneeIds: ["u-paula"], externalIds: ["c-weiss"], due: dayKey(10) });
  add("p-alpenmilch", "Radiospot 30 s texten", "Konzept", { assigneeIds: ["u-lea"], due: dayKey(2), color: "yellow" });
  add("p-alpenmilch", "Animatic Social-Spot", "Umsetzung", { assigneeIds: ["u-jonas"], due: dayKey(5), color: "purple" });
  add("p-alpenmilch", "Claim-Variante „Bergfrisch“", "Verworfen", { assigneeIds: ["u-lea"] });

  // Kranich: alles Offene liegt beim Kunden
  set("p-kranich", "Briefing aufnehmen", "Freigegeben", { assigneeIds: ["u-paula"] });
  set("p-kranich", "Moodboard", "Freigegeben", { assigneeIds: ["u-ben"] });
  set("p-kranich", "Konzept präsentieren", "Freigabe Kunde", { assigneeIds: ["u-paula", "u-sina"], externalIds: ["c-becker"] });
  set("p-kranich", "Reinzeichnung", "Freigabe Kunde", { assigneeIds: ["u-ben"], notes: "Startseite v4 und Buchungsstrecke" });
  set("p-kranich", "Druckdaten an Produktion", "Verworfen", { notes: "Nur digital" });

  // Northwind: neu, englischsprachiger Kunde
  set("p-northwind", "Briefing aufnehmen", "Freigegeben", { assigneeIds: ["u-sina"] });
  set("p-northwind", "Moodboard", "Konzept", { assigneeIds: ["u-sina", "u-ben"], due: dayKey(1), color: "orange", notes: "Emma prefers the warmer palette (B)" });
  set("p-northwind", "Konzept präsentieren", "Briefing", { assigneeIds: ["u-sina"], due: dayKey(6) });
  set("p-northwind", "Reinzeichnung", "Briefing", {});
  set("p-northwind", "Druckdaten an Produktion", "Briefing", {});
  add("p-northwind", "Wording workshop (EN)", "Konzept", { assigneeIds: ["u-lea"], due: dayKey(3) });

  // Bäckerei Korn: Social-Betreuung mit eigenem Ablauf
  set("p-korn", "Redaktionsplan Monat", "In Produktion", { assigneeIds: ["u-lea"], due: dayKey(2) });
  set("p-korn", "Reporting Vormonat", "Live", { assigneeIds: ["u-lea"] });
  add("p-korn", "Reel Adventsbacken", "Ideen", {});
  add("p-korn", "Gewinnspiel Dezember", "Beim Kunden", { assigneeIds: ["u-lea"], externalIds: ["c-korn"] });
  add("p-korn", "Story-Vorlagen", "Geplant", { assigneeIds: ["u-sina"], due: dayKey(3), color: "pink" });

  // Ammann: abgeschlossen und abgerechnet
  for (const t of s.tasks.filter((x) => x.projectId === "p-ammann")) {
    t.bucketId = B("p-ammann", "Abgerechnet").id;
    t.completedAt = at(-25, "16:00");
    t.assigneeIds = ["u-ben"];
  }
  set("p-ammann", "Druckdaten an Produktion", "Abgerechnet", { assigneeIds: ["u-ben", "u-sina"] });

  // Agentur-Website (Unternehmensstandard-Ablauf)
  add("p-website", "Case Studies schreiben", "In Arbeit", { assigneeIds: ["u-lea", "u-sina"], due: dayKey(12) });
  add("p-website", "Teamfotos", "Neu", { assigneeIds: ["u-ben"] });
  add("p-website", "Impressum prüfen lassen", "Beim Kunden", { assigneeIds: ["u-marc"], notes: "liegt bei der Kanzlei" });
  add("p-website", "Domain umziehen", "Fertig", { assigneeIds: ["u-marc"] });

  const budget = (id: ID, b: NonNullable<State["projects"][number]["budget"]>, costCenter: string) => {
    const p = s.projects.find((x) => x.id === id)!;
    p.budget = b;
    p.costCenter = costCenter;
  };
  budget("p-alpenmilch", { hours: 400, amount: 48_000, positions: [
    { id: "pos-am-1", name: "Konzeption", serviceTypeId: "svc-konzept", hours: 80, amount: 11_600 },
    { id: "pos-am-2", name: "Gestaltung und Reinzeichnung", serviceTypeId: "svc-gestaltung", hours: 260, amount: 29_900 },
    { id: "pos-am-3", name: "Text", serviceTypeId: "svc-text", hours: 60, amount: 6_500 },
  ] }, "Kampagnen");
  budget("p-kranich", { hours: 180, amount: 22_000 }, "Digital");
  budget("p-northwind", { hours: 300, amount: 35_000 }, "Kampagnen");
  budget("p-korn", { hours: 24, amount: 2_400 }, "Digital");
  budget("p-ammann", { hours: 150, amount: 16_000 }, "Kampagnen");
  budget("p-website", { hours: 60, billable: false }, "Intern");
}

// ---------------------------------------------------------------- Dateien

function files(s: State) {
  const { at } = pastClock();
  const folder = (rootId: ID, path: string): ID | null => {
    let parent: ID | null = null;
    for (const name of path.split("/").filter(Boolean)) {
      let node = s.files.find((x) => x.rootId === rootId && x.parentId === parent && x.name === name && x.kind === "folder");
      if (!node) {
        node = { id: `f-${rootId}-${s.files.length}`, rootId, parentId: parent, name, kind: "folder", createdAt: at(-30, "10:00"), modifiedAt: at(-30, "10:00"), modifiedBy: s.me };
        s.files.push(node);
      }
      parent = node.id;
    }
    return parent;
  };
  const file = (rootId: ID, path: string, name: string, mime: string, size: number, content: FileContent | undefined, days: number, by: ID = "u-sina", extra: Partial<FileNode> = {}) => {
    // erst den Ordner anlegen, dann die ID vergeben (sonst bekommen neuer Ordner und Datei dieselbe ID)
    const parentId = folder(rootId, path);
    s.files.push({ id: `f-${rootId}-${s.files.length}`, rootId, parentId, name, kind: "file", mime, size, content, createdAt: at(days, "10:40"), modifiedAt: at(days, days ? "16:15" : "09:10"), modifiedBy: by, ...extra });
  };
  const R = (p: string) => `root:${p}`;

  file(R("p-alpenmilch"), "Briefing/Intern", "Briefing_Herbstkampagne.pdf", "application/pdf", 512_330, pdf(1101, "Briefing Herbstkampagne"), -33, "u-paula");
  file(R("p-alpenmilch"), "Assets/Logos", "Alpenmilch_Logo.svg", "image/svg+xml", 4_210, text(LOGO), -33, "u-paula");
  file(R("p-alpenmilch"), "Assets/Fotos", "Testshooting_01.jpg", "image/jpeg", 6_201_118, photo(1102), -9, "u-ben");
  file(R("p-alpenmilch"), "Assets/Fotos", "Testshooting_02.jpg", "image/jpeg", 5_884_002, photo(1103), -9, "u-ben");
  file(R("p-alpenmilch"), "Entwürfe", "KV_Variante_A.pdf", "application/pdf", 8_400_912, doc(1104, "Key Visual Variante A"), -5, "u-ben");
  file(R("p-alpenmilch"), "Entwürfe", "Claims_Herbst.docx", DOCX, 24_880, doc(1105, "Claims Herbstkampagne"), -6, "u-lea");
  file(R("p-alpenmilch"), "Entwürfe/Motion", "Animatic_v2.mp4", "video/mp4", 48_220_114, undefined, -1, "u-jonas");
  file(R("p-alpenmilch"), "Final/Print", "Plakat_18-1_Reinzeichnung.pdf", "application/pdf", 22_418_004, doc(1106, "Plakat 18/1 Reinzeichnung"), 0, "u-ben");
  file(R("p-alpenmilch"), "Rechnung", "Kostenvoranschlag_NL-2026-041.xlsx", XLSX, 31_202, sheet(1107, "Kostenvoranschlag Herbstkampagne"), -30, "u-paula");
  file(R("p-northwind"), "Briefing/Intern", "Brand_Guidelines_2019.pdf", "application/pdf", 3_120_004, doc(1201, "Brand Guidelines 2019"), -12);
  file(R("p-northwind"), "Entwürfe", "Moodboard_A.jpg", "image/jpeg", 2_840_112, photo(1202), -3, "u-ben");
  file(R("p-northwind"), "Entwürfe", "Moodboard_B.jpg", "image/jpeg", 2_911_480, photo(1203), -3, "u-ben");
  file(R("p-northwind"), "Entwürfe", "Naming_Workshop_Notes.docx", DOCX, 19_204, doc(1204, "Naming workshop"), -2, "u-lea");
  file(R("p-kranich"), "Entwürfe", "Startseite_v4.pdf", "application/pdf", 4_402_118, doc(1301, "Startseite v4"), -8, "u-ben");
  file(R("p-kranich"), "Entwürfe", "Sitemap.xlsx", XLSX, 14_200, sheet(1302, "Sitemap"), -20, "u-paula");
  file(R("p-korn"), "Redaktionsplan", "Redaktionsplan_Dezember.xlsx", XLSX, 22_118, sheet(1401, "Redaktionsplan Dezember"), -1, "u-lea");
  file(R("p-korn"), "Assets", "Adventsgebaeck_01.jpg", "image/jpeg", 3_402_771, photo(1402), -2, "u-lea");
  file(R("p-ammann"), "Final/Print", "Messewand_3x2m.pdf", "application/pdf", 31_220_118, doc(1501, "Messewand 3 × 2 m"), -40, "u-ben");
  file(R("p-ammann"), "Rechnung", "RE-2026-118.pdf", "application/pdf", 88_400, doc(1502, "Rechnung RE-2026-118"), -24, "u-marc");
  file(R("p-website"), "", "Sitemap_Agentur.txt", "text/plain", 380, text("Start\nArbeiten\n  Case Studies\nStudio\n  Team\nKontakt\nImpressum\n"), -10, "u-sina");

  s.fileRoots.push({ id: "root:personal:u-sina", kind: "personal", ownerId: "u-sina", label: "Meine Dateien", location: "OneDrive – Studio Nordlicht › Sina Albrecht" });
  for (const p of s.people.filter((x) => x.id !== "u-sina")) s.fileRoots.push({ id: `root:personal:${p.id}`, kind: "personal", ownerId: p.id, label: "Meine Dateien" });
  s.fileRoots.push({ id: "root:company", kind: "company", label: "Unternehmen", location: "SharePoint – Studio Nordlicht › Ablage" });
  const P = "root:personal:u-sina";
  folder(P, "Inspiration");
  file(P, "Inspiration", "Plakat_Wien_Ubahn.jpg", "image/jpeg", 2_110_402, photo(1601), -14);
  file(P, "", "Portfolio 2026.pdf", "application/pdf", 18_402_220, doc(1602, "Portfolio 2026"), -40);
  file(P, "", "Ideen.txt", "text/plain", 210, text("- Alpenmilch: Kuhglocken-Sound als Audio-Logo?\n- Northwind: Verpackung mit Rubbelfeld\n- Teamfoto im Treppenhaus\n"), -2);
  const C = "root:company";
  file(C, "Vorlagen", "Angebotsvorlage.docx", DOCX, 42_002, doc(1701, "Angebot"), -200, "u-marc");
  file(C, "Vorlagen", "Präsentation Master.pptx", PPTX, 8_402_118, undefined, -180, "u-sina");
  file(C, "Brand", "Studio Nordlicht Logo.svg", "image/svg+xml", 3_002, text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="M20 4 L36 36 H4 Z" fill="#111"/></svg>\n'), -300, "u-ben");
  file(C, "Verwaltung", "Urlaubsplan 2026.xlsx", XLSX, 18_220, sheet(1702, "Urlaubsplan 2026"), -15, "u-marc");
  file(C, "Verwaltung", "Freelancer-Pool.xlsx", XLSX, 12_404, sheet(1703, "Freelancer-Pool"), -60, "u-paula");
  // Dokumentvorlage mit Platzhaltern („Neu aus Vorlage …“)
  file(C, "Vorlagen", "Briefing f{projekt.name}.docx", DOCX, 1_980, { type: "blob", key: "sample:docx:briefing" }, -120, "u-marc");
  s.setup!.docTemplatesFolder = "Vorlagen";

  // Ablageorte; ein Ordner in der Projektablage ist noch kein Projekt
  for (const r of s.fileRoots) {
    if (r.kind === "personal" && r.ownerId) setRootStorage(s, r.id, oneDriveStorage(s, r.ownerId));
    if (r.kind === "company") setRootStorage(s, r.id, sharePointLibrary(s, "Studio Nordlicht"));
  }
  const base = s.setup!.projectsStorage;
  s.folderCandidates = [
    { id: "fc-pitch", name: "Pitch Bergbahnen 2027", storage: childStorage(base, "Pitch Bergbahnen 2027"), modifiedAt: at(-2, "18:10"), modifiedBy: "u-marc", folders: [f("Briefing"), f("Ideen")], files: [
      { path: "Briefing", name: "Ausschreibung_Bergbahnen.pdf", mime: "application/pdf", size: 1_204_002 },
      { path: "Ideen", name: "Scribbles.jpg", mime: "image/jpeg", size: 2_840_110 },
    ] },
  ];
}

// ---------------------------------------------------------------- Mails

function mails(s: State) {
  const person = (id: ID) => {
    const p = s.people.find((x) => x.id === id)!;
    return { name: p.name, email: p.email };
  };
  const C = (id: ID) => {
    const c = s.contacts.find((x) => x.id === id)!;
    return { name: c.name, email: c.emails[0]! };
  };
  const me = person("u-sina");
  const hallo = { name: "Studio Nordlicht", email: `hallo@${D}` };
  let n = 0;
  const mail = (mailbox: ID, conv: string, direction: "in" | "out", from: { name: string; email: string }, to: { name: string; email: string }[], subject: string, body: string, date: string, opts: Partial<MailMessage> = {}) => {
    n += 1;
    s.mails.push({ id: `m-${n}`, mailboxId: mailbox, folderId: folderId(mailbox, direction === "in" ? "inbox" : "sent"), conversationId: conv, direction, from, to, cc: [], subject, body, date, read: direction === "out", done: direction === "out", flagged: false, attachments: [], ...opts });
    return `m-${n}`;
  };
  const S = "mb-sina";
  const { W, at } = pastClock();

  mail(S, "conv-lindner-briefing", "in", C("c-lindner"), [me], "Herbstkampagne – Briefing und Logos", "Liebe Sina,\n\nanbei das finale Briefing und unser Logo-Paket. Wichtig ist uns der regionale Bezug – bitte keine Klischee-Almen.\n\nViele Grüße\nVera", at(W(-24), "09:12"), { read: true, done: true, attachments: [att("Briefing_Herbst_final.pdf", "application/pdf", 512_330, pdf(1101, "Briefing Herbstkampagne")), att("Logo-Paket.zip", "application/zip", 4_802_114)] });
  mail(S, "conv-lindner-briefing", "out", me, [C("c-lindner")], "AW: Herbstkampagne – Briefing und Logos", "Liebe Vera,\n\ndanke! Wir legen los und zeigen euch in zwei Wochen das Moodboard.\n\nSina", at(W(-24), "11:30"));
  const konzept = mail(S, "conv-lindner-konzept", "in", C("c-lindner"), [me], "Konzept: Rückmeldung bis Freitag", "Hallo Sina,\n\ndas Konzept kam super an. Der Vorstand möchte die beiden Claims aber noch einmal nebeneinander sehen – Rückmeldung spätestens Freitag.\n\nVera", at(W(-1), "15:42"), { flagged: true });
  mail(S, "conv-weiss-proof", "in", C("c-weiss"), [me, person("u-ben")], "Proof Plakat 18/1 – bitte freigeben", "Guten Morgen,\n\nanbei der Proof. Bitte bis morgen 12 Uhr freigeben, sonst verschiebt sich der Drucktermin.\n\nTim Weiss\nDruckerei Weiss & Söhne", at(W(0), "08:41"), { attachments: [att("Proof_18-1.pdf", "application/pdf", 9_402_118, doc(1801, "Proof Plakat 18/1"))] });
  mail(S, "conv-jonas-animatic", "in", person("u-jonas"), [me], "Animatic v2 hochgeladen", "Hi Sina,\n\nv2 liegt in Entwürfe/Motion. Musik ist noch Platzhalter.\n\nJonas", at(W(-1), "18:40"), { read: true });
  mail(S, "conv-clarke-moodboards", "in", C("c-clarke"), [me], "Brand refresh – feedback on moodboards", "Hi Sina,\n\nthanks for the moodboards! We all prefer option B – the warmer palette feels much more like us. Could you push the typography a bit further towards the hand-lettered feel?\n\nBest,\nEmma", at(W(-1), "17:20"), { flagged: true, attachments: [att("Northwind_Packaging_Photos.jpg", "image/jpeg", 2_204_118, photo(1802))] });
  mail(S, "conv-clarke-moodboards", "out", me, [C("c-clarke")], "RE: Brand refresh – feedback on moodboards", "Hi Emma,\n\ngreat, we'll develop B further and send you first type studies by Thursday.\n\nBest regards,\nSina", at(W(0), "08:15"));
  mail(S, "conv-becker-relaunch", "in", C("c-becker"), [me, person("u-paula")], "Relaunch: Freigabe Startseite", "Hallo zusammen,\n\nwir brauchen für die Freigabe der Startseite noch eine Woche, die Geschäftsleitung ist auf Messe.\n\nGruß\nTom Becker", at(W(-3), "10:05"), { read: true, done: true });
  // Nicht zugeordnet – zum Zuordnen per Drag & Drop
  mail(S, "conv-korn-fotos", "in", C("c-korn"), [me], "Fotos Adventsgebäck", "Hallo Frau Albrecht,\n\nhier schon mal ein paar Handyfotos von den neuen Plätzchen. Reicht das für die Posts?\n\nLiebe Grüße\nHanna Korn", at(W(0), "07:55"), { attachments: [att("IMG_2041.jpg", "image/jpeg", 3_102_448, photo(1803)), att("IMG_2042.jpg", "image/jpeg", 2_998_002, photo(1804))] });
  mail(S, "conv-pitch", "in", { name: "Bergbahnen Hochgrat", email: "marketing@bergbahnen-hochgrat.example" }, [me], "Einladung zum Pitch Wintersaison 2027", "Sehr geehrte Frau Albrecht,\n\nwir laden Sie herzlich zum Pitch für unsere Wintersaison 2027 ein. Die Ausschreibung liegt bei.\n\nMit freundlichen Grüßen\nMarketing Bergbahnen Hochgrat", at(W(-1), "11:02"), { attachments: [att("Ausschreibung_Bergbahnen.pdf", "application/pdf", 1_204_002, doc(1805, "Ausschreibung Wintersaison 2027"))] });
  mail(S, "conv-newsletter", "in", { name: "Typeshop", email: "news@typeshop.example" }, [me], "Neu: 40 Variable Fonts im Herbst-Bundle", "Hallo,\n\nunser Herbst-Bundle ist da …", at(W(-2), "06:30"), { read: true });
  mail(S, "conv-intern-versammlung", "in", person("u-marc"), [me], "Agenturversammlung Dezember", "Hi Sina,\n\nlass uns die Agenturversammlung auf den 11.12. legen. Magst du die Jahresrückschau vorbereiten?\n\nMarc", at(W(-2), "14:12"));

  const H = "mb-hallo";
  mail(H, "conv-hallo-bewerbung", "in", { name: "Nele Graf", email: "nele@nelegraf.example" }, [hallo], "Illustration – freie Kapazitäten ab Januar", "Hallo Studio Nordlicht,\n\nich habe ab Januar wieder Kapazitäten für Illustrationen. Mappe anbei.\n\nNele", at(W(-4), "12:30"), { read: true, attachments: [att("Mappe_Nele_Graf.pdf", "application/pdf", 12_402_118, doc(1806, "Mappe Illustration"))] });
  mail(H, "conv-hallo-partner", "in", { name: "Linnea Berg", email: "linnea@studio-fjell.example" }, [hallo], "Partnership request – Stockholm studio", "Hi there,\n\nwe're a small branding studio in Stockholm and are looking for a partner agency in Munich for a Nordic client. Would you be open to a call?\n\nKind regards,\nLinnea Berg\nStudio Fjell", at(W(-2), "09:48"));
  mail(H, "conv-hallo-rechnung", "in", { name: "Kranich Reisen Buchhaltung", email: "buchhaltung@kranich-reisen.example" }, [hallo], "Abschlagsrechnung 1 – Bestellnummer fehlt", "Guten Tag,\n\nbitte ergänzen Sie auf der Rechnung unsere Bestellnummer 4500-1182.\n\nBuchhaltung", at(W(-1), "08:20"), { read: true });

  // Entwurf: Antwort an die Kundin
  mail(S, "conv-lindner-konzept", "out", me, [C("c-lindner")], "AW: Konzept: Rückmeldung bis Freitag", "Hallo Vera,\n\nklar – wir bereiten beide Claims auf einem Chart vor.\n\n", at(W(0), "08:30"), { isDraft: true, folderId: folderId(S, "drafts"), read: true, done: true, inReplyTo: konzept });

  const bind = (conv: string, projectId: ID) => {
    s.conversations[conv] = projectId;
    for (const m of s.mails.filter((x) => x.conversationId === conv)) if (m.direction === "in" && !m.isDraft) m.folderId = `${m.mailboxId}:p:${projectId}`;
  };
  bind("conv-lindner-briefing", "p-alpenmilch");
  bind("conv-lindner-konzept", "p-alpenmilch");
  bind("conv-weiss-proof", "p-alpenmilch");
  bind("conv-jonas-animatic", "p-alpenmilch");
  bind("conv-clarke-moodboards", "p-northwind");
  bind("conv-becker-relaunch", "p-kranich");
  bind("conv-hallo-rechnung", "p-kranich");
  for (const m of s.mails) {
    const pid = s.conversations[m.conversationId];
    if (pid && m.folderId.includes(":p:") && !s.mailFolders.some((x) => x.id === m.folderId)) {
      const p = s.projects.find((x) => x.id === pid)!;
      s.mailFolders.push({ id: m.folderId, mailboxId: m.mailboxId, parentId: `${m.mailboxId}:projects`, name: p.number ? `${p.name} (${p.number})` : p.name, kind: "project", projectId: pid });
    }
  }
  // Beispieldaten wie bisher: nur eingegangene Mails abgelegt
  for (const m of [...s.mails].sort((a, b) => a.date.localeCompare(b.date))) if (m.direction === "in") archiveIncoming(s, m);
  for (const m of s.mails) if (m.direction === "in") suggestContact(s, m.from, s.conversations[m.conversationId], m.mailboxId);
  s.contacts = s.contacts.filter((c) => !c.emails.includes("news@typeshop.example"));
}

// ---------------------------------------------------------------- Teams (nicht jedes Projekt hat einen Kanal)

function chat(s: State) {
  s.channels.push({ id: "ch-general", kind: "channel", name: "Allgemein", memberIds: s.people.map((p) => p.id) });
  s.channels.push({ id: "chat-ben", kind: "chat", name: "Ben Okafor", memberIds: ["u-sina", "u-ben"] });
  s.channels.push({ id: "chat-freelance", kind: "chat", name: "Motion & Foto", memberIds: ["u-sina", "u-ben", "u-jonas"] });
  const ch = (p: ID) => s.projects.find((x) => x.id === p)!.teamsChannelId;
  let n = 0;
  const msg = (channelId: ID, authorId: ID, body: string, when: string, extra: Partial<State["chat"][number]> = {}) => {
    n += 1;
    s.chat.push({ id: `msg-${n}`, channelId, authorId, text: body, at: when, reactions: [], ...extra });
    return `msg-${n}`;
  };
  const { W, at } = pastClock();
  const a = msg(ch("p-alpenmilch"), "u-ben", "Reinzeichnung Plakat ist durch, liegt in Final/Print. Anzeige und Social-Formate folgen.", at(W(-1), "16:05"), { reactions: [{ emoji: "🙌", userIds: ["u-sina", "u-paula"] }] });
  msg(ch("p-alpenmilch"), "u-paula", "Druckerei braucht die Freigabe bis morgen 12 Uhr.", at(W(-1), "16:20"), { parentId: a });
  msg(ch("p-alpenmilch"), "u-jonas", "Animatic v2 ist oben. Musik ist noch Platzhalter, Lizenz klär ich.", at(W(-1), "18:42"));
  msg(ch("p-alpenmilch"), "u-sina", "@Lea Radiospot bitte in zwei Varianten, Vera will vergleichen.", at(W(0), "08:35"));
  msg(ch("p-northwind"), "u-sina", "Emma likes moodboard B – let's go warmer and more hand-lettered.", at(W(0), "08:18"), { reactions: [{ emoji: "☕", userIds: ["u-ben", "u-lea"] }] });
  msg(ch("p-northwind"), "u-ben", "On it. Ich mach bis Donnerstag drei Schriftstudien.", at(W(0), "08:40"));
  msg(ch("p-kranich"), "u-paula", "Kunde ist auf Messe, Freigabe kommt frühestens nächste Woche.", at(W(-3), "10:12"));
  msg(ch("p-ammann"), "u-ben", "Messe war ein voller Erfolg, Rechnung ist raus.", at(W(-20), "09:30"), { reactions: [{ emoji: "🎉", userIds: ["u-sina", "u-marc"] }] });
  msg("ch-general", "u-marc", "Agenturversammlung am 11.12., danach gemeinsames Essen.", at(W(-2), "14:20"), { reactions: [{ emoji: "👍", userIds: ["u-sina", "u-ben", "u-lea"] }] });
  msg("chat-ben", "u-ben", "Hast du kurz für die Social-Formate?", at(W(0), "08:50"));
  msg("chat-freelance", "u-jonas", "Kann Mila das Key Visual am Mittwoch schießen?", at(W(-1), "19:02"));
}

// ---------------------------------------------------------------- Kalender (Arbeitstag beginnt um 10)

function calendar(s: State) {
  let n = 0;
  const ev = (ownerId: ID, title: string, day: number, from: string, to: string, extra: Partial<State["events"][number]> = {}) => {
    n += 1;
    s.events.push({ id: `ev-${n}`, ownerId, title, start: at(day, from), end: at(day, to), attendeeIds: [], response: "accepted", ...extra });
  };
  const W = workday;
  const monday = -((new Date().getDay() + 6) % 7);
  for (const p of s.people.filter((x) => x.id !== "u-jonas"))
    ev(p.id, "Kreativrunde", monday - 21, "10:00", "11:00", { attendeeIds: s.people.filter((x) => x.id !== "u-jonas").map((x) => x.id), location: "Küche", online: false, recurrence: { freq: "weekly", interval: 1 } });
  ev("u-sina", "Präsentation Konzept Alpenmilch", W(1), "14:00", "15:30", { projectId: "p-alpenmilch", location: "Alpenmilch eG, Bergach", attendeeIds: ["u-sina", "u-paula"], external: [{ name: "Vera Lindner", email: "vera.lindner@alpenmilch.example" }] });
  ev("u-sina", "Call Northwind (London)", W(0), "16:00", "16:45", { projectId: "p-northwind", online: true, external: [{ name: "Emma Clarke", email: "emma.clarke@northwind-coffee.example" }], description: "15:00 London time" });
  ev("u-sina", "Fotoshooting Key Visual", W(2), "00:00", "23:59", { allDay: true, projectId: "p-alpenmilch", location: "Studio Sørensen", attendeeIds: ["u-sina", "u-ben"], showAs: "elsewhere" });
  ev("u-sina", "Yoga", W(0), "18:30", "19:30", { description: "privat", showAs: "free" });
  ev("u-ben", "Druckabnahme Weiss", W(3), "08:00", "09:00", { projectId: "p-alpenmilch", location: "Druckerei Weiss & Söhne" });
  ev("u-paula", "Kranich – Statuscall", W(1), "11:00", "11:30", { projectId: "p-kranich", online: true });
  ev("u-lea", "Texterstammtisch", W(2), "19:00", "21:00", { showAs: "free" });
  // Abwesenheit über die Kategorie (Titel egal); Sinas Urlaub ist in Outlook nicht als abwesend markiert → Vorschlag
  ev("u-ben", "Brückentag", W(-2), "00:00", "23:59", { allDay: true, showAs: "free", categories: ["Auszeit"] });
  ev("u-sina", "Urlaub Ostsee", W(12), "00:00", "23:59", { allDay: true, showAs: "free" });
  ev("u-marc", "Agenturversammlung", W(8), "15:00", "18:00", { attendeeIds: s.people.map((p) => p.id), location: "Studio" });
}

// ---------------------------------------------------------------- Zeiten: nur Sina und Ben stempeln

function time(s: State) {
  let seedN = 11;
  const rnd = () => ((seedN = (seedN * 16807) % 2147483647) / 2147483647);
  const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  const plan: Record<ID, { days: number[]; start: number; items: [ID, ID, string | null][] }> = {
    "u-sina": { days: [1, 2, 3, 4], start: 585, items: [["p-alpenmilch", "svc-konzept", "Konzept präsentieren"], ["p-northwind", "svc-konzept", "Moodboard"], ["p-alpenmilch", "svc-pm", null], ["p-korn", "svc-gestaltung", "Story-Vorlagen"], ["p-website", "svc-intern", "Case Studies schreiben"], ["p-ammann", "svc-gestaltung", null]] },
    "u-ben": { days: [1, 2, 3, 4, 5], start: 510, items: [["p-alpenmilch", "svc-gestaltung", "Reinzeichnung"], ["p-kranich", "svc-gestaltung", "Reinzeichnung"], ["p-northwind", "svc-gestaltung", "Moodboard"], ["p-ammann", "svc-gestaltung", null]] },
  };
  let n = 0;
  for (const [userId, p] of Object.entries(plan)) {
    for (let d = -42; d <= -1; d += 1) {
      const day = workday(d);
      if (!p.days.includes(new Date(at(day, "12:00")).getDay()) || rnd() < 0.05) continue;
      const a0 = p.start + Math.floor(rnd() * 30);
      const a1 = a0 + 200 + Math.floor(rnd() * 30);
      const b0 = a1 + 45 + Math.floor(rnd() * 20);
      const b1 = b0 + 230 + Math.floor(rnd() * 70);
      for (const [from, to] of [[a0, a1], [b0, b1]] as const) {
        n += 1;
        const workId = `work-${userId.slice(2)}-${n}`;
        s.work.push({ id: workId, userId, start: at(day, hm(from)), end: at(day, hm(to)), closedBy: to === a1 ? "pause" : "out" });
        let cur = from + 5;
        while (cur < to - 20) {
          const [projectId, serviceTypeId, title] = p.items[Math.floor(rnd() * p.items.length)]!;
          const len = Math.min(to - cur - 5, 40 + Math.floor(rnd() * 110));
          if (len < 15) break;
          n += 1;
          const task = title ? s.tasks.find((t) => t.projectId === projectId && t.title === title) : undefined;
          const a: ActivityInterval = { id: `act-${userId.slice(2)}-${n}`, userId, workIntervalId: workId, projectId, start: at(day, hm(cur)), end: at(day, hm(cur + len)), serviceTypeId };
          if (task) a.taskId = task.id;
          if (d < -25 && projectId === "p-ammann") a.billing = { status: "billed", invoice: "RE-2026-118", at: at(workday(-24), "16:00"), by: "u-marc" };
          s.activities.push(a);
          cur += len + (rnd() < 0.3 ? 10 : 0);
        }
      }
    }
  }
  // Heute: Sina seit gut anderthalb Stunden eingestempelt, Ben seit dem Morgen
  const now = Date.now();
  const start = new Date(now - 95 * 60_000);
  s.work.push({ id: "work-today", userId: "u-sina", start: start.toISOString() });
  const moodboard = s.tasks.find((t) => t.projectId === "p-northwind" && t.title === "Moodboard")!;
  s.activities.push({ id: "act-today-1", userId: "u-sina", workIntervalId: "work-today", projectId: "p-alpenmilch", start: new Date(start.getTime() + 4 * 60_000).toISOString(), end: new Date(now - 38 * 60_000).toISOString(), serviceTypeId: "svc-pm" });
  s.activities.push({ id: "act-today-2", userId: "u-sina", workIntervalId: "work-today", projectId: "p-northwind", taskId: moodboard.id, start: new Date(now - 36 * 60_000).toISOString(), serviceTypeId: "svc-konzept" });
  s.timerMemory = { projectId: "p-northwind", taskId: moodboard.id };
  const reinzeichnung = s.tasks.find((t) => t.projectId === "p-alpenmilch" && t.title === "Reinzeichnung")!;
  s.work.push({ id: "work-today-ben", userId: "u-ben", start: new Date(now - 160 * 60_000).toISOString() });
  s.activities.push({ id: "act-today-ben", userId: "u-ben", workIntervalId: "work-today-ben", projectId: "p-alpenmilch", taskId: reinzeichnung.id, start: new Date(now - 150 * 60_000).toISOString(), serviceTypeId: "svc-gestaltung" });
}

/** Agentur-Beispieldaten für die App: vorhandene Ordner sind Projekte wie im echten Betrieb (seed.ts seedForApp) */
export function seedAgenturForApp(): State {
  return adoptCandidatesAsInRealUse(seedAgentur());
}
