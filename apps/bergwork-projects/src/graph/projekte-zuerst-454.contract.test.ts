import { afterEach, expect, it, vi } from "vitest";
import { memoryKv } from "./auth";
import { ALL_WORK, capabilitiesOf } from "./capabilities";
import { setupToDoc } from "./docs";
import { createGraphHttp } from "./http";
import { applySnapshot, emptyState } from "./map";
import { createMockGraph, type MockGraph } from "./mock/server";
import { b64, drivePath, putFile } from "./mock/store";
import { getSyncProgress } from "./progress";
import { createPullMemo, pullAll } from "./pull";
import { pullContext } from "./sync";
import { resetThrottle } from "./throttle";

afterEach(() => {
  vi.useRealTimers();
  resetThrottle();
});

// Zwei unabhängige Leser desselben Mandanten, derselbe Zeitpunkt und leere Speicher.
// Der Vergleichslauf simuliert ein schon abgeglichenes Konto ohne Projekte.
async function lesen(mock: MockGraph, erster: boolean, pause = false) {
  mock.clearRequests();
  const token = mock.issueToken();
  const bereiche: string[] = [];
  let offen = 0, spitze = 0;
  const t = createGraphHttp({
    baseUrl: "https://graph.microsoft.com/v1.0", getToken: async () => token,
    fetch: async (input, init) => {
      const { area, step } = getSyncProgress();
      const name = area ?? step ?? "";
      if (bereiche.at(-1) !== name) bereiche.push(name);
      spitze = Math.max(spitze, ++offen);
      try { return await mock.fetch(input, init); } finally { offen--; }
    },
  });
  const caps = mock.tenant.personal ? capabilitiesOf(mock.account()) : ALL_WORK;
  const s = emptyState();
  if (!erster) s.graph = { pending: 0, lastSync: new Date().toISOString() };
  const ctx = pullContext(s, caps);
  if (!mock.tenant.personal) {
    // Einrichtung direkt an der Hauptablage, so werden auch Beitritte und Löschungen geprüft.
    const d = [...mock.tenant.drives.values()].find((x) => x.webUrl === mock.seed.state.setup!.projectsStorage.url)!;
    const dir = drivePath(d, d.rootId, ".bergwork", true)!;
    if (!drivePath(d, dir.id, "einrichtung.json")) {
      const doc = setupToDoc(mock.seed.state)!;
      doc.setup.teamId = mock.tenant.team!.id;
      putFile(d, dir.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
    }
    ctx.joinedSetup = { anchor: d.id + "/" + d.rootId, at: new Date().toISOString() };
  }
  const memo = createPullMemo();
  if (pause) memo.pauses!.set("projectsDrive", { until: Date.now() + 60000, fails: 1, fail: { status: 403 } });
  const snap = await pullAll(t, { ...ctx, memo, notes: false }, memoryKv());
  expect(s.projects).toHaveLength(0);
  const state = emptyState();
  const result = applySnapshot(state, snap, { personal: caps.account === "personal" });
  // Auch den Inhalt der Batches vergleichen, nicht nur deren Anzahl.
  const anfragen = mock.requests.flatMap((r) => {
    const teile = (r.body as { requests?: { method: string; url: string }[] } | null)?.requests;
    return [r.method + " " + r.path, ...(teile ?? []).map((q) => q.method + " " + q.url)];
  }).sort();
  return { state, result, snap, anfragen, bereiche, spitze };
}

for (const kind of ["work", "personal"] as const) {
  it(`${kind}: zuerst Projekte, dieselben Anfragen und derselbe vollständige Stand`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const mock = createMockGraph({ kind });
    const alt = await lesen(mock, false);
    const neu = await lesen(mock, true);
    expect(alt.bereiche.indexOf("projectsDrive")).toBeGreaterThan(alt.bereiche.indexOf("mail"));
    expect(neu.bereiche).toContain("projectsDrive");
    const vorher = neu.bereiche.slice(0, neu.bereiche.indexOf("projectsDrive"));
    expect(vorher).toEqual(expect.arrayContaining(["personal", "setup"]));
    if (kind === "work") expect(vorher).toEqual(expect.arrayContaining(["team", "projectDeletions"]));
    // Nur der Ort des Ordnerabrufs wechselt, auch bei optionalen Bereichen.
    const rest = (liste: string[]) => liste.filter((name) => name !== "projectsDrive");
    expect(rest(neu.bereiche)).toEqual(rest(alt.bereiche));
    expect(neu.spitze).toBe(alt.spitze);
    expect(neu.anfragen).toEqual(alt.anfragen);
    expect(neu.snap).toStrictEqual(alt.snap);
    expect(neu.result).toStrictEqual(alt.result);
    expect(neu.state).toStrictEqual(alt.state);
    const s = neu.state;
    expect(s.projects.length).toBeGreaterThan(0);
    expect(s.tasks.some((t) => t.projectId && s.projects.some((p) => p.id === t.projectId))).toBe(true);
    expect(s.mailFolders.some((f) => f.projectId && s.projects.some((p) => p.id === f.projectId && p.outlookFolderIds.includes(f.id)))).toBe(true);
    if (kind === "work") {
      expect(s.projects.some((p) => p.teamsChannelId && s.channels.some((c) => c.id === p.teamsChannelId && c.projectId === p.id))).toBe(true);
      expect(neu.snap.plannerRead).toBe("ok");
      expect(s.projects.some((p) => p.graph?.extra?.planId && s.tasks.some((t) => t.projectId === p.id))).toBe(true);
    }
    for (const name of ["mail", "calendar", "contacts", ...(kind === "work" ? ["sharedMailbox", "channels", "teamMembers", "planner", "chats"] : ["todo"])]) {
      expect(neu.bereiche.indexOf(name), name).toBeGreaterThan(neu.bereiche.indexOf("projectsDrive"));
    }
  });
}

it("vorhandene Projekte behalten auch ohne Abgleichdatum die übliche Reihenfolge", () => {
  const s = emptyState();
  s.projects = createMockGraph().seed.state.projects;
  expect(s.projects.length).toBeGreaterThan(0);
  expect(pullContext(s, ALL_WORK).projectsFirst).toBe(false);
});

it("die Pause der Projektordner gilt auch beim ersten Abgleich und lässt andere Bereiche weiterlaufen", async () => {
  const { snap, bereiche } = await lesen(createMockGraph(), true, true);
  expect(snap.projectsDrive).toBeUndefined();
  expect(snap.limited).toContain("projectsDrive");
  expect(bereiche).not.toContain("projectsDrive");
  expect(snap.mailboxes.length).toBeGreaterThan(0);
  expect(snap.plannerRead).toBe("ok");
});
