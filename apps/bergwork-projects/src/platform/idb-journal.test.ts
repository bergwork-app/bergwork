// Web-Speicher großer Stände (IndexedDB): ein Datensatz je Zeile, als UTF-8; alte Stände (Text, beliebig geteilt) laden weiter.

import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { idbJournal } from "./idb-journal";
import { decodeLines, splitLines } from "./sections";
import type { BootState } from "./types";

const rows = (raw: BootState | null) => (raw === null ? [] : typeof raw === "string" ? raw.split("\n") : Array.isArray(raw) ? raw.flatMap(splitLines) : raw.lines);

describe("IndexedDB-Schnappschuss", () => {
  it("legt je Zeile einen UTF-8-Datensatz an und liefert die Zeilen", async () => {
    const j = idbJournal("test-lines");
    const items = Array.from({ length: 6000 }, (_, i) => ({ id: `m${i}`, text: `„Grüße“ – ${"x".repeat(300)} ${i}` }));
    const head = JSON.stringify({ format: 1, state: { version: 3, tasks: [] } });
    const line = (from: number, to: number) => `{"k":"mails","v":${JSON.stringify(items.slice(from, to))}}`;
    // Teile wie `serialize`: Zeilenumbrüche als eigene Teile
    const parts = [head, "\n", line(0, 2000), "\n", line(2000, 4000), "\n", line(4000, 6000)];
    await j.snapshot(parts, 3);
    const loaded = await j.loadSnapshot();
    const blocks = (loaded as { lines: Uint8Array[] }).lines;
    expect(blocks).toHaveLength(4);
    expect(blocks.every((b) => b instanceof Uint8Array)).toBe(true);
    const lines = rows(loaded);
    expect(lines.map((l) => new TextDecoder().decode(l as Uint8Array))).toEqual(parts.filter((p) => p !== "\n"));
    const env = decodeLines<{ state: { mails: { id: string; text: string }[] } }>(lines);
    expect(env.state.mails).toEqual(items);
  });

  it("lädt einen alten Schnappschuss (Text in beliebig geteilten Blöcken)", async () => {
    const name = "test-old";
    const j = idbJournal(name);
    await j.clear!();
    const env = { format: 1, state: { version: 3, note: "„alt“ – ä" } };
    const text = JSON.stringify(env);
    // alter Stand: Kopf ohne `lines`, Text in zwei willkürlich geschnittenen Teilen
    const db = await new Promise<IDBDatabase>((resolve) => {
      const q = indexedDB.open(name, 1);
      q.onsuccess = () => resolve(q.result);
    });
    await new Promise<void>((resolve) => {
      const t = db.transaction("snapshot", "readwrite");
      t.objectStore("snapshot").put(text.slice(0, 10), "p:1:000000");
      t.objectStore("snapshot").put(text.slice(10), "p:1:000001");
      t.objectStore("snapshot").put({ gen: 1, count: 2 }, "state");
      t.oncomplete = () => resolve();
    });
    db.close();
    const loaded = await j.loadSnapshot();
    expect(loaded).toBe(text);
    expect(decodeLines(rows(loaded))).toEqual(env);
  });
});
