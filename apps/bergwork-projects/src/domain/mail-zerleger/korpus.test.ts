// Korpus-Lauf (nur lokal): ZERLEGER_KORPUS=<Ordner mit den Korpora> – öffentliche Mailinglisten-Archive und Enron, je
// Quelle ein Unterordner (ml-*/ mit *.txt.gz bzw. *.mbox[.gz], enron/ mit dem tar.gz). Die Daten kommen nie ins Repo, in
// die Cloud oder auf Oracle; ohne die Variable wird der Test übersprungen. Ergebnis (Messung + Stichprobe zur
// Handprüfung) nach <Ordner>/ausgabe/. Ablauf und Quellen: interne Notiz mail-zerleger.

import { describe, expect, it } from "vitest";
import { leseEml } from "./eml";
import { kette, statistik, zerlege } from "./index";
import { htmlStuecke, nieVerlust } from "./pruef/pruefen";
import { zufall } from "./pruef/generator";
import type { Zerlegung } from "./types";

interface Fs {
  readFileSync(p: string): Uint8Array;
  readdirSync(p: string): string[];
  existsSync(p: string): boolean;
  mkdirSync(p: string, o: { recursive: boolean }): void;
  writeFileSync(p: string, d: string): void;
  statSync(p: string): { isDirectory(): boolean };
}
interface Zlib {
  gunzipSync(b: Uint8Array, o?: { finishFlush?: number }): Uint8Array;
  constants: { Z_SYNC_FLUSH: number };
}
declare const process: { env: Record<string, string | undefined> };

const DATEN = process.env.ZERLEGER_KORPUS ?? "";
const latin1 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 65536) s += String.fromCharCode(...b.subarray(i, i + 65536));
  return s;
};

/** mbox bzw. Pipermail-Text in Nachrichten teilen („From …“-Zeilen) */
function mboxTeilen(t: string, pipermail: boolean): string[] {
  const out: string[] = [];
  const re = pipermail ? /^From \S+ (?:at|a) \S+\s+\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}\s*$/gm : /^From \S+.*\d{4}\s*$/gm;
  let vorher = -1;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    if (vorher >= 0) out.push(t.slice(vorher, m.index));
    vorher = m.index + m[0].length + 1;
  }
  if (vorher >= 0) out.push(t.slice(vorher));
  return out;
}

/** Pipermail-Spuren entfernen (abgetrennte Anhänge, verschleierte Adressen) – nicht Teil der Original-Mail */
function pipermailSaeubern(body: string): string {
  const at = body.search(/^-{5,} (?:next part|n.{1,2}chster Teil|section suivante|parte successiva|volgend deel|próxima parte|siguiente parte) -{5,}$/m);
  return (at >= 0 ? body.slice(0, at) : body)
    .replace(/<(\s*\n?\s*)([\w.+-]+) (?:at|a) ([\w-]+(?:\.[\w-]+)+)\s*>/g, "<$1$2@$3>")
    .replace(/^([ >]*)([\w.+-]+) (?:at|a) ([\w-]+(?:\.[\w-]+)+) (schrieb|wrote|a écrit|ha scritto)/gm, "$1$2@$3 $4")
    .replace(/^>From /gm, "From ");
}

/** Dateien eines (ggf. abgeschnittenen) tar */
function* tarDateien(b: Uint8Array): Generator<{ name: string; inhalt: Uint8Array }> {
  let o = 0;
  const str = (a: number, n: number) => latin1(b.subarray(a, a + n)).replace(/\0.*$/s, "");
  while (o + 512 <= b.length) {
    const name = str(o, 100);
    if (!name) break;
    const size = parseInt(str(o + 124, 12).trim() || "0", 8);
    const typ = String.fromCharCode(b[o + 156]!);
    const prefix = str(o + 345, 155);
    const start = o + 512;
    if (start + size > b.length) break;
    if (typ === "0" || typ === "\0") yield { name: prefix ? `${prefix}/${name}` : name, inhalt: b.subarray(start, start + size) };
    o = start + Math.ceil(size / 512) * 512;
  }
}

interface Eintrag {
  quelle: string;
  modus: "html" | "text";
  eingabe: { html?: string; text?: string; subject?: string };
}

