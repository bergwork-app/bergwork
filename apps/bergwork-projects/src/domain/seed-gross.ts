// Großer Prüfmandant für Performance-Messungen (`?seed=gross`, docs/PERFORMANCE.md): dasselbe Büro wie die
// Standard-Beispieldaten nach drei Jahren mit der App – ~300 Projekte, 20 Personen, 30 000 Mails, 8 000 Aufgaben,
// 15 000 Termine (mit Serien), 3 000 Kontakte, 2 000 Notizseiten, 20 000 Chatnachrichten, zwei Jahre Zeitsegmente.
// Die ~200 000 Dateien liegen nicht im Zustand, sondern auf einer simulierten Platte mit Index (`demo/gross-disk`).
// Erzeugung deterministisch (fester Zufallsgenerator), Bezugstag heute.

import type { Block, CalendarEvent, ChatMessage, Contact, ID, MailMessage, NotePage, State, Task, TaskColor } from "./types";
import { seed } from "./seed";
import { addDays, at, pastBase, startOfDay } from "./dates";
import { instantiate } from "./templates";
import { folderId } from "./mail";
import { copyOf } from "./mail-share";
import { inLang } from "../i18n";

/** Umfang (Zielwerte des Messrahmens) */
export const GROSS = {
  projects: 300,
  people: 20,
  mails: 30_000,
  tasks: 8_000,
  events: 15_000,
  contacts: 3_000,
  pages: 2_000,
  chat: 20_000,
  /** Tage mit Zeitsegmenten (rückwärts ab heute) */
  timeDays: 730,
  files: 200_000,
} as const;

/** Jüngstes Projekt (meins): Messprojekt, mit einem sehr großen Ordner auf der simulierten Platte */
export const GROSS_PROJECT = `p-g${GROSS.projects - 1}`;

/** Lokaler Ordner der Projektablagen auf der simulierten Platte */
export const GROSS_DISK = "/gross";
/** Gerät der Web-Vorschau (platform/web.ts) */
const DEVICE = "web";

function rng(seedValue: number) {
  let a = seedValue >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(list: readonly T[]): T => list[int(list.length)]!;
  const chance = (p: number) => next() < p;
  return { next, int, pick, chance };
}

