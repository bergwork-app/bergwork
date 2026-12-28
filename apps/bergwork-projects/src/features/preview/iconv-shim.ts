// Ersatz für iconv-lite in msgreader (nur Lesen von Codepage-Texten in .msg): der TextDecoder des Browsers kennt alle
// üblichen Windows-/ISO-Codepages. Spart ~120 kB Codepage-Tabellen und den Buffer-Nachbau (vite.config.ts → alias).

const label = (enc: string) => {
  const e = enc.toLowerCase().replace(/^cp-?(\d+)$/, "windows-$1");
  return e === "windows-65001" ? "utf-8" : e === "windows-1200" ? "utf-16le" : e;
};

export function decode(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(label(encoding)).decode(bytes); // kodierung-ok: Codepage gibt msgreader vor, nur Anzeige
  } catch {
    return new TextDecoder("windows-1252").decode(bytes); // kodierung-ok: Rückfall, nur Anzeige
  }
}

export function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export default { decode, encode };
