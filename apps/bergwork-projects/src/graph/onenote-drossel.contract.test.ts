// OneNote-Drosselung (#307, Rückmeldung 02.–04.12.2026: 13.186-mal 429 Grund 20166, bis zu 1.666 je Stunde; Seite „Projektstart“
// hing mit „Ausgang unklar, vorher nachsehen“ im 9-s-Takt; ihr Link aus lokalen IDs endete in 404). Rückmeldung
// 04.12.2026: Notizen erst abfragen, wenn jemand sie im Projekt öffnet
// Mock-Graph mit echter Grenze (`oneNoteLimit`: Anfragen je Minute und Nutzer, 429/20166 ohne Retry-After).
import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { resetThrottle, setThrottleClock, throttledFor } from "./throttle";
import { onAppLog } from "../platform/applog";
import { createPage } from "../domain/notes";
import { oneNoteLink } from "../domain/m365";

const P = "p-sonnenhain";
const ONENOTE = "/me/onenote/notebooks";
afterEach(() => {
  resetThrottle();
  setThrottleClock(() => Date.now());
});

describe("OneNote nur beim Klick auf Notizen (#307)", () => {
  it("Abgleich ohne Klick auf Notizen: null OneNote-Anfragen", async () => {
    const h = await harness({ oneNoteLimit: 5 });
    await h.pull();
    await h.sync.flush();
    await h.pull();
    expect(h.mock.oneNoteCount.requests).toBe(0);
  });

  it("Klick auf Notizen im Projekt: genau dessen Notizbuch (eine Liste, je Abschnitt eine Seitenliste); gleich wieder geöffnet: Zwischenstand; „Neu laden“ liest", async () => {
    const h = await harness();
    await h.pull();
    expect(h.store.getState().notebooks).toEqual([]);
    expect(await h.sync.readNotes!(P)).toBe("ok");
    const s = h.store.getState();
    expect(s.notebooks.map((n) => n.projectId)).toEqual([P]);
    const sections = s.sections.filter((x) => x.notebookId === s.notebooks[0]!.id).length;
    expect(sections).toBeGreaterThan(0);
    expect(h.mock.oneNoteCount.requests).toBe(1 + sections);
    expect(await h.sync.readNotes!(P)).toBe("cached");
    expect(h.mock.oneNoteCount.requests).toBe(1 + sections);
    expect(await h.sync.readNotes!(P, true)).toBe("ok");
    expect(h.mock.oneNoteCount.requests).toBe(2 * (1 + sections));
  });
});

