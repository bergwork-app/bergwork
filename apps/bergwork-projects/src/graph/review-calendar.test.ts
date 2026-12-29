import { expect, it, vi } from "vitest";
import { aussenFreigeben } from "../domain/aussen";
import { removeAttendee, addAddress } from "../domain/attendees";
import { updateEventScoped } from "../domain/calendar";
import type { Harness } from "./testing";
import { angezeigt, fragen, frage, gast, id, termin } from "./test-gasttermin";

async function invite(h: Harness, id: string) {
  const mb = h.mock.mailbox(h.sync.status().account!.email);
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(9, 0, 0, 0);
  const g = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
  mb.events.set(id, {
    id,
    subject: "Abstimmung",
    start: g(start),
    end: g(new Date(start.getTime() + 3_600_000)),
    isAllDay: false,
    attendees: [],
    location: { displayName: "" },
    type: "singleInstance",
    changeKey: "Dw1",
    webLink: "https://outlook.office365.com/calendar/item/x",
    responseStatus: { response: "notResponded" },
    isOrganizer: false,
    isCancelled: false,
    responseRequested: true,
    organizer: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } },
    _cancelled: [],
  });
  await h.pull();
  const local = h.store.getState().events.find((e) => e.graph?.id === id)!;
  expect(local.organizer?.email).toBe("kunde@extern.example");
  h.mock.clearRequests();
  h.mock.clearPost();
  return local;
}
it("Antwort: ja freigegeben, nein noch offen beim Neustart", async () => {
  const { h, neustart } = await termin();
  const ev = await invite(h, "AAMkAD-evt-invr");
  vi.stubGlobal("navigator", { onLine: false });
  const accept = h.change((d) => {
    d.events.find((x) => x.id === ev.id)!.response = "accepted";
  });
  (await frage(1))("send");
  await accept;
  expect(h.sync.queue.ops.find((o) => o.kind === "event.respond")?.fields?.response).toBe("accepted");
  void h.change((d) => {
    d.events.find((x) => x.id === ev.id)!.response = "declined";
  });
  await frage(2);
  vi.unstubAllGlobals();
  const neu = await neustart();
  await neu.sync.flush();
  const writes = h.mock.requests
    .filter((r) => r.method === "POST" && /\/(accept|decline)$/.test(r.path))
    .map((r) => [r.path, r.body as { sendResponse?: boolean }] as const);

  expect(writes).toEqual([]);
  expect(angezeigt.at(-1)?.termin?.response).toBe("accepted");
  expect(neu.sync.queue.ops.some((o) => o.kind === "event.respond")).toBe(true);
  expect(writes.some(([p, b]) => String(p).endsWith("/decline") && b?.sendResponse)).toBe(false);
});
it("Entfernter Gast an offline erstelltem Termin", async () => {
  const { h, neustart } = await termin();
  vi.stubGlobal("navigator", { onLine: false });
  await h.change((d) => {
    aussenFreigeben("neu");
    d.events.push({
      id: "neu",
      title: "Abstimmung",
      start: "2026-12-29T08:00:00.000Z",
      end: "2026-12-29T09:00:00.000Z",
      ownerId: d.me,
      attendeeIds: [],
      external: [gast],
    });
  });
  await h.change((d) => {
    updateEventScoped(d, "neu", { external: [] }, "series");
  });
  expect(h.store.getState().events.find((e) => e.id === "neu")!.external ?? []).toHaveLength(0);
  vi.unstubAllGlobals();
  const neu = await neustart();
  await neu.sync.flush();

  expect(h.mock.post()).toHaveLength(0);
});
it("bestätigter Patch darf beim Neustart nicht auf den Folgeauftrag springen", async () => {
  const { h, remote, neustart } = await termin();
  vi.stubGlobal("navigator", { onLine: false });
  const erste = h.change((d) => {
    updateEventScoped(d, id, { title: "offiziell" }, "series");
  });
  (await frage(1))("send");
  await erste;
  void h.change((d) => {
    updateEventScoped(d, id, { title: "privat" }, "series");
  });
  await frage(2);
  vi.unstubAllGlobals();
  const neu = await neustart();
  await neu.sync.flush();

  expect(h.mock.post()).toEqual([]);
  expect(remote().subject).toBe("Alt");
  const bestaetigen = await frage(3);
  expect(angezeigt.at(-1)?.termin?.title).toBe("offiziell");
  bestaetigen("send");
  await neu.sync.flush();
  expect(remote().subject).toBe("offiziell");
  expect(h.mock.post()).toHaveLength(1);
});

it.each(["neustart", "ersetzt", "online"])("Empfänger widerrufen, %s", async (mode) => {
  const { h, neustart } = await termin();
  vi.stubGlobal("navigator", { onLine: false });
  await h.change(
    (d) =>
      void d.events.push({
        id: "neu",
        title: "Vertraulicher Termin",
        draft: true,
        start: "2026-12-29T08:00:00.000Z",
        end: "2026-12-29T09:00:00.000Z",
        ownerId: d.me,
        attendeeIds: [],
        external: [gast],
      }),
  );
  aussenFreigeben("neu");
  await h.change((d) => {
    delete d.events.find((e) => e.id === "neu")!.draft;
  });
  await h.change((d) => {
    updateEventScoped(
      d,
      "neu",
      removeAttendee(
        d,
        d.events.find((e) => e.id === "neu")!,
        gast.email,
      ),
      "series",
    );
  });
  expect(h.store.getState().events.find((e) => e.id === "neu")!.external ?? []).toHaveLength(0);
  if (mode === "ersetzt")
    await h.change((d) => {
      updateEventScoped(
        d,
        "neu",
        addAddress(
          d,
          d.events.find((e) => e.id === "neu")!,
          { email: "ersatz@extern.example", name: "Ersatz" },
        ),
        "series",
      );
    });
  vi.unstubAllGlobals();
  const neu = mode === "neustart" ? await neustart() : h;
  await neu.sync.flush();
  if (mode === "ersetzt") {
    (await frage(1))("skip");
    await neu.sync.flush();
  }
  await neu.sync.flush();

  expect(h.mock.post()).toHaveLength(0);
});

