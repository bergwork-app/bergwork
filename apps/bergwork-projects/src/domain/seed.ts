// Beispieldaten: ein kleines Büro mit zusammenhängenden Projekten, Mails, Terminen,
// Zeiten, Kontakten, Chats und Notizen. Alle Personen, Firmen und Adressen sind erfunden
// (Domains *.example). Datumsangaben relativ zu heute, damit die Daten immer aktuell wirken.
//
// Derselbe Aufbau (IDs, Zuordnungen, Zeiten) trägt auch das allgemeine Büro der Webseite (`?seed=allgemein`): Jeder
// Text läuft über `L("…")` und kommt in Englisch bzw. für das allgemeine Büro aus einem Katalog (seed-texts.ts). Ohne
// Katalog (Standardbüro deutsch) stehen hier genau die Texte, die angezeigt werden. Ein Katalogeintrag „-“ lässt ein
// Element weg (Ordner, Datei), das im allgemeinen Büro keinen Sinn hat. Namen, Anschriften, Telefonnummern, Land und
// Währung laufen über `local("…")`: Das englische allgemeine Büro sitzt in England (eigene Namen, Orte, £), sonst bleibt
// das Deutsche. Kürzel und Mailadressen der Mitarbeiter folgen aus dem Namen.

import type { Attachment, Block, FileContent, FileNode, FolderCandidate, ID, MailMessage, OutlookCategory, ProjectTemplate, State, TaskColor, TemplateFolder } from "./types";
import { at, pastBase, workday } from "./dates";
import { instantiate } from "./templates";
import { archiveIncoming, folderId, suggestContact } from "./mail";
import { shareConversation } from "./mail-share";
import { childStorage, defaultSetup, oneDriveStorage, setRootStorage, sharePointLibrary } from "./workspace";
import { adoptCandidatesAsInRealUse } from "./folder-projects";
import { seedInsights } from "./insights-seed";
import { currentLang, inLang, seedCatalog, type Lang } from "../i18n";
import { L, SKIP, icon, key, local, withSeedTexts, type SeedFlavor } from "./seed-texts";

/** Domain des Beispielbüros (je Beispielmandant) */
let D = "kerbler-vermessung.example";

/** Ordner aus Namen; Ordner mit Katalogeintrag „-“ entfallen samt Unterordnern */
const f = (name: string, ...children: TemplateFolder[]): TemplateFolder => ({ name: L(name, "folder"), children: children.filter((c) => c.name !== SKIP) });
/** Ordner mit Rolle (Eingang/Ausgang) */
const kept = (folders: TemplateFolder[]) => folders.filter((x) => x.name !== SKIP);

/** Harmonisierte Struktur aus den beiden Bürovorlagen (ING + LV) */
export function harmonizedFolders(): TemplateFolder[] {
  return kept([
    f("01_Eingang"),
    f("02_Ausgang"),
    f("03_Messung", f("Absteckdaten"), f("Messprotokolle"), f("Bestandsaufnahme")),
    f("04_Planung", f("Bestandsplan"), f("Lageplan"), f("Teilungsplan"), f("Katasterauszüge")),
    f("05_Prüfung", f("Reservierungen"), f("Fortführungsnachweis"), f("Flächenberechnung"), f("Fortführungsriss"), f("Eigentümernachweis"), f("Beanstandungen")),
    f("06_Abgabe", f("Teilungsanzeige"), f("Abgabe VA"), f("FN-Bekanntgabe"), f("Beanstandungen VA")),
    f("07_Bilder"),
    f("08_Rechnung", f("Rechnungsentwurf"), f("Rechnungen")),
    f(
      "09_Software",
      f("Agisoft"),
      f("GeoTKF", f("Import"), f("Export")),
      f("CloudCompare", f("Import"), f("Export")),
      f("Cremer", f("Import"), f("Export")),
      f("VermCAD", f("Import"), f("Export")),
      f("BricsCAD"),
    ),
    f("10_Export", f("99_Alt")),
    f("11_Dokumente"),
    f("12_KI"),
    f("99_Alt"),
  ]);
}

function templates(): ProjectTemplate[] {
  const created = at(-60, "09:00");
  return [
    {
      id: "tpl-verm",
      name: L("Vermessungsprojekt"),
      description: L("Standard für Lage-, Bestands- und Absteckungsaufträge"),
      icon: icon("map"),
      version: 3,
      createdAt: created,
      createdBy: "u-tobias",
      active: true,
      folders: harmonizedFolders(),
      buckets: [
        { name: L("Backlog"), kind: "open", icon: "circle-dashed", color: "grey" },
        { name: L("ToDo"), kind: "open", isDefault: true },
        { name: L("In Bearbeitung"), kind: "active" },
        { name: L("Bearbeitung Extern"), kind: "waiting" },
        { name: L("Prüfung"), kind: "active", icon: "eye", color: "purple", review: true },
        { name: L("Abgeschlossen"), kind: "done" },
      ],
      tasks: [
        { title: L("DFK/NAS einholen"), bucket: 1, color: "default", notes: "", assigneeRole: "lead" },
        { title: L("Baulasten und Kanalplan anfragen"), bucket: 1, color: "default", notes: L("Anfrage an Baurechtsamt und Stadtwerke") },
        { title: L("Bestandsaufnahme"), bucket: 1, color: "default", notes: "" },
        { title: L("Bestandsplan zeichnen"), bucket: 0, color: "default", notes: "" },
        { title: L("Lageplan erstellen"), bucket: 0, color: "default", notes: "", assigneeRole: "lead" },
        { title: L("Vorabsteckung"), bucket: 0, color: "default", notes: "" },
        { title: L("Schnurgerüst einschneiden"), bucket: 0, color: "default", notes: "" },
      ],
      variables: [
        { key: key("gemarkung"), label: L("Gemarkung"), type: "text", value: "", required: true },
        { key: key("flurstueck"), label: L("Flurstück"), type: "text", value: "", required: true },
        { key: key("adresse"), label: L("Objektadresse"), type: "address", value: "" },
        { key: key("auftragswert"), label: L("Auftragswert"), type: "money", value: "" },
        { key: key("abgabe"), label: L("Abgabetermin"), type: "date", value: "" },
      ],
      roles: [
        { key: key("auftraggeber"), label: L("Auftraggeber"), required: true },
        { key: key("architekt"), label: L("Architekt") },
        { key: key("rechnungsempfaenger"), label: L("Rechnungsempfänger") },
        { key: key("behoerde"), label: L("Vermessungsbehörde") },
      ],
      mailDrafts: [
        {
          to: L("f{rollen.auftraggeber.email}"),
          subject: L("Auftragsbestätigung f{projekt.nummer} – f{projekt.name}"),
          body: L(
            "Guten Tag f{rollen.auftraggeber.name},\n\nvielen Dank für Ihren Auftrag. Wir bestätigen die Vermessung für f{variablen.adresse} (Gemarkung f{variablen.gemarkung}, Flst. f{variablen.flurstueck}).\n\nUnser Projektzeichen: f{projekt.nummer}\nVoraussichtliche Abgabe: f{variablen.abgabe}\n\nMit freundlichen Grüßen\nf{ich.name}\nf{unternehmen.name}",
          ),
        },
        {
          to: L("f{rollen.behoerde.email}"),
          subject: L("Anfrage Baulasten und Kanalplan – Flst. f{variablen.flurstueck}, f{variablen.gemarkung}"),
          body: L(
            "Sehr geehrte Damen und Herren,\n\nfür das Flurstück f{variablen.flurstueck} der Gemarkung f{variablen.gemarkung} bitten wir um Auskunft aus dem Baulastenverzeichnis sowie um den aktuellen Kanalbestandsplan.\n\nMit freundlichen Grüßen\nf{ich.name}\nf{unternehmen.name}",
          ),
        },
      ],
    },
    {
      id: "tpl-gebaeude",
      name: L("Gebäudeeinmessung"),
      description: L("Einmessung nach Fertigstellung, Übernahme ins Kataster"),
      icon: icon("home"),
      version: 1,
      createdAt: at(-40, "10:00"),
      createdBy: "u-alex",
      active: true,
      folders: kept([f("01_Eingang"), f("02_Ausgang"), f("03_Messung", f("Messprotokolle")), f("05_Prüfung", f("Fortführungsriss")), f("06_Abgabe"), f("07_Bilder"), f("08_Rechnung")]),
      buckets: [
        { name: L("Offen"), kind: "open", isDefault: true },
        { name: L("Außendienst", "bucket"), kind: "active" },
        { name: L("Beim Amt"), kind: "waiting" },
        { name: L("Erledigt"), kind: "done" },
      ],
      tasks: [
        { title: L("Gebäude einmessen"), bucket: 0, color: "default", notes: "" },
        { title: L("Fortführungsriss erstellen"), bucket: 0, color: "default", notes: "" },
        { title: L("Übernahme beim Amt beantragen"), bucket: 0, color: "default", notes: "" },
      ],
      variables: [
        { key: key("gemarkung"), label: L("Gemarkung"), type: "text", value: "", required: true },
        { key: key("flurstueck"), label: L("Flurstück"), type: "text", value: "", required: true },
        { key: key("adresse"), label: L("Objektadresse"), type: "address", value: "" },
      ],
      roles: [{ key: key("auftraggeber"), label: L("Auftraggeber"), required: true }],
      mailDrafts: [],
      attachmentRule: { enabled: true, path: L("{Eingang}/{Datum} {Betreff}"), skipInlineImages: true },
      links: { outlook: "team", sharedMailbox: true, channel: true, notes: "section" },
    },
  ];
}

function att(name: string, mime: string, size: number, content?: FileContent): Attachment {
  return { id: `att-${name}-${size}`, name, mime, size, content };
}

const pdf = (seed: number, title: string): FileContent => ({ type: "generated", preview: "pdf", seed, title });
const plan = (seed: number, title: string): FileContent => ({ type: "generated", preview: "plan", seed, title });
const photo = (seed: number): FileContent => ({ type: "generated", preview: "photo", seed });
const sheet = (seed: number, title: string): FileContent => ({ type: "generated", preview: "sheet", seed, title });
const doc = (seed: number, title: string): FileContent => ({ type: "generated", preview: "doc", seed, title });
const cad = (seed: number, title: string): FileContent => ({ type: "generated", preview: "cad", seed, title });
const points = (seed: number, title: string): FileContent => ({ type: "generated", preview: "points", seed, title });
const text = (t: string): FileContent => ({ type: "text", text: t });

/** `at`/`workday` für Vergangenes (Mails, Chat, Dateien, Notizen, Geräte), bezogen auf `pastBase()` */
function pastClock() {
  const base = pastBase();
  return { at: (day: number, time: string) => at(day, time, base), W: (offset: number) => workday(offset, base) };
}

