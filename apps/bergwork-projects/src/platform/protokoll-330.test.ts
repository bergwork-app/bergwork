// #330 (Fehlerkatalog #328, Lücken 5, 6 und 10): was das Protokoll jetzt über Speicher, Namen, Netz und Uhr sagt.
// Lücke 9 (Aufbewahrung) und die Lauf-Marke prüft die Rust-Seite (src-tauri/src/applog.rs, lauf.rs, diagzip.rs).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heapWarnung, onAppLog, resetHeapWarnung, scrub, setHeapParts } from "./applog";
import { melde, resetHinweise } from "./activity";
import { classify } from "../graph/exec";
import { logGraphFailure } from "../graph/http";
import { meldeUnlesbar, meldeUngueltig } from "../graph/doc-file";
import { deute, netzFetch, netzStand, pruefeNetz, resetNetz, setNetzPruefung, uhrPruefen, type NetzPruefung } from "./netz";

// Namen wie aus einem Büro (ausgedacht): dürfen nie im Protokoll stehen
const DATEI = "Bauantrag Müller Haus 2026.pdf";
const PROJEKT = "2026-017 Umbau Huber";

let lines: string[] = [];
let off: () => void = () => undefined;
beforeEach(() => {
  lines = [];
  off = onAppLog((level, text) => void lines.push(`${level} ${text}`));
});
afterEach(() => {
  off();
  resetHinweise();
  resetHeapWarnung();
  resetNetz();
  vi.useRealTimers();
});

const alles = () => lines.join("\n");

