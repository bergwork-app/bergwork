// Vertragstest „Benachrichtigen“ (Gesamtliste #174/#184, Rückmeldung 25.11.2026: Aufgaben, Mails usw. bekommen einen
// Knopf „Benachrichtigen“ mit Personenwahl; beim Empfänger erscheint oben eine Zahl; interne Notiz notify-button-174). Kein eigener Server: A schreibt in den
// Projektordner `.bergwork/hinweise/<Entra-ID von A>.json`, B liest sie im Abgleich bzw. gezielt im Puls.
// Robust im Team: B offline, zwei Geräte von B (gesehen auf einem = auf allen), zwei Geräte von A schreiben gleichzeitig
// (nichts verloren, nichts doppelt), Objekt gelöscht, erledigt, Rückgängig.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { createPrefStore, type PrefStore } from "../domain/account-prefs";
import { ackFields, flaggedProjects, noticeFeed, openCount, SEEN_PREFIX, SINCE_KEY } from "../domain/notices";
import { notifyColleague } from "../domain/notices";
import { completeTask, deleteTask } from "../domain/tasks";
import { sendMail } from "../domain/mail-actions";
import { sendChat } from "../domain/chat";
import type { State } from "../domain/types";
import { resetThrottle, setThrottleClock } from "./throttle";
import { dumpRequests, harness, type Harness } from "./testing";
import { b64, unb64, type MockDriveItem } from "./mock/store";
import type { NoticeDoc } from "./notice-share";

afterAll(() => dumpRequests());
afterEach(() => {
  resetThrottle();
  setThrottleClock(Date.now);
});

const P = "p-uferbogen";
const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const JANA = mail("u-jana");
const LUKAS = mail("u-lukas");

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), key: () => null, length: 0 };
}

const aad = (h: Harness) => h.sync.status().account!.userId!;
const flushAll = async (h: Harness) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const personBy = (s: State, address: string) => s.people.find((p) => p.email.toLowerCase() === address.toLowerCase())!;
/** Aufgabe im Projekt mit Planner-ID (auf jedem Gerät dieselbe Planner-ID, eigene lokale ID) */
const plannerTasks = (h: Harness) => h.store.getState().tasks.filter((t) => t.projectId === P && t.graph?.id && !t.deleted && !t.completedAt);
const sameTask = (h: Harness, plannerId: string) => h.store.getState().tasks.find((t) => t.graph?.id === plannerId);

function noticeFiles(h: Harness): MockDriveItem[] {
  return [...h.mock.tenant.drives.values()].flatMap((d) => [...d.items.values()].filter((x) => !x.folder && x.parentId && d.items.get(x.parentId)?.name === "hinweise"));
}
const docOf = (x: MockDriveItem) => JSON.parse(unb64(x.content!)) as NoticeDoc;

const feedOf = (h: Harness, prefs?: PrefStore, now = Date.now()) => noticeFeed(h.store.getState(), { seen: prefs ? prefs.group(SEEN_PREFIX) : {}, now });

async function office() {
  let clock = Date.now();
  setThrottleClock(() => clock);
  const jana = await harness({ user: JANA, now: () => clock });
  const lukasPrefs = createPrefStore(memory(), "desktop", () => clock);
  const lukas = await harness({ mock: jana.mock, user: LUKAS, now: () => clock, prefs: lukasPrefs });
  // projekt.json des Mocks stammt aus den Beispieldaten – im Team sind die Konten per Entra-ID
  for (const h of [jana, lukas]) {
    await h.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(h);
  }
  await jana.pull();
  await lukas.pull();
  return { jana, lukas, lukasPrefs, tick: (ms: number) => (clock += ms), now: () => clock };
}

async function notify(h: Harness, plannerId: string, to: string) {
  let id = "";
  await h.change((d) => {
    const task = d.tasks.find((t) => t.graph?.id === plannerId)!;
    id = notifyColleague(d, "task", task.id, personBy(d, to).id)!.id;
  });
  await flushAll(h);
  return id;
}

