// Vertragstests: Zwei-Wege-Abgleich Zeitsegmente ↔ Outlook-Kalender „Bergwork Zeiten“ (Mock-Graph, OpenAPI-geprüft).

import { afterAll, describe, expect, it } from "vitest";
import type { ActivityInterval } from "../domain/types";
import { addActivity, moveActivity } from "../domain/time";
import { setActivityTarget } from "../domain/calendar";
import { setSegmentService, addServiceType } from "../domain/billing";
import { at } from "../domain/dates";
import { toGraphTime } from "./convert";
import { dumpRequests, harness, type Harness } from "./testing";
import { PROP_KIND, PROP_LOCAL_ID, PROP_PROJECT } from "./util";
import { restoreNotice } from "./timecal";

afterAll(() => dumpRequests());

const ME = "alex.weber@kerbler-vermessung.example";
const sent = (h: Harness, method: string, pattern: RegExp) => h.mock.requests.filter((r) => r.method === method && pattern.test(r.path.split("?")[0]!));
const act = (h: Harness, id: string) => h.store.getState().activities.find((a) => a.id === id);

/** Segment vor 10 Tagen abends (keine Überschneidung mit den Beispielzeiten) anlegen und übertragen */
async function segment(h: Harness, from = "20:00", to = "21:00", projectId = "p-sonnenhain"): Promise<ActivityInterval> {
  let id = "";
  await h.change((d) => {
    const r = addActivity(d, projectId, undefined, new Date(at(-10, from)), new Date(at(-10, to)));
    expect(r.ok).toBe(true);
    id = d.activities.at(-1)!.id;
  });
  return act(h, id)!;
}

