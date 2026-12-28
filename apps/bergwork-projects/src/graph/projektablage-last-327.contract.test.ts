// Rückmeldung 17.12.2026: der Abgleich mit OneDrive ist auf einem Gerät durcheinander. Die
// Projektordner wurden bis zu 22-mal je Stunde voll gelesen (~600 Graph-Anfragen je Durchgang, $batch-Teile einzeln
// gezählt): alle 10 min (Frist), nach jeder geänderten projekt.json und nach jeder Drosselung gleich im nächsten Takt
// wieder. SharePoint drosselte das Konto (429 activityLimitReached auf drive). Jetzt: das Delta sagt, welche
// Projektordner sich geändert haben, nur die werden nachgelesen; nach 429 pausiert der Bereich mindestens 5 min.
// interne Notiz projektablage-last-327

import { afterEach, describe, expect, it } from "vitest";
import { harness } from "./testing";
import { resetThrottle, setThrottleClock } from "./throttle";
import { recentLog } from "../platform/applog";
import { b64, drivePath, putFile, unb64, type MockDrive } from "./mock/store";
import { DRIVE_FULL_MS } from "./pull";

afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

type H = Awaited<ReturnType<typeof harness>>;

/**
 * Anfragen des Bereichs Projektordner seit `n` ($batch-Teile einzeln, wie SharePoint sie zählt; der Mock führt jeden Teil
 * auf): Ablageort prüfen, Delta, Auflisten der Hauptablage, projekt.json suchen
 */
const driveRequests = (h: H, n: number) => {
  const { baseId } = projectsDrive(h);
  return h.mock.requests.slice(n).filter((r) => r.path.includes(`/items/${baseId}?`) || r.path.includes(`/items/${baseId}/children`) || /\/root\/delta|\.bergwork\/projekt\.json\?/.test(r.path)).length;
};
const probes = (h: H, n: number) => h.mock.requests.slice(n).filter((r) => r.method === "GET" && /\.bergwork\/projekt\.json\?\$select/.test(r.path)).length;
const lastCount = () => {
  const line = recentLog().filter((l) => /\[abgleich\] Projektordner: .*\d+ Anfragen/.test(l)).at(-1) ?? "";
  return { line, n: Number(/(\d+) Anfragen/.exec(line)?.[1] ?? NaN) };
};

function projectsDrive(h: H): { drive: MockDrive; baseId: string } {
  const loc = h.mock.seed.state.setup!.projectsStorage;
  const drive = [...h.mock.tenant.drives.values()].find((x) => x.webUrl === loc.url)!;
  return { drive, baseId: drivePath(drive, drive.rootId, loc.path, true)!.id };
}

/** Projektordner mit projekt.json (Mock): Ordner, .bergwork-Ordner, projekt.json */
function projectFolder(h: H, index = 0) {
  const { drive, baseId } = projectsDrive(h);
  const metas = [...drive.items.values()].filter((x) => x.name === "projekt.json" && drive.items.get(x.parentId!)?.name === ".bergwork" && drive.items.get(drive.items.get(x.parentId!)!.parentId!)?.parentId === baseId);
  const meta = metas[index]!;
  const dot = drive.items.get(meta.parentId!)!;
  return { drive, folder: drive.items.get(dot.parentId!)!, dot, meta };
}

/**
 * bis zu zwei Abgleichen hintereinander ohne Nachlesen: eigene Heilungen nach den ersten Abgleichen schreiben noch in
 * projekt.json – das liest der Abgleich danach gezielt nach (das eigene Schreiben meldet das Delta wie ein fremdes)
 */
async function quiet(h: H) {
  let calm = 0;
  for (let i = 0; i < 8 && calm < 2; i += 1) {
    const n = h.mock.requests.length;
    await h.pull();
    calm = probes(h, n) ? 0 : calm + 1;
  }
  if (calm < 2) throw new Error("nach 8 Abgleichen wird immer noch nachgelesen");
}