/**
 * Beispieldaten in der App-Sprache (abgeleitete Texte wie Ordnernamen und Protokoll ebenso). `flavor` „allgemein“ ist
 * das allgemeine Büro der Webseite. Englisch und das allgemeine Büro brauchen ihren geladenen Katalog
 * (`loadSeedTexts`, main.tsx); fehlt er, entstehen die deutschen Beispieldaten des Standardbüros.
 */
export function seed(flavor: SeedFlavor = "standard", lang: Lang = currentLang()): State {
  const catalog = seedCatalog(flavor, lang);
  // ohne Katalog: Standardbüro deutsch
  const use = catalog === undefined ? { flavor: "standard" as const, lang: "de" as const, catalog: null } : { flavor, lang, catalog };
  return inLang(use.lang, () =>
    withSeedTexts(use.catalog, () => {
      const s = buildSeed();
      if (use.flavor !== "standard") s.demoFlavor = use.flavor;
      if (use.lang !== "de") s.demoLang = use.lang;
      return s;
    }),
  );
}

/** Mitarbeiter: Kürzel und Mailadresse aus dem Namen („Alex Weber“ → AW, alex.weber@…) */
function staff(id: ID, name: string, title: string, phone: string, msRoles: State["people"][number]["msRoles"]): State["people"][number] {
  const words = name.split(" ");
  return { id, name, initials: words.map((w) => w[0]).join(""), email: `${words.join(".").toLowerCase()}@${D}`, title, phone, msRoles };
}

function buildSeed(): State {
  D = L("kerbler-vermessung.example");
  const s: State = {
    version: 3,
    me: "u-alex",
    signedIn: true,
    company: { id: "co", name: L("Kerbler Vermessung"), domain: D, sharedMailboxId: "mb-info", teamName: "berg:work Projects", address: local("DE") === "DE" ? { street: "Seestraße 21", postalCode: "88212", city: "Talheim", country: "DE" } : { street: "12 Mill Lane", postalCode: "AS1 4RT", city: "Ashcombe", country: "GB" } },
    people: [
      staff("u-alex", local("Alex Weber"), L("Projektleitung"), local("030 23125 014"), ["team-owner", "shared-mailbox-full-access", "shared-mailbox-send-as"]),
      staff("u-jana", local("Jana Hoffmann"), L("Vermessungstechnikerin"), local("030 23125 016"), ["team-member", "shared-mailbox-full-access"]),
      staff("u-lukas", local("Lukas Brandt"), L("Außendienst", "title"), local("0171 3920 087"), ["team-member"]),
      staff("u-mira", local("Mira Schulte"), L("Büro & Abrechnung"), local("030 23125 010"), ["team-member", "shared-mailbox-full-access", "shared-mailbox-send-as", "exchange-admin"]),
      staff("u-tobias", local("Tobias Kerbler"), L("Geschäftsführung, ÖbVI"), local("030 23125 011"), ["global-admin", "team-owner", "shared-mailbox-full-access", "shared-mailbox-send-as"]),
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
  };

  // ------------------------------------------------------------ Einrichtung (gilt als erledigt, jederzeit änderbar)
  seedSetup(s);

  // ------------------------------------------------------------ Postfächer
  for (const p of s.people) addMailbox(s, `mb-${p.id.slice(2)}`, "personal", p.name, p.email, p.id);
  addMailbox(s, "mb-info", "shared", L("Kerbler Vermessung"), `info@${D}`);

  // ------------------------------------------------------------ Kontakte
  const contact = (id: ID, name: string, organization: string, email: string, extra: Partial<State["contacts"][number]> = {}) =>
    s.contacts.push({ id, name, organization, emails: [email], phones: [], status: "confirmed", projectIds: [], source: "manual", createdAt: at(-90, "09:00"), ...extra });
  contact("c-roth", local("Daniel Roth"), L("Privat", "c-roth"), L("daniel.roth@posteo-mail.example"), { phones: [local("0176 0406 9044")], address: local("Sonnenhalde 7, 88212 Talheim"), jobTitle: L("Bauherr") });
  contact("c-lenz", local("Clara Lenz"), L("Studio Lenz Architekten"), local("c.lenz@studio-lenz.example"), { phones: [local("030 23125 172")], address: local("Marktstraße 18, 88212 Talheim"), jobTitle: L("Architektin") });
  contact("c-amt", local("Ralf Baumann"), L("Amt für Vermessung Talheim"), L("vermessung@lra-talheim.example"), { phones: [local("030 23125 110")], address: L("Kreishaus, Am Kreishaus 1, 88212 Talheim"), jobTitle: L("Sachbearbeitung Kataster") });
  contact("c-vogt", local("Petra Vogt"), L("Gemeinde Seefelden – Bauamt"), local("p.vogt@seefelden.example"), { phones: [local("030 23125 031")], jobTitle: L("Baurecht") });
  contact("c-feld", local("Markus Feld"), L("Wohnbau Seeblick GmbH"), local("m.feld@wohnbau-seeblick.example"), { phones: [local("030 23125 155")], address: local("Uferweg 3, 88213 Seefelden"), jobTitle: L("Projektentwicklung") });
  contact("c-wolf", local("Dr. Henning Wolf"), L("Notariat Wolf"), local("kanzlei@notar-wolf.example"), { phones: [local("030 23125 109")], jobTitle: L("Notar") });
  contact("c-krueger", local("Sven Krüger"), L("Stadtwerke Talheim"), local("s.krueger@sw-talheim.example"), { phones: [local("030 23125 118")], jobTitle: L("Kanalnetz") });
  contact("c-sommer", local("Erika Sommer"), L("Privat", "c-sommer"), local("erika.sommer@mailbox.example"), { address: local("Uferbogen 12, 88213 Seefelden"), jobTitle: L("Eigentümerin") });
  contact("c-huber", local("Stefan Huber"), L("Bau Huber GmbH"), local("bauleitung@bau-huber.example"), { phones: [local("0171 3920 023")], jobTitle: L("Bauleitung") });
  contact("c-maier", local("Georg Maier"), L("Mühlenhof Maier"), local("maier.muehlenhof@landpost.example"), { address: local("Mühlenhof 1, 88214 Oberried"), jobTitle: L("Landwirt") });
  contact("c-sauter", local("Nina Sauter"), L("Ingenieurbüro Sauter"), local("n.sauter@ib-sauter.example"), { phones: [local("030 23125 121")], jobTitle: L("Tragwerksplanung"), ownerId: "u-alex" });

  // ------------------------------------------------------------ Projekte (über die Vorlage angelegt)
  const created = (d: number) => new Date(at(d, "08:30"));
  const v = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([k, x]) => [key(k), x]));
  const r = (roles: Record<string, string[]>) => Object.fromEntries(Object.entries(roles).map(([k, x]) => [key(k), x]));
  instantiate(s, {
    id: "p-sonnenhain", templateId: "tpl-verm", name: L("Neubau Sonnenhain"), number: "26-014", icon: icon("house"), ownerId: "u-alex", memberIds: ["u-jana", "u-lukas"],
    variables: v({ gemarkung: L("Talheim", "gemarkung"), flurstueck: L("1287/4"), adresse: local("Sonnenhalde 7, 88212 Talheim"), auftragswert: "4850", abgabe: dayOffsetKey(9) }),
    roleContacts: r({ auftraggeber: ["c-roth"], architekt: ["c-lenz"], rechnungsempfaenger: ["c-roth"], behoerde: ["c-amt"] }),
    now: created(-24),
  });
  instantiate(s, {
    id: "p-uferbogen", templateId: "tpl-verm", name: L("Teilung Uferbogen 12"), number: "26-021", icon: icon("split"), ownerId: "u-alex", memberIds: ["u-mira", "u-tobias"],
    variables: v({ gemarkung: L("Seefelden", "gemarkung"), flurstueck: L("455"), adresse: local("Uferbogen 12, 88213 Seefelden"), auftragswert: "3120", abgabe: dayOffsetKey(21) }),
    roleContacts: r({ auftraggeber: ["c-sommer"], rechnungsempfaenger: ["c-sommer"], behoerde: ["c-amt"] }),
    now: created(-16),
  });
  instantiate(s, {
    id: "p-waldterrassen", templateId: "tpl-verm", name: L("Waldterrassen BA 2"), number: "26-009", icon: icon("trees"), ownerId: "u-jana", memberIds: ["u-alex", "u-lukas"],
    variables: v({ gemarkung: L("Talheim", "gemarkung"), flurstueck: L("2210 – 2231"), adresse: local("Am Waldrand, 88212 Talheim"), auftragswert: "12900", abgabe: dayOffsetKey(4) }),
    roleContacts: r({ auftraggeber: ["c-feld"], architekt: ["c-lenz"], rechnungsempfaenger: ["c-feld"], behoerde: ["c-amt"] }),
    now: created(-48),
  });
  instantiate(s, {
    id: "p-muehlenhof", templateId: "tpl-verm", name: L("Absteckung Mühlenhof"), number: "26-027", icon: icon("flag"), ownerId: "u-lukas", memberIds: ["u-alex"],
    variables: v({ gemarkung: L("Oberried", "gemarkung"), flurstueck: L("88/2"), adresse: local("Mühlenhof 1, 88214 Oberried"), auftragswert: "1980", abgabe: dayOffsetKey(30) }),
    roleContacts: r({ auftraggeber: ["c-maier"], rechnungsempfaenger: ["c-maier"], behoerde: ["c-amt"] }),
    now: created(-3),
  });
  instantiate(s, {
    id: "p-kirchplatz", templateId: "tpl-gebaeude", name: L("Gebäudeeinmessung Kirchplatz 4"), number: "26-018", icon: icon("church"), ownerId: "u-alex", memberIds: ["u-tobias"],
    variables: v({ gemarkung: L("Seefelden", "gemarkung"), flurstueck: L("12"), adresse: local("Kirchplatz 4, 88213 Seefelden") }),
    roleContacts: r({ auftraggeber: ["c-huber"] }),
    now: created(-30),
  });
  instantiate(s, {
    id: "p-lindenweg", templateId: "tpl-verm", name: L("Kanalbestand Lindenweg"), number: "26-003", icon: icon("waves"), ownerId: "u-jana", memberIds: ["u-alex"],
    variables: v({ gemarkung: L("Talheim", "gemarkung"), flurstueck: L("340 – 362"), adresse: local("Lindenweg, 88212 Talheim"), auftragswert: "2400", abgabe: dayOffsetKey(-12) }),
    roleContacts: r({ auftraggeber: ["c-krueger"], rechnungsempfaenger: ["c-krueger"], behoerde: ["c-amt"] }),
    now: created(-70),
  });
  // Vorbereitete Entwürfe der älteren Projekte sind längst verschickt
  s.mails = s.mails.filter((m) => !m.isDraft || s.conversations[m.conversationId] === "p-muehlenhof");

  // ------------------------------------------------------------ Aufgabenstände
  // Status über den Namen aus der Vorlage (Beispieldaten; die App selbst rechnet nur über die Grundart)
  const B = (projectId: ID, name: string) => s.buckets.find((b) => b.projectId === projectId && b.name === L(name))!;
  const setTask = (projectId: ID, title: string, status: string, patch: Partial<State["tasks"][number]> = {}) => {
    const t = s.tasks.find((x) => x.projectId === projectId && x.title === L(title))!;
    t.bucketId = B(projectId, status).id;
    Object.assign(t, patch);
    if (B(projectId, status).kind === "done") t.completedAt = at(-3, "15:00");
  };
  const addTask = (projectId: ID, title: string, status: string, patch: Partial<State["tasks"][number]> = {}) =>
    s.tasks.push({ id: `t-${projectId}-${s.tasks.length}`, projectId, bucketId: B(projectId, status).id, title: L(title), notes: "", assigneeIds: [], color: "default", order: 20 + s.tasks.length, checklist: [], createdAt: at(-5, "10:00"), ...(B(projectId, status).kind === "done" ? { completedAt: at(-3, "15:00") } : {}), ...patch });

  // Sonnenhain: mitten in der Bearbeitung
  setTask("p-sonnenhain", "DFK/NAS einholen", "Abgeschlossen", { assigneeIds: ["u-alex"] });
  setTask("p-sonnenhain", "Baulasten und Kanalplan anfragen", "Abgeschlossen", { assigneeIds: ["u-mira"] });
  setTask("p-sonnenhain", "Bestandsaufnahme", "Abgeschlossen", { assigneeIds: ["u-lukas", "u-jana"], color: "green" });
  setTask("p-sonnenhain", "Bestandsplan zeichnen", "Prüfung", { assigneeIds: ["u-jana"], due: dayOffsetKey(1), notes: L("Höhen aus Bestandsaufnahme vom Dienstag, Kanaldeckel ergänzen") });
  setTask("p-sonnenhain", "Lageplan erstellen", "In Bearbeitung", {
    assigneeIds: ["u-alex"], due: dayOffsetKey(3), color: "blue", notes: L("Grenzabstände nach LBO, Abstandsflächen mit Studio Lenz abstimmen"),
    checklist: [
      { id: "cl1", text: L("Baugrenzen aus B-Plan übernehmen"), done: true },
      { id: "cl2", text: L("Abstandsflächen einzeichnen"), done: true },
      { id: "cl3", text: L("Höhenbezug EFH klären"), done: false },
      { id: "cl4", text: L("Unterschrift ÖbVI"), done: false },
    ],
  });
  setTask("p-sonnenhain", "Vorabsteckung", "ToDo", { assigneeIds: ["u-lukas"], due: dayOffsetKey(6) });
  setTask("p-sonnenhain", "Schnurgerüst einschneiden", "Backlog", { assigneeIds: ["u-lukas", "u-alex"], due: dayOffsetKey(8), color: "orange" });

  // Uferbogen: wartet viel auf das Amt
  setTask("p-uferbogen", "DFK/NAS einholen", "Abgeschlossen", { assigneeIds: ["u-alex"] });
  setTask("p-uferbogen", "Baulasten und Kanalplan anfragen", "Bearbeitung Extern", { assigneeIds: ["u-alex"], notes: L("Baulastenauskunft beim Bauamt Seefelden angefragt"), color: "yellow", externalIds: ["c-vogt"] });
  setTask("p-uferbogen", "Bestandsaufnahme", "ToDo", { assigneeIds: ["u-alex", "u-lukas"], due: dayOffsetKey(2) });
  setTask("p-uferbogen", "Bestandsplan zeichnen", "Backlog", { assigneeIds: ["u-jana"] });
  setTask("p-uferbogen", "Lageplan erstellen", "Backlog", {});
  setTask("p-uferbogen", "Vorabsteckung", "Backlog", {});
  setTask("p-uferbogen", "Schnurgerüst einschneiden", "Backlog", {});
  addTask("p-uferbogen", "Grenztermin mit Eigentümern vereinbaren", "ToDo", { assigneeIds: ["u-alex"], due: dayOffsetKey(1), color: "red" });
  addTask("p-uferbogen", "Teilungsantrag beim Amt einreichen", "Backlog", { assigneeIds: ["u-tobias"] });

  // Waldterrassen: fast fertig
  for (const t of ["DFK/NAS einholen", "Baulasten und Kanalplan anfragen", "Bestandsaufnahme", "Bestandsplan zeichnen", "Lageplan erstellen", "Vorabsteckung"])
    setTask("p-waldterrassen", t, "Abgeschlossen", { assigneeIds: [t === "Lageplan erstellen" ? "u-alex" : "u-jana"] });
  setTask("p-waldterrassen", "Schnurgerüst einschneiden", "In Bearbeitung", { assigneeIds: ["u-lukas"], due: dayOffsetKey(0), color: "green" });
  addTask("p-waldterrassen", "Rechnung Bauabschnitt 2 stellen", "ToDo", { assigneeIds: ["u-mira"], due: dayOffsetKey(5) });
  addTask("p-waldterrassen", "Höhenkontrolle Bodenplatte Haus 4", "Abgeschlossen", { assigneeIds: ["u-alex", "u-lukas"] });

  // Mühlenhof: neu, alles offen
  setTask("p-muehlenhof", "DFK/NAS einholen", "ToDo", { assigneeIds: ["u-lukas"] });
  setTask("p-muehlenhof", "Bestandsaufnahme", "ToDo", { assigneeIds: ["u-alex"], due: dayOffsetKey(7) });

  // Kirchplatz: ich warte nur noch auf das Amt
  setTask("p-kirchplatz", "Gebäude einmessen", "Erledigt", { assigneeIds: ["u-alex"] });
  setTask("p-kirchplatz", "Fortführungsriss erstellen", "Erledigt", { assigneeIds: ["u-alex"] });
  setTask("p-kirchplatz", "Übernahme beim Amt beantragen", "Beim Amt", { assigneeIds: ["u-alex"], notes: L("Antrag am Montag per Portal eingereicht"), externalIds: ["c-amt"] });

  // Lindenweg: abgeschlossen
  for (const t of s.tasks.filter((x) => x.projectId === "p-lindenweg")) {
    t.bucketId = B("p-lindenweg", "Abgeschlossen").id;
    t.completedAt = at(-12, "16:00");
    t.assigneeIds = ["u-jana"];
  }
  s.tasks.find((x) => x.projectId === "p-lindenweg" && x.title === L("Bestandsaufnahme"))!.assigneeIds = ["u-alex", "u-jana"];

  // ------------------------------------------------------------ Dateien
  seedFiles(s);
  seedStorage(s);

  // ------------------------------------------------------------ Mails
  seedMails(s);

  // ------------------------------------------------------------ Teams
  seedChat(s);

  // ------------------------------------------------------------ Kalender und Zeiten
  seedCalendar(s);
  seedTime(s);
  seedInsights(s);

  // ------------------------------------------------------------ Notizen
  seedNotes(s);

  s.sync = s.sync.slice(-12);
  return s;
}

