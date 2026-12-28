// Wächter Außenwirkung (interne Notiz aussenwirkung, Rückmeldung 24.11.2026: solche Fehler dürfen nicht noch
// einmal vorkommen): Jeder schreibende Graph-Aufruf, der anderen Post schickt (Termin-Einladung/-Absage, Mail senden,
// Gast-Antwort, Planner-Zuweisung, Teams-Nachricht/-Reaktion, Chat/Kanal anlegen, Team-Mitglied, Datei-Freigabe), braucht
// direkt davor die Kennzeichnung `// außenwirkung: <wer bekommt Post> – <welche Nutzeraktion>`. Ein neuer solcher
// Aufruf ohne Kennzeichnung lässt diesen Test scheitern – dann prüfen, ob eine ausdrückliche, sichtbar angekündigte
// Nutzeraktion davorsteht (sonst Freigabe/Rückfrage wie domain/aussen.ts), und die Tabelle in der Notiz ergänzen.

import { beforeAll, describe, expect, it } from "vitest";

/** Node-Dateizugriff ohne @types/node (wie features/api/coverage.test.ts) */
interface Fs {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
}
let fs: Fs;
let SRC = new URL("../", import.meta.url).pathname;
beforeAll(async () => {
  fs = (await import(/* @vite-ignore */ "node:" + "fs")) as unknown as Fs;
  // gegen einen anderen Stand prüfen (z. B. den alten: muss rot sein): AUSSEN_SRC=<pfad zu src>
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.AUSSEN_SRC;
  if (env) SRC = env.endsWith("/") ? env : `${env}/`;
});
const join = (...p: string[]) => p.join("/").replace(/\/+/g, "/");
const relative = (base: string, f: string) => f.slice(base.length).replace(/^\//, "");
const readFileSync = (f: string, e: "utf8") => fs.readFileSync(f, e);
const readdirSync = (d: string) => fs.readdirSync(d);
const statSync = (p: string) => fs.statSync(p);

/** Pfadmuster mit Außenwirkung (nur schreibende Methoden) */
export const AUSSEN_RULES: { name: string; re: RegExp }[] = [
  { name: "Termin anlegen/ändern/löschen/antworten (Exchange benachrichtigt Teilnehmer bzw. Organisator)", re: /\/events\b/ },
  { name: "Mail senden/antworten/weiterleiten", re: /\/(send|sendMail|reply|replyAll|forward)\b(?!Mail)|\/sendMail\b/ },
  { name: "Planner-Aufgabe (Zuweisung mailt den Zuständigen)", re: /\/planner\/tasks(?![^`"]*\/details)/ },
  { name: "Teams-Nachricht oder Reaktion", re: /\/chats\/[^`"]*\/messages|\/channels\/[^`"]*\/messages|\/replies\b|messagePath\(|\/(set|unset)Reaction\b/ },
  { name: "Chat anlegen", re: /["`]\/chats["`]/ },
  { name: "Kanal anlegen", re: /\/channels["`]/ },
  { name: "Team-Mitglied aufnehmen/ändern", re: /\/members\b/ },
  { name: "Datei-Freigabe (invite)", re: /\/invite\b/ },
];
const MARK = /\/\/ außenwirkung: \S.* – \S/;
const WRITE = /method:\s*"(POST|PATCH|PUT|DELETE)"/;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      // mock/demo: keine echten Aufrufe; features/api: Beschreibungen der eigenen Bergwork-Schnittstelle (REST-Routen), deren
      // Wirkung über den Abgleich und graph/exec.ts geht (dort gekennzeichnet)
      if (name === "mock" || name === "demo" || (name === "api" && dir.endsWith("features"))) continue;
      out.push(...files(p));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Aufrufe mit Außenwirkung ohne Kennzeichnung: `datei:zeile  Regel` */
export function unmarked(text: string, file = "x.ts"): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = WRITE.exec(lines[i]!);
    if (!m) continue;
    // Anfrage-Objekt: diese Zeile bis zur nächsten Anfrage (höchstens 6 Zeilen), dazu die Zeile davor, falls dort der
    // Aufruf beginnt (`method` auf eigener Zeile); Kurzform `path` → die Zuweisung weiter oben dazunehmen
    const after: string[] = [lines[i]!];
    for (let k = i + 1; k < Math.min(lines.length, i + 6) && !WRITE.test(lines[k]!) && !/method:/.test(lines[k]!); k += 1) after.push(lines[k]!);
    let call = [i > 0 && !/method:/.test(lines[i - 1]!) ? lines[i - 1]! : "", ...after].join("\n");
    const short = /\bpath\s*[,}]/.test(call) && !/\bpath:/.test(call) ? "path" : /\bpath:\s*([A-Za-z_]\w*)\s*[,}]/.exec(call)?.[1];
    if (short) {
      for (let k = i; k >= Math.max(0, i - 40); k -= 1) {
        const def = new RegExp(`(?:const|let)\\s+${short}\\s*=\\s*(.*)$`).exec(lines[k]!);
        if (def) {
          call += `\n${def[1]}`;
          break;
        }
      }
    }
    // nur die Zeilen bis zum Ende des Aufrufs (nicht die nächste Anfrage mitprüfen)
    const rule = AUSSEN_RULES.find((r) => r.re.test(call));
    if (!rule) continue;
    const before = lines.slice(Math.max(0, i - 4), i + 1).join("\n");
    if (!MARK.test(before)) out.push(`${file}:${i + 1}  ${rule.name}`);
  }
  return out;
}