describe("Zeitkalender: Bergwork → Outlook", () => {
  it("beendetes Segment → Kalender „Bergwork Zeiten“ (einmal) + privater Termin mit stabilen IDs", async () => {
    const h = await harness();
    h.mock.clearRequests();
    const a = await segment(h);
    expect(sent(h, "POST", /^\/me\/calendars$/)).toHaveLength(1);
    const posts = sent(h, "POST", /^\/me\/calendars\/[^/]+\/events$/);
    expect(posts).toHaveLength(1);
    const body = posts[0]!.body as Record<string, any>;
    expect(body).toMatchObject({ sensitivity: "private", categories: ["Bergwork Zeit"], isReminderOn: false });
    expect(body.subject).toContain("Sonnenhain");
    const props = Object.fromEntries((body.singleValueExtendedProperties as { id: string; value: string }[]).map((p) => [p.id, p.value]));
    expect(props[PROP_LOCAL_ID]).toBe(a.id);
    expect(props[PROP_PROJECT]).toBe("p-sonnenhain");
    expect(props[PROP_KIND]).toBe("activity");
    expect(a.graph?.id).toBeTruthy();
    expect(h.store.getState().graph?.docs?.timeCalendar?.id).toBeTruthy();
    // zweites Segment: Kalender wird nicht noch einmal angelegt; Abruf per Delta erzeugt keine Doppel
    await segment(h, "21:10", "21:40", "p-uferbogen");
    expect(sent(h, "POST", /^\/me\/calendars$/)).toHaveLength(1);
    const before = h.store.getState().activities.length;
    await h.pull();
    await h.pull();
    expect(h.store.getState().activities.length).toBe(before);
    expect(h.mock.outlook(ME).events()).toHaveLength(2);
    expect(h.mock.requests.some((r) => /calendarView\/delta.*\$deltatoken/.test(r.path))).toBe(true);
    expect(h.mock.violations).toEqual([]);
  });

  it("erkennt den Zeitkalender an der Eigenschaft, nicht am Namen (Name in Nutzersprache, z. B. nach Sprachwechsel)", async () => {
    const h = await harness();
    await segment(h);
    const created = sent(h, "POST", /^\/me\/calendars$/)[0]!.body as Record<string, any>;
    expect(created.singleValueExtendedProperties).toEqual([{ id: PROP_KIND, value: "time-calendar" }]);
    h.mock.outlook(ME).calendar()!.name = "Bergwork Time";
    await h.change((d) => void delete d.graph!.docs!.timeCalendar);
    h.mock.clearRequests();
    await segment(h, "21:10", "21:40");
    expect(sent(h, "POST", /^\/me\/calendars$/)).toHaveLength(0);
    expect(h.mock.outlook(ME).events()).toHaveLength(2);
    expect(h.mock.violations).toEqual([]);
  });

  it("Segment in Bergwork verschoben/umgebucht/gelöscht → PATCH (nur Geändertes) bzw. DELETE", async () => {
    const h = await harness();
    const a = await segment(h);
    h.mock.clearRequests();
    await h.change((d) => void moveActivity(d, a.id, new Date(at(-10, "20:15")), new Date(at(-10, "21:30")), { extendWork: true }));
    const patch = sent(h, "PATCH", /^\/me\/events\//);
    expect(patch).toHaveLength(1);
    expect(patch[0]!.headers["if-match"]).toMatch(/^W\/"/);
    expect(patch[0]!.body).toEqual({ start: toGraphTime(at(-10, "20:15")), end: toGraphTime(at(-10, "21:30")) });
    h.mock.clearRequests();
    await h.change((d) => void setActivityTarget(d, a.id, "p-kirchplatz"));
    const moved = sent(h, "PATCH", /^\/me\/events\//)[0]!.body as Record<string, any>;
    expect(moved.subject).toContain("Kirchplatz");
    expect(moved.singleValueExtendedProperties.find((p: { id: string }) => p.id === PROP_PROJECT).value).toBe("p-kirchplatz");
    h.mock.clearRequests();
    await h.change((d) => void (d.activities = d.activities.filter((x) => x.id !== a.id)));
    expect(sent(h, "DELETE", new RegExp(`/me/events/${a.graph!.id}$`))).toHaveLength(1);
    expect(h.mock.outlook(ME).events()).toHaveLength(0);
  });
});

describe("Zeitkalender: Outlook → Bergwork", () => {
  it("in Outlook verschoben und umbenannt → Zeiten und Titel übernommen, Zuordnung bleibt, nicht im Undo", async () => {
    const h = await harness();
    const lageplan = h.store.getState().tasks.find((t) => t.projectId === "p-sonnenhain" && t.title === "Lageplan erstellen")!;
    let id = "";
    await h.change((d) => {
      addActivity(d, "p-sonnenhain", lageplan.id, new Date(at(-10, "20:00")), new Date(at(-10, "21:00")));
      id = d.activities.at(-1)!.id;
    });
    // eigene Änderung (Leistung), danach Outlook-Änderung, dann Rückgängig: nur die eigene wird zurückgenommen
    let svc = "";
    await h.change((d) => {
      svc = addServiceType(d, { name: "Planung", billable: true });
    });
    await h.change((d) => setSegmentService(d, [id], svc));
    const gid = act(h, id)!.graph!.id;
    h.mock.outlook(ME).edit(gid, { start: toGraphTime(at(-9, "07:00")), end: toGraphTime(at(-9, "08:45")), subject: "Lageplan – Abstimmung Bauherr" });
    h.mock.clearRequests();
    await h.pull();
    const after = act(h, id)!;
    expect(after.start).toBe(at(-9, "07:00"));
    expect(after.end).toBe(at(-9, "08:45"));
    expect(after.title).toBe("Lageplan – Abstimmung Bauherr");
    expect(after.projectId).toBe("p-sonnenhain");
    expect(after.taskId).toBe(lageplan.id);
    expect(after.serviceTypeId).toBe(svc);
    // liegt in einer (neuen) Arbeitszeit
    expect(h.store.getState().work.find((w) => w.id === after.workIntervalId)).toBeTruthy();
    // zeiten.json wird nachgezogen, Outlook bekommt kein Echo
    await h.sync.flush();
    expect(sent(h, "PUT", /zeiten\.json/).length).toBeGreaterThan(0);
    expect(sent(h, "PATCH", /^\/me\/events\//)).toHaveLength(0);
    h.mock.clearRequests();
    h.store.undo();
    await h.sync.flush();
    const undone = act(h, id)!;
    expect(undone.serviceTypeId).toBeUndefined();
    expect(undone.start).toBe(at(-9, "07:00"));
    expect(undone.title).toBe("Lageplan – Abstimmung Bauherr");
    const writes = sent(h, "PATCH", /^\/me\/events\//);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).not.toHaveProperty("start");
    expect(writes[0]!.body).not.toHaveProperty("subject");
  });

  it("in Outlook gelöscht → Segment weg, Hinweis; Wiederherstellen legt den Termin neu an", async () => {
    const h = await harness();
    const a = await segment(h);
    h.mock.outlook(ME).remove(a.graph!.id);
    await h.pull();
    expect(act(h, a.id)).toBeUndefined();
    const notice = h.store.getState().timeNotices?.find((n) => n.kind === "deleted" && n.activity?.id === a.id);
    expect(notice?.text).toContain("In Outlook gelöscht");
    h.mock.clearRequests();
    await h.change((d) => void restoreNotice(d, notice!.id));
    expect(act(h, a.id)?.graph?.id).toBeTruthy();
    expect(act(h, a.id)?.graph?.id).not.toBe(a.graph!.id);
    expect(sent(h, "POST", /^\/me\/calendars\/[^/]+\/events$/)).toHaveLength(1);
    expect(h.store.getState().timeNotices?.some((n) => n.id === notice!.id)).toBe(false);
  });

  it("in Outlook im Zeitkalender angelegt → nicht zugeordnetes Segment; Zuordnen schreibt Projekt, Titel bleibt", async () => {
    const h = await harness();
    await segment(h); // legt den Zeitkalender an
    const ev = h.mock.outlook(ME).create({ subject: "Telefonat Bauamt", start: toGraphTime(at(-8, "19:00")), end: toGraphTime(at(-8, "19:40")) });
    await h.pull();
    const a = h.store.getState().activities.find((x) => x.graph?.id === ev.id)!;
    expect(a).toBeTruthy();
    expect(a.projectId).toBe("");
    expect(a.source).toBe("outlook");
    expect(a.title).toBe("Telefonat Bauamt");
    expect(h.store.getState().work.some((w) => w.id === a.workIntervalId)).toBe(true);
    h.mock.clearRequests();
    await h.change((d) => void setActivityTarget(d, a.id, "p-uferbogen"));
    const patch = sent(h, "PATCH", new RegExp(`/me/events/${ev.id}$`));
    expect(patch).toHaveLength(1);
    expect(patch[0]!.body).not.toHaveProperty("subject");
    const props = (patch[0]!.body as { singleValueExtendedProperties: { id: string; value: string }[] }).singleValueExtendedProperties;
    expect(props.find((p) => p.id === PROP_PROJECT)?.value).toBe("p-uferbogen");
    expect(props.find((p) => p.id === PROP_LOCAL_ID)?.value).toBe(a.id);
    // erneutes Lesen: bleibt zugeordnet, kein Doppel
    await h.pull();
    expect(h.store.getState().activities.filter((x) => x.graph?.id === ev.id)).toHaveLength(1);
    expect(act(h, a.id)?.projectId).toBe("p-uferbogen");
  });
});

describe("Zeitkalender: Konflikte", () => {
  it("dasselbe Feld auf beiden Seiten geändert → Outlook gewinnt, Marke und Hinweis", async () => {
    const h = await harness();
    const a = await segment(h);
    h.mock.outlook(ME).edit(a.graph!.id, { end: toGraphTime(at(-10, "21:15")) });
    h.mock.clearRequests();
    await h.change((d) => void moveActivity(d, a.id, new Date(at(-10, "20:00")), new Date(at(-10, "21:30")), { extendWork: true }));
    expect(h.mock.requests.some((r) => r.method === "PATCH" && r.status === 412)).toBe(true);
    const x = act(h, a.id)!;
    expect(x.end).toBe(at(-10, "21:15"));
    expect(x.graph?.conflict?.text).toContain("Outlook-Fassung");
    expect(h.store.getState().timeNotices?.some((n) => n.kind === "conflict" && n.ref === a.id)).toBe(true);
    expect(h.sync.queue.size).toBe(0);
  });

  it("verschiedene Felder geändert (Outlook: Titel, Bergwork: Ende) → zusammengeführt", async () => {
    const h = await harness();
    const a = await segment(h);
    h.mock.outlook(ME).edit(a.graph!.id, { subject: "Vor-Ort-Termin" });
    h.mock.clearRequests();
    await h.change((d) => void moveActivity(d, a.id, new Date(at(-10, "20:00")), new Date(at(-10, "21:45")), { extendWork: true }));
    const x = act(h, a.id)!;
    expect(x.end).toBe(at(-10, "21:45"));
    expect(x.title).toBe("Vor-Ort-Termin");
    expect(x.graph?.conflict).toBeUndefined();
    const ev = h.mock.outlook(ME).events().find((e) => e.id === a.graph!.id)!;
    expect(ev.subject).toBe("Vor-Ort-Termin");
    expect(ev.end.dateTime).toBe(toGraphTime(at(-10, "21:45")).dateTime);
  });

  it("Zeitkalender in Outlook gelöscht → Abgleich aus, Segmente bleiben, keine Fehler", async () => {
    const h = await harness();
    const a = await segment(h);
    h.mock.outlook(ME).deleteCalendar();
    await h.pull();
    expect(h.sync.status().error).toBeUndefined();
    expect(act(h, a.id)).toBeTruthy();
    expect(act(h, a.id)?.graph).toBeUndefined();
    expect(h.store.getState().personalSetup?.[h.store.getState().me]?.timeCalendar).toBe(false);
    h.mock.clearRequests();
    await segment(h, "21:10", "21:40");
    expect(sent(h, "POST", /\/events$/)).toHaveLength(0);
  });
});
