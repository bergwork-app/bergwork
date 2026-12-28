// Kanal sichtbar (Rückmeldung 24.11.2026: ein neuer Projekt-Chat eines Teammitglieds erscheint auf dem anderen Gerät
// nicht, dort steht noch „Chat anlegen“ – später erschien er doch). Zwei Personen am
// selben Mock-Mandanten: Martin legt den Projektkanal an, Florian gleicht ab. Gemessen in Abgleichen (je 60 s).
// Ursache: `channel.create` merkte die Kanal-ID nur auf dem eigenen Gerät, projekt.json bekam sie nie (`m365.channelId`).
// Andere fanden den Kanal nur über den gleichen Namen – nie bei Ordner-Projekten und nie, wenn der Kanalname vom
// Projektnamen abweicht (Teams verbietet z. B. „&“).

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { Project, State } from "../domain/types";
import { createProjectChannel } from "../domain/workspace";
import { channelByName, projectChannel, projectChannelSource } from "../domain/chat";
import { projectTitle } from "../domain/selectors";
import { dumpRequests, harness } from "./testing";
import { jsonFiles } from "./bestand-fixture";
import { b64, unb64 } from "./mock/store";
import { m365HealOp } from "./m365-heal";
import { addTask } from "../domain/tasks";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
afterAll(() => dumpRequests());

async function team() {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  return { florian, martin };
}

/** Wie viele Abgleiche, bis B den Kanal am Projekt sieht (null = nicht nach `max`) */
async function pullsUntilVisible(h: H, projectId: string, max = 3): Promise<number | null> {
  for (let i = 1; i <= max; i += 1) {
    await h.pull();
    await flushAll(h);
    if (projectChannel(h.store.getState(), projectId)?.graph) return i;
  }
  return null;
}

/** m365 aus projekt.json des Projekts im Mock (undefined = keine Datei) */
function m365Of(h: H, projectId: string): Record<string, unknown> | undefined {
  for (const f of Object.values(jsonFiles(h.mock.tenant))) {
    const doc = JSON.parse(f.text) as { id?: string; m365?: Record<string, unknown> };
    if (doc.id === projectId && doc.m365) return doc.m365;
  }
  return undefined;
}

/** projekt.json des Projekts im Mock ändern (wie ein anderes Gerät bzw. eine ältere App) */
function editProjectJson(h: H, projectId: string, fn: (doc: Record<string, any>) => void) {
  type Item = { name: string; content?: string; version: number; lastModifiedDateTime?: string };
  for (const d of (h.mock.tenant as unknown as { drives: Map<string, { items: Map<string, Item> }> }).drives.values())
    for (const it of d.items.values()) {
      if (it.name !== "projekt.json" || !it.content) continue;
      const doc = JSON.parse(unb64(it.content)) as Record<string, any>;
      if (doc.id !== projectId) continue;
      fn(doc);
      it.content = b64(JSON.stringify(doc, null, 2));
      it.version += 1;
      it.lastModifiedDateTime = new Date().toISOString();
      return;
    }
  throw new Error(`projekt.json von ${projectId} fehlt`);
}

/** Projekt mit projekt.json, dessen Kanalname vom Projektnamen abweicht („&“ verbietet Teams) – bei beiden gelesen */
async function ampersandProject(florian: H, martin: H): Promise<Project> {
  const p = folderProject(martin.store.getState());
  await martin.change((d) => {
    const x = d.projects.find((y) => y.id === p.id)!;
    x.name = `${x.name} & Co`;
    x.ownerId = d.me;
  });
  await flushAll(martin);
  await florian.pull();
  return martin.store.getState().projects.find((x) => x.id === p.id)!;
}
const teamChannels = (h: H) => [...((h.mock.tenant.team as unknown as { channels: Map<string, { id: string; displayName: string; description?: string }> }).channels.values())];

