// #326: Online geführte Ablage (Handy/Web, ohne Sync), ein Unterordner liefert im `$batch` 403 bzw. 404. Vorher ließ
// `pullFiles` ihn aus und `applyFiles` nahm alles darin als gelöscht: Beim Wiederkommen bekamen in der App angelegte
// Dateien neue lokale IDs, Aufgaben-Anhänge zeigten ins Leere, Favorit und Herkunftsmail waren weg.
// Jetzt: Stand des Ordners bleibt (bis `UNLESBAR_FRIST_MS`); listet der Elternordner ihn nicht mehr, verschwindet er.

import { afterEach, describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { harness } from "./testing";
import { resetThrottle, setThrottleClock } from "./throttle";
import { recentLog } from "../platform/applog";
import { UNLESBAR_FRIST_MS } from "./map";
import { attachFilesToTask } from "../domain/dnd";

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

type H = Awaited<ReturnType<typeof harness>>;

const onlineProjects = (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.graph && r.storage).map((r) => r.id));
const filesOf = (h: H, roots: Set<ID>) =>
  h.store
    .getState()
    .files.filter((f) => roots.has(f.rootId) && f.graph)
    .map((f) => `${f.graph!.id}=${f.id}`)
    .sort();

const UPLOAD_ID = "f-upload-326";

async function setup() {
  const h = await harness({ onlineRoots: onlineProjects });
  await h.pull();
  await h.pull();
  const roots = onlineProjects(h.store.getState());
  const s = h.store.getState();
  const inner = s.files.find((f) => roots.has(f.rootId) && f.kind === "file" && f.parentId && s.files.find((p) => p.id === f.parentId)?.graph);
  expect(inner, "Mock hat eine Ablage mit Unterordnern").toBeTruthy();
  const folder = s.files.find((p) => p.id === inner!.parentId)!;
  const project = s.fileRoots.find((r) => r.id === inner!.rootId)?.projectId;
  const task = s.tasks.find((t) => !t.deleted && t.projectId === project) ?? s.tasks.find((t) => !t.deleted);
  expect(task, "Mock hat eine Aufgabe").toBeTruthy();
  const fileGraphId = inner!.graph!.id;
  // wie ein Upload in der App: lokale ID ohne Bezug zur Graph-ID, Favorit, Herkunftsmail, Aufgaben-Anhang darauf
  h.store.applyExternal((d) => {
    const f = d.files.find((x) => x.graph?.id === fileGraphId)!;
    f.id = UPLOAD_ID;
    f.favorite = true;
    f.sourceMailId = "m-herkunft-326";
  });
  // Anhang wie in der App angeheftet (geht über projekt.json und Planner an die Kollegen)
  await h.change((d) => void attachFilesToTask(d, task!.id, [UPLOAD_ID]));
  await h.pull();
  expect(h.store.getState().tasks.find((t) => t.id === task!.id)!.attachments?.some((a) => a.fileId === UPLOAD_ID), "Anhang steht").toBe(true);
  const before = filesOf(h, roots);
  const children = new RegExp(`/items/${folder.graph!.id}/children`);
  return { h, roots, before, folderGraphId: folder.graph!.id, fileGraphId, taskId: task!.id, children };
}

const keptLine = /\[abgleich\] Dateien: \d+ Unterordner nicht lesbar \(403\/404\), Stand behalten/;

function expectIntact(h: H, fileGraphId: string, taskId: ID) {
  const s = h.store.getState();
  const f = s.files.find((x) => x.graph?.id === fileGraphId);
  expect(f?.id, "gleiche lokale ID").toBe(UPLOAD_ID);
  expect(f?.favorite, "Favorit bleibt").toBe(true);
  expect(f?.sourceMailId, "Herkunftsmail bleibt").toBe("m-herkunft-326");
  const a = s.tasks.find((t) => t.id === taskId)!.attachments!.find((x) => x.name === f?.name || x.fileId === UPLOAD_ID)!;
  expect(s.files.some((x) => x.id === a.fileId), "Aufgaben-Anhang zeigt auf die Datei").toBe(true);
}

describe("Online-Ablage: Unterordner nicht lesbar (403/404) im $batch (#326)", () => {
  it.each([403, 404])("%i in einem Durchgang, im nächsten wieder lesbar: nichts verschwindet, gleiche IDs, Anhang bleibt", async (status) => {
    const { h, roots, before, fileGraphId, taskId, children } = await setup();
    h.mock.inject({ method: "GET", path: children, status, times: 5 });

    await h.pull();
    expect(filesOf(h, roots), "Inhalt des nicht lesbaren Ordners bleibt").toEqual(before);
    expectIntact(h, fileGraphId, taskId);
    const line = recentLog().find((l) => keptLine.test(l));
    expect(line, recentLog().slice(-20).join("\n")).toBeTruthy();
    expect(line).not.toMatch(/\/drives\/|\/items\//);

    h.mock.clearInjections();
    await h.pull();
    expect(filesOf(h, roots), "wieder lesbar: derselbe Stand").toEqual(before);
    expectIntact(h, fileGraphId, taskId);
    const folder = h.store.getState().files.find((f) => f.graph?.id && children.test(`/items/${f.graph.id}/children`));
    expect(folder?.graph?.extra?.unlesbarSeit, "Merkmal wieder weg").toBeUndefined();
  });

  it("dauerhaft gelöscht (Elternordner listet ihn nicht mehr): Ordner samt Inhalt verschwindet", async () => {
    const { h, roots, folderGraphId, fileGraphId } = await setup();
    // Ordner gelöscht: der Elternordner listet ihn nicht mehr, sein eigenes Lesen liefert 404
    h.mock.inject({ method: "GET", path: new RegExp(`/items/${folderGraphId}/children`), status: 404, times: 5 });
    const st = h.store.getState();
    const driveId = st.files.find((f) => f.graph?.id === folderGraphId)!.graph!.extra!.driveId;
    const me = st.people.find((p) => p.id === st.me)!.email;
    const token = h.mock.issueToken(me);
    const auth = `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`;
    const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/drives/${driveId}/items/${folderGraphId}`, { method: "DELETE", headers: { authorization: auth } });
    expect(res.status).toBe(204);
    await h.pull();
    const now = filesOf(h, roots).map((x) => x.split("=")[0]);
    expect(now).not.toContain(folderGraphId);
    expect(now).not.toContain(fileGraphId);
  });

  it("Frist abgelaufen: Inhalt des weiter nicht lesbaren Ordners verschwindet, der Ordner selbst bleibt", async () => {
    const { h, roots, folderGraphId, fileGraphId, children } = await setup();
    h.mock.inject({ method: "GET", path: children, status: 403, times: 50 });
    await h.pull();
    expect(filesOf(h, roots).map((x) => x.split("=")[0])).toContain(fileGraphId);
    // Merkmal zurückdatieren: seit über der Frist nicht lesbar
    h.store.applyExternal((d) => {
      const f = d.files.find((x) => x.graph?.id === folderGraphId)!;
      f.graph!.extra = { ...f.graph!.extra, unlesbarSeit: new Date(Date.now() - UNLESBAR_FRIST_MS - 60_000).toISOString() };
    });
    await h.pull();
    const now = filesOf(h, roots).map((x) => x.split("=")[0]);
    expect(now).toContain(folderGraphId);
    expect(now).not.toContain(fileGraphId);
  });
});
