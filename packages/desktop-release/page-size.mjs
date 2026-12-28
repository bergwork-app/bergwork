// Speicherseiten der Programmbibliotheken in einer APK. Android ab 15 läuft auf manchen Handys mit 16-KB-Seiten; jede
// lib/<abi>/*.so muss dafür mit `-z max-page-size=16384` gebunden sein (ELF, PT_LOAD p_align) und unkomprimiert auf einer
// 16-KB-Grenze der APK liegen. `zipalign -P 16` prüft nur das zweite. Nur 64-Bit-Bibliotheken, 32-Bit läuft dort nicht.

import { inflateRawSync } from "node:zlib";

export const PAGE_SIZE = 16_384;
const PT_LOAD = 1;

/** Einträge einer ZIP-Datei: `{ name, method, offset, data }` (`offset`: Beginn der Daten in der Datei) */
export function zipEntries(zip) {
  let end = zip.length - 22;
  // das Ende steht höchstens 64 KB (Kommentar) vor dem Dateiende
  while (end >= Math.max(0, zip.length - 65_557) && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < Math.max(0, zip.length - 65_557) || zip.readUInt32LE(end + 16) >= end) throw new Error("kein ZIP-Verzeichnis, Datei unvollständig?");
  const entries = [];
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("ZIP-Verzeichnis beschädigt");
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42), name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const offset = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    entries.push({ name, method, offset, data: () => (method === 0 ? zip.subarray(offset, offset + size) : inflateRawSync(zip.subarray(offset, offset + size))) });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** Kleinste Ausrichtung der PT_LOAD-Segmente einer ELF-Datei; `null` bei 32 Bit */
export function loadAlignment(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46) throw new Error("keine ELF-Datei");
  if (elf[4] !== 2) return null;
  const table = Number(elf.readBigUInt64LE(32)), size = elf.readUInt16LE(54), count = elf.readUInt16LE(56);
  const aligns = [];
  for (let i = 0; i < count; i += 1) if (elf.readUInt32LE(table + i * size) === PT_LOAD) aligns.push(Number(elf.readBigUInt64LE(table + i * size + 48)));
  if (!aligns.length) throw new Error("ELF ohne PT_LOAD");
  return Math.min(...aligns);
}

/** Was an einer APK nicht zu 16-KB-Seiten passt, als Meldungen; leer = in Ordnung */
export function pageSizeProblems(apk) {
  const libs = zipEntries(apk).filter((e) => /^lib\/[^/]+\/[^/]+\.so$/.test(e.name));
  if (!libs.length) return ["keine Programmbibliothek (lib/<abi>/*.so) in der APK"];
  return libs.flatMap((lib) => {
    const align = loadAlignment(lib.data());
    if (align === null) return [];
    return [
      ...(align < PAGE_SIZE ? [`${lib.name}: Segmente auf ${align} Byte ausgerichtet, nötig sind ${PAGE_SIZE} (-z max-page-size)`] : []),
      ...(lib.method !== 0 ? [`${lib.name}: komprimiert, Android lädt sie dann nicht direkt aus der APK`] : []),
      ...(lib.method === 0 && lib.offset % PAGE_SIZE ? [`${lib.name}: liegt nicht auf einer 16-KB-Grenze der APK`] : []),
    ];
  });
}