it("Ein alter JSON-Auftrag fragt bei jedem Start bis zur Antwort, auch nach einem weiteren Abbruch", async () => {
  const { h, remote, neustart } = await termin();
  vi.stubGlobal("navigator", { onLine: false });
  await h.change((d) => {
    aussenFreigeben(id);
    updateEventScoped(d, id, { title: "Angebot" }, "series");
  });
  const gespeicherte = await h.kv.get<import("./queue").QueuedOp[]>("queue");
  const alt = gespeicherte!.find((o) => o.kind === "event.patch")!;
  expect(alt.data?.aussen?.ok).toBeFalsy();
  delete alt.konto;
  delete alt.data!.stand;
  alt.data!.aussen = { ok: true, an: [{ ...gast, art: "update" }] };
  await h.kv.set("queue", gespeicherte);
  vi.unstubAllGlobals();
  const neu = await neustart();
  await neu.sync.flush();
  await frage(1);
  expect(h.mock.post()).toEqual([]);
  expect(neu.sync.queue.ops.filter((o) => o.kind === "event.patch")).toHaveLength(1);
  neu.sync.stop();
  const nochmal = await neustart();
  await nochmal.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(2))("send");
  await nochmal.sync.flush();
  expect(h.mock.post()).toHaveLength(1);
  expect(remote().subject).toBe("Angebot");
});

it("Eine noch offene Einladung darf einen inzwischen entfernten Gast nicht wieder einsetzen", async () => {
  const { h, master, remote } = await termin();
  const dazu = { email: "besuch@extern.example", name: "Besuch" };
  const zuerst = h.change((d) => void updateEventScoped(d, id, { external: [gast, dazu] }, "series"));
  await frage(1);
  const danach = h.change((d) => void updateEventScoped(d, id, { external: [gast] }, "series"));
  fragen[0]!("send");
  await zuerst;
  (await frage(2))("send");
  await danach;
  await h.sync.flush();
  expect(master().external?.map((a) => a.email)).toEqual([gast.email]);
  expect(remote().attendees.map((a: { emailAddress: { address: string } }) => a.emailAddress.address)).toEqual([gast.email]);
  expect(h.mock.post()).toEqual([]);
});

it("Antwort nach einem Wechsel des Organisators braucht ein neues Ja", async () => {
  const { h } = await termin();
  const ev = await invite(h, "AAMkAD-evt-wechsel");
  const zusage = h.change((d) => void (d.events.find((x) => x.id === ev.id)!.response = "accepted"));
  await frage(1);
  h.mock.outlook(h.sync.status().account!.email).edit(ev.graph!.id, {
    organizer: { emailAddress: { address: "neu@extern.example", name: "Gast" } },
  });
  fragen[0]!("send");
  await zusage;
  await frage(2);
  expect(h.mock.post()).toEqual([]);
  fragen[1]!("send");
  await h.sync.flush();
  expect(h.mock.post()).toEqual([expect.objectContaining({ art: "response", an: "neu@extern.example" })]);
});

it("Antwort direkt aus der Mail prüft den Organisator beim Senden erneut", async () => {
  const { respondToMeeting } = await import("./mail-view");
  const { h } = await termin();
  const ev = await invite(h, "AAMkAD-evt-mail");
  const gefragt: string[] = [];
  await respondToMeeting(h.sync.transport, "me", ev.graph!.id, "accept", async (g) => {
    gefragt.push(g.organizer!.emailAddress.address!);
    if (gefragt.length > 1) return "later";
    h.mock.outlook(h.sync.status().account!.email).edit(ev.graph!.id, {
      organizer: { emailAddress: { address: "neu@extern.example", name: "Gast" } },
    });
    return "send";
  });
  expect(gefragt).toEqual(["kunde@extern.example", "neu@extern.example"]);
  expect(h.mock.post()).toEqual([]);
});

it("Schließen ohne Antwort lässt die Einladung als Entwurf auf dem Gerät", async () => {
  const { h, neustart } = await termin();
  const anlegen = h.change((d) => {
    d.events.push({
      id: "lokal",
      ownerId: d.me,
      title: "Vorabzug",
      start: "2026-12-29T08:00:00.000Z",
      end: "2026-12-29T09:00:00.000Z",
      attendeeIds: [],
      external: [gast],
    });
  });
  (await frage(1))("later");
  await anlegen;
  const neu = await neustart();
  await neu.sync.flush();
  expect(neu.store.getState().events.find((e) => e.id === "lokal")).toMatchObject({ title: "Vorabzug", draft: true, external: [gast] });
  expect(h.mock.post()).toEqual([]);
});
