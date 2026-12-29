// Termin mit Projekt gelöscht, das Löschen aber zurückgenommen (#441): Die Zuordnung fürs Team bleibt, auch auf dem
// zweiten Gerät. Gelöst wird sie erst, wenn das Löschen in Outlook angekommen ist.
import { afterEach, expect, it, vi } from "vitest";
import { deleteEvent, updateEvent } from "../domain/calendar";
import { seed } from "../domain/seed";
import type { EventLinkEntry } from "../domain/types";
import { drivePath, unb64 } from "./mock/store";
import { createMockGraph } from "./mock/server";
import { harness, type Harness } from "./testing";
import type { GraphSyncOptions } from "./sync";

type Antwort = Awaited<ReturnType<NonNullable<GraphSyncOptions["decideAussen"]>>>;
const mail = (id: string) => seed().people.find((p) => p.id === id)!.email;
const P1 = "p-sonnenhain";
const P2 = "p-waldterrassen";
const TITEL = "Baubesprechung";

afterEach(() => vi.unstubAllGlobals());

async function settle(h: Harness) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

async function start(gast = true) {
  const mock = createMockGraph({});
  for (const p of seed().people) {
    const box = mock.tenant.mailboxes.get(p.email.toLowerCase());
    if (box) box.calendarAccess = "denied";
  }
  const frage: { antwort: Antwort; vorher?: () => Promise<void> | void } = { antwort: "send" };
  const alex = await harness({ mock, user: mail("u-alex"), decideAussen: async () => (await frage.vorher?.(), frage.antwort) });
  await settle(alex);
  await alex.change((d) => {
    const team = ["u-alex", "u-jana"].map((u) => d.people.find((p) => p.email.toLowerCase() === mail(u).toLowerCase())!.id);
    for (const p of d.projects) if (p.id === P1 || p.id === P2) p.memberIds = team.filter((x) => x !== p.ownerId);
  });
  await settle(alex);
  await alex.pull();
  await settle(alex);
  const am = (h: number) => new Date(new Date(Date.now() + 86_400_000).setHours(h, 0, 0, 0)).toISOString();
  await alex.change((d) => void d.events.push({ id: "ev-bau", ownerId: d.me, title: TITEL, start: am(9), end: am(10), attendeeIds: [], external: gast ? [{ name: "Gast", email: "gast@extern.example" }] : [], projectId: P1 }));
  await settle(alex);
  const key = alex.store.getState().events.find((e) => e.id === "ev-bau")!.linkKey!;
  expect(key).toBeTruthy();
  const jana = await harness({ mock, user: mail("u-jana") });
  await settle(jana);
  const eintrag = (projekt = P1): EventLinkEntry | undefined => {
    const p = alex.store.getState().projects.find((x) => x.id === projekt)!.graph!.extra!;
    const datei = drivePath(mock.tenant.drives.get(p.driveId!)!, p.folderId!, ".bergwork/termine.json");
    return ((datei?.content ? JSON.parse(unb64(datei.content)) : { events: {} }).events as Record<string, EventLinkEntry>)[key];
  };
  const beiJana = async () => {
    await jana.pull();
    await settle(jana);
    return jana.store.getState().events.find((e) => e.title === TITEL)?.projectId;
  };
  const beiAlex = async () => {
    await alex.pull();
    await settle(alex);
    await alex.pull();
    return alex.store.getState().events.find((e) => e.title === TITEL && !e.linked)?.projectId;
  };
  expect([eintrag()?.removed, await beiJana()]).toEqual([undefined, P1]);
  return { alex, frage, eintrag, beiJana, beiAlex };
}

it.each(["later", "skip"] as const)("Frage mit %s beantwortet: Termin und Zuordnung bleiben auf beiden Geräten", async (antwort) => {
  const { alex, frage, eintrag, beiJana, beiAlex } = await start();
  frage.antwort = antwort;
  // die Warteschlange läuft in der App weiter, während die Frage offen ist
  frage.vorher = () => alex.sync.queue.kick();
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  await settle(alex);
  expect(eintrag()?.removed).toBeUndefined();
  expect([await beiAlex(), await beiJana()]).toEqual([P1, P1]);
});

it("Strg+Z bei offener Frage: Zuordnung bleibt auf beiden Geräten", async () => {
  const { alex, frage, eintrag, beiJana, beiAlex } = await start();
  frage.vorher = async () => {
    await alex.sync.queue.kick();
    alex.store.undo();
  };
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  await settle(alex);
  expect(eintrag()?.removed).toBeUndefined();
  expect([await beiAlex(), await beiJana()]).toEqual([P1, P1]);
});

