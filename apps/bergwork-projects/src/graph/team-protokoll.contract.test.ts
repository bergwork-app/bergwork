// Vertragstest Team-Protokoll (Rückmeldung 23.11.2026: mehr protokollieren, wenn das Protokoll zur Ursache nicht reicht). Zwei Personen am selben Mock-Mandanten: Aus den Zeilen von Florian UND Martin muss erklärbar sein, was
// mit einer geteilten Datei passiert ist (geschrieben mit welchem ETag, gelesen mit welchem ETag, was übernommen) –
// und keine Zeile enthält Namen, Betreffe, Dateinamen oder Adressen (Prüftest wie beim Löschprotokoll aus 0.1.19).
// `scripts/log-vergleich.mjs` legt beide Protokolle nebeneinander und findet dieselbe Fassung.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { onAppLog } from "../platform/applog";
import { flushTeamLog, kurz } from "../platform/teamlog";
import { factsText, sessionFacts } from "./teamlog-state";
import { dumpRequests, harness } from "./testing";
// @ts-expect-error Skript ohne Typen (nur lokal ausgeführt)
import { compare, parseLog } from "../../scripts/log-vergleich.mjs";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

afterAll(() => dumpRequests());

/** Zeilen während `fn` mitschreiben (im Format von app.log ohne Zeitstempel) */
async function during(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const off = onAppLog((level, text) => lines.push(`+0.0s ${level} ${text}`));
  try {
    await fn();
    // der Mock antwortet in Mikroaufgaben: Zeitgeber (Sitzungs-Wächter, startTeamWatch) erst jetzt
    await new Promise((r) => setTimeout(r, 20));
    flushTeamLog();
  } finally {
    off();
  }
  return lines;
}

/** Was in keiner Zeile stehen darf: Namen von Projekten, Personen, Firma, Teams, Dateien, Betreffe, Adressen */
function secrets(...hs: H[]): string[] {
  const out = new Set<string>();
  for (const h of hs) {
    const s = h.store.getState();
    for (const x of [
      ...s.projects.map((p) => p.name),
      ...s.people.flatMap((p) => [p.name, p.email]),
      s.company.name,
      s.company.teamName,
      ...(s.graph?.joinedTeams ?? []).map((t) => t.name),
      ...s.files.map((f) => f.name),
      ...s.mails.map((m) => m.subject),
      ...s.tasks.map((t) => t.title),
      ...s.buckets.map((b) => b.name),
      ...s.mailboxes.map((m) => m.address),
    ])
      if (x && x.trim().length >= 5) out.add(x.trim());
  }
  return [...out];
}

