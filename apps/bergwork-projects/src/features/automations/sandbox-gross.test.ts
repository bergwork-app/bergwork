// Rückmeldung: am wichtigsten ist, dass es robust ist. Ab ~0,9 MB Projekt-XML brach QuickJS beim Aufräumen
// ab (list_empty(&rt->gc_obj_list)), obwohl die Dateien schon geschrieben waren; der Lauf stand auf „fehlgeschlagen“.
// Ursache: rt.executePendingJobs() in quickjs-emscripten legt einen zweiten Kontext an, wenn ein Job den WASM-Speicher
// wachsen lässt (sandbox.ts `runJobs`). Daten hier synthetisch: ein Vermessungsprojekt mit vielen Punkten.

import { afterEach, describe, expect, it } from "vitest";
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { __setLoader, runCode, type SandboxHost } from "./sandbox";

function projektXml(points: number): string {
  const rows: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', "<Projekt><Punkte>"];
  for (let i = 0; i < points; i++) {
    rows.push(`<Punkt nr="P${i}" code="${["GR", "BA", "MA", "HP"][i % 4]}"><Y>${(3500000 + i * 0.731).toFixed(3)}</Y><X>${(5300000 + i * 0.419).toFixed(3)}</X><H>${(450 + (i % 97) * 0.13).toFixed(3)}</H><Text>Grenzpunkt ${i} abgemarkt</Text></Punkt>`);
  }
  rows.push("</Punkte></Projekt>");
  return rows.join("\n");
}

/** Wie eine Export-Automation: Projekt lesen, alles in Objekte (mit Rückverweisen) zerlegen, drei Dateien schreiben */
const EXPORT = `export default async function (event, bw) {
  const { text } = await bw.file_read({ path: event.path });
  const root = { punkte: [], codes: new Map() };
  for (const m of text.matchAll(/<Punkt nr="([^"]+)" code="([^"]+)"><Y>([^<]+)<\\/Y><X>([^<]+)<\\/X><H>([^<]+)<\\/H><Text>([^<]*)<\\/Text>/g)) {
    const code = root.codes.get(m[2]) ?? { name: m[2], punkte: [], root };
    root.codes.set(m[2], code);
    const p = { nr: m[1], y: Number(m[3]), x: Number(m[4]), h: Number(m[5]), text: m[6], code };
    code.punkte.push(p);
    root.punkte.push(p);
  }
  const csv = root.punkte.map((p) => [p.nr, p.y.toFixed(3), p.x.toFixed(3), p.h.toFixed(3), p.code.name].join(";")).join("\\n");
  await bw.file_write({ path: "export/punkte.csv", text: csv });
  await bw.file_write({ path: "export/codes.json", text: JSON.stringify([...root.codes.values()].map((c) => ({ name: c.name, n: c.punkte.length }))) });
  await bw.file_write({ path: "export/projekt.xml", text: bw.xml.set(text, "//Punkt[@nr='P0']/Text", "geprüft") });
  return root.punkte.length;
}`;

function host(xml: string) {
  const writes = new Map<string, number>();
  const logs: string[] = [];
  const h: SandboxHost = {
    ops: ["file_read", "file_write"],
    log: (line) => logs.push(line),
    call: async (op, args) => {
      const a = args as { path: string; text?: string };
      if (op === "file_read") return { text: xml };
      writes.set(a.path, a.text?.length ?? 0);
      return { ok: true };
    },
  };
  return { h, writes, logs };
}

describe("Sandbox mit großen Dateien", () => {
  afterEach(() => __setLoader(null));

  it("6 MB Projekt-XML mit 40 000 Punkten: Lauf endet erfolgreich, alle drei Dateien geschrieben", async () => {
    const xml = projektXml(40_000);
    expect(xml.length).toBeGreaterThan(5_000_000);
    const { h, writes, logs } = host(xml);
    await expect(runCode(EXPORT, { path: "projekt.xml" }, {}, h)).resolves.toBe(40_000);
    expect([...writes.keys()]).toEqual(["export/punkte.csv", "export/codes.json", "export/projekt.xml"]);
    expect(writes.get("export/projekt.xml")).toBeGreaterThan(5_000_000);
    expect(logs.filter((l) => l.includes("cleanup"))).toEqual([]);
    // zweiter Lauf direkt danach im selben Modul
    await expect(runCode(EXPORT, { path: "projekt.xml" }, {}, host(xml).h)).resolves.toBe(40_000);
  }, 120_000);

  it("viele Objekte und Zyklen nach einem await, große Zeichenkette über JSON", async () => {
    const code = `export default async function (e, bw) {
      await null;
      const root = { k: [] }; let cur = root;
      for (let i = 0; i < 150000; i++) { const el = { p: cur, k: [] }; cur.k.push(el); cur = i % 10 === 9 ? root : el; }
      const s = JSON.parse(JSON.stringify({ t: "x".repeat(8000000) }));
      await null;
      return root.k.length + s.t.length;
    }`;
    await expect(runCode(code, {}, {}, host("").h)).resolves.toBe(15_000 + 8_000_000);
  }, 120_000);

  it("Fehler beim Aufräumen nach erfolgreichem Lauf: Ergebnis bleibt, Protokollzeile, nächster Lauf lädt QuickJS neu", async () => {
    const variant = (await import("@jitl/quickjs-wasmfile-release-sync")).default;
    const load = async (): Promise<QuickJSWASMModule> => {
      const Q = await newQuickJSWASMModuleFromVariant(variant);
      const newRuntime = Q.newRuntime.bind(Q);
      Q.newRuntime = (...a) => {
        const rt = newRuntime(...a);
        const dispose = rt.dispose.bind(rt);
        rt.dispose = () => {
          dispose();
          throw new Error("Aborted(Assertion failed: list_empty(&rt->gc_obj_list))");
        };
        return rt;
      };
      return Q;
    };
    __setLoader(() => load());
    const { h, writes, logs } = host("");
    const code = `export default async function (e, bw) { await bw.file_write({ path: "a.txt", text: "x" }); return "fertig"; }`;
    await expect(runCode(code, {}, {}, h)).resolves.toBe("fertig");
    expect(writes.get("a.txt")).toBe(1);
    expect(logs.some((l) => l.includes("cleanup failed") && l.includes("gc_obj_list"))).toBe(true);

    // das kaputte Modul wird verworfen: der nächste Lauf lädt das normale neu und räumt sauber auf
    const next = host("");
    await expect(runCode(code, {}, {}, next.h)).resolves.toBe("fertig");
    expect(next.logs.some((l) => l.includes("cleanup failed"))).toBe(false);

    // Fehler des Codes bleibt Fehler, auch wenn danach das Aufräumen scheitert
    __setLoader(() => load());
    const failing = host("");
    await expect(runCode(`export default async function () { throw new Error("kaputt"); }`, {}, {}, failing.h)).rejects.toThrow(/kaputt/);
    expect(failing.logs.some((l) => l.includes("cleanup failed"))).toBe(false);
  }, 60_000);
});
