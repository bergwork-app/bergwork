// Extreme Beispieldaten für Edge-Case-Prüfungen (`?seed=edge`, `?seed=empty`), siehe docs/EDGECASES.md.
// edge  = normale Beispieldaten + Projekte ohne alles (keine Leitung, kein Team, keine Nummer, kein Ordner, kein
//         OneNote/Kanal/Outlook-Ordner), leere Vorlage, sehr lange Namen, Unicode, Person/Kontakt ohne Mail,
//         Termin ohne Ende und ganztägig, Aufgabe ohne Bucket, Mail ohne Betreff – insgesamt 200 Projekte.
// empty = Unternehmen ohne ein einziges Projekt.

import type { ID, MailMessage, ProjectLinkOptions, State } from "./types";
import { seed } from "./seed";
import { pastBase } from "./dates";
import { instantiate } from "./templates";
import { folderId } from "./mail";
import { inLang } from "../i18n";

const NONE: ProjectLinkOptions = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" };
const LONG = "Überörtliche Erschließung „Am langen Weg“ – Bauabschnitt 3b mit Ausgleichsflächen, Leitungsrechten, Grenzneuordnung und Abstimmung mit Ærø-Kommune 測量 🏗️ (Verlängerung bis Ende 2027, Teil 2 von 3)";

export type SeedVariant = "edge" | "empty";

export function seedVariant(variant: SeedVariant): State {
  return inLang("de", () => (variant === "empty" ? emptySeed() : edgeSeed()));
}

export function edgeSeed(now = new Date()): State {
  const s = seed();
  const at = (days: number, h: number, m = 0, base = now) => {
    const d = new Date(base);
    d.setDate(d.getDate() + days);
    d.setHours(h, m, 0, 0);
    return d.toISOString();
  };

  // ------------------------------------------------------------ Leere Vorlage
  s.templates.push({ id: "tpl-leer", name: "Leer", description: "", icon: "file", version: 1, createdAt: at(-30, 9), createdBy: s.me, active: true, folders: [], buckets: [], tasks: [], variables: [], roles: [], mailDrafts: [] });

  // ------------------------------------------------------------ Person ohne Mail (kein Postfach), Kontakte ohne Mail
  s.people.push({ id: "u-ohne", name: "Pat Ohnemail", initials: "PO", email: "", title: "" });
  s.contacts.push({ id: "c-ohne", name: "Kontakt ohne Mail", emails: [], phones: [], status: "confirmed", projectIds: [], source: "manual", createdAt: at(-10, 9) });
  s.contacts.push({ id: "c-unicode", name: "Zoë Ünal-Øster 王小明", organization: LONG, emails: ["zoe@beispiel-ünal.example"], phones: ["+49 (0) 30 / 231 25 – 056"], status: "confirmed", projectIds: [], source: "manual", createdAt: at(-10, 9) });

  // ------------------------------------------------------------ Projekt ohne alles
  const bare = instantiate(s, { id: "p-edge-bare", templateId: null, name: "Ohne alles", number: "", ownerId: "", memberIds: [], links: NONE, now: new Date(at(-2, 9)) });
  // … und ohne Ordner (erst später verknüpft)
  s.fileRoots = s.fileRoots.filter((r) => r.projectId !== bare);
  s.files = s.files.filter((f) => f.rootId !== `root:${bare}`);
  // Aufgabe ohne Bucket (Bucket gelöscht/unbekannt) und ohne alles
  s.tasks.push({ id: "t-edge-nobucket", projectId: bare, bucketId: "b-gibt-es-nicht", title: "Aufgabe ohne Bucket", notes: "", assigneeIds: [], color: "default", order: 0, checklist: [], createdAt: at(-1, 9) });

  // ------------------------------------------------------------ Leere Vorlage: keine Buckets, keine Ordner
  instantiate(s, { id: "p-edge-leer", templateId: "tpl-leer", name: "Aus leerer Vorlage", number: "27-000", ownerId: s.me, links: NONE, now: new Date(at(-2, 10)) });

  // ------------------------------------------------------------ Sehr lange Namen, Unicode, Person ohne Mail im Team
  const long = instantiate(s, { id: "p-edge-long", templateId: "tpl-verm", name: LONG, number: "27-001/Ä-🏗️-SEHR-LANGE-NUMMER-2027", ownerId: "u-ohne", memberIds: [s.me, "u-jana"], links: { outlook: "team", sharedMailbox: true, channel: true, notes: "notebook" }, now: new Date(at(-3, 8)) });
  const t0 = s.tasks.find((t) => t.projectId === long)!;
  t0.title = `${LONG} – ${LONG}`;
  t0.assigneeIds = ["u-ohne", s.me];
  t0.notes = "Zeile 1\n\nZeile 3 mit Emoji 🧭 und RTL: שלום";
  s.contacts.find((c) => c.id === "c-unicode")!.projectIds.push(long);
  s.contacts.find((c) => c.id === "c-ohne")!.projectIds.push(long);

  // ------------------------------------------------------------ Mails: ohne Betreff, ohne Text, sehr lang, Unicode
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.id;
  const past = pastBase(now);
  const mail = (id: ID, conv: ID, patch: Partial<MailMessage>) =>
    s.mails.push({ id, mailboxId: box, folderId: folderId(box, "inbox"), conversationId: conv, direction: "in", from: { name: "", email: "noreply@unbekannt.example" }, to: [{ name: "Alex Weber", email: s.people.find((p) => p.id === s.me)!.email }], cc: [], subject: "", body: "", date: at(0, 7, 5, past), read: false, done: false, flagged: false, attachments: [], ...patch });
  mail("m-edge-nosubject", "conv-edge-nosubject", {});
  mail("m-edge-long", "conv-edge-long", { subject: `AW: WG: AW: ${LONG}`, body: `${LONG}\n\n`.repeat(20), from: { name: "Zoë Ünal-Øster 王小明", email: "zoe@beispiel-ünal.example" }, date: at(0, 6, 40, past) });
  mail("m-edge-proj", "conv-edge-proj", { subject: "Zu Projekt ohne alles", body: "Diese Konversation gehört zu einem Projekt ohne Outlook-Ordner.", date: at(-1, 16, 0, past) });
  s.conversations["conv-edge-proj"] = bare;

  // ------------------------------------------------------------ Termine: ohne Ende, ganztägig über mehrere Tage, lang
  s.events.push({ id: "ev-edge-noend", ownerId: s.me, title: "Termin ohne Ende", start: at(0, 11), end: at(0, 11), attendeeIds: [], response: "accepted" });
  s.events.push({ id: "ev-edge-allday", ownerId: s.me, title: "Urlaub (ganztägig)", start: at(1, 0), end: at(3, 0), allDay: true, attendeeIds: [], response: "accepted" });
  s.events.push({ id: "ev-edge-long", ownerId: s.me, title: LONG, start: at(0, 14), end: at(0, 15, 30), location: LONG, attendeeIds: ["u-ohne"], projectId: long, response: "accepted" });

  // ------------------------------------------------------------ 200 Projekte (schlank, ohne Vorlage)
  const names = ["Grenzfeststellung", "Lageplan", "Absteckung", "Gebäudeeinmessung", "Teilung", "Bestandsaufnahme", "Höhenplan", "Kanalbestand"];
  const places = ["Talheim", "Seefelden", "Oberried", "Ölmühle", "Straßäcker", "Großer Weg", "Am Bühl", "Dorfstraße"];
  for (let i = s.projects.length; i < 200; i += 1) {
    const n = i + 1;
    const id = instantiate(s, {
      id: `p-bulk-${n}`,
      templateId: null,
      name: `${names[n % names.length]} ${places[(n * 3) % places.length]} ${n}`,
      number: n % 17 === 0 ? "" : `27-${String(n).padStart(3, "0")}`,
      ownerId: n % 5 === 0 ? "" : s.people[n % s.people.length]!.id,
      memberIds: n % 3 === 0 ? [] : [s.me],
      links: NONE,
      now: new Date(at(-n, 8)),
    });
    if (n % 11 === 0) s.projects.find((p) => p.id === id)!.archived = true;
  }
  return s;
}

