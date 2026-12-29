import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { iconFiles, iconProblems, pngPixels } from "../apk-icons.mjs";

/** PNG aus Zeilen (je mit Filterbyte); Prüfsummen bleiben leer, der Leser braucht sie nicht */
function png(width, height, depth, type, rows, extra = []) {
  const chunk = (kind, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(kind, 4, "latin1");
    Buffer.from(data).copy(b, 8);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([depth, type], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), ...extra.map(([k, d]) => chunk(k, d)), chunk("IDAT", deflateSync(Buffer.from(rows.flat()))), chunk("IEND", [])]);
}

/** ZIP ohne Kompression */
function zip(files) {
  const parts = [], central = [];
  let at = 0;
  for (const [name, data] of files) {
    const local = Buffer.alloc(30 + name.length), entry = Buffer.alloc(46 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    entry.write(name, 46);
    parts.push(local, data);
    central.push(entry);
    at += local.length + data.length;
  }
  const end = Buffer.alloc(22), list = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

const red = [255, 0, 0, 255], clear = [9, 9, 9, 0];
const rgba = png(2, 1, 8, 6, [[0, ...red, ...clear]]);
const packed = png(2, 1, 1, 3, [[0, 0b01000000]], [["PLTE", [255, 0, 0, 0, 0, 0]], ["tRNS", [255, 0]]]);

test("dasselbe Bild ist gleich, auch umgepackt mit Palette und Filter", () => {
  assert.deepEqual([...pngPixels(rgba).data], [255, 0, 0, 255, 0, 0, 0, 0]);
  assert.deepEqual(pngPixels(packed), pngPixels(rgba));
  assert.deepEqual([...pngPixels(png(2, 2, 8, 2, [[1, 10, 20, 30, 1, 1, 1], [2, 0, 0, 0, 5, 0, 0]])).data], [10, 20, 30, 255, 11, 21, 31, 255, 10, 20, 30, 255, 16, 21, 31, 255]);
});

test("eine APK mit einem alten oder fehlenden Symbol fällt auf", () => {
  const dir = mkdtempSync(join(tmpdir(), "apk-icons-"));
  const files = [], lines = [];
  for (const name of ["ic_launcher", "ic_launcher_round", "ic_launcher_foreground"]) {
    lines.push(`    resource 0x7f0d0000 mipmap/${name}`);
    for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
      mkdirSync(join(dir, `mipmap-${density}`), { recursive: true });
      writeFileSync(join(dir, `mipmap-${density}`, `${name}.png`), rgba);
      files.push([`res/${files.length}.png`, packed]);
      lines.push(`      (${density}) (file) ${files.at(-1)[0]} type=PNG`);
    }
    lines.push("      (anydpi-v26) (file) res/x.xml type=XML", "    resource 0x7f0d0009 drawable/ic_launcher", "      (mdpi) (file) res/fremd.png type=PNG");
  }
  const dump = lines.join("\n");
  assert.equal(iconFiles(dump).size, 15);
  assert.deepEqual(iconProblems(zip(files), dump, dir), []);
  const old = files.map(([name, data], i) => [name, i === 6 ? png(2, 1, 8, 6, [[0, ...red, ...red]]) : data]);
  assert.match(iconProblems(zip(old), dump, dir).join(), /^ic_launcher_round \(hdpi\) in der APK ist nicht das Zeichen/);
  assert.match(iconProblems(zip(files.slice(1)), dump, dir).join(), /^ic_launcher \(mdpi\) fehlt in der APK$/);
  rmSync(dir, { recursive: true });
});