const folderProject = (s: State): Project => s.projects.find((p) => p.folderOnly && !p.archived && !projectChannel(s, p.id))!;

async function measure(label: string, prepare: (florian: H, martin: H) => Promise<Project>) {
  const { florian, martin } = await team();
  const p = await prepare(florian, martin);
  await martin.change((d) => void createProjectChannel(d, p.id));
  await flushAll(martin);
  const gid = projectChannel(martin.store.getState(), p.id)?.graph?.id;
  expect(gid, "Kanal bei Martin angelegt").toBeTruthy();
  const stored = m365Of(martin, p.id)?.channelId;
  const n = await pullsUntilVisible(florian, p.id);
  console.log(`MESSUNG ${label}: projekt.json m365.channelId ${stored === gid ? "gesetzt" : `fehlt (${String(stored)})`}, Abgleiche bis Florian ihn sieht: ${n ?? "nie (3 versucht)"}`);
  return { florian, martin, p, gid, stored, n };
}

describe("Martin legt den Projektkanal an, Florian sieht ihn nach dem nächsten Abgleich", () => {
  it("Ordner-Projekt", async () => {
    const r = await measure("Ordner-Projekt", async (florian) => folderProject(florian.store.getState()));
    expect(r.stored).toBe(r.gid);
    expect(r.n).toBe(1);
  });

  it("Projekt mit projekt.json (Leitung gesetzt), ohne Kanal", async () => {
    const r = await measure("projekt.json", async (florian, martin) => {
      const p = folderProject(martin.store.getState());
      await martin.change((d) => void (d.projects.find((x) => x.id === p.id)!.ownerId = d.me));
      await flushAll(martin);
      await florian.pull();
      expect(m365Of(martin, p.id)).toBeDefined();
      return p;
    });
    expect(r.stored).toBe(r.gid);
    expect(r.n).toBe(1);
  });

  it("Projekt mit projekt.json, Name mit „&“ (Kanalname weicht ab)", async () => {
    const r = await measure("projekt.json, Name mit &", ampersandProject);
    expect(r.stored).toBe(r.gid);
    expect(r.n).toBe(1);
  });
});

describe("Heilung: Verweis kennt nur ein Gerät (angelegt bis 0.1.20)", () => {
  it("Martin' Gerät trägt die Kanal-ID nach, Florian sieht den Kanal beim nächsten Abgleich", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), p.id)!.graph!.id;
    // so stand es nach 0.1.20 in Microsoft 365: Kanal da, projekt.json ohne Verweis
    editProjectJson(martin, p.id, (doc) => void delete doc.m365.channelId);
    // Martin' Gerät (kennt den Kanal) trägt ihn nach; ältere Kollegen-Fassungen sehen ihn dann über projekt.json
    await martin.pull();
    await flushAll(martin);
    expect(m365Of(martin, p.id)?.channelId).toBe(gid);
    await florian.pull();
    await flushAll(florian);
    expect(projectChannel(florian.store.getState(), p.id)?.graph?.id).toBe(gid);
    expect(projectChannelSource(florian.store.getState(), p.id)).toBe("stored");
    // kein zweiter Nachtrag, kein zweiter Kanal
    await martin.pull();
    expect(martin.sync.queue.ops.filter((o) => o.key.endsWith(":m365"))).toEqual([]);
    expect(teamChannels(martin).filter((c) => c.id === gid)).toHaveLength(1);
    expect(martin.mock.violations ?? []).toEqual([]);
  });

  it("bewusste Wahl „none“ bleibt, ein Name-Treffer wird nicht festgeschrieben", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    editProjectJson(martin, p.id, (doc) => void (doc.m365.channelId = "none"));
    await martin.pull();
    await flushAll(martin);
    expect(m365Of(martin, p.id)?.channelId).toBe("none");
    // Projekt mit gleichnamigem Kanal: Ableitung über den Namen, kein Nachtrag
    const q = folderProject(martin.store.getState());
    await martin.change((d) => void (d.projects.find((x) => x.id === q.id)!.ownerId = d.me));
    await flushAll(martin);
    await florian.pull();
    await florian.change((d) => void createProjectChannel(d, q.id));
    await flushAll(florian);
    editProjectJson(florian, q.id, (doc) => void delete doc.m365.channelId);
    await martin.pull();
    await flushAll(martin);
    expect(projectChannel(martin.store.getState(), q.id)?.graph).toBeTruthy();
    expect(m365Of(martin, q.id)?.channelId).toBeUndefined();
  });

  it("Nachtrag überschreibt keinen fremden Wert und lässt Unbekanntes stehen", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    editProjectJson(martin, p.id, (doc) => {
      doc.m365.channelId = "19:fremd@thread.tacv2";
      doc.m365.outlookFolders = { "kollege@firma.example": "AAMkFremd" };
      doc.zukunft = { von: "0.1.30" };
    });
    martin.sync.queue.enqueue([m365HealOp(p.id, { channelId: "19:meins@thread.tacv2", "outlook:ich@firma.example": "AAMkMeins", notebookId: "1-nb" })]);
    await flushAll(martin);
    const m = m365Of(martin, p.id)!;
    expect(m.channelId).toBe("19:fremd@thread.tacv2");
    expect(m.notebookId).toBe("1-nb");
    expect(m.outlookFolders).toEqual({ "kollege@firma.example": "AAMkFremd", "ich@firma.example": "AAMkMeins" });
    let zukunft: unknown;
    editProjectJson(martin, p.id, (doc) => void (zukunft = doc.zukunft));
    expect(zukunft).toEqual({ von: "0.1.30" });
  });
});

