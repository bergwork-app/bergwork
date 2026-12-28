// #321: Online geführte Ablage (Handy/Web, ohne Sync), eine Teilanfrage im `$batch` gedrosselt (429/503). Vorher übersprang
// `pullFiles` sie still und meldete die Ablage als vollständig gelesen; `applyFiles` nahm alles darin als gelöscht.
// Jetzt: Stand nicht übernommen, Ablage pausiert bis Retry-After, der nächste Takt liest sie ganz neu.

import { afterEach, describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { harness } from "./testing";
import { resetThrottle, setThrottleClock } from "./throttle";
import { recentLog } from "../platform/applog";

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

type H = Awaited<ReturnType<typeof harness>>;

/** Projektablagen mit Unterordnern, online gelesen (wie ein Gerät ohne Sync) */
const onlineProjects = (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.graph && r.storage).map((r) => r.id));
const filesOf = (h: H, roots: Set<ID>) =>
  h.store
    .getState()
    .files.filter((f) => roots.has(f.rootId) && f.graph)
    .map((f) => f.graph!.id)
    .sort();

async function setup() {
  let clock = Date.now();
  setThrottleClock(() => clock);
  const h = await harness({ onlineRoots: onlineProjects, now: () => clock });
  // erster Abgleich: Einrichtung und Ablagen, zweiter: Dateien der Online-Ablagen
  await h.pull();
  await h.pull();
  const roots = onlineProjects(h.store.getState());
  const before = filesOf(h, roots);
  const s = h.store.getState();
  // ein Unterordner mit Inhalt (Datei, deren Elternordner selbst in der Ablage liegt)
  const inner = s.files.find((f) => roots.has(f.rootId) && f.kind === "file" && f.parentId && s.files.find((p) => p.id === f.parentId)?.graph);
  expect(inner, "Mock hat eine Ablage mit Unterordnern").toBeTruthy();
  const folder = s.files.find((p) => p.id === inner!.parentId)!;
  const insideFolder = s.files.filter((f) => f.parentId === folder.id && f.graph).map((f) => f.graph!.id);
  expect(insideFolder.length).toBeGreaterThan(0);
  const children = new RegExp(`/items/${folder.graph!.id}/children`);
  const childReads = (from: number) => h.mock.requests.slice(from).filter((r) => children.test(r.path) || (r.path === "/$batch" && JSON.stringify(r.body ?? "").includes(`/items/${folder.graph!.id}/children`))).length;
  return { h, roots, before, insideFolder, children, childReads, advance: (ms: number) => (clock += ms) };
}

const throttledLine = /\[abgleich\] Dateien: \d+ Teilanfragen gedrosselt, Stand nicht übernommen/;

describe("Online-Ablage: gedrosselte Teilanfrage im $batch (#321)", () => {
  it.each([429, 503])("%i mit Retry-After: keine Datei verschwindet, Pause bis Retry-After, danach vollständig", async (status) => {
    const { h, roots, before, insideFolder, children, childReads, advance } = await setup();
    h.mock.inject({ method: "GET", path: children, status, retryAfter: 120 });

    await h.pull();
    expect(filesOf(h, roots), "Dateien im gedrosselten Ordner gelten nicht als gelöscht").toEqual(before);
    for (const id of insideFolder) expect(filesOf(h, roots)).toContain(id);
    expect(recentLog().some((l) => throttledLine.test(l)), recentLog().slice(-20).join("\n")).toBe(true);
    // Protokoll ohne Namen und Pfade
    const line = recentLog().find((l) => throttledLine.test(l))!;
    expect(line).not.toMatch(/\/drives\/|\/items\//);

    // während Retry-After: die Ablage pausiert, ihr Ordner wird nicht gelesen, nichts verschwindet
    let n = h.mock.requests.length;
    advance(60_000);
    await h.pull();
    expect(childReads(n), "Pause bis Retry-After").toBe(0);
    expect(filesOf(h, roots)).toEqual(before);

    // Retry-After vorbei: der nächste Takt liest neu und der Stand ist vollständig
    advance(70_000);
    n = h.mock.requests.length;
    await h.pull();
    expect(childReads(n), "nach der Pause neu gelesen").toBeGreaterThan(0);
    expect(filesOf(h, roots)).toEqual(before);
  });

  it.each([429, 503])("%i ohne Retry-After, auch beim Nachholen gedrosselt: nichts verschwindet, der nächste Takt liest vollständig", async (status) => {
    const { h, roots, before, insideFolder, children, childReads } = await setup();
    // Teilanfrage und alle Wiederholungen gedrosselt (anhaltende Drosselung)
    h.mock.inject({ method: "GET", path: children, status, retryAfter: 0, times: 20 });

    await h.pull();
    expect(filesOf(h, roots), "Dateien im gedrosselten Ordner gelten nicht als gelöscht").toEqual(before);
    for (const id of insideFolder) expect(filesOf(h, roots)).toContain(id);
    expect(recentLog().some((l) => throttledLine.test(l)), recentLog().slice(-20).join("\n")).toBe(true);

    h.mock.clearInjections();
    const n = h.mock.requests.length;
    await h.pull();
    expect(childReads(n), "ohne Retry-After liest der nächste Takt gleich neu").toBeGreaterThan(0);
    expect(filesOf(h, roots)).toEqual(before);
  });
});
