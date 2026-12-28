// Vertragstest Schnellweg für Planner-Aufgaben (#199, Rückmeldung 25.11.2026: eine Minute Wartezeit ist zu lang / es
// dürfen keine Dateien verloren gehen und verschiedene Stände keine Konflikte erzeugen; interne Notiz planner-fast-lane-199). Ein Kollege weist in
// Planner/Teams eine Aufgabe zu bzw. ändert sie: der Planner-Puls liest nur diese Aufgabe und übernimmt sie – ohne vollen
// Abgleich. Er legt nur an und aktualisiert; Löschen bleibt beim vollen Lesen, eigene wartende Änderungen gewinnen,
// Ungelesenes bleibt, wie es ist, Drosselung pausiert.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { setTeam } from "../domain/einrichtung";
import { resetThrottle, setThrottleClock } from "./throttle";
import { dumpRequests, harness } from "./testing";
import type { MockGraph } from "./mock/server";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
afterAll(() => dumpRequests());
afterEach(() => {
  resetThrottle();
  setThrottleClock(Date.now);
});

const uidOf = (mock: MockGraph, address: string) => [...mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === address.toLowerCase())!.id as string;
const planOf = (h: H) => h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.planId as string;

/** Kollege legt in Planner (Teams) eine Aufgabe an und weist sie zu – direkt im Mandanten, ohne berg:work */
function colleagueAssigns(mock: MockGraph, planId: string, title: string, to: string) {
  const t = mock.tenant;
  const bucketId = [...t.buckets.values()].find((b) => b.planId === planId)!.id as string;
  const id = `tsk-kollege-${t.tasks.size + 1}`;
  t.tasks.set(id, { id, planId, bucketId, title, percentComplete: 0, priority: 5, orderHint: "8585", assignments: { [uidOf(mock, to)]: { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" } }, appliedCategories: {}, dueDateTime: null, createdDateTime: new Date().toISOString(), createdBy: { user: { id: uidOf(mock, FLORIAN) } }, _v: 1 });
  t.details.set(id, { id, description: "vom Kollegen", checklist: {}, references: {}, previewType: "automatic", _v: 1 });
  return id;
}
/** Kollege ändert die Aufgabe in Planner (neuer ETag) */
function colleagueEdits(mock: MockGraph, id: string, patch: Record<string, unknown>) {
  const x = mock.tenant.tasks.get(id)!;
  Object.assign(x, patch);
  x._v = (Number(x._v) || 1) + 1;
}

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  // erster Puls: Liste der mir zugewiesenen Aufgaben bekannt
  await martin.sync.pulseNow!();
  return { florian, martin, mock: florian.mock };
}

const taskOf = (h: H, graphId: string) => h.store.getState().tasks.find((t) => t.graph?.id === graphId);
/** Deltas des gemeinsamen Pulses (#210: Posteingang, Gesendet, Kalender, Ablage in einem $batch) – kein voller Abgleich */
const isPulseDelta = (r: { path: string; body?: unknown }) => r.path.includes("/delta") || (r.path === "/$batch" && !!(r.body as { requests?: { url: string }[] } | undefined)?.requests?.every((x) => x.url.includes("/delta")));
const fullSyncRequests = (mock: MockGraph) => mock.requests.filter((r) => !isPulseDelta(r) && /\/planner\/plans|mailFolders|calendarView|\/contacts|\/chats|\/joinedTeams/.test(r.path));

describe("Planner-Schnellweg (#199)", () => {
  it("Kollege weist zu: in einem Puls da, ohne vollen Abgleich (Liste + Aufgabe und Details in einem $batch)", async () => {
    const { martin, mock } = await team();
    const id = colleagueAssigns(mock, planOf(martin), "Grenzpunkte nachmessen", MARTIN);
    mock.clearRequests();
    await martin.sync.pulseNow!();
    const t = taskOf(martin, id)!;
    expect(t, "übernommen").toBeTruthy();
    expect(t.projectId).toBe(P);
    expect(t.title).toBe("Grenzpunkte nachmessen");
    expect(t.notes, "Details mitgelesen").toBe("vom Kollegen");
    expect(t.assigneeIds).toContain(martin.store.getState().me);
    expect(martin.store.getState().buckets.some((b) => b.id === t.bucketId)).toBe(true);
    expect(fullSyncRequests(mock)).toEqual([]);
    const planner = mock.requests.filter((r) => !isPulseDelta(r)).map((r) => `${r.method} ${r.path.split("?")[0]}`);
    expect(planner).toEqual(["GET /me/planner/tasks", `GET /planner/tasks/${id}`, `GET /planner/tasks/${id}/details`, "POST /$batch"]);
    // unverändert: nächster Puls liest nichts nach
    mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(mock.requests.filter((r) => r.path === "/$batch" && !isPulseDelta(r))).toEqual([]);
    // und der volle Abgleich sieht dieselbe Aufgabe (keine Doppelung)
    await martin.pull();
    expect(martin.store.getState().tasks.filter((x) => x.graph?.id === id)).toHaveLength(1);
    expect(mock.violations ?? []).toEqual([]);
  });

  it("Kollege ändert eine mir zugewiesene Aufgabe: Titel und Erledigt kommen im Puls", async () => {
    const { martin, mock } = await team();
    const id = colleagueAssigns(mock, planOf(martin), "Absteckung", MARTIN);
    await martin.sync.pulseNow!();
    colleagueEdits(mock, id, { title: "Absteckung Nordseite", percentComplete: 100, completedDateTime: new Date().toISOString() });
    await martin.sync.pulseNow!();
    const t = taskOf(martin, id)!;
    expect(t.title).toBe("Absteckung Nordseite");
    expect(t.completedAt).toBeTruthy();
    expect(t.graph?.etag, "ETag der gelesenen Fassung (Schreiben mit If-Match)").toMatch(/^W\/"v2\b/);
  });

  it("eigene wartende Änderung wird nicht überschrieben (Warteschlange gewinnt, wie im vollen Abgleich)", async () => {
    const { martin, mock } = await team();
    const id = colleagueAssigns(mock, planOf(martin), "Bestandsplan", MARTIN);
    await martin.sync.pulseNow!();
    const local = taskOf(martin, id)!;
    // Martin ändert den Titel, gesendet ist noch nichts
    martin.store.mutate("Test", (d) => void (d.tasks.find((x) => x.id === local.id)!.title = "Bestandsplan (Martin)"));
    colleagueEdits(mock, id, { title: "Bestandsplan (Kollege)" });
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)!.title).toBe("Bestandsplan (Martin)");
    expect(martin.sync.queue.pendingRefs().has(local.id), "wartet weiter").toBe(true);
    expect(taskOf(martin, id)!.graph?.etag, "alter ETag bleibt: das Schreiben prüft gegen ihn (If-Match)").toMatch(/^W\/"v1\b/);
  });

  it("in Planner gelöschte Aufgabe verschwindet erst mit dem vollen Lesen", async () => {
    const { martin, mock } = await team();
    const id = colleagueAssigns(mock, planOf(martin), "Wird gelöscht", MARTIN);
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)?.deleted).toBeUndefined();
    mock.tenant.tasks.delete(id);
    mock.tenant.details.delete(id);
    await martin.sync.pulseNow!();
    // der Puls hat sie gelesen (404), aber nicht gelöscht – er stößt nur den vollen Abgleich an
    expect(taskOf(martin, id)?.deleted).toBeUndefined();
    await martin.sync.syncNow();
    expect(taskOf(martin, id)?.deleted).toBe(true);
  });

  it("mir abgenommen: Zuständige aktualisiert, Aufgabe bleibt (unter Alle)", async () => {
    const { martin, mock } = await team();
    const id = colleagueAssigns(mock, planOf(martin), "Übergabe", MARTIN);
    await martin.sync.pulseNow!();
    colleagueEdits(mock, id, { assignments: { [uidOf(mock, FLORIAN)]: { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" } } });
    await martin.sync.pulseNow!();
    const t = taskOf(martin, id)!;
    expect(t.deleted).toBeUndefined();
    expect(t.assigneeIds).not.toContain(martin.store.getState().me);
  });

  it("ungelesene Bereiche (Mail, Kalender, Kontakte, Chat, Dateien, Projekte) bleiben unverändert", async () => {
    const { martin, mock } = await team();
    const before = martin.store.getState();
    colleagueAssigns(mock, planOf(martin), "Nur Planner", MARTIN);
    await martin.sync.pulseNow!();
    const after = martin.store.getState();
    expect(after.tasks).not.toBe(before.tasks);
    for (const k of ["mails", "events", "contacts", "chat", "channels", "files", "projects", "mailFolders", "notebooks", "pages"] as const) expect(after[k], k).toBe(before[k]);
    expect(after.graph?.lastSync, "gilt nicht als Abgleich").toBe(before.graph?.lastSync);
  });

  it("Aufgabe aus einem Plan ohne Projekt wird nicht angelegt", async () => {
    const { martin, mock } = await team();
    const t = mock.tenant;
    const groupId = t.team!.id;
    t.plans.set("plan-ohne-projekt", { id: "plan-ohne-projekt", title: "Fremder Plan", container: { url: `https://graph.microsoft.com/v1.0/groups/${groupId}`, containerId: groupId, type: "group" }, _v: 1 });
    t.buckets.set("bkt-fremd", { id: "bkt-fremd", name: "Zu erledigen", planId: "plan-ohne-projekt", orderHint: "8585", _v: 1 });
    const id = colleagueAssigns(mock, "plan-ohne-projekt", "Fremde Aufgabe", MARTIN);
    mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)).toBeUndefined();
    expect(mock.requests.filter((r) => r.path === "/$batch" && !isPulseDelta(r)), "nicht einmal gelesen").toEqual([]);
  });

  it("ohne Firmenteam: offene Aufgabe aus einem Projektplan stößt keinen vollen Abgleich an, der die Pläne doch nicht liest (#367)", async () => {
    // e2e hintergrund.spec (#367): nach dem Einlesen der Hauptablage ohne Team las der Puls die mir zugewiesenen Aufgaben
    // der Projektpläne, konnte sie nicht zuordnen und begann einen vollen Abgleich – der ohne Team keine Pläne liest
    const { martin, mock } = await team();
    await martin.change((d) => setTeam(d, null));
    await martin.pull();
    const t = mock.tenant;
    const planId = planOf(martin);
    t.buckets.set("bkt-neu-367", { id: "bkt-neu-367", name: "Neue Spalte", planId, orderHint: "8586", _v: 1 });
    const id = colleagueAssigns(mock, planId, "In neuer Spalte", MARTIN);
    t.tasks.get(id)!.bucketId = "bkt-neu-367";
    mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(martin.sync.status().syncing, "kein voller Abgleich angestoßen").toBeFalsy();
    // nach jedem vollen Abgleich vergleicht der Puls neu (`fastSeen` geleert): vorher wurde daraus eine Schleife aus
    // vollen Abgleichen im Puls-Abstand
    for (let i = 0; i < 3; i += 1) {
      await martin.pull();
      await martin.sync.pulseNow!();
      expect(martin.sync.status().syncing, `Puls nach Abgleich ${i + 1}`).toBeFalsy();
    }
    expect(taskOf(martin, id), "bleibt ungelesen, bis ein Team gewählt ist").toBeUndefined();
  });

  it("Schnellweg während eines vollen Abgleichs: dessen älterer Stand nimmt die eben zugewiesene Aufgabe nicht zurück", async () => {
    const florian = await harness({ user: FLORIAN });
    // Antworten der Planner-Pläne erst zurückgeben, wenn `release` (gelesen ist dann schon: der ältere Stand)
    let hold = false;
    let held: () => void = () => undefined;
    let hit: () => void = () => undefined;
    const reached = new Promise<void>((r) => (hit = r));
    const wrapFetch = (f: typeof fetch): typeof fetch =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await f(input, init);
        if (hold && String(init?.body ?? "").includes("/planner/plans/")) {
          hit();
          await new Promise<void>((r) => (held = r));
        }
        return res;
      }) as typeof fetch;
    const martin = await harness({ mock: florian.mock, user: MARTIN, wrapFetch });
    const mock = florian.mock;
    await martin.sync.pulseNow!();
    hold = true;
    const full = martin.sync.syncNow();
    await reached;
    hold = false;
    const id = colleagueAssigns(mock, planOf(martin), "Mitten im Abgleich", MARTIN);
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)?.title, "Schnellweg übernimmt sofort").toBe("Mitten im Abgleich");
    held();
    await full;
    expect(taskOf(martin, id)?.deleted, "älterer Stand des vollen Abgleichs löscht sie nicht").toBeUndefined();
    // der nächste volle Abgleich liest sie selbst
    await martin.pull();
    expect(taskOf(martin, id)?.deleted).toBeUndefined();
    expect(martin.store.getState().tasks.filter((x) => x.graph?.id === id)).toHaveLength(1);
  });

  it("nur solange ein Fenster sichtbar ist: verborgen keine Pulse, beim Wiedersichtbarwerden sofort einer", async () => {
    let visible = true;
    const shown = new Set<() => void | Promise<void>>();
    const florian = await harness({ user: FLORIAN });
    const martin = await harness({ mock: florian.mock, user: MARTIN, visible: async () => visible, onShown: (l) => (shown.add(l), () => void shown.delete(l)) });
    const mock = florian.mock;
    await martin.sync.pulseNow!();
    // minimiert bzw. nur im Infobereich: weder Planner noch Ablage-Delta
    visible = false;
    const id = colleagueAssigns(mock, planOf(martin), "Beim Hinschauen da", MARTIN);
    mock.clearRequests();
    for (let i = 0; i < 4; i += 1) await martin.sync.pulseNow!();
    expect(mock.requests, "verborgen: keine Anfrage").toEqual([]);
    expect(taskOf(martin, id)).toBeUndefined();
    // wieder sichtbar: gleich ein Puls, ohne auf den Takt zu warten
    visible = true;
    expect(shown.size).toBe(1);
    await Promise.all([...shown].map((l) => l()));
    expect(taskOf(martin, id)?.title).toBe("Beim Hinschauen da");
    expect(mock.requests.some((r) => r.path.includes("/root/delta")), "Ablage-Puls auch").toBe(true);
    martin.sync.stop();
    expect(shown.size, "abgemeldet beim Beenden").toBe(0);
  });

  it("gedrosselt: Pause wie verlangt, kein Dauerfeuer – danach geht es weiter", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const florian = await harness({ user: FLORIAN, now: () => clock });
    const martin = await harness({ mock: florian.mock, user: MARTIN, now: () => clock });
    const mock = florian.mock;
    await martin.sync.pulseNow!();
    const id = colleagueAssigns(mock, planOf(martin), "Nach der Pause", MARTIN);
    mock.inject({ method: "GET", path: /^\/me\/planner\/tasks/, status: 429, retryAfter: 120 });
    mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)).toBeUndefined();
    // während der Pause: keine Anfrage an Planner
    clock += 30_000;
    await martin.sync.pulseNow!();
    clock += 60_000;
    await martin.sync.pulseNow!();
    expect(mock.requests.filter((r) => r.path.startsWith("/me/planner/tasks"))).toHaveLength(1);
    // Lesen der Aufgabe selbst gedrosselt: nichts übernehmen, wieder Pause
    clock += 31_000;
    mock.inject({ method: "GET", path: /^\/planner\/tasks\//, status: 429, retryAfter: 90, times: 2 });
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)).toBeUndefined();
    clock += 30_000;
    mock.clearRequests();
    await martin.sync.pulseNow!();
    expect(mock.requests.filter((r) => r.path.includes("planner")), "Pause gilt auch nach gedrosseltem Lesen").toEqual([]);
    clock += 61_000;
    await martin.sync.pulseNow!();
    expect(taskOf(martin, id)?.title).toBe("Nach der Pause");
  });
});