describe("Doppel-Schutz: „Kanal anlegen“ erzeugt nie einen zweiten Kanal", () => {
  it("Florian hat Martin' Kanal noch nicht gelesen und legt auch an: derselbe Kanal", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), p.id)!.graph!.id;
    const before = teamChannels(martin).length;
    await florian.change((d) => void createProjectChannel(d, p.id));
    await flushAll(florian);
    expect(teamChannels(florian).length).toBe(before);
    expect(projectChannel(florian.store.getState(), p.id)?.graph?.id).toBe(gid);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("in Teams umbenannter Kanal: über die Beschreibung „Projekt …“ übernommen", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), p.id)!.graph!.id;
    const ch = teamChannels(martin).find((c) => c.id === gid)!;
    ch.displayName = "Baustelle umbenannt";
    const before = teamChannels(martin).length;
    await florian.change((d) => void createProjectChannel(d, p.id));
    await flushAll(florian);
    expect(teamChannels(florian).length).toBe(before);
    expect(projectChannel(florian.store.getState(), p.id)?.graph?.id).toBe(gid);
  });
});

describe("Leseseite: Chat-Reiter öffnen prüft gleich", () => {
  it("Florian öffnet den Chat-Reiter: Martin' Kanal ist da, ohne auf den nächsten Abgleich zu warten", async () => {
    const { florian, martin } = await team();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), p.id)!.graph!.id;
    expect(projectChannel(florian.store.getState(), p.id)).toBeUndefined();
    const before = florian.mock.allRequests().length;
    await florian.sync.checkProject(p.id);
    expect(projectChannel(florian.store.getState(), p.id)?.graph?.id).toBe(gid);
    // gezielt: Kanalliste und projekt.json, kein voller Abgleich
    expect(florian.mock.allRequests().length - before).toBeLessThanOrEqual(3);
    console.log(`MESSUNG nachher: Chat-Reiter geöffnet → Kanal sichtbar nach ${florian.mock.allRequests().length - before} Anfragen, 0 Abgleichen`);
    // gedrosselt: gleich noch einmal fragt nicht erneut
    const again = florian.mock.allRequests().length;
    await florian.sync.checkProject(p.id);
    expect(florian.mock.allRequests().length).toBe(again);
  });

  it("Ordner-Projekt mit gleichnamigem Kanal (in Teams angelegt): gefunden als Vorschlag, nicht zugeordnet, nichts gespeichert", async () => {
    const { florian } = await team();
    const fp = folderProject(florian.store.getState());
    const label = projectTitle(fp, florian.store.getState());
    const channels = (florian.mock.tenant.team as unknown as { channels: Map<string, Record<string, unknown>> }).channels;
    channels.set("19:handangelegt@thread.tacv2", { id: "19:handangelegt@thread.tacv2", displayName: label, description: "", membershipType: "standard", messages: new Map() });
    await florian.sync.checkProject(fp.id);
    const s = florian.store.getState();
    // nie still zugeordnet (graph/ableitungen.test.ts), aber gefunden: der Chat-Reiter schlägt ihn vor
    expect(channelByName(s, label)?.graph?.id).toBe("19:handangelegt@thread.tacv2");
    expect(projectChannel(s, fp.id)).toBeUndefined();
    expect(s.projects.find((x) => x.id === fp.id)?.folderOnly).toBe(true);
    await florian.pull();
    await flushAll(florian);
    expect(m365Of(florian, fp.id)).toBeUndefined();
    expect(projectChannel(florian.store.getState(), fp.id)).toBeUndefined();
  });
});

