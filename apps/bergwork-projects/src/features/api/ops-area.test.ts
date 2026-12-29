// Ausbau der Schnittstelle nach Bereichen: Verhalten gegen die Beispieldaten (REST), wie die Oberfläche.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { produce } from "../../store/patches";
import type { OpContext } from "./ops";
import { OPS } from "./ops";
import { handleRest } from "./rest";

function setup() {
  let s: State = seed();
  s.signedIn = true;
  const labels: string[] = [];
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => s,
    mutate: (label, fn) => {
      labels.push(label);
      s = produce(s, fn).next;
    },
    confirm: async () => true,
    now: () => new Date("2026-11-21T10:00:00"),
  };
  return { ctx, state: () => s, labels };
}

async function call(ctx: OpContext, method: string, url: string, body?: unknown) {
  const [p, q = ""] = url.split("?");
  const r = await handleRest(ctx, { method, path: `/api/v1${p}`, query: q, headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
  return { status: r.status, data: r.body ? JSON.parse(r.body) : null };
}

describe("Dateien", () => {
  it("umbenennen, verschieben, kopieren, Papierkorb, wiederherstellen, endgültig löschen", async () => {
    const { ctx, state } = setup();
    expect((await call(ctx, "POST", "/files/content", { projectId: "26-014", path: "A/test.txt", text: "x" })).status).toBe(200);
    const r = await call(ctx, "POST", "/files/rename", { projectId: "26-014", path: "A/test.txt", name: "neu.txt" });
    expect(r.data).toMatchObject({ name: "neu.txt", path: "A/neu.txt" });
    const mv = await call(ctx, "POST", "/files/move", { projectId: "26-014", paths: ["A/neu.txt"], to: "B" });

    expect(mv.data.items[0].path).toBe("B/neu.txt");
    const cp = await call(ctx, "POST", "/files/move", { projectId: "26-014", paths: ["B/neu.txt"], toArea: "company", to: "Ablage", copy: true });
    expect(cp.data.items[0].path).toBe("Ablage/neu.txt");
    const id = mv.data.items[0].id;
    expect((await call(ctx, "POST", "/files/trash", { ids: [id] })).status).toBe(200);
    expect(state().files.find((f) => f.id === id)!.trashedAt).toBeTruthy();
    expect((await call(ctx, "GET", "/files/trash?projectId=26-014")).data.items.some((x: { id: string }) => x.id === id)).toBe(true);
    await call(ctx, "POST", "/files/restore", { ids: [id] });
    expect(state().files.find((f) => f.id === id)!.trashedAt).toBeFalsy();
    await call(ctx, "POST", "/files/purge", { ids: [id] });
    expect(state().files.some((f) => f.id === id)).toBe(false);
    expect(OPS.find((o) => o.name === "files_purge")!.irreversible).toBe(true);
  });

  it("Versionen, Favorit, Freigabelink, keine Ordnerrolle", async () => {
    const { ctx } = setup();
    await call(ctx, "POST", "/files/content", { projectId: "26-014", path: "v.txt", text: "1" });
    await call(ctx, "POST", "/files/content", { projectId: "26-014", path: "v.txt", text: "2" });
    const v = (await call(ctx, "GET", "/files/versions?projectId=26-014&path=v.txt")).data.versions;
    expect(v).toHaveLength(2);
    const rv = await call(ctx, "POST", "/files/versions/restore", { projectId: "26-014", path: "v.txt", versionId: v.find((x: { current: boolean }) => !x.current).id });
    expect(rv.status).toBe(200);
    expect((await call(ctx, "GET", "/files/content?projectId=26-014&path=v.txt")).data.text).toBe("1");
    expect((await call(ctx, "POST", "/files/favorite", { projectId: "26-014", paths: ["v.txt"], favorite: true })).status).toBe(200);
    const link = await call(ctx, "POST", "/files/share", { projectId: "26-014", path: "v.txt", edit: true });
    expect(link.data).toMatchObject({ scope: "org", edit: true });
    expect((await call(ctx, "POST", "/files/share/remove", { projectId: "26-014", path: "v.txt", linkId: link.data.id })).status).toBe(200);
    // keine Ordnerrolle mehr (Muster des Unternehmens, Rückmeldung 23.11.2026)
    expect((await call(ctx, "POST", "/files/folder-role", { projectId: "26-014", role: "outgoing", path: "Raus" })).status).toBe(404);
  });
});

describe("Mail", () => {
  it("gelesen, markiert, archiviert, verschoben, gelöscht, wiederhergestellt", async () => {
    const { ctx, state } = setup();
    const m = (await call(ctx, "GET", "/mails?folder=inbox")).data;
    const first = (m.conversations ?? m.items ?? m)[0];
    const mailId = first.latestMailId;
    expect((await call(ctx, "POST", `/mails/${mailId}/read`, { read: false })).data.read).toBe(false);
    expect((await call(ctx, "POST", `/mails/${mailId}/flag`, { flagged: true })).status).toBe(200);
    expect((await call(ctx, "POST", `/mails/${mailId}/archive`, {})).status).toBe(200);
    expect(state().mails.find((x) => x.id === mailId)!.folderId.endsWith(":archive")).toBe(true);
    await call(ctx, "POST", `/mails/${mailId}/archive`, { archived: false });
    expect((await call(ctx, "POST", `/mails/${mailId}/trash`)).status).toBe(200);
    expect(state().mails.find((x) => x.id === mailId)!.folderId.endsWith(":trash")).toBe(true);
    await call(ctx, "POST", "/mails/restore", { mailIds: [mailId] });
    expect(state().mails.find((x) => x.id === mailId)!.folderId.endsWith(":trash")).toBe(false);
    const folders = (await call(ctx, "GET", "/mail/folders")).data.folders;
    expect(folders.length).toBeGreaterThan(2);
  });

  it("Entwurf senden (Recht mail.send, nicht rückgängig) und zurückholen", async () => {
    const { ctx, state } = setup();
    const draft = (await call(ctx, "POST", "/mails/drafts", { to: ["kunde@extern.example"], subject: "Test", body: "Hallo" })).data;
    const sent = await call(ctx, "POST", `/mails/drafts/${draft.id}/send`);
    expect(sent.status).toBe(200);
    expect(state().mails.find((x) => x.id === sent.data.id)!.isDraft).toBe(false);
    expect(OPS.find((o) => o.name === "mail_send")).toMatchObject({ permission: "mail.send", irreversible: true });
    expect((await call(ctx, "POST", `/mails/${sent.data.id}/unsend`)).status).toBe(200);
    expect(state().mails.find((x) => x.id === sent.data.id)!.isDraft).toBe(true);
    const empty = (await call(ctx, "POST", "/mails/drafts", { body: "ohne Empfänger" })).data;
    expect((await call(ctx, "POST", `/mails/drafts/${empty.id}/send`)).status).toBe(400);
  });

  it("Entwurf aus dem Editor senden: HTML mit Bildgröße und eingebettetem Bild bleibt (#266)", async () => {
    const { ctx, state } = setup();
    const draft = (await call(ctx, "POST", "/mails/drafts", { to: ["kunde@extern.example"], subject: "Mit Bild", body: "Hallo" })).data;
    // wie der Editor speichert: HTML mit cid-Bild in gesetzter Größe, Bild als eingebetteter Anhang
    const html = '<p>Hallo</p><p><img src="cid:logo@266" width="100" height="50" style="width: 100px; height: 50px;"></p>';
    ctx.mutate("Entwurf", (d) => {
      const m = d.mails.find((x) => x.id === draft.id)!;
      m.html = html;
      m.attachments.push({ id: "att-266", name: "logo.png", mime: "image/png", size: 3, inline: true, contentId: "logo@266", content: { type: "text", text: "PNG" } });
    });
    const sent = await call(ctx, "POST", `/mails/drafts/${draft.id}/send`);
    expect(sent.status).toBe(200);
    expect(state().mails.find((x) => x.id === sent.data.id)!.html).toBe(html);
  });
});

describe("Aufgaben", () => {
  it("Status anlegen/ändern/löschen, Checkliste, duplizieren, wiederherstellen, aus Text, Wiederholung", async () => {
    const { ctx, state } = setup();
    const st = (await call(ctx, "POST", "/statuses", { projectId: "26-014", name: "Beim Amt", kind: "waiting" })).data;
    expect(st).toMatchObject({ name: "Beim Amt" });
    expect((await call(ctx, "PATCH", `/statuses/${st.id}`, { name: "Amt", reminders: true })).data.name).toBe("Amt");
    const task = (await call(ctx, "POST", "/tasks", { projectId: "26-014", title: "Prüfen" })).data;
    const cl = (await call(ctx, "POST", `/tasks/${task.id}/checklist`, { text: "Punkt 1" })).data;
    const done = (await call(ctx, "PATCH", `/tasks/${task.id}/checklist/${cl.itemId}`, { done: true })).data;
    expect(done.checklist[0]).toMatchObject({ text: "Punkt 1", done: true });
    const dup = (await call(ctx, "POST", `/tasks/${task.id}/duplicate`)).data;
    expect(dup.id).not.toBe(task.id);
    await call(ctx, "DELETE", `/tasks/${dup.id}`);
    expect((await call(ctx, "POST", `/tasks/${dup.id}/restore`)).data.deleted).toBe(false);
    const many = (await call(ctx, "POST", "/tasks/from-text", { projectId: "26-014", text: "Eins\nZwei\nDrei" })).data.tasks;
    expect(many.map((t: { title: string }) => t.title)).toEqual(["Eins", "Zwei", "Drei"]);
    await call(ctx, "POST", `/tasks/${task.id}/repeat`, { repeat: "weekly" });
    expect(state().tasks.find((t) => t.id === task.id)!.repeat).toBe("weekly");
    await call(ctx, "POST", `/tasks/${task.id}/place`, { statusId: st.id });
    expect(state().tasks.find((t) => t.id === task.id)!.bucketId).toBe(st.id);
    expect((await call(ctx, "DELETE", `/statuses/${st.id}`, { moveTo: task.statusId })).status).toBe(200);
    expect(state().tasks.find((t) => t.id === task.id)!.bucketId).toBe(task.statusId);
    expect(state().buckets.some((b) => b.id === st.id)).toBe(false);
  });
});

describe("Kalender und Stempeluhr", () => {
  function runde(readOnly: boolean) {
    const test = setup();
    test.ctx.mutate("Termin", (d) => {
      d.events.push({
        id: "runde-432", ownerId: readOnly ? d.people.find((p) => p.id !== d.me)!.id : d.me,
        title: "Wochenrunde", attendeeIds: [], start: "2026-12-28T09:00:00.000Z", end: "2026-12-28T10:00:00.000Z",
        recurrence: { freq: "weekly", interval: 1 }, readOnly, isOrganizer: false, graph: { id: "termin-432" },
      });
    });
    return { ...test, path: "/events/runde-432@2026-12-28" };
  }

  it.each([
    ["DELETE", "", { series: true }],
    ["DELETE", "", {}],
    ["POST", "/respond", { response: "accepted" }],
    ["POST", "/respond", { response: "declined" }],
    ["POST", "/recurrence", { recurrence: null }],
    ["POST", "/attendees", { add: "gast@extern.example" }],
    ["POST", "/done", { done: true }],
    ["PATCH", "", { scope: "series", title: "Änderung" }],
  ] as const)("Lesefreigabe blockiert %s /events/:id%s %j vor der Änderung", async (method, suffix, body) => {
    const { ctx, labels, path } = runde(true);
    const res = await call(ctx, method, path + suffix, body);
    expect(res.status).toBe(403);
    expect(labels).toEqual(["Termin"]);
  });

  it("Bei Lesefreigabe bleibt die Projektzuordnung an der Serie, ohne gelöstes Vorkommen", async () => {
    const { ctx, state, path } = runde(true);
    const anzahl = state().events.length;
    expect((await call(ctx, "PATCH", path, { projectId: "26-014" })).status).toBe(200);
    expect(state().events).toHaveLength(anzahl);
    expect(state().events.find((e) => e.id === "runde-432")?.projectId).toBe("p-sonnenhain");
  });

  it("Gast im eigenen Kalender darf antworten, aber das Serienmuster nicht ändern", async () => {
    const { ctx, path } = runde(false);
    expect((await call(ctx, "POST", path + "/respond", { response: "declined" })).status).toBe(200);
    expect((await call(ctx, "POST", path + "/recurrence", { recurrence: null })).status).toBe(403);
  });

  it("Termin anlegen mit Adresse und Kontakt ohne Adresse, ändern, abhaken, Serie, kopieren, löschen", async () => {
    const { ctx, state } = setup();
    const contact = state().contacts[0]!;
    const ev = (await call(ctx, "POST", "/events", { title: "Abnahme", start: "2026-11-24T09:00:00.000Z", end: "2026-11-24T10:00:00.000Z", projectId: "26-014", addresses: ["Kunde <kunde@extern.example>"], contacts: [contact.id] })).data;
    const e = state().events.find((x) => x.id === ev.id)!;
    expect(e.external?.[0]?.email).toBe("kunde@extern.example");
    expect((await call(ctx, "PATCH", `/events/${ev.id}`, { title: "Abnahme vor Ort", location: "Baustelle" })).status).toBe(200);
    expect(state().events.find((x) => x.id === ev.id)!.location).toBe("Baustelle");
    await call(ctx, "POST", `/events/${ev.id}/done`, {});
    expect(state().events.find((x) => x.id === ev.id)!.doneAt).toBeTruthy();
    await call(ctx, "POST", `/events/${ev.id}/recurrence`, { recurrence: { freq: "weekly", interval: 1 } });
    expect(state().events.find((x) => x.id === ev.id)!.recurrence?.freq).toBe("weekly");
    const copy = (await call(ctx, "POST", "/events/copy", { eventIds: [ev.id] })).data.events;
    expect(copy).toHaveLength(1);
    expect((await call(ctx, "DELETE", `/events/${ev.id}`, { series: true })).status).toBe(200);
    expect(state().events.some((x) => x.id === ev.id)).toBe(false);
  });

  it("Stempeluhr und Tätigkeit nachtragen", async () => {
    const { ctx, state } = setup();
    expect((await call(ctx, "POST", "/time/activities", { projectId: "26-014", start: "2026-11-20T08:00:00.000Z", end: "2026-11-20T09:00:00.000Z" })).status).toBeLessThan(500);
    expect((await call(ctx, "POST", "/time/timer", { action: "start", projectId: "26-014" })).status).toBe(200);
    expect((await call(ctx, "POST", "/time/timer", { action: "stop" })).status).toBe(200);
    expect(state().activities.length).toBeGreaterThan(0);
  });
});

describe("Kontakte, Chat, Notizen", () => {
  it("Kontakt ändern, ins Projekt, zusammenführen, aus vCard; Chat senden/bearbeiten; Notizseite", async () => {
    const { ctx, state } = setup();
    const c = state().contacts[0]!;
    const up = (await call(ctx, "PATCH", `/contacts/${c.id}`, { jobTitle: "Bauleitung", projectId: "26-014" })).data;
    expect(up.jobTitle ?? state().contacts.find((x) => x.id === c.id)!.jobTitle).toBe("Bauleitung");
    expect(state().contacts.find((x) => x.id === c.id)!.projectIds).toContain(state().projects.find((p) => p.number === "26-014")!.id);
    const imp = (await call(ctx, "POST", "/contacts/import", { text: "BEGIN:VCARD\nVERSION:3.0\nFN:Erika Muster\nEMAIL:erika@extern.example\nEND:VCARD" })).data;
    expect(imp.created).toHaveLength(1);
    const merged = (await call(ctx, "POST", "/contacts/merge", { keepId: c.id, dropId: imp.created[0] })).data;
    expect(merged.id).toBe(c.id);
    const chat = (await call(ctx, "GET", "/chats")).data.chats[0];
    const msg = (await call(ctx, "POST", `/chats/${chat.id}/messages`, { text: "Hallo aus der Schnittstelle" })).data;
    expect(msg.text).toBe("Hallo aus der Schnittstelle");
    expect((await call(ctx, "PATCH", `/chats/messages/${msg.id}`, { text: "Hallo!", react: "👍" })).data).toMatchObject({ text: "Hallo!", edited: true });
    const section = state().sections[0]!;
    const page = (await call(ctx, "POST", "/notes/pages", { sectionId: section.id, title: "Protokoll", text: "# Punkte\n- eins\n[x] erledigt" })).data;
    expect(state().pages.find((p) => p.id === page.id)!.blocks.map((b) => b.type)).toEqual(["h1", "bullet", "todo"]);
  });
});

describe("Projekte, Kombinationen, Einstellungen", () => {
  it("Projekt ändern: Bezeichnung, Nummer, Team, Eigenschaften, Rollen, archiviert", async () => {
    const { ctx, state } = setup();
    const other = state().people.find((p) => p.id !== state().me)!;
    const r = await call(ctx, "PATCH", "/projects/26-014", { number: "26-114", addMembers: [other.email], variables: [{ key: "bauherr", label: "Bauherr", value: "Meier" }], roles: [{ key: "pruefer", label: "Prüfer", kind: "person", people: [other.id] }] });
    expect(r.status).toBe(200);
    const p = state().projects.find((x) => x.number === "26-114")!;
    expect(p.memberIds).toContain(other.id);
    expect(p.variables.find((v) => v.key === "bauherr")?.value).toBe("Meier");
    expect(p.roles.find((x) => x.key === "pruefer")?.personIds).toEqual([other.id]);
    await call(ctx, "PATCH", "/projects/26-114", { variables: [{ key: "bauherr", remove: true }], archived: true });
    expect(state().projects.find((x) => x.id === p.id)!.archived).toBe(true);
    expect(state().projects.find((x) => x.id === p.id)!.variables.some((v) => v.key === "bauherr")).toBe(false);
  });

  it("Aufgabe aus Text/Mail, anderem Projekt zuordnen", async () => {
    const { ctx, state } = setup();
    const t = (await call(ctx, "POST", "/tasks/from", { projectId: "26-014", title: "Aus Text", notes: "Details" })).data;
    expect(t.title).toBe("Aus Text");
    const target = state().projects.find((x) => x.number !== "26-014" && !x.archived)!;
    expect((await call(ctx, "POST", "/move-to-project", { kind: "task", id: t.id, projectId: target.id })).status).toBe(200);
    // Ausschneiden legt die Aufgabe im Ziel neu an (wie Strg X / Strg V)
    expect(state().tasks.some((x) => !x.deleted && x.title === "Aus Text" && x.projectId === target.id)).toBe(true);
  });

  it("Einstellungen: Unternehmen (mit Recht), persönlich, Rechte", async () => {
    const { ctx, state } = setup();
    expect((await call(ctx, "PATCH", "/settings/company", { numberScheme: "P-{JJJJ}-{NNN}", modules: { notes: false } })).status).toBe(200);
    expect(state().setup!.numberScheme).toBe("P-{JJJJ}-{NNN}");
    expect((await call(ctx, "PATCH", "/settings/personal", { weekHours: 32, hiddenTabs: { notes: true } })).status).toBe(200);
    expect(state().personalSetup![state().me]!.weekHours).toBe(32);
    expect((await call(ctx, "POST", "/settings/rights", { right: "createProjects", policy: "owners" })).data.createProjects).toBe("owners");
  });
});