const FIRST = ["Anna", "Ben", "Carla", "David", "Elif", "Felix", "Greta", "Hannes", "Ida", "Jonas", "Klara", "Leon", "Maja", "Niklas", "Olga", "Paul", "Rosa", "Simon", "Tara", "Uwe", "Vera", "Willi", "Yusuf", "Zoe", "Emil", "Lina", "Malte", "Nele", "Oskar", "Pia"];
const LAST = ["Albrecht", "Bauer", "Conrad", "Dietz", "Engel", "Fischer", "Graf", "Haas", "Imhof", "Jäger", "Keller", "Lorenz", "Mayer", "Neumann", "Ott", "Pfeiffer", "Quast", "Ritter", "Seidel", "Thiel", "Ulrich", "Vogel", "Wagner", "Zeller", "Brenner", "Kraus", "Lang", "Moser", "Roth", "Stark"];
const ORGS = ["Wohnbau", "Planungsbüro", "Architekten", "Ingenieurbüro", "Bauunternehmung", "Stadtwerke", "Gemeinde", "Notariat", "Immobilien", "Landschaftsarchitektur", "Tiefbau", "Energieversorgung"];
const TOWNS = ["Talheim", "Seefelden", "Oberried", "Unterhausen", "Bergach", "Uferreutin", "Mühlbach", "Seebronn", "Weiler", "Hagenau am Ried", "Eschenach", "Birkenried", "Grünkirch", "Amtsried", "Wolfertsried"];
/** Für Film und Fernsehen reservierte Rufnummernblöcke (Bundesnetzagentur), je 1 000 Anschlüsse: gehören niemandem */
const RESERVED = [["030", "23125"], ["069", "90009"], ["040", "66969"], ["0221", "4710"], ["089", "99998"]];
const phone = (ext: number, block: number) => [...RESERVED[block % RESERVED.length]!, ext].join(" ");
const STREETS = ["Am Bühl", "Lindenweg", "Seestraße", "Dorfstraße", "Kirchplatz", "Mühlenweg", "Uferbogen", "Sonnenhalde", "Waldrand", "Gartenstraße", "Hofäcker", "Im Ried", "Steinbruchweg", "Kapellenweg"];
const KINDS = ["Neubau", "Teilung", "Absteckung", "Gebäudeeinmessung", "Lageplan", "Bestandsaufnahme", "Grenzfeststellung", "Kanalbestand", "Höhenplan", "Baugebiet"];
const ICONS = ["house", "split", "trees", "flag", "church", "waves", "building", "map", "ruler", "mountain"];
const COLORS: TaskColor[] = ["default", "default", "default", "blue", "green", "yellow", "orange", "red", "purple", "pink", "brown", "grey"];
const TASK_WORDS = ["Messdaten auswerten", "Plan prüfen", "Rückfrage beantworten", "Unterlagen anfordern", "Termin abstimmen", "Rechnung vorbereiten", "Höhen kontrollieren", "Fotos sortieren", "Bericht schreiben", "Grenzpunkte nachmessen", "Absteckdaten rechnen", "Antrag einreichen", "Abnahme vorbereiten", "Koordinaten übergeben", "Kanal aufnehmen", "Punktwolke bereinigen"];
const SUBJECTS = ["Rückfrage zum Lageplan", "Unterlagen für", "Terminvorschlag", "Rechnung", "Angebot", "Freigabe", "Protokoll Ortstermin", "Neue Gebäudelage", "Bestätigung", "Abgabe", "Korrektur Höhenbezug", "Grenztermin", "Messdaten", "Planstand", "Kanalbestand", "Absteckprotokoll"];
const SENTENCES = [
  "anbei die Unterlagen wie besprochen.",
  "können Sie mir bitte bis Ende der Woche Bescheid geben?",
  "der Termin passt uns gut, wir kommen mit zwei Personen.",
  "die Höhen beziehen sich auf den Kanaldeckel an der Straße.",
  "bitte prüfen Sie die Grenzabstände noch einmal.",
  "wir haben die Messung abgeschlossen, der Plan folgt morgen.",
  "die Rechnung geht an die Adresse im Auftrag.",
  "das Amt hat die Übernahme bestätigt.",
  "Rückfragen gerne telefonisch.",
  "wir bräuchten noch die aktuelle Fassung des Bebauungsplans.",
  "die Baustelle ist ab Montag zugänglich, Schlüssel liegt im Container.",
  "die Abstimmung mit dem Bauamt läuft noch.",
];
const CHAT = ["Bin gleich draußen.", "Plan liegt im Ordner.", "Danke!", "Kannst du kurz drüberschauen?", "Termin verschoben auf Donnerstag.", "Messung ist durch.", "Hab den Kunden angerufen, passt.", "Wer hat das Stativ?", "Rechnung ist raus.", "Ich übernehme das.", "Brauchen noch die Freigabe vom Statiker.", "Fotos sind hochgeladen."];
const EVENTS = ["Ortstermin", "Besprechung", "Abstimmung", "Außendienst", "Abgabe", "Telefonat", "Grenztermin", "Baubesprechung", "Prüfung", "Schulung"];
const PAGE_TITLES = ["Ortstermin", "Protokoll", "Notizen", "Messkonzept", "Rückfragen", "Ablauf", "Checkliste", "Varianten", "Übergabe", "Besprechung"];

/** Großer Prüfmandant – immer deutsch wie die übrigen Beispieldaten */
export function seedGross(now = new Date()): State {
  return inLang("de", () => buildGross(now));
}

