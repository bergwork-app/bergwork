// Rückmeldung 21.12.2026: der Abgleich mit den anderen im Team scheint nicht zu laufen. Belegt und
// hier mit erfundenen Daten nachgestellt:
// 1. Geteilte Mail-Listen (`.bergwork/mails/index.json`) im Delta-Weg: stand beim vollen Durchgang etwas in der
//    Warteschlange, wurde keine Liste gemerkt – jeder Delta-Abgleich wandte danach eine Stunde lang alle Listen erneut
//    an. Und 30 min nach dem Merken galten alle Listen als „fehlt“ (der gemerkte Stand hat keinen Inhalt): das erzwang
//    gezielte bzw. (bei vielen Projekten) volle Durchgänge mit ~680 Anfragen.
// 2. Kollegenkalender ohne Freigabe: alle 15 min derselbe 403, weil das stille Nachsehen der Rechte (IT-Freigabe
//    unvollständig) jede Bereichspause aufhob; jetzt bleibt die Pause und wächst bis zu einem Tag.
// 3. Leere Datei (Windows „Neu › Textdokument“): „Inhalt nicht gefunden“ statt einer leeren Datei in SharePoint.
// 4. Upload-Sitzung mit 400 invalidRequest (ZIP im Kanal): einmal ohne `fileSize`, Protokoll ohne Namen.
// 5. (0.1.93) Nach jedem Neustart las der erste Abgleich alle 72 Pläne samt Details – Planner drosselte, Aufgaben
//    zeigten „Planner nicht erreichbar“. Und ein 429 auf die Teamliste machte eine Minute lang „kein gemeinsames Team“:
//    Pläne nicht gelesen, wieder „Planner nicht erreichbar“, dafür To-Do-Listen gelesen.
// interne Notiz buero-protokoll-1221-team-372

import { afterEach, describe, expect, it } from "vitest";
import { assignConversation } from "../domain/mail";
import { sendChat } from "../domain/chat";
import { createFile } from "../domain/files";
import { toggleCalendar } from "../domain/onboarding-setup";
import { seed } from "../domain/seed";
import type { Attachment, ChatChannel, State } from "../domain/types";
import { onAppLog, recentLog } from "../platform/applog";
import { drivePath, type Json, type MockDrive } from "./mock/store";
import { createPullMemo, pullPlans, type PullContext } from "./pull";
import { harness, type Harness } from "./testing";
import { resetThrottle, setThrottleClock } from "./throttle";

/** Protokollzeilen ab jetzt (recentLog hält nur 300 Zeilen) */
let taps: (() => void)[] = [];
function mitlesen(): string[] {
  const lines: string[] = [];
  taps.push(onAppLog((_level, text) => void lines.push(text)));
  return lines;
}

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
  for (const off of taps) off();
  taps = [];
});

const P = "p-uferbogen";
const people = seed().people;
const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
const ALEX = people.find((p) => p.id === "u-alex")!.email;
const JANA = people.find((p) => p.id === "u-jana")!.email;

