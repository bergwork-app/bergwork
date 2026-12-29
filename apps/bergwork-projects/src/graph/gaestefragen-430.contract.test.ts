// Gegenproben G1–G7 aus 951637a45, dazu weitere Reihenfolgen mit echter JSON-Warteschlange.
import { afterEach, expect, it, vi } from "vitest";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { updateEventScoped } from "../domain/calendar";
import { deleteOccurrence, setRecurrence } from "../domain/calendar-series";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { localStorageKv } from "./auth";
import type { GraphSyncOptions, StoreApi } from "./sync";
import { harness } from "./testing";

const fragen = vi.hoisted(() => [] as Array<(antwort: "send" | "skip") => void>);
vi.mock("./sync", async (orig) => {
  const real = await orig<typeof import("./sync")>();
  return { ...real, startGraphSync: (store: StoreApi, options: GraphSyncOptions) => real.startGraphSync(store, {
    ...options,
    decideAussen: () => new Promise((resolve) => fragen.push(resolve)),
  }) };
});

afterEach(() => {
  resetHinweise();
  fragen.length = 0;
  vergissAussenFreigaben();
});

const id = "pruefung-0105c";
const gast = { name: "Gast", email: "gast@extern.example" };
const tag = "2026-12-28";
const occ = id + "@" + tag;
async function termin(serie = false) {
  let jetzt = Date.now();
  const now = () => jetzt;
  const kv = localStorageKv("review-0105c-" + Math.random() + ":");
  const h = await harness({ kv, now });
  await h.change((d) => {
    aussenFreigeben(id);
    d.events.push({ id, ownerId: d.me, title: "Alt", description: "Bisher", location: "Büro",
      start: "2026-12-07T08:00:00.000Z", end: "2026-12-07T09:00:00.000Z",
      attendeeIds: [], external: [gast], recurrence: serie ? { freq: "weekly", interval: 1 } : undefined });
  });
  const master = () => h.store.getState().events.find((e) => e.id === id)!;
  const gid = master().graph!.id;
  const email = h.sync.status().account!.email;
  const remote = () => h.mock.mailbox(email).events.get(gid)!;
  h.mock.clearPost();
  h.mock.clearRequests();
  async function neustart() {
    const initial = JSON.parse(JSON.stringify(h.store.getState()));
    h.sync.stop();
    jetzt += 60 * 60 * 1000;
    h.mock.clearInjections();
    return harness({ initial, mock: h.mock, kv, now });
  }
  return { h, master, remote, neustart };
}
async function frage(n: number) {
  await vi.waitFor(() => expect(fragen).toHaveLength(n), { timeout: 5000 });
  return fragen[n - 1]!;
}

