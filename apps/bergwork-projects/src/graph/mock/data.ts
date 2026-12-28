// Mock-Mandant aus den Beispieldaten (seed.ts): dieselben Personen, Projekte, Mails, Termine, Kontakte,
// Kanäle, Pläne, Notizbücher und Projektordner – so, wie sie in Microsoft 365 lägen.
// `work`: Arbeitskonto mit Team, Planner, SharePoint, Firmenpostfach. `personal`: outlook.com-Konto (Mail, Kalender,
// Kontakte, OneDrive, OneNote, To Do – sonst nichts).

import type { CalendarEvent, ID, State } from "../../domain/types";
import { seed } from "../../domain/seed";
import { addDays, dayKey, fromDayKey } from "../../domain/dates";
import { projectTitle } from "../../domain/selectors";
import { MSA_TENANT_ID } from "../capabilities";
import { tenantOf } from "../../domain/m365";
import { COLOR_TO_CATEGORY, PRIORITY_TO_GRAPH, recurrenceToGraph, toGraphTime } from "../convert";
import { projectToDoc, setupToDoc } from "../docs";
import { todoStatus } from "../../domain/status";
import { blocksToOneNoteHtml } from "../util";
import { b64, drivePath, emptyTenant, guid, mailbox, mockId, newDrive, putFile, resetIds, type Json, type MockTenant } from "./store";

export const MOCK_TENANT_ID = "6b3f1a2c-0d4e-4f5a-9b8c-7d6e5f4a3b2c";

/** SharePoint-Host des Beispielmandanten: aus der Firmendomain des Seeds (wie in der App, `tenantOf`) */
export const siteHost = (s: State) => `${tenantOf(s)}.sharepoint.com`;

const WELL_KNOWN: Record<string, string> = { inbox: "inbox", sent: "sentitems", drafts: "drafts", archive: "archive", trash: "deleteditems" };
const FOLDER_NAMES: Record<string, string> = { inbox: "Posteingang", sentitems: "Gesendete Elemente", drafts: "Entwürfe", archive: "Archiv", deleteditems: "Gelöschte Elemente", junkemail: "Junk-E-Mail", outbox: "Postausgang" };

export interface MockSeed {
  tenant: MockTenant;
  /** Beispielzustand, aus dem gebaut wurde */
  state: State;
  /** lokale Personen-ID → Entra-ID */
  aad: Record<ID, string>;
  /** E-Mail des Standardbenutzers */
  me: string;
}