describe("Wächter Außenwirkung: Graph-Aufrufe, die anderen Post schicken, sind gekennzeichnet", () => {
  it("der Scanner erkennt ungekennzeichnete Aufrufe und lässt gekennzeichnete und harmlose in Ruhe", () => {
    expect(unmarked('await x.call({ method: "POST", path: `${base}/events`, body });')).toHaveLength(1);
    expect(unmarked('const path = messagePath(x, m);\nconst a = 1;\nawait x.call({ method: "POST", path, body });')).toHaveLength(1);
    expect(unmarked('await t.request({ method: "POST", path: `/drives/${d}/items/${i}/invite`, body: { sendInvitation: true } });')).toHaveLength(1);
    expect(unmarked('// außenwirkung: Teilnehmer – „Einladung senden“\nawait x.call({ method: "POST", path: `${base}/events`, body });')).toEqual([]);
    expect(unmarked('const collection = `${base}/events`;\nawait x.call({ method: "POST", path: collection, body });')).toHaveLength(1);
    expect(unmarked('await x.call({ method: "PATCH", path: `/planner/tasks/${id}/details`, body });')).toEqual([]);
    expect(unmarked('await x.call({ method: "GET", path: `${base}/events` });')).toEqual([]);
    expect(unmarked('await x.call({ method: "PATCH", path: `${base}/messages/${id}`, body: { isRead: true } });')).toEqual([]);
  });

  it("jede Stelle im Quelltext trägt `// außenwirkung: <wer> – <Nutzeraktion>`", () => {
    const missing = files(SRC).flatMap((f) => unmarked(readFileSync(f, "utf8"), relative(SRC, f)));
    expect(missing, "Graph-Aufruf mit Außenwirkung ohne Kennzeichnung – Nutzeraktion prüfen, `// außenwirkung: …` davor, Tabelle in interne Notiz aussenwirkung").toEqual([]);
  });

  it("Datei-Freigaben laden nie per Mail ein, außer ausdrücklich gekennzeichnet", () => {
    const hits = files(SRC).flatMap((f) => readFileSync(f, "utf8").split("\n").map((l: string, i: number, all: string[]) => ({ l, i, all, f })).filter((x) => /sendInvitation:\s*true/.test(x.l) && !MARK.test(x.all.slice(Math.max(0, x.i - 4), x.i + 1).join("\n"))).map((x) => `${relative(SRC, x.f)}:${x.i + 1}`));
    expect(hits).toEqual([]);
  });
});
