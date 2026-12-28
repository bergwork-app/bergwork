// Vertragstest „Links über Geräte und Personen“ (Rückmeldung 24.11.2026 im Büro: Links auf tauri.localhost sind nicht immer anklickbar und funktionieren möglicherweise nicht zwischen mehreren Nutzern, docs/LINKS.md). Zwei Personen am
// selben Mock-Mandanten: Florian (Konto Tobias) kopiert den Link, Martin (Konto Alex) öffnet ihn – es muss dasselbe
// Objekt sein, obwohl beide Geräte eigene lokale IDs haben. Alte Links (`http://tauri.localhost/#/…`) treffen, was
// sich treffen lässt, und sagen sonst ehrlich, dass sie nur auf dem Gerät des Absenders gelten.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { sendChat } from "../domain/chat";
import { objectLinkFor, parseObjectLink, shareLink, type LinkKind } from "../domain/object-link";
import { resolveAnyLink } from "../domain/object-link-resolve";
import type { ID, State } from "../domain/types";
import { dumpRequests, harness, type Harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { b64, drivePath, putFile } from "./mock/store";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";
const CHANNEL_PROJECT = "p-sonnenhain";

afterAll(() => dumpRequests());

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

async function team(opts: { online?: boolean } = {}) {
  const mock = createMockGraph({});
  mock.tenant.deliverInvites = true;
  const onlineRoots = opts.online ? (s: State) => new Set(s.fileRoots.map((r) => r.id)) : undefined;
  // Termin mit Martin als Teilnehmer: Florian hat ausdrücklich gesendet (Außenwirkung, domain/aussen.ts)
  const florian = await harness({ mock, user: FLORIAN, onlineRoots, aussen: "send" });
  const martin = await harness({ mock, user: MARTIN, onlineRoots });
  return { florian, martin, mock };
}

/** Florian kopiert den Link (wie „Link kopieren“), Martin öffnet ihn: lokale ID bei Martin */
function copyAndOpen(from: Harness, to: Harness, kind: LinkKind, id: ID): { link: string; target: ReturnType<typeof resolveAnyLink> } {
  const l = objectLinkFor(from.store.getState(), kind, id);
  expect(l, `Link für ${kind}`).not.toBeNull();
  const link = shareLink(l!);
  return { link, target: resolveAnyLink(to.store.getState(), link) };
}

/** Der Link trägt keine lokalen IDs und keine Adresse dieses Geräts */
function portable(link: string, ...localIds: string[]) {
  expect(link).toMatch(/^bergwork:\/\/o\/[a-z]+\?/);
  expect(link).not.toMatch(/tauri|localhost|127\.0\.0\.1|[A-Z]:\\|\/Users\/|\/home\//i);
  for (const id of localIds) expect(link, `lokale ID ${id}`).not.toContain(encodeURIComponent(id));
  expect(parseObjectLink(link)).not.toBeNull();
}

describe("Links: Florian kopiert, Martin öffnet dasselbe Objekt", () => {
  it("Aufgabe, in berg:work angelegt (lokale Zufalls-ID): über die Planner-ID; der alte Link trifft nur bei Florian", async () => {
    const { florian, martin } = await team();
    await florian.change((d) => void addTask(d, { projectId: P, title: "Link-Test Absteckung", assigneeIds: [d.me] }));
    await flushAll(florian);
    const t = florian.store.getState().tasks.find((x) => x.title === "Link-Test Absteckung")!;
    expect(t.graph?.id, "in Planner angelegt").toBeTruthy();
    await martin.pull();
    const { link, target } = copyAndOpen(florian, martin, "task", t.id);
    portable(link, t.id);
    const mine = martin.store.getState().tasks.find((x) => x.id === target!.target.id)!;
    expect(mine.graph?.id).toBe(t.graph!.id);
    expect(mine.title).toBe("Link-Test Absteckung");
    expect(mine.id, "Martin hat eine andere lokale ID").not.toBe(t.id);
    expect(target!.target.projectId).toBe(P);

    // alter Link (0.1.21 und älter, Windows): bei Florian dasselbe Objekt, bei Martin nur das Projekt – mit Hinweis
    const old = `http://tauri.localhost/#/project/${P}/tasks?item=${t.id}`;
    expect(resolveAnyLink(florian.store.getState(), old)!.target.id).toBe(t.id);
    const elsewhere = resolveAnyLink(martin.store.getState(), old)!;
    expect(elsewhere.link).toBeNull();
    expect(elsewhere.target).toMatchObject({ id: null, projectId: P, kind: "task" });
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("Aufgabe aus Planner (lokale ID = Hash der Planner-ID): auch der alte Link trifft bei Martin", async () => {
    const { florian, martin } = await team();
    await florian.change((d) => void addTask(d, { projectId: P, title: "Aus Planner", assigneeIds: [d.me] }));
    await flushAll(florian);
    await martin.pull();
    const gid = florian.store.getState().tasks.find((x) => x.title === "Aus Planner")!.graph!.id;
    const theirs = martin.store.getState().tasks.find((x) => x.graph?.id === gid)!;
    // Martin kopierte früher den Link seiner Fassung (t-<Hash>); bei Florian heißt dieselbe Aufgabe anders (task-…)
    const old = `tauri://localhost/#/project/${P}/tasks?item=${theirs.id}`;
    const hit = resolveAnyLink(florian.store.getState(), old)!;
    expect(florian.store.getState().tasks.find((x) => x.id === hit.target.id)?.graph?.id).toBe(gid);
  }, 60_000);

  it("Mail in beiden Postfächern (je Postfach eigene Graph-ID und Unterhaltung): über die internetMessageId", async () => {
    const { florian, martin, mock } = await team();
    const imid = "<links-0122-angebot@example.org>";
    for (const to of [FLORIAN, MARTIN]) mock.receive(to.toLowerCase(), { subject: "Angebot Uferbogen", from: "bauherr@example.org", internetMessageId: imid, to: [FLORIAN, MARTIN] });
    await florian.pull();
    await martin.pull();
    const fm = florian.store.getState().mails.find((m) => m.internetMessageId === imid)!;
    const mm = martin.store.getState().mails.find((m) => m.internetMessageId === imid)!;
    expect(fm.graph!.id).not.toBe(mm.graph!.id);
    const { link, target } = copyAndOpen(florian, martin, "mail", fm.conversationId);
    portable(link, fm.id, fm.conversationId);
    expect(target!.target.id).toBe(mm.conversationId);
  }, 60_000);

  it("Termin mit Martin als Teilnehmer (je Kalender eigene Graph-ID): über die iCalUId", async () => {
    const { florian, martin } = await team();
    const start = new Date(Date.now() + 86_400_000);
    start.setHours(9, 0, 0, 0);
    const end = new Date(start.getTime() + 3_600_000);
    await florian.change((d) => {
      const alex = d.people.find((p) => p.email.toLowerCase() === MARTIN.toLowerCase())!;
      d.events.push({ id: "ev-link", ownerId: d.me, title: "Baubesprechung Link", start: start.toISOString(), end: end.toISOString(), attendeeIds: [alex.id] });
    });
    await flushAll(florian);
    await martin.pull();
    const fe = florian.store.getState().events.find((e) => e.title === "Baubesprechung Link")!;
    const me = martin.store.getState().events.find((e) => e.title === "Baubesprechung Link")!;
    expect(fe.linkKey).toBeTruthy();
    expect(me.id).not.toBe(fe.id);
    const { link, target } = copyAndOpen(florian, martin, "event", fe.id);
    portable(link, fe.id);
    expect(target!.target.id).toBe(me.id);
  }, 60_000);

  it("Projekt, Kanal-Nachricht und Datei im Projektordner", async () => {
    const { florian, martin, mock } = await team({ online: true });
    // Projekt (Kennung aus projekt.json bzw. Ordner in Microsoft 365)
    const project = copyAndOpen(florian, martin, "project", P);
    portable(project.link);
    expect(project.target!.target.projectId).toBe(P);

    // Nachricht im Projektkanal
    const ch = florian.store.getState().channels.find((c) => c.projectId === CHANNEL_PROJECT && c.graph)!;
    let msgId: ID | null = null;
    await florian.change((d) => void (msgId = sendChat(d, ch.id, "Absteckung morgen 7 Uhr")));
    await flushAll(florian);
    await martin.pull();
    const sent = florian.store.getState().chat.find((m) => m.id === msgId)!;
    expect(sent.graph?.id).toBeTruthy();
    const chat = copyAndOpen(florian, martin, "chat", sent.id);
    portable(chat.link, sent.id, ch.id);
    const theirs = martin.store.getState().chat.find((m) => m.id === chat.target!.target.id)!;
    expect(theirs.graph?.id).toBe(sent.graph!.id);
    expect(chat.target!.target.projectId).toBe(CHANNEL_PROJECT);

    // Datei im Projektordner (Bibliothek der Firmen-Site)
    const p = florian.store.getState().projects.find((x) => x.id === P)!;
    const drive = mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
    const folder = drive.items.get(p.graph!.extra!.folderId!)!;
    const plans = drivePath(drive, folder.id, "Pläne", true)!;
    const item = putFile(drive, plans.id, "Lageplan Link.pdf", b64("%PDF lageplan"), "application/pdf");
    await florian.pull();
    await martin.pull();
    const ff = florian.store.getState().files.find((f) => f.graph?.id === item.id);
    if (ff) {
      const file = copyAndOpen(florian, martin, "file", ff.id);
      portable(file.link, ff.id);
      const mf = martin.store.getState().files.find((f) => f.id === file.target!.target.id);
      expect(mf?.graph?.id).toBe(item.id);
    } else {
      // Dateien liest dieser Aufbau nicht über Graph: dann zählt der Pfad im Projektordner (gleich für alle)
      const l = { kind: "file" as const, p: P, r: "Pläne/Lageplan Link.pdf" };
      expect(resolveAnyLink(martin.store.getState(), shareLink(l))!.target.projectId).toBe(P);
    }
    expect(mock.violations ?? []).toEqual([]);
  }, 90_000);
});