it.each(["mit Gast", "ohne Gast"])("Offline gelöscht, Strg+Z, online: Zuordnung bleibt (%s)", async (art) => {
  const { alex, eintrag, beiJana, beiAlex } = await start(art === "mit Gast");
  vi.stubGlobal("navigator", { onLine: false });
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  alex.store.undo();
  await alex.sync.flush();
  vi.unstubAllGlobals();
  await settle(alex);
  expect(eintrag()?.removed).toBeUndefined();
  expect([await beiAlex(), await beiJana()]).toEqual([P1, P1]);
});

it("Outlook lehnt das Löschen ab (403): Zuordnung bleibt", async () => {
  const { alex, eintrag, beiJana } = await start();
  alex.mock.inject({ method: "DELETE", path: /\/events\//, status: 403, times: 20 });
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  await settle(alex);
  expect(eintrag()?.removed).toBeUndefined();
  expect(await beiJana()).toBe(P1);
});

it.each(["mit Gast", "ohne Gast"])("Wirklich gelöscht: Zuordnung ist für alle gelöst (%s)", async (art) => {
  const { alex, eintrag, beiJana } = await start(art === "mit Gast");
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  await settle(alex);
  expect(eintrag()?.removed).toBe(true);
  expect(await beiJana()).toBeUndefined();
  expect(alex.store.getState().events.some((e) => e.title === TITEL)).toBe(false);
});

it("Offline umgeordnet, gelöscht, Strg+Z: steht im neuen Projekt", async () => {
  const { alex, eintrag, beiJana, beiAlex } = await start();
  vi.stubGlobal("navigator", { onLine: false });
  await alex.change((d) => void updateEvent(d, "ev-bau", { projectId: P2 }));
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  alex.store.undo();
  await alex.sync.flush();
  vi.unstubAllGlobals();
  await settle(alex);
  expect([eintrag()?.removed, eintrag(P2)?.title]).toEqual([true, TITEL]);
  expect([await beiAlex(), await beiJana()]).toEqual([P2, P2]);
});

it("Offline erst umgeordnet, dann gelöscht: in keinem der beiden Projekte bleibt er stehen", async () => {
  const { alex, eintrag, beiJana } = await start();
  vi.stubGlobal("navigator", { onLine: false });
  await alex.change((d) => void updateEvent(d, "ev-bau", { projectId: P2 }));
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  vi.unstubAllGlobals();
  await settle(alex);
  expect(eintrag()?.removed).toBe(true);
  expect(eintrag(P2)?.title).toBeUndefined();
  expect(await beiJana()).toBeUndefined();
});
it.each(["skip","send"] as const)("Alte Löschung mit getrenntem Auftrag für die Zuordnung vor dem Neustart, danach %s", async (antwort) => {
  const { alex, eintrag, beiJana } = await start();
  vi.stubGlobal("navigator", { onLine: false });
  const e=alex.store.getState().events.find(e=>e.id==="ev-bau")!;
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  const queue=await alex.kv.get<any[]>("queue");
  const weg=queue!.find(o=>o.kind==="event.delete");
  const link={key:"eventLink.set:ev-bau",ref:e.id,kind:"eventLink.set",fields:{projectId:null},base:{projectId:P1},data:{key:e.linkKey,gone:true},id:"op-alt",createdAt:weg.createdAt,attempts:0,waits:0,nextAt:weg.createdAt};
  delete weg.konto;
  delete weg.data.zuordnung;
  delete weg.data.stand;
  weg.data.aussen={an:[{name:"Gast",email:"gast@extern.example",art:"cancel"}],ok:true};
  await alex.kv.set("queue",JSON.parse(JSON.stringify([link,weg])));
  const initial=JSON.parse(JSON.stringify(alex.store.getState()));
  alex.sync.stop();
  vi.unstubAllGlobals();
  alex.mock.clearPost();
  const neu=await harness({mock:alex.mock,user:mail("u-alex"),initial,kv:alex.kv,aussen:antwort});
  await settle(neu);
  expect(alex.mock.post().map(p=>p.art)).toEqual(antwort==="send"?["cancel"]:[]);
  expect([eintrag()?.removed, await beiJana()]).toEqual(antwort==="send"?[true,undefined]:[undefined,P1]);
});

it("Offline anderes Projekt, dann löschen, Outlook lehnt ab: Zuordnung bleibt im Team", async () => {
  const { alex, eintrag, beiJana } = await start();
  vi.stubGlobal("navigator", { onLine: false });
  await alex.change((d) => void updateEvent(d, "ev-bau", { projectId: P2 }));
  await alex.change((d) => deleteEvent(d, "ev-bau"));
  alex.mock.inject({ method: "DELETE", path: /\/events\//, status: 403, times: 20 });
  vi.unstubAllGlobals();
  await settle(alex);
  expect([eintrag(P2)?.title, await beiJana()]).toEqual([TITEL, P2]);
});
