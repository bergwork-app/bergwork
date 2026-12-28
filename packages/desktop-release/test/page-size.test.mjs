import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { loadAlignment, PAGE_SIZE, pageSizeProblems, zipEntries } from "../page-size.mjs";

/** Kleinste ELF-64-Datei mit PT_LOAD-Segmenten dieser Ausrichtung (dazu ein PT_NOTE, das nicht zählt) */
function elf(aligns, bits = 64) {
  const b = Buffer.alloc(64 + 56 * (aligns.length + 1));
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = bits === 64 ? 2 : 1;
  b.writeBigUInt64LE(64n, 32);
  b.writeUInt16LE(56, 54);
  b.writeUInt16LE(aligns.length + 1, 56);
  [[4, 4], ...aligns.map((a) => [1, a])].forEach(([type, align], i) => {
    b.writeUInt32LE(type, 64 + i * 56);
    b.writeBigUInt64LE(BigInt(align), 64 + i * 56 + 48);
  });
  return b;
}

/** ZIP aus `[name, inhalt, { deflate, align }]`; `align` füllt das Zusatzfeld auf wie zipalign */
function zip(files) {
  const parts = [], directory = [];
  let at = 0;
  for (const [name, content, { deflate = false, align = 0 } = {}] of files) {
    const data = deflate ? deflateRawSync(content) : content, bare = at + 30 + name.length;
    const extra = align ? (align - (bare % align)) % align : 0;
    const local = Buffer.alloc(30 + name.length + extra), central = Buffer.alloc(46 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra, 28);
    local.write(name, 30);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(at, 42);
    central.write(name, 46);
    parts.push(local, data);
    directory.push(central);
    at += local.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

const LIB = "lib/arm64-v8a/libapp.so";

test("kleinstes PT_LOAD zählt, andere Segmente nicht", () => {
  assert.equal(loadAlignment(elf([16_384, 65_536])), 16_384);
  assert.equal(loadAlignment(elf([16_384, 4096])), 4096);
  assert.equal(loadAlignment(elf([4096], 32)), null);
  assert.throws(() => loadAlignment(Buffer.alloc(64)), /keine ELF/u);
});

test("16-KB-Bibliothek an ihrer Stelle ist in Ordnung", () => {
  assert.deepEqual(pageSizeProblems(zip([["a.txt", Buffer.from("x")], [LIB, elf([PAGE_SIZE]), { align: PAGE_SIZE }]])), []);
});

test("4-KB-Bibliothek, falsche Lage und Kompression werden genannt", () => {
  const only = (options, align = PAGE_SIZE) => pageSizeProblems(zip([["a.txt", Buffer.from("x")], [LIB, elf([align]), options]]));
  assert.match(only({ align: PAGE_SIZE }, 4096).join(), /auf 4096 Byte ausgerichtet, nötig sind 16384/u);
  assert.match(only({ align: 4 }).join(), /nicht auf einer 16-KB-Grenze/u);
  assert.match(only({ deflate: true }).join(), /komprimiert/u);
  assert.equal(only({ deflate: true }, 4096).length, 2);
});

test("ohne Bibliothek oder abgeschnitten gilt eine APK nicht als geprüft", () => {
  assert.match(pageSizeProblems(zip([["a.txt", Buffer.from("x")]])).join(), /keine Programmbibliothek/u);
  const whole = zip([[LIB, elf([PAGE_SIZE]), { align: PAGE_SIZE }]]);
  assert.equal(zipEntries(whole).length, 1);
  assert.throws(() => zipEntries(whole.subarray(0, whole.length - 30)), /unvollständig/u);
});
