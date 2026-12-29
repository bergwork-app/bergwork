// Trägt eine fertige APK die richtigen App-Symbole? Die Projects-APK 0.1.105 zeigte im Installationsdialog noch das alte
// Zeichen, weil sie vor dem Symbolwechsel gebaut war. Verglichen werden die Bildpunkte aller Größen: aapt2 packt PNGs
// beim Bauen um und benennt sie um, die Dateien selbst sind deshalb nie gleich.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { zipEntries } from "./page-size.mjs";

const NAMES = ["ic_launcher", "ic_launcher_round", "ic_launcher_foreground"];
const DENSITIES = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"];

/** PNG (8 Bit je Kanal oder Palette, ohne Interlace) als RGBA; durchsichtige Punkte ohne Farbe */
export function pngPixels(png) {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error("kein PNG");
  let width = 0, height = 0, depth = 0, type = 0, palette, alpha;
  const parts = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at), kind = png.toString("latin1", at + 4, at + 8), data = png.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") {
      [width, height, depth, type] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9]];
      if (data[12] || (depth !== 8 && (type !== 3 && type !== 0 || depth > 8))) throw new Error("PNG-Art nicht unterstützt");
    } else if (kind === "PLTE") palette = data;
    else if (kind === "tRNS") alpha = data;
    else if (kind === "IDAT") parts.push(data);
    at += length + 12;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(parts)), row = Math.ceil((width * channels * depth) / 8), step = Math.max(1, (channels * depth) / 8);
  const out = Buffer.alloc(width * height * 4);
  let before = Buffer.alloc(row);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (row + 1)], line = Buffer.from(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let x = 0; x < row; x += 1) {
      const a = x >= step ? line[x - step] : 0, b = before[x], c = x >= step ? before[x - step] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[x] += [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
    }
    for (let x = 0; x < width; x += 1) {
      const sample = depth === 8 ? line[x * channels] : (line[(x * depth) >> 3] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
      let rgba;
      if (type === 3) rgba = [palette[sample * 3], palette[sample * 3 + 1], palette[sample * 3 + 2], alpha?.[sample] ?? 255];
      else if (type === 0) {
        const grey = (sample * 255) / ((1 << depth) - 1);
        rgba = [grey, grey, grey, alpha?.readUInt16BE(0) === sample ? 0 : 255];
      } else if (type === 4) rgba = [sample, sample, sample, line[x * 2 + 1]];
      else {
        const [r, g, b] = line.subarray(x * channels);
        const clear = type === 2 && alpha && alpha.readUInt16BE(0) === r && alpha.readUInt16BE(2) === g && alpha.readUInt16BE(4) === b;
        rgba = [r, g, b, type === 6 ? line[x * 4 + 3] : clear ? 0 : 255];
      }
      if (rgba[3]) out.set(rgba, (y * width + x) * 4);
    }
    before = line;
  }
  return { width, height, data: out };
}

/** Symbol und Größe → Datei in der APK, aus der Ausgabe von `aapt2 dump resources` */
export function iconFiles(dump) {
  const files = new Map();
  let name = null;
  for (const line of dump.split("\n")) {
    const resource = /^\s+resource 0x[0-9a-f]+ (\S+)/.exec(line);
    if (resource) name = /^mipmap\/(.+)$/.exec(resource[1])?.[1] ?? null;
    const file = name && /^\s+\((\w+)(?:-v\d+)?\) \(file\) (\S+\.png)/.exec(line);
    if (file) files.set(`${name} ${file[1]}`, file[2]);
  }
  return files;
}

/** Abweichungen der App-Symbole einer APK vom Ordner `icons` (mit `mipmap-<größe>/…png`), als Meldungen; leer = gleich */
export function iconProblems(apk, dump, icons) {
  const entries = new Map(zipEntries(apk).map((e) => [e.name, e]));
  const files = iconFiles(dump);
  return NAMES.flatMap((name) => DENSITIES.flatMap((density) => {
    const source = join(icons, `mipmap-${density}`, `${name}.png`), entry = entries.get(files.get(`${name} ${density}`));
    if (!existsSync(source)) return [`${source} fehlt`];
    if (!entry) return [`${name} (${density}) fehlt in der APK`];
    const [want, got] = [pngPixels(readFileSync(source)), pngPixels(entry.data())];
    return want.width === got.width && want.height === got.height && want.data.equals(got.data) ? [] : [`${name} (${density}) in der APK ist nicht das Zeichen aus ${icons}`];
  }));
}

/** Wie {@link iconProblems}, liest die Zuordnung mit dem neuesten aapt2 aus `ANDROID_HOME` */
export function apkIconProblems(apkPath, icons, androidHome = process.env.ANDROID_HOME) {
  const tools = join(androidHome, "build-tools");
  const newest = readdirSync(tools).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  const run = spawnSync(join(tools, newest, "aapt2"), ["dump", "resources", apkPath], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (run.status !== 0) return [`aapt2 liest ${apkPath} nicht: ${run.stderr || run.error}`];
  return iconProblems(readFileSync(apkPath), run.stdout, icons);
}