/** Teams listet neue Kanäle verzögert (Büro-Tag BT10): Listen dieses Geräts ohne die Kanäle in `hidden` (auch in $batch) */
function laggingLists(hidden: Set<string>) {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === "object" && hidden.has(String((x as { id?: unknown }).id)))).map(strip);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]));
    return v;
  };
  return (f: typeof fetch) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await f(input, init);
      if (!hidden.size || !(res.headers.get("content-type") ?? "").includes("json")) return res;
      const body = (await res.json().catch(() => null)) as unknown;
      // Einzelabruf (kein `value`) bleibt: über die ID liefert Teams den Kanal sofort
      return new Response(JSON.stringify(body && typeof body === "object" && ("value" in body || "responses" in body) ? strip(body) : body), { status: res.status, headers: res.headers });
    }) as typeof fetch;
}

describe("Büro-Tag BT10: Teams listet Martin' Kanal verzögert", () => {
  async function lagTeam() {
    const hidden = new Set<string>();
    const martin = await harness({ user: MARTIN });
    const florian = await harness({ mock: martin.mock, user: FLORIAN, wrapFetch: laggingLists(hidden) });
    return { florian, martin, hidden };
  }
  const projectChannels = (h: H, id: string) => h.store.getState().channels.filter((c) => c.kind === "channel" && c.projectId === id);

  it("Ordner-Projekt: Florian sieht den Kanal nach einem Abgleich über projekt.json und die ID, kein „Kanal anlegen“", async () => {
    const { florian, martin, hidden } = await lagTeam();
    const fp = folderProject(martin.store.getState());
    await martin.change((d) => void createProjectChannel(d, fp.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), fp.id)!.graph!.id;
    hidden.add(gid);
    await florian.pull();
    await flushAll(florian);
    expect(projectChannel(florian.store.getState(), fp.id)?.graph?.id).toBe(gid);
    // gezielte Prüfung beim Öffnen des Chat-Reiters findet ihn ebenso
    expect(projectChannels(florian, fp.id).map((c) => c.graph?.id)).toEqual([gid]);
    // nächster Abgleich (Liste weiter ohne ihn): bleibt, flackert nicht weg
    await florian.pull();
    expect(projectChannels(florian, fp.id).map((c) => c.graph?.id)).toEqual([gid]);
  });

  it("Florian klickt „Kanal anlegen“, bevor er Martin' projekt.json gelesen hat: übernimmt den Kanal über die ID, kein POST, kein Geister-Kanal", async () => {
    const { florian, martin, hidden } = await lagTeam();
    const fp = folderProject(martin.store.getState());
    await martin.change((d) => void createProjectChannel(d, fp.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), fp.id)!.graph!.id;
    hidden.add(gid);
    const before = teamChannels(martin).length;
    const posts = () => florian.mock.allRequests().filter((r) => r.method === "POST" && /\/teams\/[^/]+\/channels$/.test(r.path.split("?")[0]!)).length;
    const p0 = posts();
    await florian.change((d) => void createProjectChannel(d, fp.id));
    await flushAll(florian);
    expect(posts()).toBe(p0);
    expect(teamChannels(martin).length).toBe(before);
    expect(projectChannels(florian, fp.id).map((c) => c.graph?.id)).toEqual([gid]);
    await florian.pull();
    await flushAll(florian);
    expect(projectChannels(florian, fp.id).map((c) => c.graph?.id)).toEqual([gid]);
    expect(florian.sync.queue.ops.filter((o) => o.kind === "channel.create")).toEqual([]);
    expect(florian.store.getState().sync.some((e) => /abgelehnt/i.test(e.text))).toBe(false);
  });

  it("Name schon vergeben, Teams zeigt ihn noch nicht, projekt.json kennt ihn nicht: wartet statt „abgelehnt“, übernimmt danach – ein Kanal", async () => {
    const { florian, martin, hidden } = await lagTeam();
    const p = await ampersandProject(florian, martin);
    await martin.change((d) => void createProjectChannel(d, p.id));
    await flushAll(martin);
    const gid = projectChannel(martin.store.getState(), p.id)!.graph!.id;
    // ältere Fassung: Verweis nicht in projekt.json
    editProjectJson(martin, p.id, (doc) => void delete doc.m365.channelId);
    hidden.add(gid);
    const before = teamChannels(martin).length;
    await florian.change((d) => void createProjectChannel(d, p.id));
    for (const o of florian.sync.queue.ops) o.nextAt = 0;
    await florian.sync.flush();
    const waiting = florian.sync.queue.ops.find((o) => o.kind === "channel.create");
    expect(waiting, "wartet, nicht verworfen").toBeTruthy();
    expect(String(waiting!.error ?? "")).toMatch(/schon/);
    hidden.clear();
    await flushAll(florian);
    await florian.pull();
    await flushAll(florian);
    expect(projectChannels(florian, p.id).map((c) => c.graph?.id)).toEqual([gid]);
    expect(teamChannels(martin).length).toBe(before);
  });
});