describe("Schutzschalter: alle OneNote-Anfragen pausieren gemeinsam (#307)", () => {
  it("an der Grenze des Mocks: nach der ersten Drosselung keine Anfrage mehr bis zum Ende der Pause; Pause wächst; Protokoll nennt sie", async () => {
    let now = Date.now();
    setThrottleClock(() => now);
    const zeilen: string[] = [];
    const weg = onAppLog((_l, text) => void (/\[drossel\] onenote pausiert|\[onenote\] anfragen\/h/.test(text) && zeilen.push(text)));
    const h = await harness({ oneNoteLimit: 2 });
    await h.pull();
    expect(await h.sync.readNotes!(null)).toBe("paused");
    // mehrere Teile desselben $batch können gedrosselt zurückkommen (wie bei Microsoft), danach nichts mehr
    const gedrosselt = h.mock.oneNoteCount.throttled;
    expect(gedrosselt).toBeGreaterThanOrEqual(1);
    const nachErster = h.mock.oneNoteCount.requests;
    expect(throttledFor(ONENOTE)).toBeGreaterThanOrEqual(30_000);
    // während der Pause: weder Lesen noch Abgleich noch Warteschlange erreichen OneNote
    expect(await h.sync.readNotes!(null, true)).toBe("paused");
    expect(await h.sync.readNotes!(P, true)).toBe("paused");
    await h.pull();
    expect(h.mock.oneNoteCount.requests).toBe(nachErster);
    // nach der Pause, Grenze des Mocks noch voll (dieselbe Minute): nächste 429 → doppelt so lange Pause
    now += 31_000;
    expect(await h.sync.readNotes!(null, true)).toBe("paused");
    expect(h.mock.oneNoteCount.throttled).toBeGreaterThan(gedrosselt);
    expect(throttledFor(ONENOTE)).toBeGreaterThanOrEqual(60_000);
    expect(zeilen.some((z) => /onenote pausiert: alle Anfragen 30 s \(Stufe 1/.test(z))).toBe(true);
    expect(zeilen.some((z) => /onenote pausiert: alle Anfragen 60 s \(Stufe 2/.test(z))).toBe(true);
    // Stundenzeile beim ersten Ereignis der nächsten Stunde
    now += 3600_000;
    await h.sync.readNotes!(P, true);
    expect(zeilen.some((z) => /\[onenote\] anfragen\/h \d{4}-\d\d-\d\dT\d\dZ: \d+ gesendet, \d+ gedrosselt \(429\), \d+ ausgelassen \(Pause\)/.test(z))).toBe(true);
    weg();
  });

  it("Seite anlegen während der Drosselung: kein 9-s-Takt, die Warteschlange wartet die Pause ab; danach genau einmal angelegt", async () => {
    let now = Date.now();
    setThrottleClock(() => now);
    const h = await harness();
    await h.pull();
    expect(await h.sync.readNotes!(P)).toBe("ok");
    const sec = h.store.getState().sections.find((x) => x.graph)!;
    // OneNote drosselt ab jetzt (Pause gesetzt wie nach einer 429/20166)
    h.mock.inject({ method: "POST", path: /\/onenote\/sections\/[^/]+\/pages$/, status: 429, times: 1 });
    await h.change((d) => void createPage(d, sec.id, "Drossel-Testseite", new Date(now)));
    await h.sync.flush();
    const op = h.sync.queue.ops.find((o) => o.kind === "page.create")!;
    expect(op).toBeTruthy();
    expect(op.nextAt - Date.now()).toBeGreaterThanOrEqual(25_000);
    const vorher = h.mock.oneNoteCount.requests;
    await h.sync.flush();
    expect(h.mock.oneNoteCount.requests).toBe(vorher);
    // lokal angelegt: kein Link aus lokalen IDs
    const local = h.store.getState().pages.find((p) => p.title === "Drossel-Testseite")!;
    const st = h.store.getState();
    const nb = st.notebooks.find((n) => n.id === sec.notebookId)!;
    expect(local.graph).toBeUndefined();
    expect(oneNoteLink(st, nb, sec, local)).toBeUndefined();
    // Pause vorbei: genau einmal angelegt, Link mit echten IDs
    now += 60_000;
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
    await h.sync.flush();
    const posts = h.mock.allRequests().filter((r) => r.method === "POST" && /\/onenote\/sections\/[^/]+\/pages$/.test(r.path) && r.status < 300);
    expect(posts).toHaveLength(1);
    const page = h.store.getState().pages.find((p) => p.title === "Drossel-Testseite")!;
    expect(page.graph?.id).toBeTruthy();
    expect(oneNoteLink(h.store.getState(), nb, sec, page)).toBeTruthy();
  });
});

describe("Neu laden und Besitzer des Notizbuchs (#307)", () => {
  it("„Neu aus Microsoft 365 laden“: OneNote nicht im Durchgang, nächstes Öffnen liest neu, eine offene Ansicht gleich", async () => {
    const h = await harness();
    expect(await h.sync.readNotes!(P)).toBe("ok");
    expect(await h.sync.readNotes!(P)).toBe("cached");
    let offen = 0;
    const off = h.sync.onNotesReset!(() => void (offen += 1));
    const vorher = h.mock.oneNoteCount.requests;
    expect(await h.sync.rebuild()).toBe("done");
    off();
    expect(h.mock.oneNoteCount.requests).toBe(vorher);
    expect(offen).toBe(1);
    expect(await h.sync.readNotes!(P)).toBe("ok");
    expect(h.mock.oneNoteCount.requests).toBeGreaterThan(vorher);
  });

  it("Notizbuch des Projekts liegt unter „me“, ein Team ist gewählt: gefunden, neue Seite landet im bestehenden Notizbuch", async () => {
    const h = await harness();
    const nbId = h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.notebookId!;
    const t = h.mock.tenant;
    const [teamKey, team] = [...t.onenote.entries()].find(([, st]) => st.notebooks.has(nbId))!;
    const me = h.sync.status().account!.email.toLowerCase();
    const userKey = `user:${[...t.users.values()].find((u) => u.mail.toLowerCase() === me)!.id}`;
    expect(teamKey).not.toBe(userKey);
    const mine = t.onenote.get(userKey) ?? { notebooks: new Map(), sections: new Map(), pages: new Map() };
    t.onenote.set(userKey, mine);
    // Notizbuch samt Abschnitten und Seiten ins eigene OneNote
    mine.notebooks.set(nbId, team.notebooks.get(nbId)!);
    team.notebooks.delete(nbId);
    for (const [sid, sec] of [...team.sections]) if (sec._notebook === nbId) (mine.sections.set(sid, sec), team.sections.delete(sid));
    for (const [pid, pg] of [...team.pages]) if (mine.sections.has(pg._section as string)) (mine.pages.set(pid, pg), team.pages.delete(pid));
    const notizbuecher = () => [...t.onenote.values()].reduce((n, st) => n + st.notebooks.size, 0);
    const anzahl = notizbuecher();
    expect(await h.sync.readNotes!(P)).toBe("ok");
    const nb = h.store.getState().notebooks.find((n) => n.projectId === P)!;
    expect(nb.graph?.id).toBe(nbId);
    expect(nb.graph?.extra?.owner).toBe("me");
    const sec = h.store.getState().sections.find((x) => x.notebookId === nb.id && x.graph)!;
    await h.change((d) => void createPage(d, sec.id, "Neu im bestehenden Notizbuch", new Date()));
    await h.sync.flush();
    expect([...mine.pages.values()].some((pg) => pg.title === "Neu im bestehenden Notizbuch" && mine.sections.get(pg._section as string)?._notebook === nbId)).toBe(true);
    expect(notizbuecher()).toBe(anzahl);
    expect(h.sync.queue.recent.filter((r) => r.result === "failed").map((r) => r.op.kind)).toEqual([]);
  });
});

describe("Fehler beim Team-OneNote verhindert die Suche im eigenen nicht (#307)", () => {
  /** Notizbuch des Projekts im Mock unter „me“ verschieben */
  function insEigene(h: Awaited<ReturnType<typeof harness>>) {
    const nbId = h.store.getState().projects.find((p) => p.id === P)!.graph!.extra!.notebookId!;
    const t = h.mock.tenant;
    const [, team] = [...t.onenote.entries()].find(([, st]) => st.notebooks.has(nbId))!;
    const me = h.sync.status().account!.email.toLowerCase();
    const userKey = `user:${[...t.users.values()].find((u) => u.mail.toLowerCase() === me)!.id}`;
    const mine = t.onenote.get(userKey) ?? { notebooks: new Map(), sections: new Map(), pages: new Map() };
    t.onenote.set(userKey, mine);
    mine.notebooks.set(nbId, team.notebooks.get(nbId)!);
    team.notebooks.delete(nbId);
    for (const [sid, sec] of [...team.sections]) if (sec._notebook === nbId) (mine.sections.set(sid, sec), team.sections.delete(sid));
    return nbId;
  }
  for (const status of [403, 404]) {
    it(`Team antwortet ${status}: das Notizbuch unter „me“ wird trotzdem gefunden`, async () => {
      const h = await harness();
      const nbId = insEigene(h);
      h.mock.inject({ method: "GET", path: /\/groups\/[^/]+\/onenote\/notebooks/, status, times: 10 });
      expect(await h.sync.readNotes!(P)).toBe("ok");
      const nb = h.store.getState().notebooks.find((n) => n.projectId === P)!;
      expect(nb.graph?.id).toBe(nbId);
      expect(nb.graph?.extra?.owner).toBe("me");
    });
  }
  it("Gegenprobe: Team gedrosselt (429) – „me“ wird nicht gefragt, alles pausiert", async () => {
    const h = await harness();
    insEigene(h);
    h.mock.inject({ method: "GET", path: /\/groups\/[^/]+\/onenote\/notebooks/, status: 429, times: 10 });
    expect(await h.sync.readNotes!(P)).toBe("paused");
    expect(h.mock.requests.filter((r) => /\/me\/onenote\//.test(r.path))).toEqual([]);
    expect(throttledFor(ONENOTE)).toBeGreaterThan(0);
  });
});