async function flushAll(h: Harness) {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

function projectsDrive(h: Harness): { drive: MockDrive; baseId: string } {
  const loc = h.mock.seed.state.setup!.projectsStorage;
  const drive = [...h.mock.tenant.drives.values()].find((x) => x.webUrl === loc.url)!;
  return { drive, baseId: drivePath(drive, drive.rootId, loc.path, true)!.id };
}

/** GET des Inhalts einer Mail-Liste (index.json, per Element-ID) seit `n` */
const indexReads = (h: Harness, n: number) => {
  const { drive } = projectsDrive(h);
  const ids = [...drive.items.values()].filter((x) => x.name === "index.json").map((x) => x.id);
  return h.mock.allRequests().slice(n).filter((r) => r.method === "GET" && ids.some((id) => r.path.includes(`/items/${id}/content`))).length;
};
const lastDriveLine = () => recentLog().filter((l) => /\[abgleich\] Projektordner: /.test(l)).at(-1) ?? "";
const reapplied = (lines: string[]) => lines.filter((l) => /geteilte Mail-Listen neu gelesen/.test(l)).length;

/** Chef teilt eine Mail ins Projekt, ein Kollege (Projektmitglied) sieht sie: das Konto des Kollegen */
async function sharedList(clock: () => number) {
  const chef = await harness({ user: TOBIAS, now: clock });
  const incoming = chef.mock.receive(TOBIAS, { subject: "Grenzstein Nord", from: "erika.sommer@example.org", body: "Der Stein fehlt." });
  await chef.pull();
  const original = chef.store.getState().mails.find((m) => m.graph?.id === incoming.id)!;
  await chef.change((d) => assignConversation(d, original.conversationId, P));
  await flushAll(chef);
  const alex = await harness({ mock: chef.mock, user: ALEX, now: clock });
  await alex.change((d) => void d.projects.find((p) => p.id === P)!.memberIds.push(d.me));
  await flushAll(alex);
  await alex.sync.syncNow();
  expect(alex.store.getState().mails.some((m) => m.shared && m.internetMessageId === original.internetMessageId)).toBe(true);
  return alex;
}

describe("Rückmeldung 21.12.2026 – Team-Abgleich (#372)", () => {
  it("Mail-Liste 30 min nach dem Merken: im Delta-Weg kein Nachlesen des Projektordners (vorher alle Listen „fehlt“ → voller Durchgang)", async () => {
    let clock = Date.now();
    const alex = await sharedList(() => clock);
    clock += 60_000;
    await alex.sync.syncNow();
    // ein Kollege legt ein Projekt an: neuer Ordner auf Projektebene → voller Durchgang; die Liste ist gemerkt (ohne Inhalt)
    const { drive, baseId } = projectsDrive(alex);
    drivePath(drive, baseId, "26-099 Neues Projekt", true);
    clock += 5 * 60_000;
    await alex.sync.syncNow();
    expect(lastDriveLine()).toMatch(/Projektordner: voll \(/);
    // 32 min nach dem Merken, nichts geändert (Büro 07:30:57: „47 Projektordner geändert, Delta 0 Änderungen“ → voll)
    clock += 26 * 60_000;
    const n = alex.mock.allRequests().length;
    await alex.sync.syncNow();
    expect(lastDriveLine()).toMatch(/Projektordner: Delta \d+ Änderungen, 0 Projektordner nachgelesen/);
    expect(indexReads(alex, n), "keine Mail-Liste neu geladen").toBe(0);
  }, 60_000);

  it("voller Durchgang mit voller Warteschlange: der nächste ruhige Delta-Abgleich merkt die Listen (vorher eine Stunde lang jedes Mal neu angewandt)", async () => {
    let clock = Date.now();
    const alex = await sharedList(() => clock);
    // eigene Änderung, die gerade nicht durchgeht (Outlook gestört): sie steht während des vollen Durchgangs aus
    alex.mock.inject({ method: "PATCH", path: /\/me\/messages\//, status: 503, times: 50 });
    await alex.change((d) => {
      const m = d.mails.find((x) => x.graph && !x.shared)!;
      m.read = !m.read;
    });
    clock += 61 * 60_000;
    await alex.sync.syncNow();
    expect(lastDriveLine()).toMatch(/Projektordner: voll \(/);
    expect(alex.sync.queue.size).toBeGreaterThan(0);
    alex.mock.clearInjections();
    await flushAll(alex);
    expect(alex.sync.queue.size).toBe(0);
    // drei ruhige Abgleiche im Delta-Weg: höchstens einer wendet die Listen noch an (und merkt sie)
    const lines = mitlesen();
    for (let i = 0; i < 3; i += 1) {
      clock += 60_000;
      await alex.sync.syncNow();
    }
    expect(lastDriveLine()).toMatch(/Projektordner: Delta /);
    expect(lines.filter((l) => /\[abgleich\] Projektordner: Delta /.test(l))).toHaveLength(3);
    expect(reapplied(lines)).toBeLessThanOrEqual(1);
  }, 60_000);

  it("Kollegenkalender bleibt verweigert (403): Pause wächst, das stille Nachsehen der Rechte hebt sie nicht auf", async () => {
    let clock = Date.now();
    const h = await harness({ now: () => clock });
    const me = h.store.getState().me;
    const other = h.store.getState().people.find((p) => p.id !== me && p.email)!;
    await h.change((d) => toggleCalendar(d, other.id, true));
    h.mock.inject({ method: "GET", path: /\/users\/[^/]+\/calendarView/, status: 403, times: 1000, body: { error: { code: "ErrorAccessDenied", message: "Access is denied. Check credentials and try again." } } });
    const asked = () => h.mock.requests.filter((r) => r.method === "GET" && /^\/users\/[^/]+\/calendarView/.test(r.path)).length;
    const lines = mitlesen();
    await h.sync.syncNow();
    expect(asked()).toBe(1);
    // eine Stunde im Minutentakt (Büro: jeder Abgleich minütlich, Rechte alle 15 min still neu gelesen)
    for (let i = 0; i < 61; i += 1) {
      clock += 60_000;
      await h.sync.syncNow();
    }
    // Rechte wurden still nachgesehen (IT-Freigabe im Mock unvollständig wie im Büro; die Test-Anmeldung kann sie nicht
    // wirklich neu holen – vorher hob schon der Versuch alle Pausen auf)
    expect(lines.some((l) => /\[konto\] Berechtigungen (neu gelesen|still neu lesen gescheitert)/.test(l))).toBe(true);
    // vorher: 0, 15, 30, 45, 60 min (5×) mit „1. Fehlschlag in Folge“; jetzt 0, 15, 45 min (15 → 30 → 60 min Pause)
    expect(asked()).toBe(3);
    const pause = h.sync.areaPauses?.().find((p) => p.name.toLowerCase() === `calendar:${other.email.toLowerCase()}`);
    expect(pause?.fails).toBe(3);
    // „Neu prüfen“ von Hand hebt sie weiter sofort auf
    // (die Test-Anmeldung kann die Rechte nicht neu holen; die Pausen sind vorher schon aufgehoben)
    await h.sync.refreshAccess().catch(() => undefined);
    await h.sync.syncNow();
    expect(asked()).toBe(4);
  }, 60_000);
});

describe("Rückmeldung 21.12.2026 – Planner nach Neustart und bei gedrosselter Teamliste (#372, 0.1.93)", () => {
  it("Neustart: bekannte Pläne reihum statt alle auf einmal, unbekannte sofort", async () => {
    const h = await harness();
    await h.pull();
    // Büro: 72 Pläne im Team – hier 30 erfundene zusätzlich (ohne Aufgaben), alle „im Zustand bekannt“ bis auf einen
    const group = ([...h.mock.tenant.plans.values()][0]!.container as { containerId: string }).containerId;
    for (let i = 0; i < 30; i += 1) {
      const id = `plan-erfunden-${i}`;
      h.mock.tenant.plans.set(id, { id, title: `Plan ${i}`, container: { url: `https://graph.microsoft.com/v1.0/groups/${group}`, containerId: group, type: "group" }, "@odata.etag": 'W/"v1"', _v: 1 } as Json);
    }
    const all = [...h.mock.tenant.plans.values()].filter((p) => (p.container as { containerId: string }).containerId === group).map((p) => p.id as string);
    const unknown = "plan-erfunden-29";
    // frisches Gedächtnis wie nach einem Neustart (Update)
    const known = { pageModified: () => undefined, docEtag: () => undefined, task: () => undefined, plan: (id: string) => id !== unknown } as PullContext["known"];
    const read = await pullPlans(h.sync.transport, group, { memo: createPullMemo(), known, now: () => Date.now() });
    const ids = read.pulls.map((x) => x.plan.id);
    expect(read.listed).toHaveLength(all.length);
    expect(ids).toContain(unknown);
    // vorher alle (Büro: 72/72 → 21× 429); jetzt ein Zehntel reihum plus die unbekannten und die mit eigenen Aufgaben
    expect(all.length).toBeGreaterThan(30);
    expect(ids.length).toBeLessThan(all.length / 2);
  }, 60_000);

  it("Teamliste gedrosselt (429), Firmenteam bekannt: Planner wird gelesen, kein „Planner nicht erreichbar“, keine To-Do-Listen", async () => {
    const h = await harness();
    await h.pull();
    expect(h.store.getState().graph?.tasksAccess?.read).toBe("ok");
    // Büro 08:18: Teams drosselt (429 mit Retry-After 60 s) – der nächste Abgleich fragt die Teamliste gar nicht erst
    h.mock.inject({ method: "GET", path: /^\/teams\/[^/]+\/channels/, status: 429, retryAfter: 60 });
    await h.pull();
    const n = h.mock.requests.length;
    await h.pull();
    const since = h.mock.requests.slice(n);
    expect(h.store.getState().graph?.tasksAccess?.read).toBe("ok");
    expect(since.some((r) => /\/planner\/plans/.test(r.path)), "Pläne gelesen").toBe(true);
    expect(since.some((r) => /^\/me\/todo\/lists/.test(r.path)), "keine To-Do-Listen im Planner-Betrieb").toBe(false);
  }, 60_000);
});

describe("Rückmeldung 21.12.2026 – Dateien (#372)", () => {
  const PROJECT = "p-sonnenhain";

  it("leere Datei (Windows „Neu › Textdokument“) wird hochgeladen, nicht „Inhalt nicht gefunden“", async () => {
    const h = await harness({ onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.projectId === PROJECT).map((r) => r.id)), blob: async (key) => (key === "leer" ? "" : null) });
    await h.pull();
    const lines = mitlesen();
    const root = h.store.getState().fileRoots.find((r) => r.projectId === PROJECT && r.graph)!.id;
    let id = "";
    await h.change((d) => void (id = createFile(d, { rootId: root, parentId: null, name: "Neues Textdokument.txt", mime: "text/plain", content: { type: "blob", key: "leer" } }).id));
    await flushAll(h);
    const f = h.store.getState().files.find((x) => x.id === id)!;
    expect(f.graph?.id, "in SharePoint angelegt").toBeTruthy();
    const put = h.mock.allRequests().find((r) => r.method === "PUT" && /Neues%20Textdokument\.txt|Neues Textdokument\.txt/.test(decodeURIComponent(r.path)));
    expect(put).toBeTruthy();
    expect(lines.filter((l) => /contentOfNotFound|nicht gefunden/.test(l))).toEqual([]);
  }, 60_000);

  it("leerer Chat-Anhang geht als leere Datei, nicht „Inhalt fehlt“", async () => {
    const h = await harness({ blob: async (key) => (key === "leer" ? "" : null) });
    const ch = chatWith(h.store.getState(), JANA);
    const att: Attachment = { id: "att-leer", name: "leer.txt", mime: "text/plain", size: 0, content: { type: "blob", key: "leer" } };
    let mid: string | null = null;
    await h.change((d) => void (mid = sendChat(d, ch.id, "Datei", { attachments: [att] })));
    await flushAll(h);
    const m = h.store.getState().chat.find((x) => x.id === mid)!;
    expect(m.sendError).toBeUndefined();
    expect(m.graph?.id).toBeTruthy();
  }, 60_000);

  it("Upload-Sitzung: lehnt Microsoft `fileSize` mit 400 invalidRequest ab, geht es ohne – Protokoll ohne Dateinamen", async () => {
    const h = await harness();
    const ch = h.store.getState().channels.find((c) => c.projectId === PROJECT)!;
    // so im Büro: jeder Versuch 400 invalidRequest bei createUploadSession (hier nur, solange `fileSize` im Körper steht)
    h.mock.inject({ method: "POST", path: /createUploadSession/, status: 400, times: 100, body: { error: { code: "invalidRequest", message: "Invalid request" } }, when: (b) => !!(b as { item?: { fileSize?: number } } | undefined)?.item?.fileSize });
    const big = "x".repeat(5 * 1024 * 1024 + 7);
    const name = "26-001 Erfundene Unterlagen.zip";
    const att: Attachment = { id: "att-zip", name, mime: "application/zip", size: big.length, content: { type: "text", text: big } };
    let mid: string | null = null;
    const all = mitlesen();
    await h.change((d) => void (mid = sendChat(d, ch.id, "Unterlagen", { attachments: [att] })));
    await flushAll(h);
    const m = h.store.getState().chat.find((x) => x.id === mid)!;
    expect(m.sendError).toBeUndefined();
    expect(m.graph?.id).toBeTruthy();
    const lines = all.filter((l) => /\[upload\]/.test(l));
    expect(lines.some((l) => /createUploadSession 400 invalidRequest – \d+ kB, Name \d+ Zeichen \(.+\), Endung zip; nochmal ohne fileSize/.test(l))).toBe(true);
    expect(lines.some((l) => /ohne fileSize → 200/.test(l))).toBe(true);
    for (const l of lines) expect(l).not.toContain("Erfundene");
    expect(h.mock.violations).toEqual([]);
  }, 60_000);
});

/** Chat, dessen Mitglieder genau diese Personen (neben mir) sind */
function chatWith(s: State, ...addresses: string[]): ChatChannel {
  const ids = addresses.map((a) => s.people.find((p) => p.email.toLowerCase() === a.toLowerCase())!.id);
  return s.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.length === ids.length + 1 && ids.every((id) => c.memberIds.includes(id)))!;
}