// ---------------------------------------------------------------- Einrichtung, Geräte, Ablage

function seedSetup(s: State) {
  s.setup = {
    ...defaultSetup(s),
    // Beispielbüro zeigt geteilte Projektmails (neue echte Büros starten mit „aus“)
    shareProjectMails: true,
    completedAt: at(-120, "17:00"),
    completedBy: "u-tobias",
    consentAt: at(-120, "16:40"),
    consentBy: "u-tobias",
    teamNotebookId: "nb-company",
    createProjects: "members",
    editTemplates: "owners",
    // Florians Wortwahl für die Grundart „wartet“ (Spalte projektübergreifender Boards, Gruppe der Projektleiste)
    kindLabels: { waiting: L("Wartet extern") },
    // Florians Projektnummern und Ordner für Projekte ohne Vorlage
    numberScheme: L("{JJ}-{NNN}"),
    folders: [f("01_Eingang"), f("02_Ausgang")],
    // Land und Zeit: Deutschland (ArbZG), Euro; Abwesenheit nur über „Anzeigen als: Abwesend“. Das englische allgemeine
    // Büro sitzt in England: Pfund, Pausenregel der Working Time Regulations (mehr als 6 h: 20 min) als eigenes Profil
    region: local("DE") === "DE" ? { country: "DE" } : { country: "custom", breaks: [{ afterHours: 6, minutes: 20 }] },
    currency: local("EUR"),
    absenceCategories: [],
  };
  const personal = (userId: ID, timeTracking: boolean, days: number) => {
    const own = `mb-${userId.slice(2)}`;
    const full = s.people.find((p) => p.id === userId)?.msRoles?.includes("shared-mailbox-full-access");
    return { completedAt: at(days, "09:00"), oneDriveConfirmed: true, mailboxIds: full ? [own, "mb-info"] : [own], calendarIds: [userId], timeTracking, timeClock: { on: timeTracking, at: at(days, "09:00") } };
  };
  s.personalSetup = {
    "u-alex": personal("u-alex", true, -110),
    "u-jana": personal("u-jana", true, -112),
    "u-lukas": personal("u-lukas", true, -100),
    "u-mira": personal("u-mira", false, -118),
    "u-tobias": personal("u-tobias", false, -120),
  };
  const projects = s.setup.projectsStorage;
  const pastAt = pastClock().at;
  s.devices = [
    { id: "dev-alex-pc", userId: "u-alex", name: L("Arbeitsplatz-PC"), platform: "windows", syncs: [{ url: projects.url, localPath: L("C:\\Users\\alex.weber\\Kerbler Vermessung\\Projekte - Dokumente") }], lastSeen: pastAt(0, "07:58") },
    { id: "dev-alex-laptop", userId: "u-alex", name: L("Laptop"), platform: "windows", syncs: [], lastSeen: pastAt(-6, "18:20") },
    { id: "dev-alex-phone", userId: "u-alex", name: "iPhone", platform: "ios", syncs: [], lastSeen: pastAt(-1, "19:12") },
    { id: "dev-jana-pc", userId: "u-jana", name: L("Arbeitsplatz-PC"), platform: "windows", syncs: [{ url: projects.url, localPath: L("C:\\Users\\jana.hoffmann\\Kerbler Vermessung\\Projekte - Dokumente") }], lastSeen: pastAt(0, "07:41") },
    { id: "dev-lukas-tablet", userId: "u-lukas", name: L("Feldtablet"), platform: "android", syncs: [], lastSeen: pastAt(0, "07:15") },
    { id: "dev-mira-pc", userId: "u-mira", name: L("Büro-PC"), platform: "mac", syncs: [{ url: projects.url, localPath: L("/Users/mira.schulte/Library/CloudStorage/OneDrive-KerblerVermessung/Projekte - Dokumente") }], lastSeen: pastAt(0, "08:03") },
  ];
}