describe("Büro-Tag BT12: ein 0.1.19-Gerät schreibt projekt.json ohne den neuen Plan zurück", () => {
  it("planId kommt nach jedem Zurückschreiben wieder hinein", async () => {
    const { florian } = await team();
    const fp = folderProject(florian.store.getState());
    await florian.change((d) => void addTask(d, { projectId: fp.id, title: "Plan anlegen lassen" }));
    await flushAll(florian);
    const planId = florian.store.getState().projects.find((x) => x.id === fp.id)!.graph!.extra!.planId!;
    expect(planId).toBeTruthy();
    await florian.pull();
    await flushAll(florian);
    expect(m365Of(florian, fp.id)?.planId).toBe(planId);
    for (let round = 1; round <= 2; round += 1) {
      editProjectJson(florian, fp.id, (doc) => {
        delete doc.m365.planId;
        delete doc.statuses;
        delete doc.tasks;
      });
      await florian.pull();
      await flushAll(florian);
      await florian.pull();
      await flushAll(florian);
      expect(m365Of(florian, fp.id)?.planId, `Runde ${round}`).toBe(planId);
    }
    expect([...florian.mock.tenant.plans.values()].filter((x) => x.title === projectTitle(fp, florian.store.getState()))).toHaveLength(1);
    expect(florian.mock.violations ?? []).toEqual([]);
  });
});