export function buildTenant(kind: "work" | "personal" = "work", base: State = seed(), options: { fresh?: boolean } = {}): MockSeed {
  resetIds();
  const s = structuredClone(base);
  const t = emptyTenant(kind === "personal" ? MSA_TENANT_ID : MOCK_TENANT_ID, kind === "personal");
  const aad: Record<ID, string> = {};
  const people = kind === "personal" ? s.people.filter((p) => p.id === s.me) : s.people;
  for (const p of people) {
    const id = guid(`user:${p.id}`);
    aad[p.id] = id;
    const mail = kind === "personal" ? "alex.weber@outlook.example" : p.email;
    t.users.set(id, { id, displayName: p.name, mail, userPrincipalName: mail, jobTitle: p.title, mobilePhone: null, businessPhones: p.phone ? [p.phone] : [] });
  }
  const me = t.users.get(aad[s.me]!)!.mail;
  const emailOf = (personId: ID) => (kind === "personal" && personId === s.me ? me : s.people.find((p) => p.id === personId)?.email ?? "");
  const addr = (personId: ID) => ({ emailAddress: { name: s.people.find((p) => p.id === personId)?.name ?? "", address: emailOf(personId) } });
  const org = s.company.address;
  if (kind === "work") t.organization = { id: MOCK_TENANT_ID, displayName: s.company.name, verifiedDomains: [{ name: s.company.domain, isDefault: true }], street: org?.street ?? null, postalCode: org?.postalCode ?? null, city: org?.city ?? null, state: org?.state ?? null, countryLetterCode: org?.country ?? null };

  // ------------------------------------------------------------ Mail
  const boxes = kind === "personal" ? s.mailboxes.filter((m) => m.ownerId === s.me) : s.mailboxes;
  const folderGid = new Map<ID, string>();
  // Outlook-Projektordner je Projekt und Postfach – wie Bergwork sie in projekt.json schreibt (m365.outlookFolders)
  const outlookFolders: Record<ID, Record<string, string>> = {};
  for (const box of boxes) {
    const address = box.ownerId === s.me ? me : box.address;
    const mb = mailbox(t, address, box.ownerId ? aad[box.ownerId] : undefined);
    mb.categories = (box.categories ?? []).map((c) => ({ id: guid(`cat:${address}:${c.displayName}`), displayName: c.displayName, color: c.color }));
    const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    if (box.workingHours) mb.workingHours = { daysOfWeek: box.workingHours.days.map((d) => days[d]), startTime: `${box.workingHours.start}:00.0000000`, endTime: `${box.workingHours.end}:00.0000000`, timeZone: { name: "W. Europe Standard Time" } };
    const root = mockId("AAMkAD-root-");
    const add = (id: string, displayName: string, parent: string, wellKnown?: string) => mb.folders.set(id, { id, displayName, parentFolderId: parent, childFolderCount: 0, _wellKnown: wellKnown });
    for (const wk of ["inbox", "sentitems", "drafts", "archive", "deleteditems", "junkemail", "outbox"]) add(mockId(`AAMkAD-${wk}-`), FOLDER_NAMES[wk]!, root, wk);
    for (const f of s.mailFolders.filter((x) => x.mailboxId === box.id)) {
      const wk = WELL_KNOWN[f.kind];
      if (wk) {
        folderGid.set(f.id, [...mb.folders.values()].find((x) => x._wellKnown === wk)!.id);
        continue;
      }
    }
    // Projekte-Ordner und Projektordner darunter
    for (const f of s.mailFolders.filter((x) => x.mailboxId === box.id && !WELL_KNOWN[x.kind])) {
      const id = mockId("AAMkAD-f-");
      folderGid.set(f.id, id);
    }
    for (const f of s.mailFolders.filter((x) => x.mailboxId === box.id && !WELL_KNOWN[x.kind])) {
      const parent = f.parentId ? folderGid.get(f.parentId) ?? root : root;
      add(folderGid.get(f.id)!, f.name, parent);
    }
    for (const f of mb.folders.values()) f.childFolderCount = [...mb.folders.values()].filter((x) => x.parentFolderId === f.id).length;
    for (const f of s.mailFolders.filter((x) => x.mailboxId === box.id && x.kind === "project" && x.projectId)) (outlookFolders[f.projectId!] ??= {})[address.toLowerCase()] = folderGid.get(f.id)!;
    for (const m of s.mails.filter((x) => x.mailboxId === box.id)) {
      const id = mockId("AAMkAD-msg-");
      const folder = folderGid.get(m.folderId) ?? [...mb.folders.values()].find((x) => x._wellKnown === "inbox")!.id;
      const flag = m.done ? { flagStatus: "complete" } : m.flagged ? { flagStatus: "flagged", ...(m.flagDue ? { dueDateTime: { dateTime: `${m.flagDue}T00:00:00.0000000`, timeZone: "UTC" } } : {}) } : { flagStatus: "notFlagged" };
      const fromAddress = m.direction === "out" && box.ownerId === s.me ? { emailAddress: { name: m.from.name, address: me } } : { emailAddress: { name: m.from.name, address: m.from.email } };
      mb.messages.set(id, {
        id,
        conversationId: `AAQkAD-conv-${m.conversationId}`,
        parentFolderId: folder,
        subject: m.subject,
        body: { contentType: "text", content: m.body },
        from: fromAddress,
        toRecipients: m.to.map((a) => ({ emailAddress: { name: a.name, address: a.email } })),
        ccRecipients: m.cc.map((a) => ({ emailAddress: { name: a.name, address: a.email } })),
        bccRecipients: (m.bcc ?? []).map((a) => ({ emailAddress: { name: a.name, address: a.email } })),
        receivedDateTime: m.date,
        sentDateTime: m.date,
        isRead: m.read,
        isDraft: !!m.isDraft,
        flag,
        categories: m.categories ?? [],
        hasAttachments: m.attachments.length > 0,
        changeKey: mockId("CQAAAB"),
        webLink: `https://outlook.office365.com/owa/?ItemID=${id}`,
        _attachments: m.attachments.map((a) => ({ id: mockId("AAMkAD-att-"), name: a.name, contentType: a.mime, size: a.size, isInline: false, _content: b64(a.content?.type === "text" ? a.content.text : `Inhalt von ${a.name}`) })),
        _seq: t.seq,
      });
      mb.log.push({ seq: t.seq++, folder, id, type: "upsert" });
    }
  }

  // ------------------------------------------------------------ Kalender
  const meBox = mailbox(t, me);
  for (const e of s.events.filter((x) => kind === "work" || x.ownerId === s.me)) {
    const box = mailbox(t, emailOf(e.ownerId));
    if (e.seriesId) continue; // gelöste Vorkommen unten als Ausnahme
    box.events.set(...eventEntry(e, s, emailOf, addr));
  }
  for (const e of s.events.filter((x) => x.seriesId && (kind === "work" || x.ownerId === s.me))) {
    const box = mailbox(t, emailOf(e.ownerId));
    const master = [...box.events.values()].find((m) => m._local === e.seriesId);
    if (!master) continue;
    const [id, ev] = eventEntry(e, s, emailOf, addr);
    ev.type = "exception";
    ev.seriesMasterId = master.id;
    ev._originalDay = (master._cancelled as string[]).find((d) => Math.abs(new Date(d).getTime() - new Date(e.start).getTime()) < 3 * 86_400_000) ?? dayKey(e.start);
    master._cancelled = (master._cancelled as string[]).filter((d) => d !== ev._originalDay);
    master._exceptions = { ...(master._exceptions ?? {}), [ev._originalDay]: id };
    box.events.set(id, ev);
  }

  // ------------------------------------------------------------ Kontakte (eigene; Firmenkontakte im Firmenpostfach)
  const info = kind === "work" ? mailbox(t, s.mailboxes.find((m) => m.id === s.company.sharedMailboxId)!.address) : null;
  for (const c of s.contacts.filter((x) => x.status === "confirmed")) {
    const box = c.ownerId === s.me ? meBox : info;
    if (!box) continue;
    const id = mockId("AAMkAD-con-");
    box.contacts.set(id, {
      id,
      displayName: c.name,
      companyName: c.organization ?? "",
      jobTitle: c.jobTitle ?? "",
      emailAddresses: c.emails.map((address) => ({ address, name: c.name })),
      businessPhones: c.phones,
      mobilePhone: null,
      homePhones: [],
      businessAddress: c.address ? { street: c.address } : {},
      personalNotes: c.notes ?? "",
      createdDateTime: c.createdAt,
      changeKey: mockId("EQAAAB"),
      singleValueExtendedProperties: c.projectIds.length ? [{ id: "String {6f1c2b7e-8a4d-4f1e-9c3a-2b5d7e9f1a10} Name BergworkProject", value: c.projectIds.join(",") }] : undefined,
    });
  }

  // ------------------------------------------------------------ Ablage: SharePoint „Projekte“ bzw. OneDrive/Projekte
  const ownDrive = newDrive(t, "OneDrive", kind === "personal" ? "https://onedrive.live.com/?id=root" : `https://${tenantOf(s)}-my.sharepoint.com/personal/${me.replace(/[@.]/g, "_")}/Documents`, aad[s.me]);
  t.userDrives.set(aad[s.me]!, ownDrive.id);
  drivePath(ownDrive, ownDrive.rootId, "Apps/Bergwork Projects", true);
  const projectFolders = new Map<ID, string>();
  let projectsDrive = ownDrive;
  let projectsParent = drivePath(ownDrive, ownDrive.rootId, "Projekte", true)!.id;
  if (kind === "work") {
    const url = s.setup!.projectsStorage.url;
    projectsDrive = newDrive(t, "Dokumente", url);
    // Site dort, wo die Bibliothek liegt (wie in SharePoint: Bibliotheks-Adresse = Site-Adresse + Bibliothek). Fest
    // „/sites/Projekte“ passte nicht zur Adresse aus der Einrichtung (ohne geladene Texte z. B. „/sites/commonprojects“):
    // dann fand die App die Site nie, kein Projektordner entstand und oben stand „Kein Zugriff auf Dateien“ (BT02)
    const at = new URL(url);
    const host = at.host || siteHost(s);
    const sitePath = `/${decodeURIComponent(at.pathname).split("/").filter(Boolean).slice(0, 2).join("/")}`;
    const siteId = `${host},${guid("site:projekte")},${guid("web:projekte")}`;
    t.sites.set(`${host}:${sitePath}`, { id: siteId, webUrl: `https://${host}${sitePath}`, drives: [projectsDrive.id] });
    projectsParent = projectsDrive.rootId;
  }
  for (const root of s.fileRoots.filter((r) => r.kind === "project" && !r.linked)) {
    const name = root.storage!.path.split("/").pop()!;
    const folder = drivePath(projectsDrive, projectsParent, name, true, aad[s.me])!;
    projectFolders.set(root.projectId!, folder.id);
    const pathOf = (id: ID | null): string => {
      const parts: string[] = [];
      let cur = s.files.find((f) => f.id === id);
      while (cur) {
        parts.unshift(cur.name);
        cur = s.files.find((f) => f.id === cur!.parentId);
      }
      return parts.join("/");
    };
    for (const f of s.files.filter((x) => x.rootId === root.id && !x.trashedAt)) {
      if (f.kind === "folder") drivePath(projectsDrive, folder.id, pathOf(f.id), true);
      else {
        const parent = drivePath(projectsDrive, folder.id, pathOf(f.parentId), true)!;
        putFile(projectsDrive, parent.id, f.name, b64(f.content?.type === "text" ? f.content.text : `Inhalt von ${f.name}`), f.mime ?? "application/octet-stream", aad[f.modifiedBy]);
      }
    }
  }
  // Ordner, die noch kein Projekt sind
  for (const c of s.folderCandidates ?? []) drivePath(projectsDrive, projectsParent, c.name, true);

  // ------------------------------------------------------------ Team, Kanäle, Chats, Planner, Team-Notizbuch
  const projectM365: Record<ID, Json> = {};
  const bucketGid = new Map<ID, string>();
  if (kind === "work") {
    const groupId = guid("group:team");
    const teamDrive = newDrive(t, "Dokumente", `https://${siteHost(s)}/sites/BergworkProjects/Freigegebene%20Dokumente`, groupId);
    t.groupDrives.set(groupId, teamDrive.id);
    t.team = {
      id: groupId,
      displayName: s.company.teamName,
      webUrl: `https://teams.microsoft.com/l/team/${groupId}`,
      members: s.people.map((p) => ({ id: guid(`member:${p.id}`), userId: aad[p.id], displayName: p.name, email: p.email, roles: p.msRoles?.includes("team-owner") ? ["owner"] : [] })),
      channels: new Map(),
    };
    const general = guid("channel:general");
    t.team.channels.set(general, { id: general, displayName: "General", membershipType: "standard", webUrl: `https://teams.microsoft.com/l/channel/${general}`, messages: new Map() });
    const msgGid = new Map<ID, string>();
    for (const ch of s.channels.filter((c) => c.kind === "channel")) {
      const p = s.projects.find((x) => x.id === ch.projectId);
      const id = `19:${guid(`channel:${ch.id}`).replace(/-/g, "")}@thread.tacv2`;
      const messages = new Map<string, Json>();
      t.team.channels.set(id, { id, displayName: p ? projectTitle(p, s) : ch.name, membershipType: "standard", webUrl: `https://teams.microsoft.com/l/channel/${encodeURIComponent(id)}`, messages });
      if (p) projectM365[p.id] = { ...projectM365[p.id], channelId: id };
      for (const m of s.chat.filter((x) => x.channelId === ch.id).sort((a, b) => a.at.localeCompare(b.at))) {
        const mid = String(new Date(m.at).getTime() + messages.size);
        msgGid.set(m.id, mid);
        messages.set(mid, chatMessage(mid, m, aad, s, m.parentId ? msgGid.get(m.parentId) : undefined));
      }
    }
    for (const ch of s.channels.filter((c) => c.kind === "chat")) {
      const id = `19:${guid(`chat:${ch.id}`).replace(/-/g, "")}@thread.v2`;
      const messages = new Map<string, Json>();
      const pinned = new Map<string, string>();
      for (const m of s.chat.filter((x) => x.channelId === ch.id).sort((a, b) => a.at.localeCompare(b.at))) {
        const mid = String(new Date(m.at).getTime() + messages.size);
        messages.set(mid, chatMessage(mid, m, aad, s));
        if (m.pinned) pinned.set(mockId("pin"), mid);
      }
      t.chats.set(id, {
        id,
        topic: ch.memberIds.length > 2 ? ch.name : null,
        chatType: ch.memberIds.length > 2 ? "group" : "oneOnOne",
        webUrl: `https://teams.microsoft.com/l/chat/${encodeURIComponent(id)}/0`,
        members: ch.memberIds.map((pid) => ({ id: guid(`cm:${ch.id}:${pid}`), userId: aad[pid], displayName: s.people.find((p) => p.id === pid)?.name, email: s.people.find((p) => p.id === pid)?.email })),
        messages,
        pinned,
      });
    }
    // Planner: je Projekt ein Plan im Team
    for (const p of s.projects) {
      const planId = mockId("plan-");
      t.plans.set(planId, { id: planId, title: projectTitle(p, s), container: { url: `https://graph.microsoft.com/v1.0/groups/${groupId}`, containerId: groupId, type: "group" }, "@odata.etag": 'W/"v1"', _v: 1 });
      projectM365[p.id] = { ...projectM365[p.id], planId };
      for (const b of s.buckets.filter((x) => x.projectId === p.id).sort((a, c) => a.order - c.order)) {
        const id = mockId("bkt-");
        bucketGid.set(b.id, id);
        t.buckets.set(id, { id, name: b.name, planId, orderHint: `8585${String(1000 + b.order)}`, _v: 1 });
      }
      for (const task of s.tasks.filter((x) => x.projectId === p.id && !x.deleted)) {
        const id = mockId("tsk-");
        const cat = COLOR_TO_CATEGORY[task.color];
        const done = !!task.completedAt;
        t.tasks.set(id, {
          id,
          planId,
          bucketId: bucketGid.get(task.bucketId),
          title: task.title,
          orderHint: `8585${String(1000 + task.order)}`,
          percentComplete: done ? 100 : 0,
          priority: PRIORITY_TO_GRAPH[task.priority ?? "medium"],
          dueDateTime: task.due ? `${task.due}T12:00:00Z` : null,
          createdDateTime: task.createdAt,
          completedDateTime: done ? task.completedAt : null,
          assignments: Object.fromEntries(task.assigneeIds.filter((a) => aad[a]).map((a) => [aad[a], { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: "8585" }])),
          appliedCategories: cat ? { [cat]: true } : {},
          _v: 1,
        });
        t.details.set(id, {
          id,
          description: task.notes,
          checklist: Object.fromEntries(task.checklist.map((c) => [guid(`chk:${c.id}`), { "@odata.type": "#microsoft.graph.plannerChecklistItem", title: c.text, isChecked: c.done, orderHint: "8585" }])),
          references: {},
          previewType: "automatic",
          _v: 1,
        });
      }
    }
    // Einrichtung in der Team-Ablage (fehlt beim ersten Start des Chefs)
    const setup = setupToDoc(s)!;
    if (!options.fresh) putFile(teamDrive, drivePath(teamDrive, teamDrive.rootId, ".bergwork", true)!.id, "einrichtung.json", b64(JSON.stringify(setup)), "application/json", aad[s.me]);
  } else {
    // To Do: je Projekt eine Liste
    const lists = new Map<string, Json & { tasks: Map<string, Json> }>();
    t.todo.set(aad[s.me]!, { lists });
    lists.set("AAMk-tasks", { id: "AAMk-tasks", displayName: "Aufgaben", wellknownListName: "defaultList", tasks: new Map() });
    for (const p of s.projects) {
      const id = mockId("AAMk-list-");
      const tasks = new Map<string, Json>();
      lists.set(id, { id, displayName: projectTitle(p, s), wellknownListName: "none", tasks });
      projectM365[p.id] = { todoListId: id };
      for (const task of s.tasks.filter((x) => x.projectId === p.id && !x.deleted)) {
        const tid = mockId("AAMk-todo-");
        const bucket = s.buckets.find((b) => b.id === task.bucketId);
        tasks.set(tid, {
          id: tid,
          title: task.title,
          status: task.completedAt ? "completed" : todoStatus(s.buckets.filter((b) => b.projectId === p.id).sort((a, b) => a.order - b.order), bucket),
          importance: task.priority === "urgent" || task.priority === "important" ? "high" : "normal",
          body: { content: task.notes, contentType: "text" },
          dueDateTime: task.due ? { dateTime: `${task.due}T00:00:00.0000000`, timeZone: "UTC" } : null,
          isReminderOn: false,
          createdDateTime: task.createdAt,
          checklistItems: task.checklist.map((c) => ({ id: guid(`todo-chk:${c.id}`), displayName: c.text, isChecked: c.done })),
          "@odata.etag": 'W/"v1"',
        });
      }
    }
    const setup = setupToDoc(s)!;
    putFile(ownDrive, drivePath(ownDrive, ownDrive.rootId, "Apps/Bergwork Projects", true)!.id, "einrichtung.json", b64(JSON.stringify(setup)), "application/json", aad[s.me]);
  }

  // ------------------------------------------------------------ OneNote
  for (const nb of s.notebooks) {
    const ownerKey = nb.scope === "personal" || kind === "personal" ? `user:${aad[nb.ownerId ?? s.me]}` : t.team!.id;
    if (kind === "personal" && nb.scope === "personal" && nb.ownerId !== s.me) continue;
    const store = t.onenote.get(ownerKey) ?? { notebooks: new Map(), sections: new Map(), pages: new Map() };
    t.onenote.set(ownerKey, store);
    const id = `1-${guid(`nb:${nb.id}`)}`;
    store.notebooks.set(id, { id, displayName: nb.name, links: links(`nb/${id}`) });
    if (nb.projectId) projectM365[nb.projectId] = { ...projectM365[nb.projectId], notebookId: id };
    for (const sec of s.sections.filter((x) => x.notebookId === nb.id).sort((a, b) => a.order - b.order)) {
      const sid = `1-${guid(`sec:${sec.id}`)}`;
      store.sections.set(sid, { id: sid, displayName: sec.name, _notebook: id, links: links(`sec/${sid}`) });
      const project = s.projects.find((p) => p.noteSectionId === sec.id);
      if (project) projectM365[project.id] = { ...projectM365[project.id], sectionId: sid };
      for (const pg of s.pages.filter((x) => x.sectionId === sec.id).sort((a, b) => a.order - b.order)) {
        const pid = `1-${guid(`pg:${pg.id}`)}!1-${sid}`;
        store.pages.set(pid, { id: pid, title: pg.title, createdDateTime: pg.createdAt, lastModifiedDateTime: pg.updatedAt, order: pg.order, links: links(`pg/${pid}`), _section: sid, _html: blocksToOneNoteHtml(pg.title, pg.blocks) });
      }
    }
  }

  // ------------------------------------------------------------ Projektdateien .bergwork/projekt.json
  for (const p of s.projects) {
    const folder = projectFolders.get(p.id);
    if (!folder) continue;
    const doc = projectToDoc(s, p);
    doc.m365 = { ...projectM365[p.id], ...(outlookFolders[p.id] ? { outlookFolders: outlookFolders[p.id] } : {}) };
    // Status-Definition je Planner-Bucket (wie sie Bergwork beim Anlegen schreibt)
    doc.statuses = doc.statuses?.map(({ id, ...x }) => (bucketGid.has(id!) ? { ...x, graphId: bucketGid.get(id!) } : { ...x, id }));
    putFile(projectsDrive, drivePath(projectsDrive, folder, ".bergwork", true)!.id, "projekt.json", b64(JSON.stringify(doc)), "application/json", aad[p.ownerId]);
  }

  return { tenant: t, state: s, aad, me };
}