describe("Projektablage: Delta gezielt statt voll (#327)", () => {
  it("fremde Datei im Projektordner (Plan, PDF), 15 min nach dem letzten vollen Durchgang: kein voller Durchgang, wenige Anfragen", async () => {
    let clock = Date.now();
    const h = await harness({ now: () => clock });
    await quiet(h);
    const { drive, folder } = projectFolder(h);
    putFile(drive, drivePath(drive, folder.id, "Pläne", true)!.id, "Grundriss EG.pdf", b64("%PDF-1.7 Kollege"), "application/pdf");
    // vorher: Frist 10 min – danach las jeder Takt alle Projektordner neu, egal was sich geändert hatte
    clock += 15 * 60_000;
    const n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "keine projekt.json-Suche in allen Ordnern").toBe(0);
    const after = lastCount();
    expect(after.line).toMatch(/Projektordner: Delta \d+ Änderungen, 0 Projektordner nachgelesen, \d+ Anfragen/);
    expect(after.n).toBeLessThanOrEqual(3);
    expect(driveRequests(h, n)).toBeLessThan(10);
  });

  it("geänderte .bergwork/projekt.json eines Projekts: genau dieses Projekt wird nachgelesen und übernommen", async () => {
    const h = await harness();
    await quiet(h);
    const { drive, dot, meta } = projectFolder(h);
    const doc = JSON.parse(unb64(meta.content!)) as { id: string; costCenter?: string };
    const projectId = doc.id;
    putFile(drive, dot.id, "projekt.json", b64(JSON.stringify({ ...doc, costCenter: "KST-327" })), "application/json");
    const n = h.mock.requests.length;
    await h.pull();
    // vorher: voller Durchgang (projekt.json aller Ordner gesucht)
    expect(probes(h, n), "nur der geänderte Projektordner").toBe(1);
    expect(lastCount().line).toMatch(/Delta \d+ Änderungen, 1 Projektordner nachgelesen/);
    expect(h.store.getState().projects.find((p) => p.id === projectId)?.costCenter).toBe("KST-327");
    // danach wieder ruhig: kein weiterer Durchgang für dieselbe Änderung
    const m = h.mock.requests.length;
    await h.pull();
    expect(probes(h, m)).toBe(0);
  });

  it("Anfragen je Durchgang in einer Ablage wie im Büro (~200 Ordner, ~70 Projekte): voll gegen gezielt gegen nichts geändert", async () => {
    let clock = Date.now();
    const h = await harness({ now: () => clock });
    // Ablage wie im Büro: 60 weitere Projekte (Kopie einer projekt.json) und 140 Ordner ohne projekt.json
    const { drive, baseId } = projectsDrive(h);
    const sample = JSON.parse(unb64(projectFolder(h).meta.content!)) as Record<string, unknown>;
    for (let i = 0; i < 60; i += 1) {
      const f = drivePath(drive, baseId, `P327-${i} Projekt`, true)!;
      putFile(drive, drivePath(drive, f.id, ".bergwork", true)!.id, "projekt.json", b64(JSON.stringify({ ...sample, id: `p327-${i}`, number: `327-${i}`, name: `P327-${i} Projekt`, m365: {} })), "application/json");
    }
    for (let i = 0; i < 140; i += 1) drivePath(drive, baseId, `Ordner ${i}`, true);
    await quiet(h);
    clock += DRIVE_FULL_MS + 1;
    await h.pull();
    const full = lastCount();
    expect(full.line).toMatch(/Projektordner: voll \(Frist abgelaufen\), \d+ Anfragen/);
    await quiet(h);
    const none = lastCount();
    const { drive: d, dot, meta } = projectFolder(h, 1);
    putFile(d, dot.id, "projekt.json", b64(JSON.stringify({ ...JSON.parse(unb64(meta.content!)), costCenter: "KST-A" })), "application/json");
    await h.pull();
    const one = lastCount();
    expect(one.line).toMatch(/1 Projektordner nachgelesen/);
    expect(none.n).toBeLessThanOrEqual(3);
    expect(one.n).toBeLessThan(full.n / 10);
    // für den Bericht: Anfragen je Durchgang im Mock
    console.info(`#327 Mock: voll ${full.n} Anfragen, 1 Projekt geändert ${one.n}, nichts Projektbezogenes geändert ${none.n}`);
  });

  it("neuer Projektordner eines Kollegen erscheint weiterhin im nächsten Abgleich", async () => {
    const h = await harness();
    await quiet(h);
    const count = h.store.getState().projects.filter((p) => !p.archived).length;
    const { drive, baseId } = projectsDrive(h);
    drivePath(drive, baseId, "Neubau Kollege 327", true);
    const n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n)).toBeGreaterThan(0);
    expect(h.store.getState().projects.filter((p) => !p.archived).length).toBe(count + 1);
  });
});

describe("Projektablage: Grund des vollen Durchgangs im Protokoll (#327)", () => {
  it("neuer Ordner: Grund und Zahl der Delta-Änderungen; Delta-Fehler 410: Grund", async () => {
    const h = await harness();
    await quiet(h);
    const { drive, baseId } = projectsDrive(h);
    drivePath(drive, baseId, "Neubau 327 Grund", true);
    await h.pull();
    expect(lastCount().line).toMatch(/Projektordner: voll \(neuer Ordner auf Projektebene, Delta \d+ Änderungen\), \d+ Anfragen$/);
    await quiet(h);
    h.mock.inject({ method: "GET", path: /\/root\/delta/, status: 410, times: 1, body: { error: { code: "resyncRequired", message: "Resync required" } } });
    await h.pull();
    expect(lastCount().line).toMatch(/Projektordner: voll \(Delta neu aufsetzen \(410\), 0 Änderungen gelesen\), \d+ Anfragen$/);
  });
});