describe("Lücke 6: keine Namen im Protokoll", () => {
  it("Dateiname aus einer abgelehnten Upload-Sitzung (Teams-Anhang) landet nicht im Protokoll", () => {
    // so kam es am 17.12.: classify-Text mit dem Pfad der Upload-Sitzung → Hinweis-Detail → [hinweis]-Zeile
    const req = { method: "POST" as const, path: `/drives/b!x1/items/01ABC:/${encodeURIComponent(DATEI)}:/createUploadSession` };
    const res = { status: 400, headers: {}, body: { error: { code: "invalidRequest", message: "Invalid request" } } };
    const r = classify(res, req);
    melde({ key: "chat:senden:1", bereich: "chat", was: "Nachricht nicht gesendet", detail: "error" in r ? r.error : "text" in r ? r.text : "" });
    const plain = { ...req, path: `/drives/b!x1/items/01ABC:/${DATEI}:/createUploadSession` };
    melde({ key: "chat:senden:2", bereich: "chat", was: "Nachricht nicht gesendet", detail: `${plain.method} ${plain.path}: 400 invalidRequest` });
    logGraphFailure(plain, res);
    expect(alles()).not.toMatch(/Bauantrag|M%C3%BCller|Müller|Huber/);
    expect(alles()).toMatch(/items\/01ABC:\/#[0-9a-f]{6}\.pdf:\/createUploadSession/);
  });

  it("Pfadadressierung unter root/approot wird gekürzt, schon Gekürztes bleibt", () => {
    expect(scrub(`GET /me/drive/root:/Projekte/${PROJEKT}?$select=id: 404`)).toMatch(/^GET \/me\/drive\/root:\/#[0-9a-f]{6}\?\$select=id: 404$/);
    expect(scrub("GET /me/drive/special/approot:/…:/children")).toBe("GET /me/drive/special/approot:/…:/children");
    expect(scrub("https://graph.microsoft.com/v1.0/me 200")).toBe("https://graph.microsoft.com/v1.0/me 200");
  });

  it("bekannte Aufrufer mit Namen-Eingaben schreiben nur Kurz-Kennungen", () => {
    const w = { file: "projekt.json", label: `Projekt ${PROJEKT}`, itemId: "item-1" };
    meldeUnlesbar(w, "syntax", "Zeile 3");
    meldeUngueltig({ ...w, itemId: "item-2" }, ["status"]);
    melde({ key: "x", bereich: "dateien", was: `Ordner ${PROJEKT} fehlt`, protokoll: "Ordner #a1b2c3 fehlt", warum: `${DATEI} nicht lesbar`, protokollWarum: "#c3d4e5.pdf nicht lesbar" });
    expect(lines.length).toBe(3);
    expect(alles()).not.toMatch(/Huber|Bauantrag/);
    expect(alles()).toContain("projekt.json #");
    expect(alles()).toContain("#c3d4e5.pdf nicht lesbar");
  });
});

describe("Lücke 5: Speicher-Warnung", () => {
  it("ab 2,5 GB einmal je Stunde eine Warnzeile mit den größten Bereichen", () => {
    setHeapParts(() => ({ mails: 41_210, files: 30_211, tasks: 0, activities: 9_000 }));
    expect(heapWarnung(2400, 0)).toBeNull();
    expect(heapWarnung(2612, 1000)).toBe("JS-Heap 2612 MB über 2500 MB – größte Bereiche nach Anzahl: mails 41210, files 30211, activities 9000");
    expect(heapWarnung(3000, 1000 + 59 * 60_000)).toBeNull();
    expect(heapWarnung(3100, 1000 + 61 * 60_000)).toMatch(/^JS-Heap 3100 MB/);
    expect(lines.filter((l) => l.startsWith("warn [speicher]"))).toHaveLength(2);
  });
});

describe("Lücke 10: Netz und Uhr", () => {
  const pruefung = (p: Partial<NetzPruefung>): NetzPruefung => ({ graph: { erreichbar: true, status: 401, uhrS: 1 }, anmeldung: { erreichbar: true, status: 200 }, ...p });

  it("offline seit, Gegenprobe (Zertifikat), wieder online nach n s", async () => {
    setNetzPruefung(async () => pruefung({ graph: { erreichbar: false, art: "zertifikat" } }));
    let fail = true;
    const inner = (async () => {
      if (fail) throw new TypeError("Failed to fetch");
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const f = netzFetch(inner, "https://graph.microsoft.com/v1.0", true)!;
    vi.useFakeTimers({ now: Date.parse("2026-12-17T10:02:11Z"), toFake: ["Date"] });
    await expect(f("https://graph.microsoft.com/v1.0/me")).rejects.toThrow("Failed to fetch");
    await expect(f("https://graph.microsoft.com/v1.0/me")).rejects.toThrow("Failed to fetch");
    await vi.waitFor(() => expect(alles()).toContain("[netz] Graph nicht erreichbar (zertifikat)"));
    expect(alles()).toContain("warn [netz] offline seit 10:02:11Z (TypeError: Failed to fetch");
    expect(netzStand().ohneVerbindung).toBe(2);
    fail = false;
    vi.setSystemTime(Date.parse("2026-12-17T10:16:13Z"));
    await f("https://graph.microsoft.com/v1.0/me");
    expect(alles()).toContain("info [netz] wieder online nach 842 s (2 Anfragen ohne Verbindung)");
    expect(netzStand().offlineSeit).toBeNull();
  });

  it("Abbruch (Zeitlimit, Aufwachen) zählt nicht als offline; ohne Beobachtung bleibt der fetch unverändert", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const inner = (async () => {
      throw new DOMException("aborted", "AbortError");
    }) as typeof fetch;
    await expect(netzFetch(inner, "https://graph.microsoft.com/v1.0", true)!("x", { signal: ctrl.signal })).rejects.toThrow();
    expect(alles()).toBe("");
    expect(netzFetch(inner, "http://127.0.0.1:4010/v1.0")).toBe(inner);
  });

  it("unterscheidet Netz weg, Proxy/Firewall und nur das Fenster", () => {
    expect(deute(pruefung({ graph: { erreichbar: false, art: "dns" }, anmeldung: { erreichbar: false, art: "dns" } }))).toMatch(/^keine Verbindung zu Microsoft .* Netz weg$/);
    expect(deute(pruefung({ graph: { erreichbar: false, art: "verbindung" } }))).toMatch(/Anmeldedienst schon – Proxy, Firewall/);
    expect(deute(pruefung({}))).toMatch(/das Fenster nicht – Proxy-Einstellung/);
  });

  it("Geräteuhr: Warnung ab 2 min Abweichung, sonst eine Zeile zum Start", async () => {
    expect(uhrPruefen(30, "aufwachen")).toBeNull();
    expect(uhrPruefen(420, "start")).toBe("Geräteuhr weicht 7 min von Microsoft ab (geht vor, start)");
    expect(uhrPruefen(430, "aufwachen")).toBeNull();
    expect(uhrPruefen(-5, "online")).toBe("Geräteuhr stimmt (Abweichung -5 s, online)");
    setNetzPruefung(async () => pruefung({ graph: { erreichbar: true, status: 401, uhrS: -200 } }));
    await pruefeNetz("start", 10_000_000);
    expect(alles()).toContain("warn [uhr] Geräteuhr weicht 3 min von Microsoft ab (geht nach, start)");
  });
});
