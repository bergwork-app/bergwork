// Prüfregel „Bytes bleiben Bytes“ (docs/KODIERUNG.md, Windows-Nachweis 21.11.2026): Dateiinhalte werden nie über
// `blob.text()`, `new TextDecoder()`, `strFromU8()`, `readAsText()` oder Graph-`responseType: "text"` zu Text gemacht –
// diese Wege erzwingen UTF-8 und zerstören windows-1252, UTF-16 und BOM, sobald das Ergebnis gespeichert wird.
// Bytes → Inhalt: domain/stored-content.ts; bearbeiten/lesen mit Kodierung: domain/text-encoding.ts.
//
// Ausnahme nur begründet: Kommentar `kodierung-ok: <Grund>` in derselben Zeile oder der Zeile davor (z. B. eigenes
// JSON der App, reine Anzeige). Der Kern (KERN) darf dekodieren, Beispieldaten/Mock/Tests sind ausgenommen.

import { beforeAll, describe, expect, it } from "vitest";

const SRC = new URL("../", import.meta.url).pathname;
/** Node-Dateizugriff ohne @types/node (wie overfitting.test.ts) */
interface Fs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
}
let fs: Fs;

const KERN = ["domain/stored-content.ts", "domain/text-encoding.ts"];
const AUSGENOMMEN = [/^vendor\//, /^demo\//, /^graph\/mock\//, /\.test\.tsx?$/, /\.d\.ts$/];
const MUSTER = /\.text\(\)|new TextDecoder\(|strFromU8\(|readAsText\(|responseType:\s*"text"/;

beforeAll(async () => {
  fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as Fs;
});

function files(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(SRC + dir)) {
      const rel = dir ? `${dir}/${name}` : name;
      if (fs.statSync(SRC + rel).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(name)) out.push(rel);
    }
  };
  walk("");
  return out.filter((f) => !KERN.includes(f) && !AUSGENOMMEN.some((r) => r.test(f))).sort();
}

const begruendet = (lines: string[], i: number) => /kodierung-ok:\s*\S/.test(lines[i] ?? "") || /kodierung-ok:\s*\S/.test(lines[i - 1] ?? "");
const kommentar = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

function fundstellen(name: string, text: string): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!kommentar(line) && MUSTER.test(line) && !begruendet(lines, i)) out.push(`${name}:${i + 1}: ${line.trim().slice(0, 140)}`);
  });
  return out;
}

describe("Kodierung: Bytes bleiben Bytes", () => {
  it("kein unbegründeter UTF-8-Zwang auf Dateiinhalte in src/", () => {
    const hits = files().flatMap((f) => fundstellen(f, fs.readFileSync(SRC + f, "utf8")));
    expect(hits, `Datei-Bytes über domain/stored-content.ts bzw. domain/text-encoding.ts lesen, sonst „kodierung-ok: <Grund>“ dazuschreiben:\n${hits.join("\n")}`).toEqual([]);
  });

  it("die Regel greift (Selbsttest)", () => {
    expect(fundstellen("x.ts", "const t = await blob.text();")).toHaveLength(1);
    expect(fundstellen("x.ts", "const t = new TextDecoder().decode(b);")).toHaveLength(1);
    expect(fundstellen("x.ts", 'x.call({ path, responseType: "text" })')).toHaveLength(1);
    expect(fundstellen("x.ts", "// kodierung-ok: eigenes JSON\nconst t = new TextDecoder().decode(b);")).toHaveLength(0);
    expect(fundstellen("x.ts", "// früher: blob.text()")).toHaveLength(0);
  });
});