it("G1 – Beschreibung geleert und bestätigt, vor der zweiten Freigabe beendet: kein neuer Text an den Gast", async () => {
  const { h, remote, neustart } = await termin();
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  const erste = h.change((d) => void updateEventScoped(d, id, { description: undefined }, "series"));
  (await frage(1))("send");
  await erste;
  expect(h.sync.queue.ops.some((o) => o.kind === "event.patch")).toBe(true);
  expect(h.mock.post()).toEqual([]);
  const geheim = "Nur intern – noch nicht freigegeben";
  void h.change((d) => void updateEventScoped(d, id, { description: geheim }, "series"));
  await frage(2);
  expect(fragen).toHaveLength(2);
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(3))("send");
  await neu.sync.flush();
  expect(neu.sync.queue.ops.filter((o) => o.kind === "event.patch")).toHaveLength(0);
  expect(fragen).toHaveLength(3);
  expect(remote().body?.content, JSON.stringify(h.mock.post())).not.toBe(geheim);
  expect(h.mock.requests.filter((r) => r.method === "PATCH" && /\/events\//.test(r.path)).some((r) => JSON.stringify(r.body ?? {}).includes(geheim))).toBe(false);
});

it("G2 – Wiederholung entfernt und abgelehnt: die bisherigen Ausnahmen bleiben erhalten", async () => {
  const { h, master } = await termin(true);
  const loeschen = h.change((d) => {
    expect(deleteOccurrence(d, occ)).toBe(true);
  });
  (await frage(1))("send");
  await loeschen;
  expect(master().recurrence?.exceptions ?? []).toContain(tag);
  h.mock.clearPost();
  const aufheben = h.change((d) => setRecurrence(d, id, undefined));
  (await frage(2))("skip");
  await aufheben;
  expect(h.mock.post()).toEqual([]);
  expect.soft(master().recurrence?.exceptions ?? [], "direkt nach Nicht senden").toContain(tag);
  await h.pull();
  expect(master().recurrence?.exceptions ?? [], "nach dem nächsten Abruf").toContain(tag);
});

it("G3 – Strg Z während der ersten Frage, zweimal abgelehnt: keine Post, ursprünglicher Termin", async () => {
  const { h, master, remote } = await termin();
  const erste = h.change((d) => void updateEventScoped(d, id, { title: "Neu" }, "series"));
  await frage(1);
  h.store.undo();
  const zweite = h.sync.flush();
  fragen[0]!("skip");
  await erste;
  (await frage(2))("skip");
  await zweite;
  expect(h.mock.post()).toEqual([]);
  expect([master().title, remote().subject]).toEqual(["Alt", "Alt"]);
});

it("G4 – Änderungen am selben Ort, erst löschen, dann neu setzen, zweimal ablehnen", async () => {
  const { h, master, remote } = await termin();
  const erste = h.change((d) => void updateEventScoped(d, id, { location: undefined }, "series"));
  await frage(1);
  const zweite = h.change((d) => void updateEventScoped(d, id, { location: "Baustelle" }, "series"));
  fragen[0]!("skip");
  await erste;
  (await frage(2))("skip");
  await zweite;
  expect(h.mock.post()).toEqual([]);
  expect([master().location, remote().location?.displayName]).toEqual(["Büro", "Büro"]);
});

it("G5 – Gelöstes Vorkommen, bei der offenen Frage neu gestartet: keine Post", async () => {
  const { h, neustart } = await termin(true);
  void h.change((d) => void updateEventScoped(d, occ, { title: "Noch offen" }, "occurrence"));
  await frage(1);
  const neu = await neustart();
  await neu.sync.flush();
  expect(fragen).toHaveLength(1);
  expect(h.mock.post()).toEqual([]);
});

it("G6 – Nach der Freigabe am wartenden Vorkommen den Text ändern: kein ungefragter neuer Inhalt", async () => {
  const { h, neustart } = await termin(true);
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  let einzel = "";
  const erste = h.change((d) => { einzel = updateEventScoped(d, occ, { title: "Neu" }, "occurrence"); });
  (await frage(1))("send");
  await erste;
  expect(h.sync.queue.ops.some((o) => o.kind === "event.detach")).toBe(true);
  const geheim = "Nur intern – noch nicht freigegeben";
  await h.change((d) => void updateEventScoped(d, einzel, { description: geheim }, "series"));
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.requests.filter((r) => r.method === "PATCH" && /\/events\//.test(r.path)).some((r) => JSON.stringify(r.body ?? {}).includes(geheim))).toBe(false);
});

it.each(["send", "skip"] as const)("G7 – Exchange ändert den Text während der Gästefrage, der Puls übernimmt ihn, danach %s", async (antwort) => {
  const { h, master, remote } = await termin();
  await h.sync.pulseNow!();
  const offen = h.change((d) => void updateEventScoped(d, id, { description: "Mein Entwurf" }, "series"));
  await frage(1);
  const neu = "Neue Fassung in Outlook";
  h.mock.outlook(h.sync.status().account!.email).edit(remote().id, { body: { contentType: "text", content: neu } });
  await h.sync.pulseNow!();
  expect(master().description).toBe(neu);
  expect(h.mock.post()).toEqual([]);
  fragen[0]!(antwort);
  await offen;
  await h.sync.flush();
  if (antwort === "skip") expect(h.mock.post()).toEqual([]);
  if (antwort === "send") expect(master().graph?.conflict).toBeTruthy();
  expect({ exchange: remote().body?.content, lokal: master().description }, JSON.stringify(h.mock.post())).toEqual({ exchange: neu, lokal: neu });
});

it.each(["Freigegeben", undefined])("G1 – nur der bestätigte Text (%s) überlebt den Neustart und geht genau einmal hinaus", async (description) => {
  const { h, remote, neustart } = await termin();
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  const zuerst = h.change((d) => void updateEventScoped(d, id, { description }, "series"));
  (await frage(1))("send");
  await zuerst;
  const offen = h.change((d) => void updateEventScoped(d, id, { description: "Nicht freigegeben" }, "series"));
  await frage(2);
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(3))("send");
  await neu.sync.flush();
  expect(remote().body?.content).toBe(description ?? "");
  expect(neu.store.getState().events.find((e) => e.id === id)?.description).toBe(description);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
  // Auch eine verspätete Antwort des alten Fensters darf nichts mehr einreihen.
  fragen[1]!("send");
  await offen;
  await neu.sync.flush();
  expect(h.mock.post()).toHaveLength(1);
  expect(remote().body?.content).toBe(description ?? "");
});

it("G2 – abgelehnte Serienaufhebung lässt Ausnahmen und eine inzwischen geänderte Erinnerung stehen", async () => {
  const { h, master } = await termin(true);
  await h.change((d) => {
    aussenFreigeben(id);
    deleteOccurrence(d, occ);
  });
  const vorher = structuredClone(master().recurrence);
  expect(vorher?.exceptions).toContain(tag);
  h.mock.clearPost();
  const offen = h.change((d) => setRecurrence(d, id, undefined));
  await frage(1);
  h.store.mutate("Erinnerung", (d) => void updateEventScoped(d, id, { reminderMin: 35 }, "series"));
  fragen[0]!("skip");
  await offen;
  await h.sync.flush();
  expect.soft(master().recurrence).toEqual(vorher);
  expect(master().reminderMin).toBe(35);
  expect(h.mock.post()).toEqual([]);
});

it("G3 – Strg Z und danach Senden bezieht sich nur auf die Gegenänderung", async () => {
  const { h, master, remote } = await termin();
  const erste = h.change((d) => void updateEventScoped(d, id, { title: "Neu" }, "series"));
  await frage(1);
  h.store.undo();
  const zweite = h.sync.flush();
  fragen[0]!("send");
  await erste;
  await frage(2);
  expect(remote().subject).toBe("Neu");
  expect(master().title).toBe("Alt");
  fragen[1]!("send");
  await zweite;
  expect([master().title, remote().subject]).toEqual(["Alt", "Alt"]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update", "update"]);
});

it("G4 – drei Änderungen mit überlappenden Feldern, nur die mittlere bestätigt", async () => {
  const { h, master, remote } = await termin();
  const a = h.change((d) => void updateEventScoped(d, id, { title: "Eins", location: undefined }, "series"));
  await frage(1);
  const b = h.change((d) => void updateEventScoped(d, id, { title: "Zwei", description: undefined }, "series"));
  const c = h.change((d) => void updateEventScoped(d, id, { title: "Drei", location: "Tor" }, "series"));
  fragen[0]!("skip");
  await a;
  (await frage(2))("send");
  await b;
  await frage(3);
  expect(master().title).toBe("Drei");
  expect(remote().subject).toBe("Zwei");
  expect(remote().body?.content).toBe("");
  fragen[2]!("skip");
  await c;
  expect([master().title, master().location, master().description]).toEqual(["Zwei", "Büro", undefined]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});

it("G6 – nach Neustart steht die bestätigte Ausnahme mit dem ursprünglichen Text in beiden Kalendern", async () => {
  const { h, neustart } = await termin(true);
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  let einzel = "";
  await h.change((d) => {
    einzel = updateEventScoped(d, occ, { title: "Nur heute" }, "occurrence");
    aussenFreigeben(einzel);
  });
  await h.change((d) => void updateEventScoped(d, einzel, { description: "Entwurf" }, "series"));
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(1))("send");
  await neu.sync.flush();
  const ausnahme = neu.store.getState().events.find((e) => e.id === einzel)!;
  expect(ausnahme.graph?.id).toBeTruthy();
  const dort = h.mock.mailbox(h.sync.status().account!.email).events.get(ausnahme.graph!.id)!;
  expect([ausnahme.title, dort.subject, ausnahme.description, dort.body?.content]).toEqual(["Nur heute", "Nur heute", "Bisher", "Bisher"]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});

it.each(["send", "skip"] as const)("G6 – Nachtrag am wartenden Vorkommen wird separat gefragt, dann %s", async (antwort) => {
  const { h } = await termin(true);
  h.mock.inject({ method: "GET", path: /\/instances/, status: 0, times: 20 });
  let einzel = "";
  await h.change((d) => {
    einzel = updateEventScoped(d, occ, { title: "Nur heute" }, "occurrence");
    aussenFreigeben(einzel);
  });
  await h.change((d) => void updateEventScoped(d, einzel, { description: "Nachtrag" }, "series"));
  h.mock.clearInjections();
  for (const o of h.sync.queue.ops) o.nextAt = 0;
  const senden = h.sync.flush();
  const entscheiden = await frage(1);
  expect(h.mock.post()).toEqual([]);
  entscheiden(antwort);
  await senden;
  await h.sync.flush();
  const e = h.store.getState().events.find((x) => x.id === einzel)!;
  const g = h.mock.mailbox(h.sync.status().account!.email).events.get(e.graph!.id)!;
  expect(g.subject).toBe("Nur heute");
  expect(g.body?.content).toBe(antwort === "send" ? "Nachtrag" : "Bisher");
  expect(e.description).toBe(g.body?.content);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
  expect(fragen).toHaveLength(1);
});

it("G7 – das zweite Gerät ändert den Text, eine eigene Titeländerung macht die fremde Fassung nicht zur Basis", async () => {
  const { h, master, remote } = await termin();
  const anderes = await harness({ mock: h.mock });
  const dort = anderes.store.getState().events.find((e) => e.graph?.id === remote().id)!;
  const text = h.change((d) => void updateEventScoped(d, id, { description: "Hier" }, "series"));
  await frage(1);
  await anderes.change((d) => {
    aussenFreigeben(dort.id);
    updateEventScoped(d, dort.id, { description: "Dort" }, "series");
  });
  expect(remote().body?.content).toBe("Dort");
  h.mock.clearPost();
  h.store.mutate("Titel", (d) => {
    aussenFreigeben(id);
    updateEventScoped(d, id, { title: "Getrennt" }, "series");
  });
  const titel = h.sync.flush();
  fragen[0]!("send");
  await text;
  await titel;
  await h.sync.flush();
  expect(remote().body?.content).toBe("Dort");
  expect(master().graph?.conflict).toBeTruthy();
  expect(h.mock.post().length).toBeLessThanOrEqual(1);
});

it("G7 – ein Puls mit fremdem Titel verwirft die bestätigte Beschreibung nicht", async () => {
  const { h, master, remote } = await termin();
  await h.sync.pulseNow!();
  const offen = h.change((d) => void updateEventScoped(d, id, { description: "Mein Text" }, "series"));
  await frage(1);
  h.mock.outlook(h.sync.status().account!.email).edit(remote().id, { subject: "Dort" });
  await h.sync.pulseNow!();
  expect(master().title).toBe("Dort");
  fragen[0]!("send");
  await offen;
  expect(h.mock.post()).toEqual([]);
  (await frage(2))("send");
  await h.sync.flush();
  expect([remote().subject, master().title]).toEqual(["Dort", "Dort"]);
  expect([remote().body?.content, master().description]).toEqual(["Mein Text", "Mein Text"]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});

it.each(["GET", "POST"] as const)("Einladung offline bei %s, späterer Text ohne Freigabe und Neustart – nur die bestätigte Einladung", async (method) => {
  const kv = localStorageKv("einladung-430-" + Math.random() + ":");
  let jetzt = Date.now();
  const now = () => jetzt;
  const h = await harness({ kv, now });
  h.mock.inject({ method, path: method === "GET" ? /\/events\?\$filter=/ : /\/events$/, status: 0, times: 20 });
  await h.change((d) => {
    aussenFreigeben(id);
    d.events.push({ id, ownerId: d.me, title: "Einladung", description: "Bisher",
      start: "2026-12-28T08:00:00.000Z", end: "2026-12-28T09:00:00.000Z",
      attendeeIds: [], external: [gast] });
  });
  expect(h.sync.queue.ops.some((o) => o.kind === "event.create")).toBe(true);
  await h.change((d) => void updateEventScoped(d, id, { description: "Geheim" }, "series"));
  const initial = JSON.parse(JSON.stringify(h.store.getState()));
  h.sync.stop();
  jetzt += 60 * 60 * 1000;
  h.mock.clearInjections();
  const neu = await harness({ initial, mock: h.mock, kv, now });
  await neu.sync.flush();
  if (method === "POST") {
    // Ausgang des ersten POST ungewiss. Erst der ausdrückliche zweite Versuch darf hinausgehen (#401).
    expect(h.mock.post()).toEqual([]);
    const hinweis = getHinweise().find((hw) => hw.refs?.includes(id))!;
    await hinweis.erneut!();
  }
  expect(h.mock.post()).toEqual([]);
  (await frage(1))("send");
  await neu.sync.flush();
  const e = neu.store.getState().events.find((x) => x.id === id)!;
  const g = h.mock.mailbox(neu.sync.status().account!.email).events.get(e.graph!.id)!;
  expect([g.body?.content, e.description]).toEqual(["Bisher", "Bisher"]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["invite"]);
});

it("G1 – auch ein alter Auftrag aus JSON ohne Feldwert bleibt eine Löschung", async () => {
  const { h, neustart, remote } = await termin();
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  await h.change((d) => {
    aussenFreigeben(id);
    updateEventScoped(d, id, { location: undefined, description: "Erlaubt" }, "series");
  });
  const wartend = structuredClone(h.sync.queue.ops);
  const a = wartend.find((o) => o.kind === "event.patch")!;
  // 0.1.103 lässt den Schlüssel in fields weg. Er steht nur noch in base.
  delete a.fields!.location;
  await h.kv.set("queue", wartend);
  h.store.applyExternal((d) => void updateEventScoped(d, id, { location: "Privat" }, "series"));
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(1))("send");
  await neu.sync.flush();
  expect(remote().location?.displayName ?? "").toBe("");
  expect(remote().body?.content).toBe("Erlaubt");
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});

it("Zwei Absagen an verschiedenen Tagen, nur die zweite bestätigt", async () => {
  const { h, master } = await termin(true);
  const zweite = "2027-01-04";
  const a = h.change((d) => void deleteOccurrence(d, occ));
  await frage(1);
  const b = h.change((d) => void deleteOccurrence(d, id + "@" + zweite));
  fragen[0]!("skip");
  await a;
  (await frage(2))("send");
  await b;
  expect(master().recurrence?.exceptions).toEqual([zweite]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["cancel"]);
});

it("G7 – gleicher Text in Outlook während der offenen Frage, Nicht senden behält die Exchange-Fassung", async () => {
  const { h, master, remote } = await termin();
  await h.sync.pulseNow!();
  const offen = h.change((d) => void updateEventScoped(d, id, { description: "Beide" }, "series"));
  await frage(1);
  h.mock.outlook(h.sync.status().account!.email).edit(remote().id, { body: { contentType: "text", content: "Beide" } });
  await h.sync.pulseNow!();
  expect(master().graph?.etag).toBe(remote().changeKey);
  fragen[0]!("skip");
  await offen;
  expect(master().description).toBe("Beide");
  expect(h.mock.post()).toEqual([]);
});

it("G7 – erst beim Schreiben bemerkt, die Outlook-Fassung und der Konflikt sind sofort sichtbar", async () => {
  const { h, master, remote } = await termin();
  const offen = h.change((d) => void updateEventScoped(d, id, { description: "Hier" }, "series"));
  await frage(1);
  h.mock.outlook(h.sync.status().account!.email).edit(remote().id, { body: { contentType: "text", content: "Dort" } });
  fragen[0]!("send");
  await offen;
  expect(h.mock.post()).toEqual([]);
  expect(master().graph?.conflict).toBeTruthy();
  expect([master().description, remote().body?.content]).toEqual(["Dort", "Dort"]);
});

const zweiter = { name: "Gast Zwei", email: "zwei@extern.example" };
const dritter = { name: "Gast Drei", email: "drei@extern.example" };

it("G1 – bestätigte Einladung, unbestätigter Rollenwechsel vor dem Neustart", async () => {
  const { h, remote, neustart } = await termin();
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  await h.change((d) => {
    aussenFreigeben(id);
    updateEventScoped(d, id, { external: [gast, zweiter] }, "series");
  });
  void h.change((d) => void updateEventScoped(d, id, { optional: [zweiter.email] }, "series"));
  await frage(1);
  const neu = await neustart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  (await frage(2))("send");
  await neu.sync.flush();
  expect(remote().attendees).toContainEqual(expect.objectContaining({ emailAddress: expect.objectContaining({ address: zweiter.email }), type: "required" }));
  expect(h.mock.post()).toEqual([expect.objectContaining({ art: "invite", an: zweiter.email })]);
});

it("G4 – zwei zusätzliche Gäste, nur die zweite Einladung bestätigt", async () => {
  const { h, master, remote } = await termin();
  const a = h.change((d) => void updateEventScoped(d, id, { external: [gast, zweiter] }, "series"));
  await frage(1);
  const b = h.change((d) => void updateEventScoped(d, id, { external: [gast, zweiter, dritter] }, "series"));
  fragen[0]!("skip");
  await a;
  (await frage(2))("send");
  await b;
  expect(fragen).toHaveLength(2);
  expect(h.mock.post()).toEqual([expect.objectContaining({ art: "invite", an: dritter.email })]);
  expect(master().external).toEqual([gast, dritter]);
  expect(remote().attendees).toHaveLength(2);
});

it("G1 – die Freigabe am Einladungsknopf umfasst keinen weiteren Tastendruck im selben Sammelfenster", async () => {
  const { h } = await termin();
  const neu = "zusatz-430";
  h.store.mutate("Einladung", (d) => {
    aussenFreigeben(neu);
    d.events.push({ id: neu, ownerId: d.me, title: "Test", description: "Freigegeben",
      start: "2026-12-28T08:00:00.000Z", end: "2026-12-28T09:00:00.000Z",
      attendeeIds: [], external: [gast] });
  });
  h.store.mutate("Nachtrag", (d) => void updateEventScoped(d, neu, { description: "Geheim" }, "series"));
  const senden = h.sync.flush();
  (await frage(1))("skip");
  await senden;
  await h.sync.flush();
  const zustand = h.store.getState().events.find((e) => e.id === neu)!;
  const g = h.mock.mailbox(h.sync.status().account!.email).events.get(zustand.graph!.id)!;
  expect([zustand.description, g.body?.content]).toEqual(["Freigegeben", "Freigegeben"]);
  expect(h.mock.post().map((p) => p.art)).toEqual(["invite"]);
});

it("G1 – während einer offenen Absage ist der Termin nur scheinbar ohne Gäste", async () => {
  const { h, remote } = await termin();
  h.mock.inject({ method: "PATCH", path: /\/events\//, status: 0, times: 20 });
  await h.change((d) => {
    aussenFreigeben(id);
    updateEventScoped(d, id, { title: "Erlaubt" }, "series");
  });
  const absage = h.change((d) => void updateEventScoped(d, id, { external: [] }, "series"));
  await frage(1);
  const geheim = h.change((d) => void updateEventScoped(d, id, { description: "Privat" }, "series"));
  fragen[0]!("skip");
  await absage;
  await geheim;
  h.mock.clearInjections();
  for (const o of h.sync.queue.ops) o.nextAt = 0;
  await h.sync.flush();
  expect(remote().body?.content).toBe("Bisher");
  expect(h.mock.post()).toEqual([]);
  (await frage(2))("send");
  await h.sync.flush();
  expect(remote().subject).toBe("Erlaubt");
  expect(remote().body?.content).toBe("Privat");
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});

it("G7 – Konflikt beim ersten Text, zweiter abgelehnt: zurück auf Outlook", async () => {
  const { h, master, remote } = await termin();
  const a = h.change((d) => void updateEventScoped(d, id, { description: "Eins" }, "series"));
  await frage(1);
  const b = h.change((d) => void updateEventScoped(d, id, { description: "Zwei" }, "series"));
  h.mock.outlook(h.sync.status().account!.email).edit(remote().id, { body: { contentType: "text", content: "Dort" } });
  fragen[0]!("send");
  await a;
  await frage(2);
  expect(master().graph?.conflict).toBeTruthy();
  expect(master().description).toBe("Zwei");
  fragen[1]!("skip");
  await b;
  expect(master().description).toBe("Dort");
  expect(remote().body?.content).toBe("Dort");
  expect(h.mock.post()).toEqual([]);
});

it("G4 – während der Frage zum Ende bleibt die neue Eingabe nach dem Versand des Beginns stehen", async () => {
  const { h, master, remote } = await termin();
  const start = "2026-12-07T07:00:00.000Z", end = "2026-12-07T11:00:00.000Z";
  const a = h.change((d) => void updateEventScoped(d, id, { start }, "series"));
  await frage(1);
  const b = h.change((d) => void updateEventScoped(d, id, { end }, "series"));
  fragen[0]!("send");
  await a;
  await frage(2);
  expect(remote().start.dateTime).toContain("T07:00");
  expect(remote().end.dateTime).toContain("T09:00");
  expect(master().end).toBe(end);
  fragen[1]!("skip");
  await b;
  expect(master().start).toBe(start);
  expect(master().end).toContain("T09:00");
  expect(h.mock.post().map((p) => p.art)).toEqual(["update"]);
});