describe("Benachrichtigen (#174/#184)", () => {
  it("A benachrichtigt B an einer Aufgabe → Datei des Absenders im Projektordner → B (offline gewesen) sieht sie mit Zahl und ! am Projekt", async () => {
    const { jana, lukas, lukasPrefs } = await office();
    const task = plannerTasks(jana)[0]!;
    const id = await notify(jana, task.graph!.id, LUKAS);

    // genau eine Datei, die des Absenders; Empfänger und Objekt nur über Entra-ID und Planner-ID, keine Namen
    const files = noticeFiles(jana);
    expect(files.map((f) => f.name)).toEqual([`${aad(jana)}.json`]);
    expect(files[0]!.lastModifiedBy).toBe(aad(jana));
    const doc = docOf(files[0]!);
    expect(doc.format).toBe(1);
    expect(doc.person).toBe(aad(jana));
    expect(Object.keys(doc.notices)).toEqual([id]);
    // (Rückmeldung 27.11.) lesbar für alle mit Zugriff auf den Ordner, auch Gäste: nur Element-ID, Art, Absender, Empfänger,
    // Zeit – kein Titel, kein Freitext, keine Namen, keine Adressen, keine Pfade
    expect(Object.keys(doc).sort()).toEqual(["format", "notices", "person"]);
    expect(doc.notices[id]).toEqual({ to: aad(lukas), kind: "task", ref: { g: task.graph!.id }, at: expect.any(String) });
    const raw = unb64(files[0]!.content!);
    for (const secret of [task.title, LUKAS, JANA, personBy(jana.store.getState(), LUKAS).name, personBy(jana.store.getState(), JANA).name]) expect(raw).not.toContain(secret);
    // neu angelegt nur, wenn es sie noch nicht gab
    const puts = jana.mock.allRequests().filter((r) => r.method === "PUT" && r.path.includes("/.bergwork/hinweise/"));
    expect(puts).toHaveLength(1);
    expect(puts[0]!.path).toContain("conflictBehavior=fail");

    // B war offline (hat seither nicht abgeglichen): beim nächsten Abgleich da, führt zu seiner eigenen Kopie der Aufgabe
    expect(feedOf(lukas, lukasPrefs)).toEqual([]);
    await lukas.pull();
    const feed = feedOf(lukas, lukasPrefs);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ kind: "ping", what: "task", state: "open", from: personBy(lukas.store.getState(), JANA).id, projectId: P });
    expect(feed[0]!.target!.id).toBe(sameTask(lukas, task.graph!.id)!.id);
    // Titel aus der eigenen Kopie (die Datei trägt keinen)
    expect(feed[0]!.title).toBe(task.title);
    expect(openCount(feed)).toBe(1);
    expect([...flaggedProjects(feed)]).toEqual([P]);
    // A selbst bekommt nichts angezeigt
    expect(feedOf(jana)).toEqual([]);
    // Abgleich ohne Änderung liest die Datei nicht noch einmal
    const reads = () => lukas.mock.allRequests().filter((r) => r.method === "GET" && /\/content$/.test(r.path)).length;
    const n = reads();
    await lukas.pull();
    expect(reads()).toBe(n);
    expect(jana.mock.violations ?? []).toEqual([]);
  });

  it("B hat zwei Geräte: abgehakt am PC = abgehakt am Laptop; die Aufgabe bleibt offen (gesehen ≠ erledigt)", async () => {
    let clock = Date.now();
    const now = () => clock;
    // B = Startnutzer des Mocks (hat ein OneDrive mit App-Ordner für chat.json)
    const pcPrefs = createPrefStore(memory(), "desktop", now);
    const pc = await harness({ now, prefs: pcPrefs });
    const jana = await harness({ mock: pc.mock, user: JANA, now });
    await jana.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
    await flushAll(jana);
    const laptopPrefs = createPrefStore(memory(), "desktop", now);
    const laptop = await harness({ mock: pc.mock, now, prefs: laptopPrefs });
    const b = pc.store.getState().people.find((p) => p.id === pc.store.getState().me)!.email;
    const task = plannerTasks(jana)[1]!;
    await notify(jana, task.graph!.id, b);
    await pc.pull();
    await laptop.pull();
    expect(openCount(feedOf(pc, pcPrefs))).toBe(1);
    expect(openCount(feedOf(laptop, laptopPrefs))).toBe(1);
    // am PC „zur Kenntnis genommen“
    clock += 1_000;
    for (const [k, v] of Object.entries(ackFields(feedOf(pc, pcPrefs), now()))) pcPrefs.set(SEEN_PREFIX + k, v);
    expect(openCount(feedOf(pc, pcPrefs))).toBe(0);
    await flushAll(pc);
    expect(pcPrefs.dirty()).toEqual([]);
    // (d) das Gerät, das den Haken als Nächstes aus dem Konto liest, trägt den Eintrag beim Absender aus
    pc.mock.clearRequests();
    await laptop.pull();
    expect(openCount(feedOf(laptop, laptopPrefs))).toBe(0);
    await flushAll(laptop);
    // die Aufgabe selbst ist weiter offen
    expect(sameTask(laptop, task.graph!.id)!.completedAt).toBeUndefined();
    // nur mit If-Match, die Datei bleibt
    const clears = pc.mock.requests.filter((r) => r.method !== "GET" && r.path.includes("/.bergwork/hinweise/"));
    expect(clears.length).toBeGreaterThan(0);
    for (const r of clears) {
      expect(r.method).toBe("PUT");
      expect(r.headers["if-match"]).toBeTruthy();
    }
    const files = noticeFiles(jana);
    expect(files).toHaveLength(1);
    expect(docOf(files[0]!).notices).toEqual({});
    expect(laptop.store.getState().notices ?? []).toEqual([]);
    await pc.pull();
    await flushAll(pc);
    expect(pc.store.getState().notices ?? []).toEqual([]);
  });

  it("A's zwei Geräte benachrichtigen gleichzeitig: beide Einträge kommen an, keiner doppelt", async () => {
    const { jana, lukas, lukasPrefs, now } = await office();
    let race: (() => Promise<void>) | null = null;
    // zweites Gerät von A: vor seinem Schreiben schreibt das erste dazwischen (gleiche Datei, ETag geändert → 412)
    const janaPhone = await harness({
      mock: jana.mock,
      user: JANA,
      now,
      wrapFetch: (f) => async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (race && init?.method === "PUT" && url.includes("/.bergwork/hinweise/")) {
          const r = race;
          race = null;
          await r();
        }
        return f(input, init);
      },
    });
    const [t1, t2] = plannerTasks(jana);
    let viaPc = "";
    race = async () => void (viaPc = await notify(jana, t1!.graph!.id, LUKAS));
    const viaPhone = await notify(janaPhone, t2!.graph!.id, LUKAS);
    expect(viaPc).not.toBe("");
    const files = noticeFiles(jana);
    expect(files).toHaveLength(1);
    expect(Object.keys(docOf(files[0]!).notices).sort()).toEqual([viaPc, viaPhone].sort());
    // das zweite Gerät musste neu lesen (If-Match abgelehnt), ging aber nicht verloren
    expect(janaPhone.mock.allRequests().some((r) => r.method === "PUT" && r.path.includes("/.bergwork/hinweise/") && r.headers["if-match"])).toBe(true);
    await lukas.pull();
    const feed = feedOf(lukas, lukasPrefs);
    expect(feed.map((e) => e.key).sort()).toEqual([`n:${viaPc}`, `n:${viaPhone}`].sort());
  });

  it("Objekt gelöscht → ohne Zahl als nicht mehr vorhanden; erledigt → weg; Rückgängig → aus der Datei", async () => {
    const { jana, lukas, lukasPrefs, tick } = await office();
    const [a, b, c] = plannerTasks(jana);
    await notify(jana, a!.graph!.id, LUKAS);
    await notify(jana, b!.graph!.id, LUKAS);
    await lukas.pull();
    expect(openCount(feedOf(lukas, lukasPrefs))).toBe(2);
    // A löscht die eine Aufgabe, erledigt die andere
    await jana.change((d) => deleteTask(d, d.tasks.find((t) => t.graph?.id === a!.graph!.id)!.id));
    await jana.change((d) => void completeTask(d, d.tasks.find((t) => t.graph?.id === b!.graph!.id)!.id));
    await flushAll(jana);
    tick(60_000);
    // bis zum Aufräumen: gelöscht zeigt sich ohne Zahl als „nicht mehr vorhanden“, erledigt gar nicht
    const st = lukas.store.getState();
    const gone = noticeFeed({ ...st, tasks: st.tasks.filter((t) => t.graph?.id !== a!.graph!.id).map((t) => (t.graph?.id === b!.graph!.id ? { ...t, completedAt: new Date().toISOString() } : t)), graph: { ...st.graph!, lastSync: new Date(Date.now() + 60_000).toISOString() } }, { seen: {}, now: Date.now() });
    expect(gone.map((e) => e.state)).toEqual(["gone"]);
    expect(openCount(gone)).toBe(0);
    expect(flaggedProjects(gone).size).toBe(0);
    // (d) nach dem Abgleich: der Empfänger trägt beide Einträge beim Absender aus, mit If-Match
    lukas.mock.clearRequests();
    await lukas.pull();
    await flushAll(lukas);
    for (const r of lukas.mock.requests.filter((x) => x.method !== "GET" && x.path.includes("/.bergwork/hinweise/"))) expect(r.headers["if-match"]).toBeTruthy();
    expect(Object.keys(docOf(noticeFiles(jana)[0]!).notices)).toEqual([]);
    expect(feedOf(lukas, lukasPrefs)).toEqual([]);

    // Rückgängig nach dem Benachrichtigen: der Eintrag fällt aus der Datei, B sieht nichts
    const before = 0;
    await notify(jana, c!.graph!.id, LUKAS);
    expect(Object.keys(docOf(noticeFiles(jana)[0]!).notices)).toHaveLength(before + 1);
    jana.store.undo();
    await jana.sync.flush();
    await flushAll(jana);
    expect(Object.keys(docOf(noticeFiles(jana)[0]!).notices)).toHaveLength(before);
    await lukas.pull();
    expect(feedOf(lukas, lukasPrefs).some((e) => e.title === c!.title)).toBe(false);
  });

  it("Puls: B sieht die Benachrichtigung nach einem Takt, ohne vollen Abgleich; neue Mails zählen ab dem Startpunkt", async () => {
    const { jana, lukas, lukasPrefs, tick, now } = await office();
    // erste Benachrichtigung im Projekt legt den Ordner an – der volle Abgleich lernt ihn
    await notify(jana, plannerTasks(jana)[0]!.graph!.id, LUKAS);
    await lukas.pull();
    await lukas.sync.pulseNow!();
    tick(3_000);
    const second = await notify(jana, plannerTasks(jana)[1]!.graph!.id, LUKAS);
    lukas.mock.clearRequests();
    tick(3_000);
    await lukas.sync.pulseNow!();
    expect(feedOf(lukas, lukasPrefs).some((e) => e.key === `n:${second}`)).toBe(true);
    // gezielt: die eine Datei, nicht alle Projektordner
    expect(lukas.mock.requests.filter((r) => r.method === "GET" && /projekt\.json/.test(r.path))).toEqual([]);
    expect(lukas.mock.requests.filter((r) => r.method === "GET" && /\/content$/.test(r.path))).toHaveLength(1);

    // #184: ohne Startpunkt keine Mails (sonst stünde beim ersten Start der ganze Posteingang da) …
    const s = lukas.store.getState();
    const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.id;
    const unreadOld = s.mails.filter((m) => m.mailboxId === own && m.folderId === `${own}:inbox` && !m.read && m.direction === "in");
    expect(noticeFeed(s, { seen: lukasPrefs.group(SEEN_PREFIX), now: now() }).filter((e) => e.kind === "mail")).toEqual([]);
    // … mit Startpunkt nur, was danach kam
    lukasPrefs.set(SEEN_PREFIX + SINCE_KEY, new Date(now()).toISOString());
    expect(noticeFeed(s, { seen: lukasPrefs.group(SEEN_PREFIX), now: now() }).filter((e) => e.kind === "mail" && unreadOld.some((m) => m.id === e.key.slice(2)) && e.at < new Date(now()).toISOString())).toEqual([]);
  });

  it("(b) neue Mail und neue Chatnachricht: nur beim Empfänger abgeleitet – ohne Knopfdruck kein Schreiben in die Ablage", async () => {
    const { jana, lukas, now } = await office();
    const sj = jana.store.getState();
    const box = sj.mailboxes.find((m) => m.kind === "personal" && m.ownerId === sj.me)!;
    const since = new Date(now() - 60_000).toISOString();
    await jana.change((d) => void sendMail(d, { mailboxId: box.id, to: [{ name: "Lukas", email: LUKAS }], cc: [], bcc: [], subject: "Planstand", body: "anbei", attachments: [] }));
    const chat = sj.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.includes(personBy(sj, LUKAS).id))!;
    await jana.change((d) => void sendChat(d, chat.id, "Bist du heute im Büro?"));
    await flushAll(jana);
    lukas.mock.clearRequests();
    await lukas.pull();
    await flushAll(lukas);
    const seen: Record<string, string> = { [SINCE_KEY]: since };
    const feed = noticeFeed(lukas.store.getState(), { seen, now: Date.now() });
    expect(feed.some((e) => e.kind === "mail" && e.title === "Planstand")).toBe(true);
    expect(feed.some((e) => e.kind === "chat" && e.preview === "Bist du heute im Büro?")).toBe(true);
    // abhaken ändert nur den eigenen Stand (Konto), nie die Ablage
    for (const [k, v] of Object.entries(ackFields(feed, now()))) seen[k] = v;
    expect(openCount(noticeFeed(lukas.store.getState(), { seen, now: Date.now() }))).toBe(0);
    await lukas.pull();
    await flushAll(lukas);
    expect(lukas.mock.requests.filter((r) => r.method !== "GET" && r.path.includes("/.bergwork/hinweise/"))).toEqual([]);
    expect(noticeFiles(lukas)).toEqual([]);
    // Mail und Chat bleiben offen (gesehen ≠ erledigt)
    expect(lukas.store.getState().mails.find((m) => m.subject === "Planstand")!.done).toBe(false);
  });

  it("(d) Altersgrenze und ausgetretenes Teammitglied: der Absender räumt seine Datei auf, ohne eigenen Klick nur dabei", async () => {
    const { jana, lukas, now } = await office();
    const id = await notify(jana, plannerTasks(jana)[0]!.graph!.id, LUKAS);
    const file = noticeFiles(jana)[0]!;
    const doc = docOf(file);
    const old = new Date(now() - 31 * 86_400_000).toISOString();
    // von Hand dazugelegt: ein alter Eintrag an B und einer an jemanden, der nicht mehr im Team ist
    doc.notices["n-alt"] = { to: aad(lukas), kind: "task", ref: { g: "planner-alt" }, at: old };
    doc.notices["n-weg"] = { to: "00000000-0000-0000-0000-00000000dead", kind: "task", ref: { g: "planner-weg" }, at: new Date(now()).toISOString() };
    file.content = b64(JSON.stringify(doc));
    file.version += 1;
    // B: den alten zeigt er nicht, den aktuellen schon
    await lukas.pull();
    expect(feedOf(lukas).map((e) => e.key)).toEqual([`n:${id}`]);
    // neue Sitzung von A (zweites Gerät): räumt einmal auf, mit If-Match; der aktuelle Eintrag bleibt
    jana.mock.clearRequests();
    const phone = await harness({ mock: jana.mock, user: JANA, now });
    await phone.pull();
    await flushAll(phone);
    await flushAll(lukas);
    const after = docOf(noticeFiles(jana)[0]!);
    expect(Object.keys(after.notices)).toEqual([id]);
    const puts = phone.mock.requests.filter((r) => r.method === "PUT" && r.path.includes("/.bergwork/hinweise/"));
    expect(puts.length).toBeGreaterThan(0);
    for (const r of puts) expect(r.headers["if-match"], r.path).toBeTruthy();
    // nie gelöscht
    expect(jana.mock.allRequests().filter((r) => r.method === "DELETE" && r.path.includes("hinweise"))).toEqual([]);
  });
});