function buildGross(now: Date): State {
  const s = seed();
  const r = rng(20261112);
  const past = pastBase(now);
  const today = startOfDay(now);
  const dayIso = (offset: number, minutes: number) => {
    const d = addDays(today, offset);
    d.setHours(0, minutes, 0, 0);
    return d.toISOString();
  };
  // Vergangenes liegt nie in der Zukunft: Uhrzeiten nach „jetzt“ rutschen einen Tag zurück (Tests zu jeder Uhrzeit)
  const pastIso = (offset: number, minutes: number) => {
    let d = addDays(startOfDay(past), offset);
    d.setHours(0, minutes, 0, 0);
    while (d.getTime() > now.getTime()) d = addDays(d, -1);
    return d.toISOString();
  };
  const weekday = (offset: number) => {
    const d = addDays(today, offset).getDay();
    return d !== 0 && d !== 6;
  };
  const domain = s.company.domain;

  // ------------------------------------------------------------ Personen (20) und Postfächer
  const used = new Set(s.people.map((p) => p.name));
  while (s.people.length < GROSS.people) {
    const name = `${r.pick(FIRST)} ${r.pick(LAST)}`;
    if (used.has(name)) continue;
    used.add(name);
    const [first, last] = name.split(" ") as [string, string];
    const id = `u-g${s.people.length}`;
    const email = `${first.toLowerCase()}.${last.toLowerCase().replace("ä", "ae")}@${domain}`;
    s.people.push({ id, name, initials: `${first[0]}${last[0]}`, email, title: r.pick(["Projektleitung", "Technik", "Innendienst", "Büro"]), msRoles: ["team-member"] });
    const box = `mb-${id.slice(2)}`;
    const template = s.mailboxes.find((m) => m.kind === "personal")!;
    s.mailboxes.push({ id: box, kind: "personal", name, address: email, ownerId: id, categories: template.categories?.map((c) => ({ ...c })), workingHours: template.workingHours });
    for (const f of s.mailFolders.filter((x) => x.mailboxId === template.id && x.parentId === null && x.kind !== "project"))
      s.mailFolders.push({ ...f, id: `${box}:${f.kind}`, mailboxId: box });
  }
  const people = s.people.map((p) => p.id);
  const personal = new Map(s.mailboxes.filter((m) => m.kind === "personal").map((m) => [m.ownerId!, m] as const));
  const mailboxOwner = new Map([...personal].map(([owner, box]) => [box.id, owner] as const));

  // ------------------------------------------------------------ Kontakte (3 000)
  while (s.contacts.length < GROSS.contacts) {
    const n = s.contacts.length;
    const name = `${r.pick(FIRST)} ${r.pick(LAST)}`;
    const org = `${r.pick(ORGS)} ${r.pick(LAST)}`;
    const mail = `${name.toLowerCase().replace(/[^a-z]+/g, ".")}${n}@${org.toLowerCase().replace(/[^a-z]+/g, "-")}.example`;
    const c: Contact = { id: `c-g${n}`, name, organization: org, emails: [mail], phones: r.chance(0.7) ? [phone(r.int(900) + 100, r.int(9000))] : [], status: r.chance(0.03) ? "suggested" : "confirmed", projectIds: [], source: r.chance(0.3) ? "mail" : "manual", createdAt: pastIso(-r.int(1100), 540) };
    if (r.chance(0.5)) c.address = `${r.pick(STREETS)} ${r.int(80) + 1}, 88${r.int(900) + 100} ${r.pick(TOWNS)}`;
    if (r.chance(0.1)) c.ownerId = r.pick(people);
    s.contacts.push(c);
  }
  const contactIds = s.contacts.map((c) => c.id);
  const contactById = new Map(s.contacts.map((c) => [c.id, c] as const));

  // ------------------------------------------------------------ Projekte (~300) über die Vorlagen
  const extra: ID[] = [];
  const isExtra = (id: ID | undefined) => !!id && extraSet.has(id);
  const extraSet = new Set<ID>();
  for (let i = s.projects.length; i < GROSS.projects; i += 1) {
    const age = Math.floor((i / GROSS.projects) * 1095);
    const createdDay = -(1095 - age) + r.int(10);
    const created = new Date(dayIso(createdDay, 8 * 60 + 30));
    const year = created.getFullYear() % 100;
    const owner = r.chance(0.35) || i === GROSS.projects - 1 ? s.me : r.pick(people);
    const members = [...new Set([r.pick(people), r.pick(people), ...(r.chance(0.3) ? [s.me] : [])])].filter((x) => x !== owner);
    const town = r.pick(TOWNS);
    const client = r.pick(contactIds);
    const id = instantiate(s, {
      id: `p-g${i}`,
      templateId: r.chance(0.75) ? "tpl-verm" : "tpl-gebaeude",
      name: `${r.pick(KINDS)} ${r.pick(STREETS)} ${r.int(60) + 1}`,
      number: `${year}-${String(100 + i).padStart(3, "0")}`,
      icon: r.pick(ICONS),
      ownerId: owner,
      memberIds: members,
      variables: { gemarkung: town, flurstueck: `${r.int(3000) + 1}/${r.int(9) + 1}`, adresse: `${r.pick(STREETS)} ${r.int(80) + 1}, ${town}`, auftragswert: String(1000 + r.int(20000)), abgabe: dayIso(createdDay + 30 + r.int(90), 720).slice(0, 10) },
      roleContacts: { auftraggeber: [client], rechnungsempfaenger: [client] },
      now: created,
    });
    extra.push(id);
    extraSet.add(id);
  }
  // Vorbereitete Entwürfe älterer Projekte sind verschickt
  s.mails = s.mails.filter((m) => !m.isDraft || !isExtra(s.conversations[m.conversationId]));
  const projects = s.projects;
  const projectById = new Map(projects.map((p) => [p.id, p] as const));
  // Alter: je älter, desto eher fertig; das älteste Viertel archiviert
  const ageOf = (id: ID) => (now.getTime() - Date.parse(projectById.get(id)!.createdAt)) / 86_400_000;
  for (const p of projects) if (isExtra(p.id) && ageOf(p.id) > 820) p.archived = true;

  // ------------------------------------------------------------ Aufgaben (8 000)
  const bucketsOf = new Map<ID, State["buckets"]>();
  for (const b of s.buckets) {
    const list = bucketsOf.get(b.projectId);
    if (list) list.push(b);
    else bucketsOf.set(b.projectId, [b]);
  }
  const doneBucket = (projectId: ID) => bucketsOf.get(projectId)!.find((b) => b.kind === "done")!;
  const anyBucket = (projectId: ID) => r.pick(bucketsOf.get(projectId)!.filter((b) => b.kind !== "canceled"));
  const perProject = Math.ceil((GROSS.tasks - s.tasks.length) / extra.length);
  for (const pid of extra) {
    const p = projectById.get(pid)!;
    const team = [p.ownerId, ...p.memberIds].filter(Boolean);
    for (let k = 0; k < perProject && s.tasks.length < GROSS.tasks; k += 1) {
      const t: Task = {
        id: `t-g${s.tasks.length}`,
        projectId: pid,
        bucketId: anyBucket(pid).id,
        title: `${r.pick(TASK_WORDS)} ${k + 1}`,
        notes: r.chance(0.3) ? r.pick(SENTENCES) : "",
        assigneeIds: r.chance(0.85) ? [r.pick(team)] : [],
        color: r.pick(COLORS),
        order: 20 + k,
        checklist: r.chance(0.15) ? [0, 1, 2].map((c) => ({ id: `cl-g${s.tasks.length}-${c}`, text: r.pick(TASK_WORDS), done: r.chance(0.5) })) : [],
        createdAt: dayIso(-Math.floor(ageOf(pid)) + r.int(20), 600),
      };
      if (r.chance(0.4)) t.due = dayIso(-Math.floor(ageOf(pid)) + 10 + r.int(120), 720).slice(0, 10);
      s.tasks.push(t);
    }
  }
  // Ältere Projekte sind fertig: alles erledigt
  for (const t of s.tasks) {
    if (!isExtra(t.projectId)) continue;
    const age = ageOf(t.projectId);
    if (age > 200 || (age > 90 && r.chance(0.7))) {
      t.bucketId = doneBucket(t.projectId).id;
      t.completedAt = dayIso(-Math.floor(age) + 30 + r.int(60), 900);
    }
  }

  // ------------------------------------------------------------ Mails (30 000) in Konversationen
  const shared = s.mailboxes.find((m) => m.kind === "shared")!;
  const folderSet = new Set(s.mailFolders.map((f) => f.id));
  const projectFolder = (box: ID, pid: ID) => (folderSet.has(`${box}:p:${pid}`) ? `${box}:p:${pid}` : null);
  let conv = 0;
  while (s.mails.length < GROSS.mails) {
    conv += 1;
    const box = r.chance(0.35) ? personal.get(s.me)! : r.chance(0.3) ? shared : personal.get(r.pick(people))!;
    const pid = r.chance(0.75) ? r.pick(extra) : null;
    const contact = contactById.get(r.pick(contactIds))!;
    const ext = { name: contact.name, email: contact.emails[0]! };
    const own = { name: box.name, email: box.address };
    const convId = `conv-g${conv}`;
    if (pid) s.conversations[convId] = pid;
    const subject = `${r.pick(SUBJECTS)} ${pid ? projectById.get(pid)!.name : r.pick(TOWNS)}`;
    const base = pid ? -Math.floor(ageOf(pid)) + r.int(Math.max(1, Math.floor(ageOf(pid)))) : -r.int(1095);
    const count = 1 + r.int(4);
    for (let k = 0; k < count && s.mails.length < GROSS.mails; k += 1) {
      const out = k % 2 === 1;
      const offset = Math.min(0, base + k);
      const date = pastIso(offset, 7 * 60 + r.int(10 * 60));
      const recent = offset > -3;
      const target = pid ? projectFolder(box.id, pid) : null;
      const fid = target && !recent ? target : folderId(box.id, out ? "sent" : offset < -60 ? "archive" : "inbox");
      const m: MailMessage = {
        id: `m-g${s.mails.length}`,
        mailboxId: box.id,
        folderId: folderSet.has(fid) ? fid : folderId(box.id, "inbox"),
        conversationId: convId,
        direction: out ? "out" : "in",
        from: out ? own : ext,
        to: [out ? ext : own],
        cc: [],
        subject: k ? `AW: ${subject}` : subject,
        body: `Guten Tag,\n\n${Array.from({ length: 2 + r.int(5) }, () => r.pick(SENTENCES)).join(" ")}\n\nViele Grüße\n${out ? own.name : ext.name}`,
        date,
        read: !recent || r.chance(0.5),
        done: !recent && r.chance(0.9),
        flagged: r.chance(0.02),
        attachments: r.chance(0.15) ? [{ id: `att-g${s.mails.length}`, name: `Unterlage ${s.mails.length}.pdf`, mime: "application/pdf", size: 40_000 + r.int(2_000_000), content: { type: "generated", preview: "pdf", seed: s.mails.length, title: subject } }] : [],
      };
      s.mails.push(m);
    }
  }

  // Geteilte Projektmails (Kern-Paket A, Teilen ist Standard): Kollegen haben die Hälfte ihrer zugeordneten
  // Konversationen mit dem Projektteam geteilt – Kopien im Projektordner (domain/mail-share.ts)
  const sharedConv = new Map<ID, boolean>();
  const copies: MailMessage[] = [];
  for (const m of s.mails) {
    const pid = s.conversations[m.conversationId];
    const owner = mailboxOwner.get(m.mailboxId);
    if (!pid || !owner || owner === s.me || m.isDraft) continue;
    let share = sharedConv.get(m.conversationId);
    if (share === undefined) sharedConv.set(m.conversationId, (share = r.chance(0.5)));
    if (!share) continue;
    m.internetMessageId = `<${m.id}@${s.company.domain || "bergwork.local"}>`;
    copies.push(copyOf(s, m, pid, owner, new Date(m.date), `m-gs${copies.length}`));
  }
  s.mails.push(...copies);

  // ------------------------------------------------------------ Termine (15 000, mit Serien)
  let ev = 0;
  for (const owner of people) {
    // Serien: wöchentlicher Jour fixe, monatliche Runde, tägliches Kurzmeeting einiger
    for (let k = 0; k < 6; k += 1) {
      ev += 1;
      const start = -r.int(700);
      const minutes = (8 + r.int(8)) * 60;
      s.events.push({ id: `ev-g${ev}`, ownerId: owner, title: `${r.pick(EVENTS)} (Serie)`, start: dayIso(start, minutes), end: dayIso(start, minutes + 30), attendeeIds: [owner, r.pick(people)], response: "accepted", recurrence: { freq: r.pick(["weekly", "weekly", "monthly", "daily", "weekdays"] as const), interval: 1, ...(r.chance(0.4) ? { until: dayIso(start + 60 + r.int(400), 0).slice(0, 10) } : {}) } });
    }
  }
  while (s.events.length < GROSS.events) {
    ev += 1;
    const owner = r.pick(people);
    let day = -900 + r.int(990);
    if (!weekday(day)) day -= 2;
    const minutes = (7 + r.int(10)) * 60 + r.pick([0, 15, 30, 45]);
    const pid = r.chance(0.6) ? r.pick(extra) : undefined;
    const e: CalendarEvent = { id: `ev-g${ev}`, ownerId: owner, title: `${r.pick(EVENTS)}${pid ? ` ${projectById.get(pid)!.name}` : ""}`, start: dayIso(day, minutes), end: dayIso(day, minutes + 30 + r.int(6) * 15), attendeeIds: r.chance(0.4) ? [owner, r.pick(people)] : [], response: r.pick(["accepted", "accepted", "tentative", "none"] as const) };
    if (pid) e.projectId = pid;
    if (r.chance(0.3)) e.location = `${r.pick(STREETS)} ${r.int(80) + 1}, ${r.pick(TOWNS)}`;
    if (r.chance(0.03)) Object.assign(e, { allDay: true, start: dayIso(day, 0), end: dayIso(day + 1, 0), showAs: "oof", title: "Urlaub" });
    s.events.push(e);
  }

  // ------------------------------------------------------------ Chat (20 000)
  for (let k = 0; k < 30; k += 1) {
    const a = r.pick(people);
    const b = r.pick(people.filter((x) => x !== a));
    s.channels.push({ id: `chat-g${k}`, kind: "chat", name: s.people.find((p) => p.id === b)!.name, memberIds: [a, b] });
  }
  const channels = s.channels;
  let msg = 0;
  while (s.chat.length < GROSS.chat) {
    const ch = r.chance(0.3) ? channels[channels.length - 1 - r.int(31)]! : r.pick(channels);
    const authors = ch.memberIds.length ? ch.memberIds : people;
    const age = ch.projectId ? Math.floor(ageOf(ch.projectId)) : 1095;
    const day = -r.int(Math.max(1, age));
    const burst = 1 + r.int(6);
    let minutes = 7 * 60 + r.int(10 * 60);
    let parent: ID | undefined;
    for (let k = 0; k < burst && s.chat.length < GROSS.chat; k += 1) {
      msg += 1;
      minutes += 1 + r.int(20);
      const m: ChatMessage = { id: `msg-g${msg}`, channelId: ch.id, authorId: r.pick(authors), text: r.pick(CHAT), at: pastIso(day, Math.min(minutes, 23 * 60)), reactions: r.chance(0.1) ? [{ emoji: r.pick(["👍", "✅", "🎉"]), userIds: [r.pick(people)] }] : [] };
      if (k === 0 && ch.kind === "channel") parent = m.id;
      else if (parent && r.chance(0.3)) m.parentId = parent;
      s.chat.push(m);
    }
  }
  s.chat.sort((a, b) => a.at.localeCompare(b.at));

  // ------------------------------------------------------------ Notizseiten (2 000)
  const sections = s.sections;
  let blk = 0;
  const block = (type: Block["type"], text: string, extraFields: Partial<Block> = {}): Block => ({ id: `blk-g${(blk += 1)}`, type, text, ...extraFields });
  while (s.pages.length < GROSS.pages) {
    const sec = r.pick(sections);
    const blocks: Block[] = [block("h2", r.pick(PAGE_TITLES))];
    for (let k = 0, n = 4 + r.int(20); k < n; k += 1) {
      const type = r.pick(["p", "p", "bullet", "todo", "number"] as const);
      blocks.push(block(type, r.pick(SENTENCES), type === "todo" ? { checked: r.chance(0.5) } : {}));
    }
    const day = -r.int(1000);
    const page: NotePage = { id: `pg-g${s.pages.length}`, sectionId: sec.id, title: `${r.pick(PAGE_TITLES)} ${s.pages.length}`, blocks, createdAt: pastIso(day - 3, 540), updatedAt: pastIso(day, 600), updatedBy: r.pick(people), order: s.pages.length };
    s.pages.push(page);
  }

  // ------------------------------------------------------------ Zeitsegmente (zwei Jahre, alle Personen)
  const openTasks = new Map<ID, ID[]>();
  for (const t of s.tasks) {
    const list = openTasks.get(t.projectId);
    if (list) list.push(t.id);
    else openTasks.set(t.projectId, [t.id]);
  }
  const activeAt = (day: number) => projects.filter((p) => !p.archived && Date.parse(p.createdAt) <= addDays(today, day).getTime());
  const activeCache = new Map<number, typeof projects>();
  let seg = 0;
  for (const userId of people) {
    for (let day = -GROSS.timeDays; day < 0; day += 1) {
      if (!weekday(day) || r.chance(0.08)) continue;
      const bucket = Math.floor(day / 30);
      let pool = activeCache.get(bucket);
      if (!pool) activeCache.set(bucket, (pool = activeAt(day).slice(-80)));
      if (!pool.length) continue;
      for (const [from, to] of [[7 * 60 + r.int(60), 12 * 60 + r.int(30)], [12 * 60 + 30 + r.int(30), 16 * 60 + r.int(120)]] as const) {
        seg += 1;
        const workId = `work-g${seg}`;
        s.work.push({ id: workId, userId, start: dayIso(day, from), end: dayIso(day, to), closedBy: to > 15 * 60 ? "out" : "pause" });
        let t0 = from + 5;
        while (t0 < to - 30) {
          const t1 = Math.min(to - 5, t0 + 45 + r.int(150));
          const p = r.pick(pool);
          seg += 1;
          s.activities.push({ id: `act-g${seg}`, userId, workIntervalId: workId, projectId: p.id, ...(r.chance(0.6) ? { taskId: r.pick(openTasks.get(p.id) ?? [""]) || undefined } : {}), start: dayIso(day, t0), end: dayIso(day, t1), source: "timer" });
          t0 = t1 + 5;
        }
      }
    }
  }

  // ------------------------------------------------------------ Ablage: Projektordner auf der simulierten Platte
  for (const root of s.fileRoots) {
    if (root.kind !== "project" || !root.projectId || !isExtra(root.projectId)) continue;
    const p = projectById.get(root.projectId)!;
    root.localPaths = { ...root.localPaths, [DEVICE]: `${GROSS_DISK}/${p.name}` };
  }
  // `?seed=gross&haupt=1`: Unternehmensablage = Hauptablage, Projektordner darin (Lage seit 0.1.15; prüft „ein Knoten
  // je Ort“, domain/mounts.ts)
  if (typeof location !== "undefined" && new URLSearchParams(location.search).get("haupt") === "1") {
    const company = s.fileRoots.find((r) => r.kind === "company");
    if (company) company.localPaths = { ...company.localPaths, [DEVICE]: GROSS_DISK };
  }
  for (const p of projects) p.lastActivity = new Date(Math.min(now.getTime(), Date.parse(p.createdAt) + 30 * 86_400_000)).toISOString();
  s.sync = s.sync.slice(-12);
  return s;
}