/** Ablageorte der Wurzeln und Ordner der Projektablage, die noch kein Projekt sind */
function seedStorage(s: State) {
  for (const r of s.fileRoots) {
    if (r.kind === "personal" && r.ownerId) setRootStorage(s, r.id, oneDriveStorage(s, r.ownerId));
    if (r.kind === "company") setRootStorage(s, r.id, sharePointLibrary(s, L("Unternehmen")));
  }
  // Laptop: Projektordner Uferbogen einmal von Hand gewählt (liegt dort auf einem USB-Datenträger)
  s.fileRoots.find((r) => r.id === "root:p-uferbogen")!.localPaths = { "dev-alex-laptop": L("D:\\Projekte\\26-021 Teilung Uferbogen 12") };
  const base = s.setup!.projectsStorage;
  const cand = (id: ID, name: string, days: number, by: ID, folders: TemplateFolder[], files: FolderCandidate["files"]): FolderCandidate => ({
    id, name, storage: childStorage(base, name), modifiedAt: at(days, "15:20"), modifiedBy: by, folders: kept(folders), files: files.filter((x) => x.name !== SKIP),
  });
  const file = (path: string, name: string, mime: string, size: number) => ({ path: path.split("/").filter(Boolean).map((x) => L(x, "folder")).join("/"), name: L(name), mime, size });
  s.folderCandidates = [
    cand("fc-hang", L("26-030 Bauplatz Am Hang"), -1, "u-tobias", [f("01_Eingang"), f("03_Messung", f("Messprotokolle")), f("04_Planung", f("Lageplan")), f("11_Dokumente")], [
      file("11_Dokumente", "Auftrag_Bauplatz_Am_Hang.pdf", "application/pdf", 312_440),
      file("04_Planung/Lageplan", "Lageplan_Vorentwurf.pdf", "application/pdf", 1_204_880),
      file("01_Eingang", "Grundbuchauszug.pdf", "application/pdf", 220_118),
    ]),
    cand("fc-ried", L("25-118 Grenzfeststellung Riedweg"), -40, "u-jana", [f("01_Eingang"), f("02_Ausgang"), f("03_Messung"), f("07_Bilder")], [
      file("07_Bilder", "IMG_3310.jpg", "image/jpeg", 3_412_004),
      file("02_Ausgang", "Grenzniederschrift.pdf", "application/pdf", 402_310),
    ]),
    cand("fc-angebote", L("Angebote 2026"), -4, "u-mira", [], [
      file("", "Angebot Bauplatz Am Hang.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 41_200),
      file("", "Angebot Riedweg.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 39_870),
    ]),
  ];
}

function dayOffsetKey(days: number) {
  return at(days, "12:00").slice(0, 10);
}

/** Outlook-Hauptkategorien der Beispielpostfächer */
const seedCategories = (): OutlookCategory[] => [
  { displayName: L("Rechnung", "category"), color: "preset4" },
  { displayName: L("Behörde", "category"), color: "preset7" },
  { displayName: L("Termin", "category"), color: "preset1" },
  { displayName: L("Wichtig", "category"), color: "preset0" },
  { displayName: L("Warten auf Antwort", "category"), color: "preset3" },
  { displayName: L("Privat", "category"), color: "preset8" },
];

/** Arbeitszeit in Outlook (alle gleich): 8:00–16:30 abzüglich 30 min Pause = 40 h Mo–Fr */
const OUTLOOK_HOURS = { days: [1, 2, 3, 4, 5], start: "08:00", end: "16:30" };

function addMailbox(s: State, id: ID, kind: "personal" | "shared", name: string, address: string, ownerId?: ID) {
  s.mailboxes.push({ id, kind, name, address, ownerId, categories: seedCategories(), ...(kind === "personal" ? { workingHours: OUTLOOK_HOURS } : {}) });
  const folders: [string, State["mailFolders"][number]["kind"]][] = [
    [L("Posteingang"), "inbox"],
    [L("Entwürfe"), "drafts"],
    [L("Gesendet"), "sent"],
    [L("Archiv"), "archive"],
    [L("Gelöschte Elemente"), "trash"],
    [L("Projekte"), "projects"],
  ];
  for (const [n, k] of folders) s.mailFolders.push({ id: `${id}:${k}`, mailboxId: id, parentId: null, name: n, kind: k });
}

// ---------------------------------------------------------------- Dateien

function seedFiles(s: State) {
  const { at } = pastClock();
  const folder = (rootId: ID, path: string): ID | null => {
    let parent: ID | null = null;
    for (const name of path.split("/").filter(Boolean)) {
      let node = s.files.find((x) => x.rootId === rootId && x.parentId === parent && x.name === name && x.kind === "folder");
      if (!node) {
        node = { id: `f-${rootId}-${s.files.length}`, rootId, parentId: parent, name, kind: "folder", createdAt: at(-20, "09:00"), modifiedAt: at(-20, "09:00"), modifiedBy: s.me };
        s.files.push(node);
      }
      parent = node.id;
    }
    return parent;
  };
  /** Pfad aus Ordnernamen der Vorlage (übersetzt wie die Vorlage) */
  const P = (path: string) => path.split("/").filter(Boolean).map((x) => L(x, "folder")).join("/");
  const file = (rootId: ID, path: string, name: string, mime: string, size: number, content: FileContent, days: number, by: ID = "u-alex", extra: Partial<FileNode> = {}) => {
    const shown = L(name);
    if (shown === SKIP) return;
    // erst den Ordner anlegen, dann die ID vergeben (sonst bekommen neuer Ordner und Datei dieselbe ID)
    const parentId = folder(rootId, P(path));
    s.files.push({ id: `f-${rootId}-${s.files.length}`, rootId, parentId, name: shown, kind: "file", mime, size, content, createdAt: at(days, days ? "10:12" : "08:31"), modifiedAt: at(days, days ? "14:37" : "09:06"), modifiedBy: by, ...extra });
  };

  const R = (p: string) => `root:${p}`;
  // Sonnenhain
  file(R("p-sonnenhain"), "03_Messung/Messprotokolle", "2026-11_Bestandsaufnahme_Protokoll.pdf", "application/pdf", 482_113, pdf(11, L("Messprotokoll Bestandsaufnahme")), -6, "u-lukas");
  file(R("p-sonnenhain"), "03_Messung/Bestandsaufnahme", "Sonnenhain_Bestand.csv", "text/csv", 38_420, text(L("Punkt;Rechts;Hoch;Höhe;Code\n1001;3532881.214;5297104.882;512.34;GR\n1002;3532894.007;5297110.351;512.61;GR\n1003;3532899.552;5297093.420;511.98;KD\n1004;3532885.770;5297088.105;511.72;BA\n1005;3532877.019;5297096.663;512.05;HY\n")), -6, "u-lukas");
  file(R("p-sonnenhain"), "03_Messung/Bestandsaufnahme", "Punktwolke_Gelaende.las", "application/octet-stream", 184_220_510, points(4, L("Punktwolke Gelände")), -6, "u-lukas");
  file(R("p-sonnenhain"), "04_Planung/Bestandsplan", "Bestandsplan_Sonnenhain_v3.pdf", "application/pdf", 1_820_440, plan(21, L("Bestandsplan", "plan")), -1, "u-jana");
  file(R("p-sonnenhain"), "04_Planung/Lageplan", "Lageplan_Sonnenhain_Entwurf.pdf", "application/pdf", 2_204_118, plan(37, L("Lageplan Entwurf")), 0);
  file(R("p-sonnenhain"), "04_Planung/Lageplan", "Lageplan_Sonnenhain.dwg", "application/acad", 3_412_906, cad(37, L("Lageplan", "plan")), 0);
  file(R("p-sonnenhain"), "04_Planung/Katasterauszüge", "NAS_1287-4.xml", "application/xml", 911_220, text('<?xml version="1.0" encoding="UTF-8"?>\n<AX_Bestandsdatenauszug>\n  <AX_Flurstueck gml:id="DEBWL0010000Abc">\n    <flurstueckskennzeichen>083456001012870004</flurstueckskennzeichen>\n    <amtlicheFlaeche>612</amtlicheFlaeche>\n  </AX_Flurstueck>\n</AX_Bestandsdatenauszug>\n'), -14);
  file(R("p-sonnenhain"), "07_Bilder", "IMG_4471.jpg", "image/jpeg", 4_102_331, photo(1), -6, "u-lukas");
  file(R("p-sonnenhain"), "07_Bilder", "IMG_4472.jpg", "image/jpeg", 3_998_120, photo(2), -6, "u-lukas");
  file(R("p-sonnenhain"), "07_Bilder", "IMG_4475.jpg", "image/jpeg", 4_455_010, photo(3), -6, "u-lukas");
  file(R("p-sonnenhain"), "08_Rechnung/Rechnungsentwurf", "Rechnungsentwurf_26-014.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 28_441, sheet(5, L("Rechnungsentwurf 26-014")), -2, "u-mira");
  file(R("p-sonnenhain"), "11_Dokumente", "Auftrag_Roth_unterschrieben.pdf", "application/pdf", 288_004, doc(8, L("Auftrag Vermessung")), -24);
  file(R("p-sonnenhain"), "11_Dokumente", "Notizen Ortstermin.txt", "text/plain", 812, text(L("Ortstermin Sonnenhalde 7\n\n- Zufahrt über Feldweg, Schlüssel bei Fam. Roth\n- Kanaldeckel im Gehweg, Höhe prüfen\n- Nachbar Flst. 1287/3 informiert\n- Baum an der Ostgrenze bleibt erhalten\n")), -9);
  file(R("p-sonnenhain"), "09_Software/VermCAD/Export", "Sonnenhain_Absteckung.dxf", "image/vnd.dxf", 644_002, cad(12, L("Absteckdaten", "plan")), -1, "u-jana");
  // Uferbogen
  file(R("p-uferbogen"), "04_Planung/Katasterauszüge", "Auszug_Flst_455.pdf", "application/pdf", 344_610, plan(55, L("Katasterauszug Flst. 455")), -10);
  file(R("p-uferbogen"), "05_Prüfung/Reservierungen", "Reservierung_Punktnummern.pdf", "application/pdf", 98_210, doc(13, L("Reservierung")), -8, "u-mira");
  file(R("p-uferbogen"), "11_Dokumente", "Teilungsskizze_Sommer.jpg", "image/jpeg", 1_220_884, photo(7), -15);
  // Waldterrassen
  file(R("p-waldterrassen"), "04_Planung/Lageplan", "Lageplan_BA2_final.pdf", "application/pdf", 3_022_910, plan(71, L("Lageplan BA 2")), -12, "u-alex");
  file(R("p-waldterrassen"), "03_Messung/Absteckdaten", "Absteckung_Haus1-6.csv", "text/csv", 12_830, text(L("Punkt;Rechts;Hoch;Höhe\nH1-1;3533120.112;5297402.991;498.20\nH1-2;3533131.540;5297409.002;498.20\nH1-3;3533136.880;5297398.115;498.20\n")), -7, "u-jana");
  file(R("p-waldterrassen"), "07_Bilder", "Bodenplatte_Haus4.jpg", "image/jpeg", 3_812_004, photo(9), -4, "u-lukas");
  file(R("p-waldterrassen"), "08_Rechnung/Rechnungen", "RE-2026-0311_Abschlag1.pdf", "application/pdf", 120_334, doc(17, L("Abschlagsrechnung 1")), -30, "u-mira");
  // Kirchplatz, Lindenweg
  file(R("p-kirchplatz"), "05_Prüfung/Fortführungsriss", "FR_Kirchplatz4.pdf", "application/pdf", 410_002, plan(91, L("Fortführungsriss", "plan")), -8);
  file(R("p-lindenweg"), "02_Ausgang", "Kanalbestand_Lindenweg_Abgabe.pdf", "application/pdf", 5_002_110, plan(111, L("Kanalbestand")), -12, "u-jana");

  // Persönliche Ablage (OneDrive) und Unternehmensablage (SharePoint)
  s.fileRoots.push({ id: "root:personal:u-alex", kind: "personal", ownerId: "u-alex", label: L("Meine Dateien"), location: L("OneDrive – Kerbler Vermessung › Alex Weber") });
  for (const p of s.people.filter((x) => x.id !== "u-alex")) s.fileRoots.push({ id: `root:personal:${p.id}`, kind: "personal", ownerId: p.id, label: L("Meine Dateien") });
  s.fileRoots.push({ id: "root:company", kind: "company", label: L("Unternehmen"), location: L("SharePoint – Kerbler Vermessung › Ablage") });
  /** Datei in einem eigenen Ordner der persönlichen bzw. Unternehmensablage (nicht aus der Vorlage) */
  const own = (rootId: ID, path: string, name: string, mime: string, size: number, content: FileContent, days: number, by: ID = "u-alex") => {
    const shown = L(name);
    if (shown === SKIP) return;
    const parentId = folder(rootId, path && L(path));
    s.files.push({ id: `f-${rootId}-${s.files.length}`, rootId, parentId, name: shown, kind: "file", mime, size, content, createdAt: at(days, days ? "10:12" : "08:31"), modifiedAt: at(days, days ? "14:37" : "09:06"), modifiedBy: by });
  };
  const Pd = "root:personal:u-alex";
  folder(Pd, L("Desktop"));
  own(Pd, "Dokumente", "Reisekosten 2026.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 21_330, sheet(31, L("Reisekosten 2026")), -2);
  own(Pd, "Dokumente", "Fahrtenbuch Dienstwagen.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 44_812, sheet(32, L("Fahrtenbuch")), -1);
  own(Pd, "Dokumente", "Urlaubsantrag Dezember.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 18_220, doc(33, L("Urlaubsantrag")), -5);
  own(Pd, "Fortbildung", "Seminar GNSS-Referenzdienste.pdf", "application/pdf", 2_810_442, doc(34, L("Seminarunterlagen GNSS")), -40);
  own(Pd, "Fortbildung", "Zertifikat Laserscanning.pdf", "application/pdf", 640_118, doc(35, L("Zertifikat")), -80);
  own(Pd, "Bilder", "Messtrupp_Oktober.jpg", "image/jpeg", 3_201_448, photo(12), -25);
  own(Pd, "", "Ideen Projektablauf.txt", "text/plain", 412, text(L("- Absteckdaten direkt aus Lageplan exportieren\n- Checkliste Ortstermin als Vorlage\n- Rückfragen Architekt im Teams-Kanal bündeln\n")), -3);
  const C = "root:company";
  own(C, "Vorlagen", "Briefbogen Kerbler Vermessung.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 88_120, doc(41, L("Briefbogen")), -120, "u-tobias");
  own(C, "Vorlagen", "Rechnung Vorlage.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 30_002, sheet(42, L("Rechnungsvorlage")), -120, "u-mira");
  own(C, "Vorlagen", "Checkliste Ortstermin.pdf", "application/pdf", 64_002, doc(43, L("Checkliste Ortstermin")), -60, "u-alex");
  own(C, "Geräte", "Kalibrierprotokoll Tachymeter TS16.pdf", "application/pdf", 210_440, doc(44, L("Kalibrierprotokoll")), -33, "u-lukas");
  own(C, "Geräte", "Geräteliste.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 19_880, sheet(45, L("Geräteliste")), -12, "u-lukas");
  own(C, "Verwaltung", "Urlaubsplanung 2026.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 27_400, sheet(46, L("Urlaubsplanung")), -9, "u-mira");
  own(C, "Verwaltung", "Honorartabelle HOAI.pdf", "application/pdf", 1_002_330, doc(47, L("Honorartabelle")), -200, "u-tobias");
  own(C, "Qualitätsmanagement", "QM-Handbuch.pdf", "application/pdf", 3_420_010, doc(48, L("QM-Handbuch")), -150, "u-tobias");
  // Scanner legt hier ab; der Ordner zählt als „Einzusortieren“ (Zahl am Unternehmen)
  own(C, "Scan-Eingang", "Scan 0815.pdf", "application/pdf", 410_220, doc(49, L("Scan")), -1, "u-mira");
  own(C, "Scan-Eingang", "Scan 0816.pdf", "application/pdf", 388_004, doc(50, L("Scan")), 0, "u-mira");
  s.setup!.intakeFolders = [s.files.find((f) => f.rootId === C && f.parentId === null && f.kind === "folder" && f.name === L("Scan-Eingang"))!.id];
  // Dokumentvorlagen mit Platzhaltern („Neu aus Vorlage …“, Vorlagenordner in der Einrichtung)
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  own(C, "Vorlagen", "Anschreiben Auftraggeber.docx", DOCX, 2_140, { type: "blob", key: L("sample:docx:anschreiben") }, -90, "u-tobias");
  own(C, "Vorlagen", "Auftragsbestätigung f{projekt.nummer}.docx", DOCX, 2_210, { type: "blob", key: L("sample:docx:auftragsbestaetigung") }, -90, "u-tobias");
  s.setup!.docTemplatesFolder = L("Vorlagen");

}

// ---------------------------------------------------------------- Mails

function seedMails(s: State) {
  const ME = s.people.find((p) => p.id === "u-alex")!;
  const meAddr = { name: ME.name, email: ME.email };
  const info = { name: L("Kerbler Vermessung"), email: `info@${D}` };
  const C = (id: ID) => {
    const c = s.contacts.find((x) => x.id === id)!;
    return { name: c.name, email: c.emails[0]! };
  };
  const P = (id: ID) => {
    const p = s.people.find((x) => x.id === id)!;
    return { name: p.name, email: p.email };
  };
  let n = 0;
  const mail = (
    mailbox: ID,
    conv: string,
    direction: "in" | "out",
    from: { name: string; email: string },
    to: { name: string; email: string }[],
    subject: string,
    body: string,
    date: string,
    opts: Partial<MailMessage> = {},
  ): MailMessage => {
    n += 1;
    const m: MailMessage = {
      id: `m-${n}`,
      mailboxId: mailbox,
      folderId: folderId(mailbox, direction === "in" ? "inbox" : "sent"),
      conversationId: conv,
      direction,
      from,
      to,
      cc: [],
      subject: L(subject),
      body: L(body),
      date,
      read: direction === "out",
      done: direction === "out",
      flagged: false,
      attachments: [],
      ...opts,
    };
    s.mails.push(m);
    return m;
  };
  const a = (name: string, mime: string, size: number, content?: FileContent) => att(L(name), mime, size, content);
  const A = "mb-alex";
  const { W, at } = pastClock();

  // Sonnenhain – zugeordnet
  mail(A, "conv-roth-auftrag", "in", C("c-roth"), [meAddr], "Vermessung Sonnenhalde 7 – Auftrag", "Hallo Herr Weber,\n\nanbei wie besprochen der unterschriebene Auftrag für die Vermessung unseres Grundstücks. Den Lageplan für den Bauantrag bräuchten wir möglichst bis Ende des Monats.\n\nViele Grüße\nDaniel Roth", at(W(-14), "08:12"), { read: true, done: true, attachments: [a("Auftrag_unterschrieben.pdf", "application/pdf", 288_004, pdf(8, L("Auftrag Vermessung")))] });
  mail(A, "conv-roth-auftrag", "out", meAddr, [C("c-roth")], "AW: Vermessung Sonnenhalde 7 – Auftrag", "Hallo Herr Roth,\n\nvielen Dank, der Auftrag ist eingegangen. Wir melden uns zur Terminabstimmung für die Bestandsaufnahme.\n\nViele Grüße\nAlex Weber", at(W(-14), "09:40"));
  mail(A, "conv-lenz-abstand", "in", C("c-lenz"), [meAddr], "Sonnenhain – Abstandsflächen und EFH-Höhe", "Hallo Alex,\n\nwir haben die Planung nochmal angepasst: Das Gebäude rückt 50 cm nach Westen, EFH bleibt bei 512,80 m ü. NHN. Kannst du im Lageplan die Abstandsflächen nach der neuen Lage darstellen? Die aktuellen Grundrisse hängen an.\n\nDanke dir!\nClara", at(W(-1), "16:05"), { read: true, attachments: [a("Grundriss_EG_Index-C.pdf", "application/pdf", 1_402_220, plan(201, L("Grundriss EG"))), a("Ansichten_Index-C.pdf", "application/pdf", 980_114, plan(202, L("Ansichten")))] });
  mail(A, "conv-lenz-abstand", "out", meAddr, [C("c-lenz")], "AW: Sonnenhain – Abstandsflächen und EFH-Höhe", "Hallo Clara,\n\nalles klar, ich übernehme die neue Lage heute in den Entwurf. Zur EFH: Bezug ist der Kanaldeckel im Gehweg, richtig?\n\nGruß\nAlex", at(W(0), "08:20"));
  mail(A, "conv-lenz-abstand", "in", C("c-lenz"), [meAddr], "AW: AW: Sonnenhain – Abstandsflächen und EFH-Höhe", "Genau, Deckel KD 1003. Danke!\n\nClara", at(W(0), "09:02"), { attachments: [a("Hoehenbezug_Skizze.jpg", "image/jpeg", 840_221, photo(14))] });
  mail(A, "conv-amt-nas", "in", C("c-amt"), [meAddr], "Ihr Antrag auf Bestandsdaten – Flst. 1287/4 Talheim", "Sehr geehrter Herr Weber,\n\nanbei erhalten Sie die angeforderten Bestandsdaten (NAS) für das Flurstück 1287/4, Gemarkung Talheim.\n\nMit freundlichen Grüßen\nRalf Baumann\nAmt für Vermessung Talheim", at(W(-12), "11:30"), { read: true, done: true, attachments: [a("NAS_1287-4.xml", "application/xml", 911_220, text("<AX_Bestandsdatenauszug/>")), a("Gebuehrenbescheid.pdf", "application/pdf", 88_004, doc(301, L("Gebührenbescheid")))].filter((x) => x.name !== SKIP) });

  // Uferbogen
  mail(A, "conv-sommer-termin", "in", C("c-sommer"), [meAddr], "Grenztermin Uferbogen", "Guten Tag Herr Weber,\n\nmeine Tochter und ich könnten nächste Woche Dienstag oder Donnerstag ab 14 Uhr. Muss der Nachbar Herr Brecht auch dabei sein?\n\nFreundliche Grüße\nErika Sommer", at(W(0), "07:48"), { flagged: true });
  mail(A, "conv-vogt-baulast", "in", C("c-vogt"), [meAddr], "Baulastenauskunft Flst. 455 Seefelden", "Sehr geehrter Herr Weber,\n\nIhre Anfrage ist eingegangen. Aufgrund von Personalengpässen rechnen wir mit einer Bearbeitungszeit von ca. drei Wochen.\n\nMit freundlichen Grüßen\nPetra Vogt\nGemeinde Seefelden – Bauamt", at(W(-4), "10:15"), { read: true, done: true });

  // Waldterrassen
  mail(A, "conv-feld-ba2", "in", C("c-feld"), [meAddr, P("u-jana")], "Waldterrassen BA 2 – Schnurgerüst Haus 5 und 6", "Hallo zusammen,\n\nder Bagger kommt am Freitag. Können Sie Haus 5 und 6 bis Donnerstagabend einschneiden? Die Bauleitung von Huber ist ab 7 Uhr vor Ort.\n\nBeste Grüße\nMarkus Feld\nWohnbau Seeblick GmbH", at(W(-1), "13:22"), { attachments: [a("Bauzeitenplan_BA2.pdf", "application/pdf", 210_550, sheet(401, L("Bauzeitenplan BA 2")))] });

  // Kirchplatz
  mail(A, "conv-huber-kirch", "in", C("c-huber"), [meAddr], "Kirchplatz 4 – Rechnung Gebäudeeinmessung", "Hallo Herr Weber,\n\nwann können wir mit der Rechnung für die Einmessung rechnen? Unser Bauherr möchte das Projekt abschließen.\n\nGruß\nStefan Huber", at(W(-2), "15:10"), { read: true, done: true });

  // Nicht zugeordnet – zum Zuordnen per Drag & Drop
  mail(A, "conv-maier-anfrage", "in", C("c-maier"), [meAddr], "Neue Halle – wo genau abstecken?", "Hallo Herr Weber,\n\nich habe die Pläne von der Halle jetzt vom Statiker bekommen. Hänge sie an. Passt Ihnen nächste Woche Mittwoch für die Absteckung?\n\nGruß Georg Maier", at(W(0), "06:55"), { attachments: [a("Hallenplan_Statik.pdf", "application/pdf", 1_820_004, plan(501, L("Hallenplan"))), a("Lage_Skizze.jpg", "image/jpeg", 2_103_772, photo(21))] });
  mail(A, "conv-sauter", "in", C("c-sauter"), [meAddr], "Bodengutachten Sonnenhalde", "Hallo Alex,\n\nanbei das Bodengutachten für das Grundstück Roth – falls ihr es für die Höhen braucht.\n\nViele Grüße\nNina", at(W(-1), "10:44"), { attachments: [a("Bodengutachten_Roth.pdf", "application/pdf", 3_402_110, doc(601, L("Bodengutachten")))] });
  mail(A, "conv-newsletter", "in", { name: L("GeoFachverlag"), email: L("news@geofachverlag.example") }, [meAddr], "Neu: Praxishandbuch Liegenschaftsvermessung 2027", "Sehr geehrter Herr Weber,\n\ndie Neuauflage des Praxishandbuchs ist erschienen …", at(W(-2), "07:00"), { read: true });
  mail(A, "conv-intern-urlaub", "in", P("u-mira"), [meAddr], "Urlaubsplanung Dezember", "Hi Alex,\n\nkannst du bis Freitag deine Urlaubstage für Dezember eintragen? Liste liegt in der Unternehmensablage unter Verwaltung.\n\nDanke, Mira", at(W(-1), "11:58"));
  mail(A, "conv-intern-geraet", "in", P("u-lukas"), [meAddr], "TS16 zur Kalibrierung", "Der TS16 geht morgen zur Kalibrierung, wir haben bis Donnerstag nur den TS13. Bitte bei der Planung berücksichtigen.\n\nLukas", at(W(0), "07:31"), { read: true });
  mail(A, "conv-krueger", "in", C("c-krueger"), [meAddr], "Kanalbestand Lindenweg – Danke", "Hallo Herr Weber,\n\ndie Daten sind übernommen, alles passt. Vielen Dank für die schnelle Bearbeitung.\n\nSven Krüger", at(W(-6), "09:12"), { read: true, done: true });

  // Gesendet ohne Antwort – vier Werktage zurück: an jedem Wochentag und zu jeder Uhrzeit älter als die Standardfrist
  // von 3 Tagen (W(-3) war donnerstags/freitags bis 14:02 jünger als 72 h, Wache 26.11.)
  mail(A, "conv-amt-uebernahme", "out", meAddr, [C("c-amt")], "Antrag Übernahme Gebäudeeinmessung Kirchplatz 4", "Sehr geehrter Herr Baumann,\n\nanbei die Unterlagen zur Übernahme der Gebäudeeinmessung Kirchplatz 4, Flst. 12 Seefelden.\n\nMit freundlichen Grüßen\nAlex Weber", at(W(-4), "14:02"), { attachments: [a("FR_Kirchplatz4.pdf", "application/pdf", 410_002, plan(91, L("Fortführungsriss", "plan")))] });

  // Firmenpostfach info@
  const I = "mb-info";
  mail(I, "conv-info-anfrage1", "in", { name: L("Familie Engel"), email: local("engel.familie@mailbox.example") }, [info], "Anfrage Grenzwiederherstellung", "Guten Tag,\n\nwir möchten unseren Gartenzaun erneuern und sind unsicher, wo genau die Grenze verläuft. Können Sie uns ein Angebot machen? Grundstück: Rosenweg 4, Talheim.\n\nMit freundlichen Grüßen\nSandra Engel", at(W(0), "08:41"));
  mail(I, "conv-info-anfrage2", "in", { name: L("Holzbau Wendler"), email: L("info@holzbau-wendler.example") }, [info], "Höhenaufnahme Hallendach", "Hallo,\n\nfür eine Dachsanierung bräuchten wir eine Höhenaufnahme der bestehenden Halle. Wann hätten Sie Kapazität?\n\nGrüße\nK. Wendler", at(W(-1), "14:30"), { attachments: [a("Fotos_Halle.jpg", "image/jpeg", 2_840_110, photo(31))] });
  mail(I, "conv-info-rechnung", "in", { name: L("Buchhaltung Wohnbau Seeblick"), email: local("buchhaltung@wohnbau-seeblick.example") }, [info], "Rückfrage Abschlagsrechnung RE-2026-0311", "Sehr geehrte Damen und Herren,\n\nbitte senden Sie uns die Rechnung zusätzlich im XRechnung-Format.\n\nMit freundlichen Grüßen\nBuchhaltung", at(W(-2), "10:05"), { read: true });
  mail(I, "conv-feld-ba2", "in", C("c-feld"), [info], "WG: Waldterrassen BA 2 – Schnurgerüst Haus 5 und 6", "Zur Info auch an die allgemeine Adresse.\n\nMarkus Feld", at(W(-1), "13:25"), { read: true });
  mail(I, "conv-info-amt", "in", C("c-amt"), [info], "Fortführungsmitteilung 2026/1182", "Sehr geehrte Damen und Herren,\n\ndie Fortführung zum Antrag Lindenweg wurde übernommen. Die Fortführungsmitteilung liegt bei.\n\nAmt für Vermessung Talheim", at(W(-5), "09:00"), { read: true, done: true, attachments: [a("Fortfuehrungsmitteilung_2026-1182.pdf", "application/pdf", 144_002, doc(701, L("Fortführungsmitteilung")))] });
  mail(I, "conv-info-out", "out", info, [{ name: L("Familie Engel"), email: local("engel.familie@mailbox.example") }], "Eingangsbestätigung Ihrer Anfrage", "Guten Tag Frau Engel,\n\nvielen Dank für Ihre Anfrage. Wir melden uns innerhalb von zwei Werktagen mit einem Angebot.\n\nKerbler Vermessung", at(W(0), "09:10"));

  // Entwurf im persönlichen Postfach
  mail(A, "conv-sommer-termin", "out", meAddr, [C("c-sommer")], "AW: Grenztermin Uferbogen", "Guten Tag Frau Sommer,\n\nDonnerstag 14 Uhr passt uns gut. Herr Brecht als angrenzender Eigentümer wird von uns geladen.\n\n", at(W(0), "08:05"), { isDraft: true, folderId: folderId(A, "drafts"), read: true, done: true, inReplyTo: "m-7" });

  // Zuordnungen (lösen Ablage, Ordner und Kontaktvorschläge aus)
  const bind = (conv: string, projectId: ID) => {
    s.conversations[conv] = projectId;
    for (const m of s.mails.filter((x) => x.conversationId === conv)) {
      if (m.direction === "in" && !m.isDraft) m.folderId = `${m.mailboxId}:p:${projectId}`;
    }
  };
  bind("conv-roth-auftrag", "p-sonnenhain");
  bind("conv-lenz-abstand", "p-sonnenhain");
  bind("conv-amt-nas", "p-sonnenhain");
  bind("conv-sommer-termin", "p-uferbogen");
  bind("conv-vogt-baulast", "p-uferbogen");
  bind("conv-feld-ba2", "p-waldterrassen");
  bind("conv-huber-kirch", "p-kirchplatz");
  bind("conv-amt-uebernahme", "p-kirchplatz");
  bind("conv-krueger", "p-lindenweg");
  bind("conv-info-amt", "p-lindenweg");
  // Vom Chef zugeordnet (sein Postfach) und mit dem Projektteam geteilt – Alex sieht die Kopie im Projekt
  mail("mb-tobias", "conv-sommer-grenzstein", "in", C("c-sommer"), [P("u-tobias")], "Uferbogen – Grenzstein an der Südecke fehlt", "Guten Tag Herr Kerbler,\n\nbeim Abriss der alten Garage ist der Grenzstein an der Südecke verschwunden. Können Sie den beim Grenztermin gleich wiederherstellen?\n\nFreundliche Grüße\nErika Sommer", at(W(0), "07:15"), { read: true });
  bind("conv-sommer-grenzstein", "p-uferbogen");
  // Projektordner im Firmenpostfach fehlen evtl. noch
  for (const m of s.mails) {
    const pid = s.conversations[m.conversationId];
    if (pid && m.folderId.includes(":p:") && !s.mailFolders.some((f) => f.id === m.folderId)) {
      const p = s.projects.find((x) => x.id === pid)!;
      s.mailFolders.push({ id: m.folderId, mailboxId: m.mailboxId, parentId: `${m.mailboxId}:projects`, name: p.name, kind: "project", projectId: pid });
    }
  }
  // Beispieldaten wie bisher: nur eingegangene Mails abgelegt
  for (const m of [...s.mails].sort((a, b) => a.date.localeCompare(b.date))) if (m.direction === "in") archiveIncoming(s, m);
  for (const m of s.mails) if (m.direction === "in") suggestContact(s, m.from, s.conversations[m.conversationId], m.mailboxId);
  shareConversation(s, "conv-sommer-grenzstein", "u-tobias", new Date(at(W(0), "07:20")));
  // Newsletter ist kein Kontakt
  s.contacts = s.contacts.filter((c) => !c.emails.includes(L("news@geofachverlag.example")));
}

// ---------------------------------------------------------------- Teams

function seedChat(s: State) {
  s.channels.push({ id: "ch-general", kind: "channel", name: L("Allgemein"), memberIds: s.people.map((p) => p.id) });
  const nameOf = (id: ID) => s.people.find((p) => p.id === id)!.name;
  s.channels.push({ id: "chat-jana", kind: "chat", name: nameOf("u-jana"), memberIds: ["u-alex", "u-jana"] });
  s.channels.push({ id: "chat-lukas", kind: "chat", name: nameOf("u-lukas"), memberIds: ["u-alex", "u-lukas"] });
  s.channels.push({ id: "chat-aussendienst", kind: "chat", name: L("Außendienst", "chat"), memberIds: ["u-alex", "u-lukas", "u-jana"] });
  const ch = (p: ID) => s.projects.find((x) => x.id === p)!.teamsChannelId;
  let n = 0;
  const msg = (channelId: ID, authorId: ID, text: string, when: string, extra: Partial<State["chat"][number]> = {}) => {
    n += 1;
    const id = `msg-${n}`;
    s.chat.push({ id, channelId, authorId, text: L(text), at: when, reactions: [], ...extra });
    return id;
  };
  const { W, at } = pastClock();
  const a = msg(ch("p-sonnenhain"), "u-lukas", "Bestandsaufnahme ist durch. Punktwolke und Fotos liegen in 03_Messung bzw. 07_Bilder.", at(W(-6), "16:12"), { reactions: [{ emoji: "👍", userIds: ["u-alex", "u-jana"] }] });
  msg(ch("p-sonnenhain"), "u-jana", "Danke! Kanaldeckel KD 1003 hab ich als Höhenbezug markiert.", at(W(-6), "16:30"), { parentId: a });
  msg(ch("p-sonnenhain"), "u-alex", "@Jana Bestandsplan v3 sieht gut aus. Schau bitte noch auf die Böschung an der Ostgrenze, die ist im Plan zu steil.", at(W(-1), "10:05"));
  msg(ch("p-sonnenhain"), "u-jana", "Mach ich nachher. Hab sie mit den Bruchkanten aus der Punktwolke neu gerechnet.", at(W(-1), "10:21"));
  msg(ch("p-sonnenhain"), "u-alex", "Architektin hat neue Lage geschickt: Gebäude 50 cm nach Westen. Ich passe den Lageplan heute an.", at(W(0), "08:24"));
  msg(ch("p-sonnenhain"), "u-lukas", "Vorabsteckung könnte ich Montag früh machen, falls der Plan bis dahin steht.", at(W(0), "08:51"), { reactions: [{ emoji: "✅", userIds: ["u-alex"] }] });

  msg(ch("p-uferbogen"), "u-mira", "Punktnummern für Flst. 455 sind reserviert, Bestätigung liegt in 05_Prüfung.", at(W(-8), "11:00"));
  msg(ch("p-uferbogen"), "u-tobias", "Teilungsantrag bitte erst nach dem Grenztermin, die Eigentümerin will evtl. noch eine andere Teilungslinie.", at(W(-2), "17:40"));
  msg(ch("p-uferbogen"), "u-alex", "Frau Sommer hat sich gemeldet – Grenztermin wahrscheinlich Donnerstag 14 Uhr.", at(W(0), "08:02"));

  const b = msg(ch("p-waldterrassen"), "u-lukas", "Schnurgerüst Haus 1–4 steht. Haus 5/6 brauchen wir noch die Freigabe vom Statiker.", at(W(-3), "15:15"));
  msg(ch("p-waldterrassen"), "u-jana", "Freigabe ist gestern gekommen, Absteckdaten liegen in 03_Messung/Absteckdaten.", at(W(-2), "08:40"), { parentId: b });
  msg(ch("p-waldterrassen"), "u-alex", "Feld will Haus 5 und 6 bis Donnerstag. @Lukas schaffst du das mit dem TS13?", at(W(-1), "13:40"));
  msg(ch("p-waldterrassen"), "u-lukas", "Ja, gehe morgen um 7 raus.", at(W(-1), "13:52"), { reactions: [{ emoji: "👍", userIds: ["u-alex", "u-jana"] }] });

  msg(ch("p-muehlenhof"), "u-lukas", "Projekt angelegt. Herr Maier meldet sich wegen des Termins.", at(W(-3), "09:05"));
  msg(ch("p-kirchplatz"), "u-alex", "Antrag auf Übernahme ist raus. Jetzt warten wir aufs Amt.", at(W(-3), "14:05"));
  msg(ch("p-lindenweg"), "u-jana", "Abgabe ist erfolgt, Stadtwerke haben bestätigt. Projekt kann zu.", at(W(-6), "09:30"), { reactions: [{ emoji: "🎉", userIds: ["u-alex", "u-tobias"] }] });

  msg("ch-general", "u-tobias", "Kurze Erinnerung: Weihnachtsessen am 18.12., bitte bei Mira zu- oder absagen.", at(W(-2), "12:10"), { reactions: [{ emoji: "🎄", userIds: ["u-jana", "u-mira", "u-lukas"] }] });
  msg("ch-general", "u-lukas", "TS16 ist ab morgen bis Donnerstag in der Kalibrierung.", at(W(0), "07:32"));
  msg("chat-jana", "u-jana", "Hast du kurz Zeit für die Böschung in Sonnenhain?", at(W(0), "09:15"));
  msg("chat-jana", "u-alex", "In 10 Minuten, ich ruf dich an.", at(W(0), "09:16"));
  msg("chat-lukas", "u-lukas", "Brauchst du den GNSS-Rover morgen?", at(W(-1), "17:05"));
  msg("chat-aussendienst", "u-lukas", "Wer hat das zweite Stativ? Fehlt im Lager.", at(W(-1), "07:40"));
  msg("chat-aussendienst", "u-jana", "Liegt noch in meinem Auto, bring ich morgen mit.", at(W(-1), "07:44"));
}

// ---------------------------------------------------------------- Kalender

function seedCalendar(s: State) {
  let n = 0;
  const ev = (ownerId: ID, title: string, day: number, from: string, to: string, extra: Partial<State["events"][number]> = {}) => {
    n += 1;
    s.events.push({ id: `ev-${n}`, ownerId, title: L(title), start: at(day, from), end: at(day, to), attendeeIds: [], response: "accepted", ...extra });
  };
  const W = workday;
  /** Externer Teilnehmer aus den Kontakten */
  const ext = (id: ID) => {
    const c = s.contacts.find((x) => x.id === id)!;
    return { name: c.name, email: c.emails[0]! };
  };
  for (const p of s.people) {
    ev(p.id, "Teambesprechung", -((new Date().getDay() + 6) % 7) - 14, "08:00", "08:30", { attendeeIds: s.people.map((x) => x.id), location: L("Besprechungsraum"), room: L("Besprechungsraum"), online: false, recurrence: { freq: "weekly", interval: 1 } });
  }
  ev("u-alex", "Abstimmung Lageplan mit Studio Lenz", W(0), "13:30", "14:15", { projectId: "p-sonnenhain", online: true, external: [ext("c-lenz")], description: L("Neue Gebäudelage, EFH-Bezug, Abstandsflächen") });
  ev("u-alex", "Grenztermin Uferbogen 12", W(2), "14:00", "15:30", { projectId: "p-uferbogen", location: local("Uferbogen 12, Seefelden"), attendeeIds: ["u-alex", "u-lukas"], external: [ext("c-sommer")], response: "tentative" });
  ev("u-alex", "Vorabsteckung Sonnenhain", W(3), "07:30", "10:00", { projectId: "p-sonnenhain", location: local("Sonnenhalde 7, Talheim"), attendeeIds: ["u-alex", "u-lukas"] });
  ev("u-alex", "Ortstermin Mühlenhof", W(4), "10:00", "11:00", { projectId: "p-muehlenhof", location: local("Mühlenhof 1, Oberried"), attendeeIds: ["u-alex", "u-lukas"], external: [ext("c-maier")] });
  ev("u-alex", "Zahnarzt", W(1), "16:30", "17:30", { description: L("privat") });
  ev("u-alex", "Bauausschuss Seefelden", W(-1), "18:00", "19:30", { location: L("Rathaus Seefelden"), response: "accepted" });
  ev("u-alex", "Jahresgespräch", W(5), "10:00", "11:00", { attendeeIds: ["u-alex", "u-tobias"], location: L("Büro Tobias") });
  ev("u-lukas", "Schnurgerüst Haus 5/6", W(1), "07:00", "12:00", { projectId: "p-waldterrassen", location: local("Am Waldrand, Talheim"), attendeeIds: ["u-lukas"] });
  ev("u-lukas", "TS16 Kalibrierung", W(1), "00:00", "23:59", { allDay: true });
  ev("u-jana", "Abgabe Waldterrassen", W(4), "09:00", "10:00", { projectId: "p-waldterrassen", attendeeIds: ["u-jana", "u-alex"] });
  ev("u-jana", "Urlaub", W(6), "00:00", "23:59", { allDay: true, showAs: "oof" });
  ev("u-mira", "Steuerberater", W(2), "09:00", "10:30", { location: L("Kanzlei Fink") });
  ev("u-tobias", "Vermessungsamt – Quartalsgespräch", W(3), "11:00", "12:00", { location: L("Kreishaus Talheim") });
}

function seedTime(s: State) {
  const W = workday;
  let n = 0;
  const work = (day: number, from: string, to: string, acts: [ID, string | null, string, string][], userId: ID = "u-alex") => {
    n += 1;
    const id = `work-${n}`;
    s.work.push({ id, userId, start: at(day, from), end: at(day, to), closedBy: "out" });
    for (const [projectId, taskTitle, a, b] of acts) {
      n += 1;
      const task = taskTitle ? s.tasks.find((t) => t.projectId === projectId && t.title === L(taskTitle)) : undefined;
      s.activities.push({ id: `act-${n}`, userId, workIntervalId: id, projectId, taskId: task?.id, start: at(day, a), end: at(day, b) });
    }
  };
  for (const d of [-5, -4, -3, -2, -1]) {
    const day = W(d);
    work(day, "07:34", "12:02", [
      ["p-sonnenhain", d === -5 ? "Bestandsaufnahme" : "Lageplan erstellen", "07:45", "10:10"],
      ["p-uferbogen", d % 2 ? "Grenztermin mit Eigentümern vereinbaren" : null, "10:20", "11:50"],
    ]);
    work(day, "12:41", d === -1 ? "18:12" : "16:48", [
      ["p-waldterrassen", d === -3 ? "Höhenkontrolle Bodenplatte Haus 4" : null, "12:45", "14:30"],
      ["p-sonnenhain", "Lageplan erstellen", "14:40", "16:20"],
      ...(d === -1 ? ([["p-kirchplatz", null, "16:30", "18:00"]] as [ID, string | null, string, string][]) : []),
    ]);
  }
  // Heute: seit gut zwei Stunden eingestempelt, Tätigkeit läuft
  const now = Date.now();
  const start = new Date(now - (2 * 60 + 17) * 60_000);
  const actStart = new Date(now - 41 * 60_000);
  s.work.push({ id: "work-today", userId: "u-alex", start: start.toISOString() });
  const mails = s.tasks.find((t) => t.projectId === "p-uferbogen" && t.title === L("Grenztermin mit Eigentümern vereinbaren"))!;
  s.activities.push({ id: "act-today-1", userId: "u-alex", workIntervalId: "work-today", projectId: "p-uferbogen", taskId: mails.id, start: new Date(start.getTime() + 6 * 60_000).toISOString(), end: new Date(start.getTime() + 52 * 60_000).toISOString() });
  const lageplan = s.tasks.find((t) => t.projectId === "p-sonnenhain" && t.title === L("Lageplan erstellen"))!;
  s.activities.push({ id: "act-today-2", userId: "u-alex", workIntervalId: "work-today", projectId: "p-sonnenhain", taskId: lageplan.id, start: actStart.toISOString() });
  s.timerMemory = { projectId: "p-sonnenhain", taskId: lageplan.id };
  // Kolleginnen und Kollegen – heute ebenfalls eingestempelt
  const colleague = (userId: ID, minutes: number, projectId: ID, taskTitle: string, actMinutes: number) => {
    const ws = new Date(now - minutes * 60_000).toISOString();
    s.work.push({ id: `work-today-${userId}`, userId, start: ws });
    const t = s.tasks.find((x) => x.projectId === projectId && x.title === L(taskTitle));
    s.activities.push({ id: `act-today-${userId}`, userId, workIntervalId: `work-today-${userId}`, projectId, taskId: t?.id, start: new Date(now - actMinutes * 60_000).toISOString() });
  };
  colleague("u-lukas", 190, "p-waldterrassen", "Schnurgerüst einschneiden", 170);
  colleague("u-jana", 150, "p-sonnenhain", "Bestandsplan zeichnen", 95);
  for (const d of [-3, -2, -1]) {
    work(W(d), "07:00", "15:30", [["p-waldterrassen", "Schnurgerüst einschneiden", "07:10", "11:40"], ["p-sonnenhain", null, "12:30", "15:00"]], "u-lukas");
    work(W(d), "08:15", "16:45", [["p-sonnenhain", "Bestandsplan zeichnen", "08:30", "12:00"], ["p-waldterrassen", null, "13:00", "16:30"]], "u-jana");
  }
}

// ---------------------------------------------------------------- Notizen

function seedNotes(s: State) {
  let n = 0;
  const b = (type: Block["type"], textValue: string, extra: Partial<Block> = {}): Block => {
    n += 1;
    return { id: `blk-${n}`, type, text: textValue && L(textValue), ...extra };
  };
  s.notebooks.push({ id: "nb-alex", name: L("Alex – Notizbuch"), scope: "personal", ownerId: "u-alex" });
  s.notebooks.push({ id: "nb-company", name: L("Kerbler Vermessung"), scope: "company" });
  s.sections.push({ id: "sec-alex-1", notebookId: "nb-alex", name: L("Schnellnotizen"), order: 0 });
  s.sections.push({ id: "sec-alex-2", notebookId: "nb-alex", name: L("Fortbildung"), order: 1 });
  s.sections.push({ id: "sec-co-1", notebookId: "nb-company", name: L("Organisation"), order: 0 });
  s.sections.push({ id: "sec-co-2", notebookId: "nb-company", name: L("Messtechnik"), order: 1 });
  const { at } = pastClock();
  const page = (id: ID, sectionId: ID, title: string, blocks: Block[], days: number, by: ID = "u-alex", icon?: string) =>
    s.pages.push({ id, sectionId, title: L(title), blocks, icon, createdAt: at(days - 2, "09:00"), updatedAt: at(days, days ? "11:20" : "08:10"), updatedBy: by, order: s.pages.length });

  page("pg-alex-1", "sec-alex-1", "Diese Woche", [
    b("todo", "Lageplan Sonnenhain mit neuer Gebäudelage", { checked: false }),
    b("todo", "Grenztermin Uferbogen bestätigen", { checked: false }),
    b("todo", "Rechnung Kirchplatz an Mira geben", { checked: true }),
    b("todo", "Urlaub Dezember eintragen", { checked: false }),
    b("callout", "TS16 bis Donnerstag in der Kalibrierung – Außendienst mit TS13 planen."),
  ], 0, "u-alex", "calendar-check");
  page("pg-alex-2", "sec-alex-2", "GNSS-Referenzdienste – Seminar", [
    b("h2", "Kernaussagen"),
    b("bullet", "SAPOS HEPS: 1–2 cm Lage, Höhe kritischer bei Abschattung"),
    b("bullet", "Kontrollpunkte immer doppelt messen, mind. 5 min Abstand"),
    b("bullet", "Transformation ins DHHN2016 prüfen"),
    b("quote", "Wer nicht kontrolliert, misst nur einmal."),
  ], -40);
  page("pg-co-1", "sec-co-1", "Ablauf neues Projekt", [
    b("h2", "Anlage"),
    b("number", "Projekt in berg:work Projects mit Vorlage „Vermessungsprojekt“ anlegen"),
    b("number", "Variablen und Rollen ausfüllen (Gemarkung, Flurstück, Auftraggeber)"),
    b("number", "Auftragsbestätigung aus den vorbereiteten Entwürfen prüfen und senden"),
    b("h2", "Außendienst"),
    b("bullet", "Absteckdaten liegen immer in 03_Messung/Absteckdaten"),
    b("bullet", "Fotos direkt nach 07_Bilder"),
    b("toggle", "Gerätecheck vor Ausfahrt", { open: false, children: [b("todo", "Akkus geladen", { checked: false }), b("todo", "Stative und Prismen", { checked: false }), b("todo", "Controller synchronisiert", { checked: false })] }),
  ], -20, "u-tobias", "list-checks");
  page("pg-co-2", "sec-co-2", "Kalibrierung und Prüfmittel", [
    b("p", "Tachymeter werden jährlich kalibriert, GNSS-Empfänger alle zwei Jahre."),
    b("divider", ""),
    b("h3", "Termine 2026"),
    b("bullet", "TS16: November"),
    b("bullet", "TS13: März"),
  ], -12, "u-lukas");

  // Projektnotizen
  const sec = (projectId: ID) => s.sections.find((x) => x.notebookId === s.projects.find((p) => p.id === projectId)!.notebookId)!.id;
  page("pg-sonnenhain-ort", sec("p-sonnenhain"), "Ortstermin mit Familie Roth", [
    b("h2", "Teilnehmer"),
    b("bullet", "Daniel Roth (Bauherr), Clara Lenz (Architektin), Alex Weber"),
    b("h2", "Ergebnisse"),
    b("todo", "Kanaldeckel KD 1003 als Höhenbezug", { checked: true }),
    b("todo", "Baum an der Ostgrenze bleibt – im Lageplan darstellen", { checked: false }),
    b("todo", "Zufahrt Baustelle über Feldweg klären", { checked: false }),
    b("callout", "Schlüssel für das Tor liegt bei Familie Roth, Briefkasten links."),
    b("image", "Skizze Grundstück", { image: { type: "generated", preview: "plan", seed: 37, title: L("Skizze") } }),
  ], -9);
  page("pg-uferbogen-grenze", sec("p-uferbogen"), "Teilungsvarianten", [
    b("p", "Frau Sommer überlegt zwischen zwei Teilungslinien:"),
    b("bullet", "Variante A: gerade Linie parallel zur Straße, 2 × ca. 410 m²"),
    b("bullet", "Variante B: abgewinkelt um die Garage, 380 / 440 m²"),
    b("p", "Entscheidung beim Grenztermin."),
  ], -2);
}

/**
 * Beispieldaten für die App (store/variant.ts): wie im echten Betrieb sind vorhandene Ordner schon Projekte
 * (folder-projects.ts). seed() selbst bleibt Testgrundlage. Statisch importiert – ein zusätzlicher dynamischer Import in
 * variant.ts blockierte das Top-Level-await in i18n/test-setup.ts (Modulzyklus, alle Vitest-Dateien hingen).
 */
export function seedForApp(flavor: SeedFlavor = "standard"): State {
  return adoptCandidatesAsInRealUse(seed(flavor));
}
