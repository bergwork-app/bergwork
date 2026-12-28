// Rückmeldung 24.11.2026: „Hochladen fehlgeschlagen – unerwarteter Fehler … NotFoundError“. Eine nicht lesbare Datei (per Strg V
// eingefügter Ordner, inzwischen verschobene Datei) ließ das ganze Hochladen scheitern. Jetzt werden die lesbaren
// angelegt, die anderen beim Namen genannt.

import { describe, expect, it } from "vitest";
import { prepare, prepareSome } from "./upload";

const unreadable = (name: string) => {
  const f = new File([], name);
  const fail = () => Promise.reject(new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError"));
  Object.assign(f, { arrayBuffer: fail, text: fail, slice: () => ({ arrayBuffer: fail, text: fail }) });
  return f;
};

describe("Hochladen: nicht lesbare Teile", () => {
  it("lesbare Dateien kommen an, nicht lesbare werden genannt", async () => {
    const ok = new File(["Hallo"], "notiz.txt", { type: "text/plain" });
    const { prepared, failed } = await prepareSome([
      { path: "notiz.txt", file: ok },
      { path: "Neuer Ordner", file: unreadable("Neuer Ordner") },
    ]);
    expect(prepared.map((p) => p.name)).toEqual(["notiz.txt"]);
    expect(failed.map((f) => f.path)).toEqual(["Neuer Ordner"]);
    expect((failed[0]!.error as DOMException).name).toBe("NotFoundError");
  });

  it("prepare (Ablegen aufs Projekt) meldet weiterhin den Fehler", async () => {
    await expect(prepare([{ path: "x.pdf", file: unreadable("x.pdf") }])).rejects.toMatchObject({ name: "NotFoundError" });
  });
});