const MERKMAL: [string, RegExp][] = [
  ["gt", /^[ \t]*>/m],
  ["zitatkopf", /(?:wrote|schrieb|a écrit|ha scritto|escribió|schreef|skrev|napisał)\s*:\s*$/im],
  ["original", /^-{2,}\s*(?:original message|ursprüngliche nachricht|original-nachricht|forwarded message|weitergeleitete nachricht)/im],
  ["kopfblock", /^\*?(?:von|from|de|da)\*?\s?:.*\n(?:.*\n){0,3}\*?(?:gesendet|sent|datum|date|envoyé|inviato|enviado)\*?\s?:/im],
  ["html", /gmail_quote|divRplyFwdMsg|appendonsend|moz-cite-prefix|blockquote|yahoo_quoted|border-top:\s*solid/i],
];

describe.skipIf(!process.env.ZERLEGER_KORPUS)("Korpora (lokal)", () => {
  it("Eigenschaften, Erkennungsquote, Stichprobe zur Handprüfung", async () => {
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as unknown as Fs;
    const zlib = (await import(/* @vite-ignore */ ["node", "zlib"].join(":"))) as unknown as Zlib;
    const runde = process.env.ZERLEGER_RUNDE ?? "0";
    const nurQuelle = process.env.ZERLEGER_QUELLE;
    const enronMax = Number(process.env.ZERLEGER_ENRON ?? "40000");
    const eintraege: Eintrag[] = [];
    const add = (quelle: string, raw: string, pipermail: boolean) => {
      const m = leseEml(raw);
      const subject = m.kopf.get("subject") ?? "";
      const text = pipermail ? pipermailSaeubern(m.text ?? "") : m.text;
      if (m.html) eintraege.push({ quelle, modus: "html", eingabe: { html: m.html, subject } });
      if (text && text.trim()) eintraege.push({ quelle, modus: "text", eingabe: { text, subject } });
    };
    for (const dir of fs.readdirSync(DATEN).sort()) {
      if (!dir.startsWith("ml-") && dir !== "enron") continue;
      if (nurQuelle && !dir.includes(nurQuelle)) continue;
      const pfad = `${DATEN}/${dir}`;
      for (const f of fs.readdirSync(pfad).sort()) {
        const p = `${pfad}/${f}`;
        if (f.endsWith(".txt.gz")) mboxTeilen(latin1(zlib.gunzipSync(fs.readFileSync(p))), true).forEach((r, i) => add(`${dir}/${f}#${i}`, r, true));
        else if (f.endsWith(".mbox")) mboxTeilen(latin1(fs.readFileSync(p)), false).forEach((r, i) => add(`${dir}/${f}#${i}`, r, false));
        else if (f.endsWith(".mbox.gz")) mboxTeilen(latin1(zlib.gunzipSync(fs.readFileSync(p))), false).forEach((r, i) => add(`${dir}/${f}#${i}`, r, false));
        else if (f.endsWith(".tar.gz")) {
          const b = zlib.gunzipSync(fs.readFileSync(p), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
          let n = 0;
          for (const d of tarDateien(b)) {
            if (!/\/(?:inbox|sent|sent_items|_sent_mail|all_documents|discussion_threads)\//.test(d.name)) continue;
            add(`${dir}/${d.name}`, latin1(d.inhalt), false);
            if (++n >= enronMax) break;
          }
        }
      }
    }
    // Messen
    const je = new Map<string, { n: number; merkmal: number; erkannt: number; erkanntOhneMerkmal: number; verlust: number; ms: number; msMax: number }>();
    const merkmalZahl = new Map<string, [number, number]>();
    const zs: Zerlegung[] = [];
    const ergebnisse: { e: Eintrag; z: Zerlegung; merkmale: string[] }[] = [];
    let verlust = 0;
    const verlustFaelle: string[] = [];
    // „>“-Zeilen ohne Trennung: endet die Mail mit dem Zitat (verdächtig) oder steht eigener Text danach (Absicht)?
    let gtOhneTrennung = 0;
    let gtAmEnde = 0;
    const gtAmEndeFaelle: string[] = [];
    let html = 0;
    let wurf = 0;
    /** ZERLEGER_DUMP=1: je Eingabe eine Zeile ohne Inhalt (zum Vergleich zweier Stände mit diff) */
    const dump: string[] = [];
    for (const e of eintraege) {
      const key = `${e.quelle.split("/")[0]}/${e.modus}`;
      const s = je.get(key) ?? { n: 0, merkmal: 0, erkannt: 0, erkanntOhneMerkmal: 0, verlust: 0, ms: 0, msMax: 0 };
      je.set(key, s);
      let z: Zerlegung;
      const t0 = performance.now();
      try {
        z = zerlege(e.eingabe);
      } catch {
        wurf++;
        continue;
      }
      const ms = performance.now() - t0;
      s.n++;
      s.ms += ms;
      s.msMax = Math.max(s.msMax, ms);
      if (process.env.ZERLEGER_DUMP) {
        // 2 = mit kurzen Ausschnitten (nur für die lokale Handprüfung, Ausgabe bleibt unter <Ordner>/ausgabe/)
        const kurz = (t: string | undefined, ende = false) => (t === undefined ? "-" : JSON.stringify(ende ? t.slice(-70) : t.slice(0, 70)));
        const aus = process.env.ZERLEGER_DUMP === "2" ? `\t${kurz(z.eigen.text, true)}\t${kurz(z.signatur?.text)}\t${kurz(z.hinweis?.text)}\t${kurz(z.eingebettet?.kopfRoh)}` : "";
        dump.push(`${e.quelle}\t${e.modus}\t${z.basis}\t${kette(z).map((k) => `${k.stil}:${k.art[0]}`).join(",")}\t${z.signatur ? z.signatur.text.length : "-"}\t${z.hinweis ? z.hinweis.text.length : "-"}\t${z.eigen.text.length}${aus}`);
      }
      const v = nieVerlust(e.eingabe, z);
      if (v.fehlt || v.zuviel) {
        s.verlust++;
        verlust++;
        verlustFaelle.push(`${e.quelle} ${e.modus} fehlt=${JSON.stringify(v.fehlt.slice(0, 40))} zuviel=${JSON.stringify(v.zuviel.slice(0, 40))}`);
      }
      if (e.eingabe.html) for (const h of htmlStuecke(z)) if (!e.eingabe.html.includes(h)) html++;
      const quelle = e.eingabe.html ?? e.eingabe.text ?? "";
      const merkmale = MERKMAL.filter(([, re]) => re.test(quelle.length > 200_000 ? quelle.slice(0, 200_000) : quelle)).map(([k]) => k);
      if (merkmale.length) s.merkmal++;
      if (!z.eingebettet && merkmale.includes("gt") && e.eingabe.text) {
        gtOhneTrennung++;
        // nach der ersten „>“-Zeile nur noch Zitat (bis zu „-- “ bzw. einem Listenfuß): oben geantwortet, aber nicht getrennt
        const zl = e.eingabe.text.split("\n").map((l) => l.trim());
        const erste = zl.findIndex((l) => l.startsWith(">"));
        let eigenDanach = 0;
        for (let i = erste + 1; i < zl.length; i++) {
          const l = zl[i]!;
          if (/^-- ?$|^_{5,}$/.test(l)) break;
          if (l && !l.startsWith(">")) eigenDanach++;
        }
        if (erste >= 0 && eigenDanach === 0) {
          gtAmEnde++;
          if (gtAmEndeFaelle.length < 60) gtAmEndeFaelle.push(e.quelle);
        }
      }
      if (z.eingebettet) {
        if (merkmale.length) s.erkannt++;
        else s.erkanntOhneMerkmal++;
      }
      for (const m of merkmale) {
        const x = merkmalZahl.get(`${e.modus}/${m}`) ?? [0, 0];
        x[0]++;
        if (z.eingebettet) x[1]++;
        merkmalZahl.set(`${e.modus}/${m}`, x);
      }
      zs.push(z);
      ergebnisse.push({ e, z, merkmale });
    }
    const zeilen: string[] = [`Runde ${runde}: ${eintraege.length} Eingaben, geworfen ${wurf}, Verlust ${verlust}, HTML-Stücke nicht in Quelle ${html}`];
    zeilen.push("Quelle/Modus | n | mit Zitat-Merkmal | davon erkannt | erkannt ohne Merkmal | Verlust | ms Mittel | ms max");
    for (const [k, s] of [...je].sort()) zeilen.push(`${k} | ${s.n} | ${s.merkmal} | ${s.erkannt} (${((100 * s.erkannt) / Math.max(1, s.merkmal)).toFixed(1)} %) | ${s.erkanntOhneMerkmal} | ${s.verlust} | ${(s.ms / Math.max(1, s.n)).toFixed(2)} | ${s.msMax.toFixed(1)}`);
    zeilen.push("Merkmal | n | erkannt");
    for (const [k, [n, e]] of [...merkmalZahl].sort()) zeilen.push(`${k} | ${n} | ${e} (${((100 * e) / Math.max(1, n)).toFixed(1)} %)`);
    zeilen.push(`„>“ ohne Trennung: ${gtOhneTrennung}, davon Zitat am Ende (verdächtig): ${gtAmEnde}`);
    zeilen.push(`Statistik: ${JSON.stringify(statistik(zs))}`);
    zeilen.push("Verlust:", ...verlustFaelle);
    zeilen.push("Zitat am Ende ohne Trennung (Auswahl):", ...gtAmEndeFaelle);
    // Stichprobe: 70 % mit Merkmal oder Erkennung, 30 % ohne
    const rng = zufall(1000 + Number(runde));
    const mit = ergebnisse.filter((x) => x.merkmale.length || x.z.eingebettet);
    const ohne = ergebnisse.filter((x) => !x.merkmale.length && !x.z.eingebettet);
    const ziehe = <T,>(xs: T[], n: number) => {
      const a = [...xs];
      const out: T[] = [];
      while (out.length < n && a.length) out.push(a.splice(rng.int(a.length), 1)[0]!);
      return out;
    };
    const probe = [...ziehe(mit, Number(process.env.ZERLEGER_PROBE_MIT ?? "250")), ...ziehe(ohne, Number(process.env.ZERLEGER_PROBE_OHNE ?? "100"))];
    const kurz = (s: string | undefined, n = 110) => JSON.stringify((s ?? "").replace(/\s+/g, " ").trim().slice(0, n));
    const stichprobe: string[] = [];
    probe.forEach(({ e, z, merkmale }, i) => {
      const ch = kette(z);
      const eigen = z.eigen.text.split("\n").filter((l) => l.trim());
      stichprobe.push(`#${i} ${e.quelle} ${e.modus} basis=${z.basis} kette=${ch.map((x) => `${x.stil}:${x.art[0]}`).join(",")} merkmale=${merkmale.join(",")}${z.signatur ? " SIG" : ""}${z.hinweis ? " HIN" : ""}`);
      stichprobe.push(`  eigen[${eigen.length}]: …${kurz(eigen.slice(-3).join(" ⏎ "), 220)}`);
      if (z.signatur) stichprobe.push(`  sig: ${kurz(z.signatur.text, 120)}`);
      if (z.hinweis) stichprobe.push(`  hin: ${kurz(z.hinweis.text, 80)}`);
      if (ch[0]) {
        const k = ch[0].kopf;
        stichprobe.push(`  ✂ kopf: ${kurz(ch[0].kopfRoh, 200)}`);
        stichprobe.push(`    → von=${k.from ? `${k.from.name}|${k.from.email}` : "∅"} datum=${k.date?.iso ?? (k.date ? `?(${k.date.text.slice(0, 30)})` : "∅")} an=${k.to.length} cc=${k.cc.length} betreff=${kurz(k.subject, 50)}`);
        stichprobe.push(`  inhalt: ${kurz(ch[0].inhalt.eigen.text, 160)}`);
      } else if (merkmale.length) {
        const q = e.eingabe.text ?? z.eigen.text;
        const treffer = q.split("\n").filter((l) => MERKMAL.slice(0, 4).some(([, re]) => re.test(l))).slice(0, 2);
        stichprobe.push(`  ∅ merkmal-zeilen: ${treffer.map((t) => kurz(t, 100)).join(" | ")}`);
      }
    });
    const aus = `${DATEN}/ausgabe`;
    fs.mkdirSync(aus, { recursive: true });
    fs.writeFileSync(`${aus}/messung-${runde}.txt`, zeilen.join("\n"));
    if (dump.length) fs.writeFileSync(`${aus}/ergebnis-${runde}.tsv`, dump.join("\n"));
    fs.writeFileSync(`${aus}/stichprobe-${runde}.txt`, stichprobe.join("\n"));
    console.log(zeilen.join("\n"));
    expect(wurf).toBe(0);
    expect(verlust).toBe(0);
    expect(html).toBe(0);
  }, 3_600_000);
});
