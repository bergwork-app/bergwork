// Team-Protokoll (Rückmeldung 23.11.2026: mehr protokollieren, wenn das Protokoll zur Ursache nicht reicht): Bausteine ohne
// Namen – gekürzte Kennungen, ETags, fremde Texte, Gründe der Warteschlange, Abbrüche.

import { afterEach, describe, expect, it, vi } from "vitest";
import { abbruch, anonym, dateiOrt, etagKurz, etagWechsel, flushTeamLog, grund, kurz, listLines, logOpResult, pfadMuster, schluessel } from "./teamlog";
import { onAppLog } from "./applog";

const capture = () => {
  const lines: string[] = [];
  const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
  return { lines, off };
};

afterEach(() => vi.useRealTimers());

describe("Kennungen und ETags", () => {
  it("kurz: auf allen Geräten gleich, 6 Hex-Zeichen, leer → –", () => {
    expect(kurz("01ABCDEF2345")).toMatch(/^#[0-9a-f]{6}$/);
    expect(kurz("01ABCDEF2345")).toBe(kurz("01ABCDEF2345"));
    expect(kurz("a")).not.toBe(kurz("b"));
    expect(kurz(undefined)).toBe("–");
  });

  it("etagKurz: Element gehasht, Fassung lesbar; Groß-/Kleinschreibung der GUID egal", () => {
    const a = etagKurz('"{3C7F1A2B-0000-4C5D-9E8F-112233445566},12"');
    expect(a).toMatch(/^#[0-9a-f]{6}\.12$/);
    expect(etagKurz('"{3c7f1a2b-0000-4c5d-9e8f-112233445566},12"')).toBe(a);
    expect(etagKurz('W/"{3C7F1A2B-0000-4C5D-9E8F-112233445566},13"')).toBe(a.replace(".12", ".13"));
    expect(etagKurz("irgendwas")).toMatch(/^#[0-9a-f]{6}$/);
    expect(etagWechsel('"{X},1"', '"{X},2"')).toBe(`${kurz("x")}.1→${kurz("x")}.2`);
    expect(etagWechsel('"{X},2"', '"{X},2"')).toBe(`${kurz("x")}.2`);
  });

  it("dateiOrt: Ordner/Team/Bibliothek/App-Ordner gekürzt, nie der Pfad", () => {
    expect(dateiOrt("/drives/b!abc/items/01FOLDER:/.bergwork/projekt.json")).toBe(kurz("01FOLDER"));
    expect(dateiOrt("/groups/g-1/drive/root:/.bergwork/einrichtung.json")).toBe(`team ${kurz("g-1")}`);
    expect(dateiOrt("/drives/b!abc/root:/.bergwork/wegweiser.json")).toBe(`bibliothek ${kurz("b!abc")}`);
    expect(dateiOrt("/me/drive/special/approot:/einstellungen.json")).toBe("app-ordner");
    expect(dateiOrt("/me/drive/root:/Apps/bergwork Projects/zeiten.json")).toBe("app-ordner");
  });

  it("schluessel: Feldnamen bleiben, Geräte-IDs gekürzt, höchstens 30", () => {
    expect(schluessel(["ownerId", "roles"])).toBe("ownerId,roles");
    expect(schluessel(["device.PC-Florian"])).toBe(`device.${kurz("PC-Florian")}`);
    expect(schluessel(Array.from({ length: 33 }, (_, i) => `k${i}`))).toMatch(/\(\+3\)$/);
  });
});

describe("Fremde Texte ohne Namen", () => {
  it("anonym: Namen in Anführungszeichen, Graph-Pfade, Benutzeradressen, lokale Pfade, Mailadressen", () => {
    const out = anonym('Ordner „Müller Bau“ fehlt: PUT /users/florian@firma.de/drive/root:/Projekte/2026%20M%C3%BCller%20Bau/Plan.pdf:/content 409; C:\\Users\\Florian\\OneDrive - Firma\\Projekte; Mail an chef@firma.de');
    for (const name of ["Müller", "Projekte", "Plan.pdf", "Florian", "florian@", "chef@", "OneDrive - Firma"]) expect(out).not.toContain(name);
    expect(out).toContain("409");
    expect(out).toContain(`„${kurz("Müller Bau")}“`);
  });

  it("pfadMuster: Graph-Wörter bleiben, IDs und Namen werden gehasht", () => {
    const p = pfadMuster("/drives/b!X1/items/01ABC:/Angebot Müller.pdf:/content?$select=id");
    expect(p).toBe(`/drives/${kurz("b!X1")}/items/${kurz("01ABC")}:/${kurz("Angebot Müller.pdf")}:/content`);
    expect(pfadMuster("/drives/D/items/F:/.bergwork/projekt.json")).toBe(`/drives/${kurz("D")}/items/${kurz("F")}:/.bergwork/projekt.json`);
  });

  it("grund: Graph-Fehler strukturiert, unbekannter Satz (kann Namen tragen) nur als Hash", () => {
    expect(grund("PUT /drives/D/items/F:/.bergwork/projekt.json:/content: 412 resourceModified Etag mismatch")).toBe(`HTTP 412 resourceModified bei PUT /drives/${kurz("D")}/items/${kurz("F")}:/.bergwork/projekt.json:/content`);
    const text = "Florian verwaltet die Einrichtung – Module nicht gespeichert";
    const g = grund(text);
    expect(g).toMatch(/^Text #[0-9a-f]{6} \(\d+ Zeichen\)$/);
    expect(g).not.toContain("Florian");
    expect(grund("TypeError: x is undefined")).toBe("TypeError: x is undefined");
    expect(grund(undefined)).toBe("");
  });
});

describe("Zeilen", () => {
  it("abbruch: Aktion, Grund, gekürzte IDs, ob es eine Meldung gab", () => {
    const { lines, off } = capture();
    abbruch("aufgabe-aus-mail", "projekt-ohne-buckets", { ids: { projekt: "p-uferbogen", mail: "m-1" }, detail: "Plan bekannt, Buckets 0" });
    off();
    expect(lines).toEqual([`warn [abbruch] aufgabe-aus-mail: projekt-ohne-buckets (Plan bekannt, Buckets 0); projekt ${kurz("p-uferbogen")}, mail ${kurz("m-1")}; ohne Meldung`]);
  });

  it("listLines: große Läufe in wenigen Zeilen", () => {
    const { lines, off } = capture();
    listLines("info", "datei", "projekt.json Stand", Array.from({ length: 320 }, (_, i) => `#${String(i).padStart(6, "0")}@#aaaaaa.1`));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Stand (1/3): ");
    // lange Einträge (übernommene Schlüssel): nach Länge geteilt, keine Zeile über 4000 Zeichen
    lines.length = 0;
    listLines("info", "datei", "projekt.json neu gelesen", Array.from({ length: 100 }, (_, i) => `#${String(i).padStart(6, "0")}@#aaaaaa.1→#aaaaaa.2:ownerId,roles,variables,links,budget`));
    off();
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThan(3200);
    expect(lines.join(" ").match(/@#aaaaaa/g)).toHaveLength(100);
  });

  it("logOpResult: Erledigtes zusammengefasst, Fehler einzeln mit Grund, Wartende nur gelegentlich", () => {
    vi.useFakeTimers();
    const { lines, off } = capture();
    vi.setSystemTime(new Date("2026-11-24T08:00:00Z"));
    // einzeln mit Art, gekürzter ID, Dauer und Wartezeit – bis 60 je Minute
    logOpResult({ kind: "task.create", ref: "t-neu", createdAt: Date.now() - 2500 }, { status: "done" }, 120);
    expect(lines).toEqual([`info [schreiben] task.create ${kurz("t-neu")} → done nach 120 ms, eingereiht vor 2.5 s`]);
    for (let i = 0; i < 59; i += 1) logOpResult({ kind: "task.patch", ref: `t-${i}` }, { status: "done" }, 10);
    expect(lines).toHaveLength(60);
    lines.length = 0;
    // darüber gesammelt
    for (let i = 0; i < 25; i += 1) logOpResult({ kind: "task.patch", ref: `t-${i}` }, { status: "done" }, 10);
    logOpResult({ kind: "project.doc", ref: "p-uferbogen" }, { status: "done" }, 30);
    expect(lines).toHaveLength(0);
    vi.advanceTimersByTime(3100);
    expect(lines).toEqual(["info [schreiben] 26 weitere Änderungen übertragen in 280 ms (task.patch 25, project.doc 1) – einzeln höchstens 60 je Minute"]);
    lines.length = 0;
    // nächste Minute wieder einzeln
    vi.advanceTimersByTime(60_000);
    logOpResult({ kind: "bucket.create", ref: "b-9" }, { status: "done" }, 40);
    expect(lines).toEqual([`info [schreiben] bucket.create ${kurz("b-9")} → done nach 40 ms`]);
    lines.length = 0;
    logOpResult({ kind: "project.doc", ref: "p-uferbogen", attempts: 0 }, { status: "conflict", text: "Projekt „Uferbogen“ wurde gleichzeitig geändert" }, 40);
    logOpResult({ kind: "bucket.create", ref: "b-1", attempts: 2, unknown: true }, { status: "retry", error: "POST /planner/buckets: 503 serviceUnavailable" }, 50);
    for (let w = 0; w < 25; w += 1) logOpResult({ kind: "task.create", ref: "t-x", waits: w }, { status: "defer", reason: "Plan wird noch angelegt" }, 1);
    flushTeamLog();
    off();
    expect(lines[0]).toMatch(new RegExp(`^warn \\[schreiben\\] project.doc ${kurz("p-uferbogen")} → conflict nach 40 ms: Text #[0-9a-f]{6}`));
    expect(lines[0]).not.toContain("Uferbogen");
    expect(lines[1]).toBe(`info [schreiben] bucket.create ${kurz("b-1")} → retry nach 50 ms, Versuch 3, Ausgang des letzten Versuchs unklar (vorher nachsehen, nicht doppelt anlegen): HTTP 503 serviceUnavailable bei POST /planner/buckets`);
    // 25 Wartende: nur der 1. und der 21. erscheinen
    expect(lines.filter((l) => l.includes("task.create"))).toHaveLength(2);
  });
});