describe("Projektablage gedrosselt (#327)", () => {
  it("429 auf drive im vollen Durchgang: Pause von mindestens 5 min statt Wiederholung im nächsten Takt, danach wieder voll; nichts verschwindet", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ now: () => clock });
    await quiet(h);
    const projects = h.store.getState().projects.filter((p) => !p.archived).length;
    clock += DRIVE_FULL_MS + 1;
    h.mock.inject({ method: "GET", path: /\.bergwork\/projekt\.json\?\$select/, status: 429, retryAfter: 10, times: 3 });
    await h.pull();
    expect(h.store.getState().projects.filter((p) => !p.archived).length).toBe(projects);

    // Retry-After (10 s) längst vorbei, nächster Takt nach 1 min: vorher wieder ein voller Durchgang (~600 Anfragen im Büro)
    clock += 60_000;
    let n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "keine Wiederholung im nächsten Takt").toBe(0);
    expect(driveRequests(h, n)).toBe(0);
    expect(recentLog().some((l) => /projectsDrive: ausgelassen für \d+ s \(HTTP 429, gedrosselt, 1\. Mal in Folge/.test(l)), recentLog().slice(-15).join("\n")).toBe(true);

    // nach der Pause: wieder voll gelesen, alle Projekte da
    clock += 5 * 60_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n)).toBeGreaterThan(0);
    expect(h.store.getState().projects.filter((p) => !p.archived).length).toBe(projects);
  });

  it("wiederholt gedrosselt: die Pause wächst (5 min, dann 10 min)", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ now: () => clock });
    await quiet(h);
    clock += DRIVE_FULL_MS + 1;
    h.mock.inject({ method: "GET", path: /\.bergwork\/projekt\.json\?\$select/, status: 429, retryAfter: 30, times: 1000 });
    await h.pull();
    // nach 5 min: wieder versucht, wieder gedrosselt
    clock += 5 * 60_000 + 1;
    let n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n)).toBeGreaterThan(0);
    // 6 min später: noch in der (verdoppelten) Pause
    clock += 6 * 60_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "zweite Pause 10 min").toBe(0);
    expect(recentLog().some((l) => /projectsDrive: ausgelassen für 600 s \(HTTP 429, gedrosselt, 2\. Mal in Folge/.test(l)), recentLog().slice(-15).join("\n")).toBe(true);
    h.mock.clearInjections();
  });

  it("Hinweis-Ordner eines Projekts gestört (503, Durchgang sonst ok): kein voller Durchgang in jedem Takt, nur dieser Ordner nach der Pause", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ now: () => clock });
    await quiet(h);
    clock += DRIVE_FULL_MS + 1;
    // auch die Wiederholung im $batch gestört (seit #332 genau eine gesammelte Runde; bis 0.1.77 bis zu fünf Einzelabrufe,
    // daher vorher `times: 10`)
    const { folder } = projectFolder(h);
    h.mock.inject({ method: "GET", path: new RegExp(`/items/${folder.id}:/\\.bergwork/hinweise:/children`), status: 503, times: 2 });
    await h.pull();
    const unvollstaendig = lastCount().line;
    // vorher: unvollständig = kein gemerkter Stand, jeder Takt las wieder alles (Rückmeldung 17.12. 06–08 Uhr)
    clock += 60_000;
    let n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "kein voller Durchgang im nächsten Takt").toBe(0);
    expect(driveRequests(h, n)).toBe(0);
    expect(unvollstaendig).toMatch(/voll \(Frist abgelaufen\), 1 Projektordner unvollständig/);
    clock += 5 * 60_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "nur der unvollständige Projektordner").toBe(1);
    expect(lastCount().line).toMatch(/1 Projektordner nachgelesen, \d+ Anfragen/);
  });

  it("Delta selbst gedrosselt: Pause statt vollem Durchgang", async () => {
    let clock = Date.now();
    setThrottleClock(() => clock);
    const h = await harness({ now: () => clock });
    await quiet(h);
    h.mock.inject({ method: "GET", path: /\/root\/delta/, status: 429, retryAfter: 20, times: 1 });
    let n = h.mock.requests.length;
    await h.pull();
    expect(probes(h, n), "kein voller Durchgang wegen gedrosseltem Delta").toBe(0);
    clock += 60_000;
    n = h.mock.requests.length;
    await h.pull();
    expect(driveRequests(h, n)).toBe(0);
  });
});
