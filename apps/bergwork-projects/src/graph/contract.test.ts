// Vertragstests gegen den Mock-Graph-Server: Sync → Zustand stimmt; Zustandsänderung → richtige Graph-Anfragen.

import { afterAll, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { instantiate } from "../domain/templates";
import { moveMail } from "../domain/mail";
import { sendMail } from "../domain/mail-actions";
import { deleteOccurrence } from "../domain/calendar-series";
import { dumpRequests, harness } from "./testing";
import { refreshOpenPage } from "./note-refresh";

afterAll(() => dumpRequests());

const sent = (h: Awaited<ReturnType<typeof harness>>, method: string, pattern: RegExp) => h.mock.requests.filter((r) => r.method === method && pattern.test(r.path));

describe("Lesen (Arbeitskonto)", () => {
  it("bildet Mail, Kalender, Kontakte, Teams, Planner, OneNote und Projektablage auf den Zustand ab", async () => {
    const h = await harness();
    // OneNote nie im Abgleich (#307): erst beim Öffnen der Notizen, Seiteninhalt beim Öffnen der Seite
    expect(h.mock.requests.filter((r) => r.path.includes("/onenote/"))).toEqual([]);
    expect(h.mock.oneNoteCount.requests).toBe(0);
    expect(await h.sync.readNotes!(null)).toBe("ok");
    for (const pg of h.store.getState().pages.filter((x) => x.graph)) await refreshOpenPage(h.sync.transport, pg, Date.now(), h.store.applyExternal);
    const s = h.store.getState();
    const seed = h.mock.seed.state;
    expect(s.people.find((p) => p.id === s.me)?.email).toBe("alex.weber@kerbler-vermessung.example");
    expect(s.company.name).toBe("Kerbler Vermessung");
    expect(s.company.teamName).toBe("berg:work Projects");
    // Projekte aus .bergwork/projekt.json, gleiche IDs wie im Beispiel
    expect(s.projects.filter((p) => !p.folderOnly).map((p) => p.id).sort()).toEqual(seed.projects.map((p) => p.id).sort());
    // Ordner ohne projekt.json: automatisch Projekte (Bezeichnung = Ordnername), in Microsoft 365 nichts geschrieben
    const auto = s.projects.filter((p) => p.folderOnly);
    expect(auto.map((p) => p.name).sort()).toEqual((seed.folderCandidates ?? []).map((c) => c.name).sort());
    expect(auto.every((p) => p.number === "" && !p.graph?.id && !p.graph?.extra?.planId)).toBe(true);
    const sonnenhain = s.projects.find((p) => p.id === "p-sonnenhain")!;
    expect(sonnenhain.graph?.extra?.folderId).toBeTruthy();
    expect(sonnenhain.graph?.extra?.planId).toBeTruthy();
    // Kanal, Plan, Notizbuch hängen am Projekt
    expect(s.channels.find((c) => c.id === sonnenhain.teamsChannelId)?.projectId).toBe("p-sonnenhain");
    expect(s.notebooks.find((n) => n.id === sonnenhain.notebookId)?.projectId ?? s.sections.find((x) => x.id === sonnenhain.noteSectionId)?.id).toBeTruthy();
    // Aufgaben je Projekt mit Buckets
    for (const p of seed.projects) expect(s.tasks.filter((t) => t.projectId === p.id && !t.deleted).length).toBe(seed.tasks.filter((t) => t.projectId === p.id && !t.deleted).length);
    // Status-Definition kommt aus projekt.json (nicht geraten): Grundart, Symbol, Farbe, Startstatus wie beim Anlegen
    const statusOf = (list: typeof s.buckets) => list.filter((b) => b.projectId === "p-sonnenhain").sort((a, b) => a.order - b.order).map(({ name, kind, icon, color, isDefault, unconfirmed }) => ({ name, kind, icon, color, isDefault, unconfirmed }));
    expect(statusOf(s.buckets)).toEqual(statusOf(seed.buckets));
    // Mail: Postfächer, Projektordner → Konversation zugeordnet
    expect(s.mailboxes.map((m) => m.address).sort()).toEqual(expect.arrayContaining(["alex.weber@kerbler-vermessung.example", "info@kerbler-vermessung.example"]));
    const myMails = s.mails.filter((m) => m.mailboxId === s.mailboxes.find((b) => b.address.startsWith("alex"))!.id);
    expect(myMails.length).toBe(seed.mails.filter((m) => m.mailboxId === "mb-alex").length);
    const projectFolder = s.mailFolders.find((f) => f.kind === "project" && f.projectId === "p-sonnenhain");
    expect(projectFolder?.id).toMatch(/:p:p-sonnenhain$/);
    const bound = Object.entries(s.conversations).filter(([, p]) => p === "p-sonnenhain");
    expect(bound.length).toBeGreaterThan(0);
    // Kalender inkl. Serie mit Ausnahmen
    const series = seed.events.filter((e) => e.recurrence && e.ownerId === seed.me);
    for (const e of series) {
      const mine = s.events.find((x) => x.title === e.title && x.recurrence);
      expect(mine?.recurrence?.freq).toBe(e.recurrence!.freq);
    }
    // Kontakte (eigene + Firmenpostfach)
    expect(s.contacts.length).toBe(seed.contacts.filter((c) => c.status === "confirmed").length);
    // Teams-Nachrichten inkl. Threads und Reaktionen
    const seedChannelMsgs = seed.chat.filter((m) => seed.channels.find((c) => c.id === m.channelId)?.kind === "channel");
    expect(s.chat.filter((m) => s.channels.find((c) => c.id === m.channelId)?.kind === "channel").length).toBe(seedChannelMsgs.length);
    expect(s.chat.some((m) => m.parentId)).toBe(true);
    expect(s.chat.some((m) => m.reactions.length)).toBe(true);
    // OneNote-Seiten als Blöcke
    const page = s.pages.find((p) => p.blocks.length > 2);
    expect(page?.graph?.webUrl).toMatch(/^https:/);
    expect(page?.graph?.clientUrl).toMatch(/^onenote:/);
    // Einrichtung und Vorlagen aus der Team-Ablage, Ordner ohne Projekt
    expect(s.templates.length).toBe(seed.templates.length);
    expect(s.setup?.projectsStorage.url).toBe(seed.setup!.projectsStorage.url);
    // seit 0.1.11 keine Vorschläge mehr: jeder Ordner ist gleich Projekt (Bezeichnung = Ordnername)
    expect(s.folderCandidates).toEqual([]);
    expect(s.projects.filter((p) => p.folderOnly).map((p) => p.name).sort()).toEqual((seed.folderCandidates ?? []).map((c) => c.name).sort());
    // Teamrollen aus Graph
    expect(s.people.find((p) => p.email.startsWith("tobias"))?.msRoles).toContain("team-owner");
    // Erster Abgleich erzeugt keine Schreibanfragen – außer in `.bergwork/`: ältere Einrichtung aus der Team-Ablage in die
    // Hauptablage (mit Weiterleitung und Wegweiser, graph/setup-move.ts) und die eigene Beitrittsmarke. Die Microsoft-Suche
    // nach einer zweiten Einrichtung (einmal je Start) ist ein lesendes POST
    const writes = h.mock.requests.filter((r) => r.method !== "GET" && r.path !== "/$batch" && r.path !== "/search/query");
    expect(writes.filter((r) => !/\/\.bergwork\//.test(r.path))).toEqual([]);
    expect(writes.every((r) => r.method === "PUT")).toBe(true);
    expect(h.sync.queue.size).toBe(0);
  });

  it("liest Mail danach per Delta: neue Mail kommt, verschobene verschwindet", async () => {
    const h = await harness();
    const me = "alex.weber@kerbler-vermessung.example";
    h.mock.clearRequests();
    const msg = h.mock.receive(me, { subject: "Neue Anfrage Hangweg", from: "kunde@example.org" });
    await h.pull();
    expect(h.mock.requests.some((r) => /messages\/delta.*\$deltatoken/.test(r.path))).toBe(true);
    expect(h.mock.requests.some((r) => /messages\/delta/.test(r.path) && !/deltatoken/.test(r.path))).toBe(false);
    expect(h.store.getState().mails.find((m) => m.graph?.id === msg.id)?.subject).toBe("Neue Anfrage Hangweg");
    // In Outlook gelöscht
    const mb = h.mock.mailbox(me);
    const deleted = h.mock.folder(me, "deleteditems");
    mb.messages.get(msg.id)!.parentFolderId = deleted.id;
    mb.log.push({ seq: h.mock.tenant.seq++, folder: h.mock.folder(me, "inbox").id, id: msg.id, type: "remove" });
    mb.log.push({ seq: h.mock.tenant.seq++, folder: deleted.id, id: msg.id, type: "upsert" });
    await h.pull();
    const local = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    expect(local.folderId).toMatch(/:trash$/);
  });

  it("ungültiger Delta-Link (410) → vollständig neu lesen", async () => {
    const h = await harness();
    h.mock.inject({ method: "GET", path: /messages\/delta.*deltatoken/, status: 410, times: 1 });
    await h.pull();
    expect(h.sync.status().error).toBeUndefined();
    expect(h.store.getState().mails.length).toBeGreaterThan(5);
  });
});

describe("Schreiben: Zustandsänderung → Graph-Anfragen", () => {
  it("Mail gelesen/gekennzeichnet → PATCH; in Projektordner gezogen → move in den Outlook-Projektordner", async () => {
    const h = await harness();
    const s = h.store.getState();
    const inbox = s.mails.find((m) => m.folderId.endsWith(":inbox") && !m.read && m.direction === "in")!;
    h.mock.clearRequests();
    await h.change((d) => {
      const m = d.mails.find((x) => x.id === inbox.id)!;
      m.read = true;
      m.flagged = true;
      m.flagDue = "2026-12-01";
    });
    const patch = sent(h, "PATCH", /\/me\/messages\//);
    expect(patch).toHaveLength(1);
    expect(patch[0]!.body).toMatchObject({ isRead: true, flag: { flagStatus: "flagged" } });
    // Konversation dem Projekt zuordnen (Ziehen auf Projekt)
    const folder = s.mailFolders.find((f) => f.kind === "project" && f.projectId === "p-kirchplatz" && f.mailboxId === inbox.mailboxId)!;
    h.mock.clearRequests();
    await h.change((d) => moveMail(d, inbox.id, folder.id));
    const moves = sent(h, "POST", /\/messages\/[^/]+\/move$/);
    expect(moves.length).toBeGreaterThanOrEqual(1);
    expect(moves[0]!.body).toEqual({ destinationId: folder.graph!.id });
    expect(h.mock.mailbox("alex.weber@kerbler-vermessung.example").messages.get(inbox.graph!.id)!.parentFolderId).toBe(folder.graph!.id);
  });

  it("neues Projekt → Ordner, Plan, Buckets, Aufgaben, Outlook-Ordner, Kanal, OneNote, projekt.json – und kein Doppel beim nächsten Lesen", async () => {
    const h = await harness();
    h.mock.clearRequests();
    await h.change((d) =>
      instantiate(d, { id: "p-neu", templateId: "tpl-verm", name: "Bauplatz Am Hang", number: "26-030", ownerId: d.me, memberIds: [], variables: { gemarkung: "Talheim", flurstueck: "12/3" }, roleContacts: {} }),
    );
    for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const posts = h.mock.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.split("?")[0]}`);
    expect(posts).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^POST \/drives\/.+\/children$/),
        "POST /planner/plans",
        expect.stringMatching(/^POST \/me\/mailFolders\/.+\/childFolders$/),
        expect.stringMatching(/^POST \/users\/info@.+\/mailFolders\/.+\/childFolders$/),
        expect.stringMatching(/^POST \/teams\/.+\/channels$/),
        "POST /planner/buckets",
        "POST /planner/tasks",
        expect.stringMatching(/^PUT \/drives\/.+:\/\.bergwork\/projekt\.json:\/content$/),
      ]),
    );
    expect(sent(h, "POST", /^\/planner\/buckets$/)).toHaveLength(6);
    const plan = [...h.mock.tenant.plans.values()].find((p) => p.title === "Bauplatz Am Hang")!;
    expect([...h.mock.tenant.tasks.values()].filter((t) => t.planId === plan.id)).toHaveLength(7);
    // Projektdatei enthält die Graph-IDs
    const p = h.store.getState().projects.find((x) => x.id === "p-neu")!;
    expect(p.graph?.extra?.planId).toBe(plan.id);
    expect(p.graph?.extra?.channelId).toBeTruthy();
    await h.pull();
    await h.pull();
    const s = h.store.getState();
    expect(s.projects.filter((x) => x.number === "26-030")).toHaveLength(1);
    expect(s.tasks.filter((t) => t.projectId === "p-neu" && !t.deleted)).toHaveLength(7);
    expect(s.channels.filter((c) => c.projectId === "p-neu")).toHaveLength(1);
    expect(s.mailFolders.filter((f) => f.projectId === "p-neu")).toHaveLength(2);
    expect(s.folderCandidates?.some((c) => c.name.startsWith("26-030"))).toBe(false);
    expect(h.sync.queue.size).toBe(0);
  });

  it("Mail senden → Entwurf + send; Empfänger im Mandanten bekommt sie; Antwort bleibt in der Unterhaltung", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.address.startsWith("alex"))!;
    h.mock.clearRequests();
    await h.change((d) => {
      sendMail(d, { mailboxId: box.id, to: [{ name: "Jana Hoffmann", email: "jana.hoffmann@kerbler-vermessung.example" }], cc: [], bcc: [], subject: "Messprotokoll", body: "Hallo Jana,\n\nanbei.", attachments: [] });
    });
    expect(sent(h, "POST", /^\/me\/messages$/)).toHaveLength(1);
    expect(sent(h, "POST", /^\/me\/messages\/[^/]+\/send$/)).toHaveLength(1);
    const jana = h.mock.mailbox("jana.hoffmann@kerbler-vermessung.example");
    expect([...jana.messages.values()].some((m) => m.subject === "Messprotokoll")).toBe(true);
    // nach dem Lesen nur einmal in „Gesendet“ (Bergwork-ID in Outlook-Eigenschaften)
    await h.pull();
    expect(h.store.getState().mails.filter((m) => m.subject === "Messprotokoll" && m.mailboxId === box.id)).toHaveLength(1);
    // Antwort auf eine eingegangene Mail → createReply
    const incoming = h.store.getState().mails.find((m) => m.mailboxId === box.id && m.direction === "in" && m.graph)!;
    h.mock.clearRequests();
    await h.change((d) => {
      sendMail(d, { mailboxId: box.id, to: [incoming.from], cc: [], bcc: [], subject: `AW: ${incoming.subject}`, body: "Danke!", attachments: [], inReplyTo: incoming.id, conversationId: incoming.conversationId });
    });
    expect(sent(h, "POST", /\/messages\/[^/]+\/createReply$/)).toHaveLength(1);
  });

  it("Termin ändern → PATCH; Vorkommen löschen → DELETE der Instanz; Termin anlegen und löschen", async () => {
    // Nutzer hat ausdrücklich gesendet (Rückfrage „Senden“, domain/aussen.ts)
    const h = await harness({ aussen: "send" });
    const s = h.store.getState();
    const single = s.events.find((e) => e.ownerId === s.me && !e.recurrence && !e.seriesId && e.graph)!;
    h.mock.clearRequests();
    await h.change((d) => {
      const e = d.events.find((x) => x.id === single.id)!;
      e.location = "Baustelle";
      e.title = `${e.title} (verschoben)`;
    });
    const patch = sent(h, "PATCH", /^\/me\/events\//);
    expect(patch).toHaveLength(1);
    expect(patch[0]!.body).toMatchObject({ subject: `${single.title} (verschoben)`, location: { displayName: "Baustelle" } });
    expect(patch[0]!.body).not.toHaveProperty("attendees");
    const series = s.events.find((e) => e.ownerId === s.me && e.recurrence && e.graph)!;
    const nextDay = (await import("../domain/calendar-series")).expandEvent(series, new Date(), new Date(Date.now() + 40 * 86_400_000))[0]!;
    h.mock.clearRequests();
    await h.change((d) => void deleteOccurrence(d, nextDay.id));
    expect(sent(h, "GET", /\/instances\?/)).toHaveLength(1);
    expect(sent(h, "DELETE", /^\/me\/events\/.+_\d{4}-\d{2}-\d{2}$/)).toHaveLength(1);
    await h.pull();
    const after = h.store.getState().events.find((e) => e.id === series.id)!;
    expect(after.recurrence?.exceptions).toContain(nextDay.id.split("@")[1]);
    // anlegen + löschen
    await h.change((d) => void d.events.push({ id: "ev-neu", ownerId: d.me, title: "Abnahme", start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 90_000_000).toISOString(), attendeeIds: [], projectId: "p-sonnenhain" }));
    const created = h.store.getState().events.find((e) => e.id === "ev-neu")!;
    expect(created.graph?.id).toBeTruthy();
    await h.pull();
    expect(h.store.getState().events.find((e) => e.id === "ev-neu")?.projectId).toBe("p-sonnenhain");
    await h.change((d) => void (d.events = d.events.filter((e) => e.id !== "ev-neu")));
    expect(sent(h, "DELETE", new RegExp(`/me/events/${created.graph!.id}$`))).toHaveLength(1);
  });

  it("Aufgabe ändern → Planner-PATCH mit If-Match; Notiz/Checkliste über details", async () => {
    const h = await harness();
    const task = h.store.getState().tasks.find((t) => t.projectId === "p-sonnenhain" && t.graph && !t.completedAt)!;
    const done = h.store.getState().buckets.find((b) => b.projectId === "p-sonnenhain" && b.kind === "done")!;
    h.mock.clearRequests();
    await h.change((d) => {
      const t = d.tasks.find((x) => x.id === task.id)!;
      t.title = "Lageplan final";
      // fest und weit weg: die Beispieldaten sind relativ zu heute fällig (am 03.12.2026 war diese Aufgabe schon am 04.12. fällig)
      t.due = "2031-06-17";
      t.color = "red";
      t.bucketId = done.id;
      t.completedAt = new Date().toISOString();
      t.notes = "Mit Höhen";
      t.checklist = [{ id: "c-1", text: "Höhen prüfen", done: false }];
    });
    const patch = sent(h, "PATCH", /^\/planner\/tasks\/[^/]+$/);
    expect(patch).toHaveLength(1);
    expect(patch[0]!.headers["if-match"]).toBe(task.graph!.etag);
    expect(patch[0]!.body).toMatchObject({ title: "Lageplan final", dueDateTime: "2031-06-17T12:00:00Z", percentComplete: 100, bucketId: done.graph!.id, appliedCategories: { category2: true } });
    const details = sent(h, "PATCH", /^\/planner\/tasks\/[^/]+\/details$/);
    expect(details[0]!.body).toMatchObject({ description: "Mit Höhen" });
    expect(Object.values((details[0]!.body as { checklist: Record<string, { title: string }> }).checklist).map((c) => c?.title)).toContain("Höhen prüfen");
    await h.pull();
    const t = h.store.getState().tasks.find((x) => x.id === task.id)!;
    expect(t).toMatchObject({ title: "Lageplan final", due: "2031-06-17", color: "red", notes: "Mit Höhen", bucketId: done.id });
    expect(t.checklist.map((c) => c.text)).toEqual(["Höhen prüfen"]);
    expect(h.sync.queue.size).toBe(0);
  });

  it("412: anderes Feld in Planner geändert → mit frischem ETag wiederholt; gleiches Feld → Konflikt markiert", async () => {
    const h = await harness();
    const task = h.store.getState().tasks.find((t) => t.projectId === "p-uferbogen" && t.graph)!;
    const remote = h.mock.tenant.tasks.get(task.graph!.id)!;
    // Kollegin ändert in Planner den Titel
    remote.title = "Von Kollegin umbenannt";
    remote._v += 1;
    await h.change((d) => void (d.tasks.find((x) => x.id === task.id)!.due = "2026-12-10"));
    expect(remote.dueDateTime).toBe("2026-12-10T12:00:00Z");
    expect(remote.title).toBe("Von Kollegin umbenannt");
    expect(h.store.getState().tasks.find((x) => x.id === task.id)!.graph?.conflict).toBeUndefined();
    // Gleiches Feld gleichzeitig: Planner gewinnt, Bergwork markiert
    remote.title = "Planner-Titel";
    remote._v += 1;
    await h.change((d) => void (d.tasks.find((x) => x.id === task.id)!.title = "Bergwork-Titel"));
    expect(remote.title).toBe("Planner-Titel");
    expect(h.store.getState().tasks.find((x) => x.id === task.id)!.graph?.conflict?.text).toMatch(/title/);
    expect(h.store.getState().sync.at(-1)?.text).toMatch(/^Konflikt/);
    await h.pull();
    const t = h.store.getState().tasks.find((x) => x.id === task.id)!;
    expect(t.title).toBe("Planner-Titel");
    expect(t.graph?.conflict).toBeTruthy();
  });

  it("Chat: Kanalnachricht, Antwort im Thread, Reaktion, Bearbeiten, Löschen", async () => {
    const h = await harness();
    const s = h.store.getState();
    const channel = s.channels.find((c) => c.projectId === "p-sonnenhain")!;
    h.mock.clearRequests();
    await h.change((d) => void d.chat.push({ id: "msg-neu", channelId: channel.id, authorId: d.me, text: "Bin morgen vor Ort.", at: new Date().toISOString(), reactions: [] }));
    expect(sent(h, "POST", /^\/teams\/.+\/channels\/.+\/messages$/)).toHaveLength(1);
    await h.change((d) => void d.chat.push({ id: "msg-antwort", channelId: channel.id, authorId: d.me, text: "Passt.", at: new Date().toISOString(), reactions: [], parentId: "msg-neu" }));
    expect(sent(h, "POST", /\/messages\/[^/]+\/replies$/)).toHaveLength(1);
    await h.change((d) => {
      const m = d.chat.find((x) => x.id === "msg-neu")!;
      m.text = "Bin morgen ab 8 vor Ort.";
      m.edited = true;
      m.reactions.push({ emoji: "👍", userIds: [d.me] });
    });
    expect(sent(h, "PATCH", /\/messages\/[^/]+$/)).toHaveLength(1);
    expect(sent(h, "POST", /\/setReaction$/)[0]!.body).toEqual({ reactionType: "👍" });
    await h.change((d) => void (d.chat.find((x) => x.id === "msg-antwort")!.deleted = true));
    expect(sent(h, "POST", /\/softDelete$/)).toHaveLength(1);
    await h.pull();
    const after = h.store.getState();
    expect(after.chat.find((m) => m.id === "msg-neu")?.text).toBe("Bin morgen ab 8 vor Ort.");
    expect(after.chat.find((m) => m.id === "msg-antwort")?.parentId).toBe("msg-neu");
    expect(after.chat.find((m) => m.id === "msg-antwort")?.deleted).toBe(true);
  });

  it("Kontakt anlegen, ändern, löschen", async () => {
    const h = await harness();
    await h.change((d) => void d.contacts.push({ id: "c-neu", name: "Eva Berg", organization: "Berg GmbH", emails: ["eva@berg.example"], phones: ["030 23125 001"], status: "confirmed", ownerId: d.me, projectIds: ["p-sonnenhain"], source: "manual", createdAt: new Date().toISOString() }));
    const c = h.store.getState().contacts.find((x) => x.id === "c-neu")!;
    expect(c.graph?.id).toBeTruthy();
    await h.change((d) => void (d.contacts.find((x) => x.id === "c-neu")!.jobTitle = "Bauleitung"));
    expect(sent(h, "PATCH", /\/me\/contacts\//)[0]!.body).toMatchObject({ jobTitle: "Bauleitung", displayName: c.name });
    // Anzeigenamen erhalten (#417), Vor- und Nachname, Nummern und Adressen gehen nicht mit
    expect(Object.keys(sent(h, "PATCH", /\/me\/contacts\//)[0]!.body as object).sort()).toEqual(["displayName", "jobTitle", "singleValueExtendedProperties"]);
    await h.pull();
    expect(h.store.getState().contacts.find((x) => x.id === "c-neu")?.projectIds).toEqual(["p-sonnenhain"]);
    await h.change((d) => void (d.contacts = d.contacts.filter((x) => x.id !== "c-neu")));
    expect(sent(h, "DELETE", /\/me\/contacts\//)).toHaveLength(1);
  });

  it("Rückgängig erzeugt die Gegenoperation", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph && !x.read)!;
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.read = true));
    h.store.undo();
    await h.sync.flush();
    const patches = sent(h, "PATCH", new RegExp(`/messages/${m.graph!.id}$`));
    expect(patches.map((p) => (p.body as { isRead: boolean }).isRead)).toEqual([true, false]);
  });

  it("Rückgängig nach einer Änderung aus Microsoft 365 nimmt nur die eigene Änderung zurück", async () => {
    const h = await harness();
    const me = h.store.getState().people.find((p) => p.id === h.store.getState().me)!.email;
    const m = h.store.getState().mails.find((x) => x.graph && !x.read)!;
    const other = h.store.getState().mails.find((x) => x.graph && x.id !== m.id && !x.flagged)!;
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.read = true));
    // zwischendurch: neue Mail in Microsoft 365, eine andere wird dort gekennzeichnet
    h.mock.receive(me, { subject: "Zwischendurch eingetroffen", from: "kunde@example.org" });
    const mb = h.mock.mailbox(me);
    const flagged = mb.messages.get(other.graph!.id)!;
    flagged.flag = { flagStatus: "flagged" };
    mb.log.push({ seq: h.mock.tenant.seq++, folder: flagged.parentFolderId as string, id: other.graph!.id, type: "upsert" });
    await h.pull();
    const between = h.store.getState();
    expect(between.mails.some((x) => x.subject === "Zwischendurch eingetroffen")).toBe(true);
    expect(between.mails.find((x) => x.id === other.id)?.flagged).toBeTruthy();
    h.mock.clearRequests();
    h.store.undo();
    await h.sync.flush();
    const after = h.store.getState();
    expect(after.mails.find((x) => x.id === m.id)?.read).toBe(false);
    expect(after.mails.some((x) => x.subject === "Zwischendurch eingetroffen"), "neue Mail bleibt").toBe(true);
    expect(after.mails.length).toBe(between.mails.length);
    expect(after.mails.find((x) => x.id === other.id)?.flagged, "Kennzeichnung aus Outlook bleibt").toBeTruthy();
    // genau die Gegenoperation, keine Löschung/Rücknahme der fremden Änderungen
    const writes = h.mock.requests.filter((r) => r.method !== "GET" && r.path !== "/$batch");
    expect(writes).toHaveLength(1);
    expect(writes[0]!.method).toBe("PATCH");
    expect(writes[0]!.path).toContain(m.graph!.id);
    expect(writes[0]!.body).toEqual({ isRead: false });
  });
});

describe("Fehlerfälle", () => {
  it("401 → Token erneuern und wiederholen; 429 → Retry-After abwarten", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph)!;
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 401 });
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 429, retryAfter: 0 });
    h.mock.clearRequests();
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.categories = ["Rot"]));
    expect(sent(h, "PATCH", /\/messages\//).map((r) => r.status)).toEqual([401, 429, 200]);
    expect(h.sync.queue.size).toBe(0);
  });

  it("anhaltende 503 → bleibt in der Warteschlange, wird später übertragen", async () => {
    const h = await harness();
    const m = h.store.getState().mails.find((x) => x.graph)!;
    h.mock.inject({ method: "PATCH", path: /\/messages\//, status: 503, times: 5, retryAfter: 0 });
    await h.change((d) => void (d.mails.find((x) => x.id === m.id)!.flagged = true));
    expect(h.sync.queue.size).toBe(1);
    expect(h.sync.queue.ops[0]!.attempts).toBe(1);
    h.sync.queue.ops[0]!.nextAt = 0;
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(h.mock.mailbox("alex.weber@kerbler-vermessung.example").messages.get(m.graph!.id)!.flag.flagStatus).toBe("flagged");
  });

  it("Antwort verloren (Netzfehler nach dem Anlegen) → beim Wiederholen kein Doppel", async () => {
    const h = await harness();
    // fetch, der die Anfrage ausführt, die Antwort aber „verliert“
    let lose = true;
    const original = h.mock.fetch;
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await original(input, init);
      const req = input instanceof Request ? input : new Request(String(input), init);
      if (lose && req.method === "POST" && /\/me\/events$/.test(new URL(req.url).pathname)) {
        lose = false;
        throw new TypeError("Netzwerkfehler");
      }
      return res;
    }) as typeof fetch;
    const { createGraphHttp } = await import("./http");
    const t = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => h.mock.issueToken(), fetch: lossy });
    const { executeOp } = await import("./exec");
    h.store.mutate("Test", (d) => void d.events.push({ id: "ev-x", ownerId: d.me, title: "Einmalig", start: new Date().toISOString(), end: new Date(Date.now() + 3_600_000).toISOString(), attendeeIds: [] }), { undoable: false });
    const caps = h.sync.status().capabilities!;
    const op = { key: "event.create:ev-x", kind: "event.create" as const, ref: "ev-x" };
    const first = await executeOp(op, { t, state: h.store.getState(), caps });
    // ohne Antwort: pausieren (keine Verbindung), nie als Fehlversuch zählen – Ausgang unklar (Prüfung 20.11.2026)
    expect(first).toMatchObject({ status: "offline", unknown: true });
    const second = await executeOp(op, { t, state: h.store.getState(), caps, unknown: true });
    expect(second.status).toBe("done");
    const events = [...h.mock.mailbox("alex.weber@kerbler-vermessung.example").events.values()].filter((e) => e.subject === "Einmalig");
    expect(events).toHaveLength(1);
  });

  it("ohne Admin-Zustimmung (keine Kanalnachrichten) → Bereich abgeschaltet statt Fehler", async () => {
    const { ALL_WORK } = await import("./capabilities");
    const h = await harness({ capabilities: { ...ALL_WORK, channelMessages: false, teamMembers: false } });
    expect(h.sync.status().error).toBeUndefined();
    expect(h.sync.status().limited).toContain("channelMessages");
    expect(h.mock.requests.some((r) => /channels\/.+\/messages/.test(r.path))).toBe(false);
    expect(h.store.getState().channels.filter((c) => c.kind === "channel").length).toBeGreaterThan(0);
  });
});

describe("Persönliches Microsoft-Konto (outlook.com)", () => {
  it("Fähigkeiten: kein Teams/Planner/SharePoint; Aufgaben über To Do, Projekte im eigenen OneDrive", async () => {
    const h = await harness({ kind: "personal" });
    const caps = h.sync.status().capabilities!;
    expect(caps).toMatchObject({ account: "personal", teams: false, chats: false, tasks: "todo", sharepoint: false, sharedMailbox: false, adminConsent: false });
    expect(h.mock.requests.some((r) => /^\/(teams|chats|planner|sites|groups)/.test(r.path) || /joinedTeams|\/chats/.test(r.path))).toBe(false);
    // Nur 404 auf Abfragen (Standardordner/Dateien, die es nicht gibt) – keine 403 auf Business-Endpunkte
    expect(h.mock.requests.filter((r) => r.status >= 400 && !(r.status === 404 && r.method === "GET")).map((r) => r.path)).toEqual([]);
    // Notizen geöffnet (#307)
    expect(await h.sync.readNotes!(null)).toBe("ok");
    const s: State = h.store.getState();
    expect(s.setup?.projectsStorage.kind).toBe("onedrive");
    expect(s.projects.filter((p) => !p.folderOnly).length).toBe(h.mock.seed.state.projects.length);
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    expect(p.graph?.extra?.todoListId).toBeTruthy();
    expect(s.tasks.filter((t) => t.projectId === p.id && !t.deleted).length).toBe(h.mock.seed.state.tasks.filter((t) => t.projectId === p.id && !t.deleted).length);
    expect(s.mails.length).toBeGreaterThan(0);
    expect(s.events.length).toBeGreaterThan(0);
    expect(s.pages.length).toBeGreaterThan(0);
  });

  it("Aufgabe anlegen/abhaken → To Do; neues Projekt → OneDrive-Ordner + To-Do-Liste, kein Kanal/Plan", async () => {
    const h = await harness({ kind: "personal" });
    const p = h.store.getState().projects.find((x) => x.id === "p-sonnenhain")!;
    const todoBucket = h.store.getState().buckets.find((b) => b.projectId === p.id && b.isDefault)!;
    h.mock.clearRequests();
    await h.change((d) => void d.tasks.push({ id: "t-neu", projectId: p.id, bucketId: todoBucket.id, title: "Grenzsteine suchen", notes: "", assigneeIds: [d.me], color: "default", order: 99, checklist: [{ id: "x1", text: "Plan drucken", done: false }], createdAt: new Date().toISOString() }));
    expect(sent(h, "POST", /^\/me\/todo\/lists\/[^/]+\/tasks$/)).toHaveLength(1);
    expect(sent(h, "POST", /\/checklistItems$/)).toHaveLength(1);
    const done = h.store.getState().buckets.find((b) => b.projectId === p.id && b.kind === "done")!;
    await h.change((d) => {
      const t = d.tasks.find((x) => x.id === "t-neu")!;
      t.bucketId = done.id;
      t.completedAt = new Date().toISOString();
    });
    expect(sent(h, "PATCH", /^\/me\/todo\/lists\/[^/]+\/tasks\/[^/]+$/)[0]!.body).toMatchObject({ status: "completed" });
    h.mock.clearRequests();
    await h.change((d) => void instantiate(d, { id: "p-privat", templateId: "tpl-gebaeude", name: "Gartenhaus", number: "26-040", ownerId: d.me, memberIds: [], roleContacts: {} }));
    for (let i = 0; i < 3 && h.sync.queue.size; i += 1) await h.sync.flush();
    const writes = h.mock.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.split("?")[0]}`);
    expect(writes).toEqual(expect.arrayContaining([expect.stringMatching(/^POST \/drives\/.+\/children$/), "POST /me/todo/lists", expect.stringMatching(/projekt\.json:\/content$/)]));
    expect(writes.some((w) => /teams|planner|channels/.test(w))).toBe(false);
    expect(h.store.getState().sync.filter((e) => /Konflikt/.test(e.text)).map((e) => e.text)).toEqual([]);
  });
});

describe("Breite Abdeckung der Schreibwege (für die Prüfung gegen die Graph-API-Beschreibung)", () => {
  it("Arbeitskonto: Ordner, Anhänge, Weiterleiten, Löschen, Zusagen, Vorkommen lösen, Chats, Buckets, OneNote, Dateien, Einrichtung", async () => {
    const { detachOccurrence, expandEvent } = await import("../domain/calendar-series");
    const { createChat } = await import("../domain/chat");
    const { addBucket, renameBucket, deleteBucket, deleteTask } = await import("../domain/tasks");
    // Nutzer hat ausdrücklich gesendet (Rückfrage „Senden“, domain/aussen.ts)
    const h = await harness({ aussen: "send" });
    const me = h.store.getState();
    const box = me.mailboxes.find((m) => m.address.startsWith("alex"))!;
    const info = me.mailboxes.find((m) => m.address.startsWith("info"))!;
    const run = async (fn: (d: State) => void) => {
      await h.change(fn);
      for (let i = 0; i < 3 && h.sync.queue.size; i += 1) await h.sync.flush();
    };
    // Outlook-Ordner anlegen, umbenennen, löschen
    await run((d) => void d.mailFolders.push({ id: `${box.id}:eigen`, mailboxId: box.id, parentId: `${box.id}:inbox`, name: "Rechnungen", kind: "custom" }));
    await run((d) => void (d.mailFolders.find((f) => f.id === `${box.id}:eigen`)!.name = "Rechnungen 2026"));
    await run((d) => void (d.mailFolders = d.mailFolders.filter((f) => f.id !== `${box.id}:eigen`)));
    // Entwurf mit Anhang, Weiterleitung (wie die Oberfläche: Anhänge des Originals bleiben dabei; Entfernen → DELETE am
    // Entwurf, steht nicht in der Prüf-Teilmenge – eigener Test forward-attachments.contract.test.ts)
    const incoming = h.store.getState().mails.find((m) => m.mailboxId === box.id && m.direction === "in" && m.graph)!;
    await run((d) =>
      void sendMail(d, { mailboxId: box.id, to: [{ name: "X", email: "x@extern.example" }], cc: [], bcc: [], subject: `WG: ${incoming.subject}`, body: "zur Info", attachments: [...incoming.attachments.map((a, i) => ({ ...a, id: `fw-${i}` })), { id: "a1", name: "notiz.txt", mime: "text/plain", size: 5, content: { type: "text", text: "Notiz" } }], inReplyTo: incoming.id, conversationId: incoming.conversationId }),
    );
    // Löschen und endgültig löschen
    const victim = h.store.getState().mails.find((m) => m.mailboxId === box.id && m.graph && m.folderId.endsWith(":inbox"))!;
    await run((d) => void (d.mails.find((m) => m.id === victim.id)!.folderId = `${box.id}:trash`));
    await run((d) => void (d.mails = d.mails.filter((m) => m.id !== victim.id)));
    // Einladung zusagen, Vorkommen lösen
    const ev = h.store.getState().events.find((e) => e.ownerId === me.me && e.graph && !e.recurrence)!;
    await run((d) => void (d.events.find((e) => e.id === ev.id)!.response = "tentative"));
    const series = h.store.getState().events.find((e) => e.ownerId === me.me && e.recurrence && e.graph)!;
    const occ = expandEvent(series, new Date(), new Date(Date.now() + 40 * 86_400_000))[0]!;
    await run((d) => void detachOccurrence(d, occ.id, { start: new Date(new Date(occ.start).getTime() + 3_600_000).toISOString(), end: new Date(new Date(occ.end).getTime() + 3_600_000).toISOString() }));
    // Firmenkontakt (Firmenpostfach) anlegen und löschen
    await run((d) => void d.contacts.push({ id: "c-firma", name: "Amt Nord", emails: ["amt@nord.example"], phones: [], status: "confirmed", projectIds: [], source: "manual", createdAt: new Date().toISOString() }));
    await run((d) => void (d.contacts = d.contacts.filter((c) => c.id !== "c-firma")));
    // Chats: neuer Gruppenchat, umbenennen, Nachricht, anheften/lösen; Kanalnachricht löschen
    const others = me.people.filter((p) => p.id !== me.me).slice(0, 2).map((p) => p.id);
    let chatId = "";
    await run((d) => void (chatId = createChat(d, others, "Planung Am Hang")));
    await run((d) => void (d.channels.find((c) => c.id === chatId)!.name = "Planung Am Hang KW 47"));
    await run((d) => void d.chat.push({ id: "msg-chat", channelId: chatId, authorId: d.me, text: "Wer hat das Tachymeter?", at: new Date().toISOString(), reactions: [] }));
    await run((d) => void (d.chat.find((m) => m.id === "msg-chat")!.pinned = { by: d.me, at: new Date().toISOString() }));
    await run((d) => void delete d.chat.find((m) => m.id === "msg-chat")!.pinned);
    const top = h.store.getState().chat.find((m) => m.graph && !m.parentId && h.store.getState().channels.find((c) => c.id === m.channelId)?.kind === "channel" && m.authorId === me.me)!;
    await run((d) => void (d.chat.find((m) => m.id === top.id)!.deleted = true));
    // Planner: Bucket anlegen/umbenennen/löschen, Aufgabe löschen, Projekt umbenennen
    let bucket = "";
    await run((d) => void (bucket = addBucket(d, "p-sonnenhain", { name: "Nacharbeit", kind: "open" })));
    await run((d) => void renameBucket(d, bucket, "Nacharbeiten"));
    await run((d) => void deleteBucket(d, bucket, null));
    const t = h.store.getState().tasks.find((x) => x.projectId === "p-sonnenhain" && x.graph && !x.deleted)!;
    await run((d) => void deleteTask(d, t.id));
    await run((d) => void (d.projects.find((p) => p.id === "p-sonnenhain")!.name = "Neubau Sonnenhain Ost"));
    // OneNote: neue Seite (Notizen geöffnet, #307)
    await h.sync.readNotes!(null);
    const section = h.store.getState().sections.find((s) => s.graph)!;
    await run((d) => void d.pages.push({ id: "pg-neu", sectionId: section.id, title: "Ortstermin", blocks: [{ id: "b", type: "p", text: "Treffpunkt Tor 2" }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: d.me, order: 9 }));
    // Einrichtung: Vorlage ändern, gleichzeitig ändert jemand anderes einen anderen Schlüssel (412 → zusammenführen)
    // die Einrichtung, die der Stand liest (nach dem Umzug aus der Team-Ablage: `.bergwork/` der Hauptablage)
    const [setupDriveId, setupFolderId] = h.store.getState().graph!.docs!.setup!.extra!.anchor!.split("/");
    const setupDrive = h.mock.tenant.drives.get(setupDriveId!)!;
    const bergwork = [...setupDrive.items.values()].find((x) => x.name === ".bergwork" && x.parentId === setupFolderId)!;
    const setupItem = [...setupDrive.items.values()].find((x) => x.name === "einrichtung.json" && x.parentId === bergwork.id)!;
    setupItem.version += 1;
    await run((d) => void (d.templates[0]!.description = "Geändert in Bergwork"));
    const setupJson = JSON.parse((await import("./mock/store")).unb64(setupItem.content!)) as { templates: { description: string }[] };
    expect(setupJson.templates[0]!.description).toBe("Geändert in Bergwork");
    // Probleme? Keine Konflikte, keine offenen Operationen
    expect(h.store.getState().sync.filter((e) => /^Konflikt/.test(e.text)).map((e) => e.text)).toEqual([]);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const all = h.mock.allRequests().filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path.split("?")[0]}`);
    for (const want of [/POST \/me\/mailFolders\/[^/]+\/childFolders/, /PATCH \/me\/mailFolders\//, /DELETE \/me\/mailFolders\//, /createForward/, /\/attachments$/, /permanentDelete/, /tentativelyAccept/, /PATCH \/me\/events\/.+_\d{4}/, /POST \/users\/info@.+\/contacts$/, /DELETE \/users\/info@/, /POST \/chats$/, /PATCH \/chats\//, /POST \/chats\/.+\/messages$/, /pinnedMessages/, /softDelete/, /PATCH \/planner\/buckets/, /DELETE \/planner\/buckets/, /DELETE \/planner\/tasks/, /PATCH \/planner\/plans/, /\/pages$/, /einrichtung\.json:\/content/])
      expect(all.some((x) => want.test(x)), String(want)).toBe(true);
    void info;
  });

  it("Dateien online (mobil): Ordner, Hochladen, Umbenennen/Verschieben, Löschen", async () => {
    const h = await harness();
    const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain")!;
    // Für diesen Test die Projektwurzel online führen
    const { startGraphSync } = await import("./sync");
    void startGraphSync;
    const { diffToOps } = await import("./ops");
    const prev = h.store.getState();
    h.store.applyExternal((d) => {
      d.files.push({ id: "f-ordner", rootId: root.id, parentId: null, name: "13_Neu", kind: "folder", createdAt: "", modifiedAt: "", modifiedBy: d.me });
      d.files.push({ id: "f-datei", rootId: root.id, parentId: "f-ordner", name: "notiz.txt", kind: "file", mime: "text/plain", size: 4, createdAt: "", modifiedAt: "", modifiedBy: d.me, content: { type: "text", text: "Text" } });
    });
    h.sync.queue.enqueue(diffToOps(prev, h.store.getState(), { onlineRoots: new Set([root.id]) }));
    await h.sync.flush();
    await h.sync.flush();
    const mid = h.store.getState();
    h.store.applyExternal((d) => {
      const f = d.files.find((x) => x.id === "f-datei")!;
      f.name = "notiz-2.txt";
      f.parentId = null;
      d.files.find((x) => x.id === "f-ordner")!.trashedAt = new Date().toISOString();
    });
    h.sync.queue.enqueue(diffToOps(mid, h.store.getState(), { onlineRoots: new Set([root.id]) }));
    await h.sync.flush();
    const drive = [...h.mock.tenant.drives.values()].find((d) => [...d.items.values()].some((x) => x.name === "notiz-2.txt"))!;
    expect([...drive.items.values()].find((x) => x.name === "notiz-2.txt")?.parentId).toBe(root.graph!.id);
    expect([...drive.items.values()].some((x) => x.name === "13_Neu")).toBe(false);
    expect(h.sync.queue.size).toBe(0);
  });

  it("persönliches Konto: To-Do-Checkliste ändern/löschen, Aufgabe löschen", async () => {
    const h = await harness({ kind: "personal" });
    const t = h.store.getState().tasks.find((x) => x.graph && x.checklist.length)!;
    await h.change((d) => {
      const x = d.tasks.find((y) => y.id === t.id)!;
      x.checklist[0]!.done = !x.checklist[0]!.done;
      x.checklist = [x.checklist[0]!];
      x.checklist.push({ id: "neu", text: "Nachmessen", done: false });
    });
    await h.change((d) => void (d.tasks.find((y) => y.id === t.id)!.deleted = true));
    const writes = h.mock.allRequests().filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);
    expect(writes.some((w) => /^PATCH .*checklistItems\//.test(w))).toBe(true);
    expect(writes.some((w) => /^POST .*checklistItems$/.test(w))).toBe(true);
    expect(writes.some((w) => /^DELETE \/me\/todo\/lists\/[^/]+\/tasks\/[^/]+$/.test(w))).toBe(true);
  });
});
