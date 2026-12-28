// #401: Vor jedem Aufruf, der andere erreicht, wartet der Abgleich auf „steht auf der Platte“ (graph/exec.ts
// `merkeAufruf`). Mit dem großen Prüfmandanten: das hängt eine kleine Journalzeile an und schreibt nie den ganzen Zustand.
// Dauer (echte Datei mit fdatasync wie Rust `append`) nur im Protokoll, keine feste Grenze.
import { closeSync, fdatasyncSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Envelope, Platform, StateJournal } from "./types";
import type { State } from "../domain/types";

const dir = mkdtempSync(join(process.env.BERGWORK_MESS_DIR ?? tmpdir(), "bw-merker-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const schreibe = (name: string, flag: string, text: string) => {
  const f = openSync(join(dir, name), flag);
  writeSync(f, text);
  fdatasyncSync(f);
  closeSync(f);
};
let zeilen: number[] = [];
let ganze: number[] = [];
const journal: StateJournal = {
  durable: true,
  loadSnapshot: async () => null,
  load: async () => [],
  append: async (ls) => {
    zeilen.push(...ls.map((l) => Buffer.byteLength(l)));
    schreibe("state.journal", "a", `${ls.join("\n")}\n`);
  },
  snapshot: async (parts) => {
    const text = parts.join("");
    ganze.push(Buffer.byteLength(text));
    schreibe("state.json", "w", text);
  },
  clear: async () => undefined,
};
const fake = { kind: "tauri", caps: {}, info: { deviceId: "t", platform: "linux", sep: "/" }, journal, saveState: async () => undefined } as unknown as Platform;
vi.mock("./index", () => ({ platform: fake, isNative: true, initPlatform: async () => {}, takeBootState: () => null, takeBootJournal: () => null }));
const persist = await import("./persist");
const { seedGross } = await import("../domain/seed-gross");
const { produce } = await import("../store/patches");
const { markStateCommitted } = await import("../domain/indexes");
/** Zustand übernehmen wie der Store: erst dann merken sich die Indexe ihr Ergebnis (sonst rechnet der Auszug Minuten) */
const uebernimm = (next: State): State => {
  markStateCommitted(next);
  return next;
};

const huelle = (state: State): Envelope => ({ format: 1, mode: "real", state, known: [] });
const quantil = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.round((v.length - 1) * p)]!;
const text = (name: string, v: number[]) => `${name}: Median ${quantil(v, 0.5).toFixed(2)} ms, p95 ${quantil(v, 0.95).toFixed(2)} ms, max ${quantil(v, 1).toFixed(2)} ms`;

describe("Merker vor einem Aufruf nach außen: was er schreibt", () => {
  it("großer Mandant: je Merker eine Journalzeile unter 1 kB, kein Schnappschuss", async () => {
    let s = uebernimm(seedGross());
    const t0 = performance.now();
    await persist.saveEnvelope(huelle(s), { snapshot: true });
    const ganz = performance.now() - t0;
    expect(ganze).toHaveLength(1);
    const setze = (n: number, weg = false) => {
      s = uebernimm(produce(s, (d) => void (d.graph = { ...d.graph, pending: 0, aufrufe: weg ? undefined : { [`message.post:msg-${n}`]: new Date().toISOString() } })).next as State);
    };
    const synchron: number[] = [];
    const gesamt: number[] = [];
    zeilen = [];
    for (let n = 0; n < 60; n += 1) {
      setze(n, n % 2 === 1);
      const a = performance.now();
      const fertig = persist.saveEnvelopeDurably(huelle(s));
      synchron.push(performance.now() - a);
      expect(await fertig).toBe(true);
      gesamt.push(performance.now() - a);
    }
    expect(zeilen).toHaveLength(60);
    expect(Math.max(...zeilen)).toBeLessThan(1_000);
    expect(ganze, "kein ganzer Zustand").toHaveLength(1);
    // schlechtester Fall: gerade wird der ganze Zustand geschrieben, der Merker wartet dahinter
    const b = performance.now();
    void persist.saveEnvelope(huelle(s), { snapshot: true });
    setze(99);
    expect(await persist.saveEnvelopeDurably(huelle(s))).toBe(true);
    const dahinter = performance.now() - b;
    console.log(
      ["", `MESSUNG Merker (${(ganze[0]! / 1e6).toFixed(1)} MB Zustand, ${s.mails.length} Mails, ${s.files.length} Dateien)`, `Journalzeile: ${Math.min(...zeilen)}–${Math.max(...zeilen)} Bytes`, text("Hauptfaden belegt (Vergleich der Stände)", synchron), text("bis „auf der Platte“", gesamt), `ganzer Zustand: ${ganz.toFixed(0)} ms (in Scheiben)`, `Merker hinter einem laufenden Schnappschuss: ${dahinter.toFixed(0)} ms`, ""].join("\n"),
    );
  }, 60_000);
});
