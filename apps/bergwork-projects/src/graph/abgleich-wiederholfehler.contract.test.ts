// Büro-Protokoll 25.11.2026 (0.1.27): dieselben Fehler bei jedem Abgleich (App-Ordner 400, OneNote 400, Kalender 403)
// und „Aufgabe nicht in Planner gespeichert – gleichzeitig anders geändert“ beim Löschen (Planner 409).

import { describe, expect, it } from "vitest";
import { createGraphHttp, graphMessageShort, logGraphFailure } from "./http";
import { onAppLog } from "../platform/applog";
import { harness } from "./testing";

describe("Wiederholte Fehler im Abgleich", () => {
  it("App-Ordner lehnt einmal ab → weitere Anfragen gehen gleich an den Ersatzordner", async () => {
    const urls: string[] = [];
    const fetch = (async (url: string) => {
      urls.push(decodeURIComponent(String(url)));
      return /special\/approot/.test(String(url)) ? new Response(JSON.stringify({ error: { code: "invalidRequest" } }), { status: 400 }) : new Response("{}", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const http = createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => "x", fetch });
    expect((await http.request({ method: "GET", path: "/me/drive/special/approot:/einstellungen.json" })).status).toBe(400);
    expect((await http.request({ method: "GET", path: "/me/drive/special/approot:/zeiten.json" })).status).toBe(200);
    expect(urls.filter((u) => u.includes("special/approot"))).toHaveLength(1);
    expect(urls.at(-1)).toContain("/me/drive/root:/Apps/bergwork Projects/zeiten.json");
  });

  it("App-Ordner 400 im Protokoll als info (Ersatzordner greift gleich), andere 400 bleiben warn (#288)", () => {
    const lines: string[] = [];
    const off = onAppLog((level, text) => void lines.push(`${level} ${text}`));
    logGraphFailure({ method: "GET", path: "/me/drive/special/approot:/einstellungen.json" }, { status: 400, headers: {}, body: { error: { code: "invalidRequest", message: "Invalid request" } } }, Date.now() + 3_600_000);
    logGraphFailure({ method: "GET", path: "/me/messages/x/attachments" }, { status: 400, headers: {}, body: { error: { code: "BadRequest", message: "Bad" } } }, Date.now() + 3_600_000);
    off();
    expect(lines.filter((l) => l.includes("approot"))[0]).toMatch(/^info /);
    expect(lines.filter((l) => l.includes("attachments"))[0]).toMatch(/^warn /);
  });

  it("Bereich mit bleibendem Fehler (OneNote 400) wird nicht bei jedem Abgleich neu gefragt, nach der Pause wieder", async () => {
    let clock = Date.now();
    const h = await harness({ now: () => clock });
    const asked = () => h.mock.requests.filter((r) => r.method === "GET" && /onenote\/notebooks/.test(r.path)).length;
    h.mock.inject({ method: "GET", path: /onenote\/notebooks/, status: 400, times: 100 });
    // OneNote nie im Abgleich (#307), erst beim Öffnen der Notizen
    await h.sync.syncNow();
    expect(asked()).toBe(0);
    expect(await h.sync.readNotes!(null)).toBe("failed");
    const first = asked();
    expect(first).toBeGreaterThan(0);
    // erneut geöffnet bzw. weitere Abgleiche: nicht neu gefragt
    clock += 60_000;
    expect(await h.sync.readNotes!(null)).toBe("cached");
    clock += 60_000;
    await h.sync.syncNow();
    expect(await h.sync.readNotes!(null)).toBe("cached");
    expect(asked()).toBe(first);
    // nach der Pause wieder
    clock += 5 * 60_000;
    await h.sync.readNotes!(null);
    expect(asked()).toBeGreaterThan(first);
  });

  it("Aufgabe löschen: Planner meldet 409 (gleichzeitig geändert) → neu lesen und löschen, kein Hinweis", async () => {
    const h = await harness();
    const task = h.store.getState().tasks.find((x) => x.graph?.extra?.planId && !x.deleted)!;
    const graphId = task.graph!.id;
    h.mock.inject({ method: "DELETE", path: /\/planner\/tasks\//, status: 409, times: 1, body: { error: { code: "Conflict", message: "The attempted changes conflicted with already accepted changes. Read the latest state and resolve differences." } } });
    await h.change((d) => void (d.tasks.find((x) => x.id === task.id)!.deleted = true));
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(h.mock.tenant.tasks.has(graphId)).toBe(false);
    expect(h.mock.requests.filter((r) => r.method === "DELETE" && r.path.includes(graphId))).toHaveLength(2);
  });

  it("Protokoll: Microsofts Fehlertext ohne Inhalte (Adressen, Links, Pfade, Angeführtes)", () => {
    expect(graphMessageShort("Resource not found for the segment 'Users'.")).toBe("Resource not found for the segment ….");
    const x = graphMessageShort("The mailbox max.muster@firma.example in https://firma.sharepoint.com/sites/A/B is not enabled; path /drives/b!abcdefghijklmnopqrstuvwxyz012345/root");
    expect(x).not.toMatch(/muster|sharepoint|abcdefghijklmnop/);
    expect(graphMessageShort("Access is denied. Max Mustermann has no rights on Vermessung Nord.")).toBe("Access is denied. … has no rights on ….");
    expect(graphMessageShort("x".repeat(400)).length).toBeLessThanOrEqual(160);
  });

  it("Planner-Details: Aufgaben ohne Projekt im Zustand (Plan ohne Projekt) werden nicht bei jedem Abgleich neu gelesen", async () => {
    const h = await harness();
    const t = h.mock.tenant;
    // Plan im Team, den kein Projekt kennt, mit 20 Aufgaben (wie erledigte/fremde Pläne im Büro)
    const [, plan] = [...t.plans.entries()][0]!;
    t.plans.set("plan-fremd", { ...plan, id: "plan-fremd", title: "Fremder Plan" });
    for (let i = 0; i < 20; i += 1) {
      const id = `tsk-fremd-${i}`;
      t.tasks.set(id, { id, planId: "plan-fremd", title: `Fremd ${i}`, orderHint: "8585", percentComplete: 0, assignments: {}, "@odata.etag": 'W/"v1"', _v: 1 });
      t.details.set(id, { id, description: "", checklist: {}, references: {}, "@odata.etag": 'W/"v1"', _v: 1 });
    }
    const orphanDetails = (n: number) => h.mock.requests.slice(n).filter((r) => r.method === "GET" && /^\/planner\/tasks\/tsk-fremd-\d+\/details/.test(r.path)).length;
    await h.pull();
    const n = h.mock.requests.length;
    await h.pull();
    // höchstens die Reihum-Portion (ein Fünftel aller Aufgaben), nicht alle 20
    expect(orphanDetails(n)).toBeLessThan(20);
    expect(orphanDetails(n)).toBeLessThanOrEqual(Math.ceil(t.tasks.size / 5));
  });

  it("Planner bei vielen Plänen: reihum statt alle je Abgleich; mir zugewiesene geänderte Aufgabe kommt im nächsten Abgleich", async () => {
    const h = await harness();
    const t = h.mock.tenant;
    const [, plan] = [...t.plans.entries()][0]!;
    for (let i = 0; i < 30; i += 1) t.plans.set(`plan-viel-${i}`, { ...plan, id: `plan-viel-${i}`, title: `Plan ${i}` });
    await h.pull();
    const lists = (n: number) => h.mock.requests.slice(n).filter((r) => r.method === "GET" && /^\/planner\/plans\/[^/]+\/tasks/.test(r.path)).length;
    let n = h.mock.requests.length;
    await h.pull();
    expect(lists(n)).toBeLessThan(t.plans.size);
    // Kollege weist mir eine Aufgabe in einem Plan zu, der gerade nicht dran ist
    const myId = [...t.users.values()][0]!.id;
    const task = [...t.tasks.values()].find((x) => !(myId in ((x.assignments as Record<string, unknown>) ?? {})))!;
    task.assignments = { ...(task.assignments as object), [myId]: { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" } };
    task._v = Number(task._v ?? 1) + 1;
    n = h.mock.requests.length;
    await h.pull();
    expect(h.mock.requests.slice(n).some((r) => r.path.startsWith(`/planner/plans/${task.planId}/tasks`))).toBe(true);
  });

  it("Pläne reihum: Protokoll meldet nicht gelesene, aber gelistete Pläne nicht als „nicht lesbar“ (Rückmeldung 26.11.)", async () => {
    const h = await harness();
    const t = h.mock.tenant;
    const [, plan] = [...t.plans.entries()][0]!;
    for (let i = 0; i < 30; i += 1) t.plans.set(`plan-viel-${i}`, { ...plan, id: `plan-viel-${i}`, title: `Plan ${i}` });
    await h.pull();
    const { appLog, recentLog } = await import("../platform/applog");
    // Marke statt Index: der Protokollpuffer ist begrenzt und läuft in großen Testläufen über
    const mark = `TESTMARKE-${Math.random().toString(36).slice(2)}`;
    appLog("info", "test", mark);
    await h.pull();
    const all = recentLog();
    const lines = all.slice(all.findIndex((l) => l.includes(mark)) + 1).filter((l) => l.includes("[mitglied]"));
    expect(lines.some((l) => / von \d+ gelesen/.test(l))).toBe(true);
    expect(lines.filter((l) => l.includes("nicht unter den lesbaren") || l.includes("Plan nicht lesbar"))).toEqual([]);
  });

  it("Als Anlage weitergeleitete Mail (itemAttachment): erscheint als .eml und lässt sich öffnen", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "WG: Angebot", from: "kunde@extern.example" });
    msg.hasAttachments = true;
    const eml = "Subject: Angebot\r\nFrom: a@b.example\r\n\r\nHallo";
    msg._attachments.push({ "@odata.type": "#microsoft.graph.itemAttachment", id: "AAMkAD-att-item", name: "Angebot", contentType: null, size: eml.length, isInline: false, _content: btoa(eml) });
    await h.pull();
    const m = h.store.getState().mails.find((x) => x.graph?.id === msg.id)!;
    const a = m.attachments.find((x) => x.graph?.id === "AAMkAD-att-item");
    expect(a?.name).toBe("Angebot.eml");
    expect(a?.mime).toBe("message/rfc822");
    await h.pull();
    expect(h.store.getState().mails.find((x) => x.graph?.id === msg.id)!.attachments.filter((x) => x.graph?.id === "AAMkAD-att-item")).toHaveLength(1);
  });

  it("PDF als „inline“ markiert (iPhone u. a.): erscheint als normaler Anhang, Bild inline bleibt im Text", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "WG: Anfrage", from: "kunde@extern.example" });
    msg.hasAttachments = true;
    msg._attachments.push(
      { id: "AAMkAD-att-pdf", name: "Plan.pdf", contentType: "application/pdf", size: 3, isInline: true, _content: btoa("PDF") },
      { id: "AAMkAD-att-jpg", name: "image001.jpg", contentType: "image/jpeg", size: 3, isInline: true, _content: btoa("JPG") },
    );
    await h.pull();
    const m = h.store.getState().mails.find((x) => x.graph?.id === msg.id)!;
    expect(m.attachments.find((x) => x.name === "Plan.pdf")?.inline).toBeFalsy();
    expect(m.attachments.find((x) => x.name === "image001.jpg")?.inline).toBe(true);
  });
});