function links(path: string) {
  return { oneNoteWebUrl: { href: `https://onenote.mock/${path}` }, oneNoteClientUrl: { href: `onenote:https://onenote.mock/${path}` } };
}

function eventEntry(e: CalendarEvent, s: State, emailOf: (id: ID) => string, addr: (id: ID) => Json): [string, Json] {
  const id = mockId("AAMkAD-evt-");
  const ev: Json = {
    id,
    iCalUId: `040000008200E00074C5B7101A82E008-${id}`,
    subject: e.title,
    start: e.allDay ? { dateTime: `${dayKey(e.start)}T00:00:00.0000000`, timeZone: "UTC" } : toGraphTime(e.start),
    // Ganztägig: Ende exklusiv (Mitternacht nach dem letzten Tag)
    end: e.allDay ? { dateTime: `${dayKey(addDays(fromDayKey(dayKey(new Date(new Date(e.end).getTime() - 1))), 1))}T00:00:00.0000000`, timeZone: "UTC" } : toGraphTime(e.end),
    isAllDay: !!e.allDay,
    location: { displayName: e.location ?? "" },
    locations: e.room ? [{ displayName: e.room, locationType: "conferenceRoom" }] : [],
    isOnlineMeeting: !!e.online,
    attendees: [...e.attendeeIds.map((pid) => ({ ...addr(pid), type: "required", status: { response: "accepted" } })), ...(e.external ?? []).map((a) => ({ emailAddress: { name: a.name, address: a.email }, type: "required" }))],
    organizer: addr(e.ownerId),
    body: { contentType: "text", content: e.description ?? "" },
    responseStatus: { response: e.response === "tentative" ? "tentativelyAccepted" : e.response === "declined" ? "declined" : e.response === "none" ? "notResponded" : "organizer" },
    recurrence: e.recurrence ? recurrenceToGraph(e.recurrence, e.start) : null,
    type: e.recurrence ? "seriesMaster" : "singleInstance",
    reminderMinutesBeforeStart: e.reminderMin ?? 15,
    isReminderOn: e.reminderMin !== undefined,
    showAs: e.showAs === "elsewhere" ? "workingElsewhere" : e.showAs ?? "busy",
    categories: e.categories ?? [],
    changeKey: mockId("DwAAAB"),
    webLink: `https://outlook.office365.com/calendar/item/${id}`,
    isCancelled: false,
    singleValueExtendedProperties: e.projectId ? [{ id: "String {6f1c2b7e-8a4d-4f1e-9c3a-2b5d7e9f1a10} Name BergworkProject", value: e.projectId }] : undefined,
    _cancelled: [...(e.recurrence?.exceptions ?? [])],
    _local: e.id,
  };
  void s;
  void emailOf;
  return [id, ev];
}

function chatMessage(id: string, m: State["chat"][number], aad: Record<ID, string>, s: State, replyToId?: string): Json {
  const reactionNames: Record<string, string> = { "👍": "like", "❤️": "heart", "😆": "laugh", "😮": "surprised" };
  return {
    id,
    replyToId: replyToId ?? null,
    messageType: "message",
    createdDateTime: m.at,
    lastModifiedDateTime: m.at,
    lastEditedDateTime: m.edited ? m.at : null,
    deletedDateTime: m.deleted ? m.at : null,
    from: { user: { id: aad[m.authorId], displayName: s.people.find((p) => p.id === m.authorId)?.name } },
    body: { contentType: "html", content: `<p>${m.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>` },
    reactions: m.reactions.flatMap((r) => r.userIds.filter((u) => aad[u]).map((u) => ({ reactionType: reactionNames[r.emoji] ?? r.emoji, createdDateTime: m.at, user: { user: { id: aad[u] } } }))),
    attachments: [],
    webUrl: `https://teams.microsoft.com/l/message/${id}`,
    etag: id,
  };
}