describe("Team-Protokoll: zwei Personen, eine geteilte Datei", () => {
  it("Florian setzt die Projektleitung, Martin liest sie: beide Protokolle zeigen dieselbe Fassung, ohne Namen", async () => {
    let florian!: H;
    let martin!: H;
    const startF = await during(async () => void (florian = await harness({ user: FLORIAN })));
    const startM = await during(async () => void (martin = await harness({ mock: florian.mock, user: MARTIN })));
    const p = florian.store.getState().projects.find((x) => x.id === P)!;
    const folder = kurz(p.graph!.extra!.folderId);
    const martinId = florian.store.getState().people.find((x) => x.email.toLowerCase() === MARTIN.toLowerCase())!.id;
    const florianId = florian.store.getState().me;

    // Florian: Projektleitung auf sich (vorher Martin bzw. Seed), übertragen
    const writeF = await during(async () => {
      await florian.change((d) => void (d.projects.find((x) => x.id === P)!.ownerId = florianId === p.ownerId ? martinId : florianId));
      await flushAll(florian);
    });
    const wrote = writeF.find((l) => l.includes("[datei] projekt.json") && l.includes(` ${folder} `) && /geschrieben ETag/.test(l));
    expect(wrote, writeF.join("\n")).toMatch(/Schlüssel [^;]*ownerId/);
    const written = /ETag (?:#[0-9a-f]{6}\.\d+→)?(#[0-9a-f]{6}\.\d+)/.exec(wrote!)![1];

    // Martin: Abgleich liest die Datei neu, mit derselben Fassung, und nennt den übernommenen Schlüssel
    const readM = await during(() => martin.pull());
    const fresh = readM.find((l) => l.includes("projekt.json") && l.includes("neu gelesen (Ordner@ETag"));
    expect(fresh, readM.join("\n")).toContain(`${folder}@`);
    expect(fresh).toMatch(new RegExp(`${folder}@(#[0-9a-f]{6}\\.\\d+→)?${written.replace(".", "\\.")}:[^ ]*ownerId`));
    expect(readM.some((l) => l.includes("[mitglied] ") && l.includes("Pläne"))).toBe(true);
    // Aufgaben je Projekt: beim ersten Abgleich der ganze Stand, danach nur Geändertes
    expect(startM.some((l) => l.includes("[aufgaben] in Projekten"))).toBe(true);
    expect(startM.some((l) => l.includes("[aufgaben] Stand je Projekt") && l.includes(`${kurz(P)}:`))).toBe(true);
    expect(startM.some((l) => l.includes("[sitzung] Start: "))).toBe(true);
    expect(martin.store.getState().projects.find((x) => x.id === P)!.ownerId).toBe(florian.store.getState().projects.find((x) => x.id === P)!.ownerId);

    // Martin verwaltet die Einrichtung und hat sie beim ersten Abgleich aus der Team-Ablage in die Hauptablage gebracht
    // (einrichtung-finden-2, alter Ort leitet weiter): Florian folgt beim nächsten Abgleich – erst dann gilt für beide
    // dieselbe Einrichtung
    const followF = await during(() => florian.pull());
    expect(followF.some((l) => l.includes("[einrichtung]") || l.includes("einrichtung.json"))).toBe(true);
    // Vergleichsskript: gleiche Einrichtung, dieselbe Fassung der Projektdatei
    const session = (h: H) => `+0.0s info [sitzung] Start: ${factsText(sessionFacts(h.store.getState(), { mode: "real" }))}`;
    const a = parseLog([...startF, ...writeF, session(florian)].join("\n"));
    const b = parseLog([...startM, ...readM, session(martin)].join("\n"));
    const c = compare(a, b);
    expect(c.sameSetup).toBe(true);
    expect(c.files.find((f: { file: string }) => f.file === `projekt.json ${folder}`)).toMatchObject({ state: "gleich", a: { etag: written, how: "geschrieben" }, b: { etag: written, how: "gelesen" } });

    // keine Namen, Betreffe, Dateinamen, Adressen in irgendeiner Zeile
    const all = [...startF, ...startM, ...writeF, ...readM];
    expect(all.length).toBeGreaterThan(20);
    const text = all.join("\n");
    for (const s of secrets(florian, martin)) expect(text, `Protokoll enthält „${s}“`).not.toContain(s);
    for (const l of all) expect(l).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(florian.mock.violations ?? []).toEqual([]);
  });

  it("Martin ist im Rückstand: der Vergleich zeigt, wer die neuere Fassung hat", async () => {
    let florian!: H;
    let martin!: H;
    const startF = await during(async () => void (florian = await harness({ user: FLORIAN })));
    const startM = await during(async () => void (martin = await harness({ mock: florian.mock, user: MARTIN })));
    const folder = kurz(florian.store.getState().projects.find((x) => x.id === P)!.graph!.extra!.folderId);
    const writeF = await during(async () => {
      await florian.change((d) => void (d.projects.find((x) => x.id === P)!.costCenter = "KST-77"));
      await flushAll(florian);
    });
    // Martin gleicht nicht ab
    const c = compare(parseLog([...startF, ...writeF].join("\n")), parseLog(startM.join("\n")));
    const f = c.files.find((x: { file: string }) => x.file === `projekt.json ${folder}`);
    expect(f.state).toBe("B ist zurück");
  });
});