export function emptySeed(): State {
  const s = seed();
  const projectRoots = new Set(s.fileRoots.filter((r) => r.kind === "project").map((r) => r.id));
  s.projects = [];
  s.buckets = [];
  s.tasks = [];
  s.fileRoots = s.fileRoots.filter((r) => !projectRoots.has(r.id));
  s.files = s.files.filter((f) => !projectRoots.has(f.rootId));
  for (const m of s.mails) {
    if (m.folderId.includes(":p:")) m.folderId = folderId(m.mailboxId, "inbox");
    if (m.isDraft && s.conversations[m.conversationId]) m.folderId = folderId(m.mailboxId, "drafts");
  }
  s.conversations = {};
  s.mailFolders = s.mailFolders.filter((f) => f.kind !== "project");
  s.channels = s.channels.filter((c) => c.kind === "chat");
  s.chat = s.chat.filter((m) => s.channels.some((c) => c.id === m.channelId));
  const projectBooks = new Set(s.notebooks.filter((n) => n.scope === "project").map((n) => n.id));
  s.notebooks = s.notebooks.filter((n) => !projectBooks.has(n.id));
  const sections = new Set(s.sections.filter((x) => projectBooks.has(x.notebookId)).map((x) => x.id));
  s.sections = s.sections.filter((x) => !sections.has(x.id));
  s.pages = s.pages.filter((p) => !sections.has(p.sectionId));
  for (const e of s.events) delete e.projectId;
  s.activities = [];
  s.timerMemory = null;
  for (const c of s.contacts) c.projectIds = [];
  return s;
}
