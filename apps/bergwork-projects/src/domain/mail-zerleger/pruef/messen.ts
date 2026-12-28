// Messung am synthetischen Generator: Trennstelle, Signatur, Hinweis, Kopffelder (Präzision/Trefferquote), Kette, Stil –
// je Programm. Wird vom Test und vom Messskript benutzt (nicht im App-Bündel).

import { kette, zerlege } from "../index";
import type { Eingebettet, Zerlegung } from "../types";
import type { Fall, WahrGlied } from "./generator";
import { nieVerlust } from "./pruefen";

const norm = (s: string | undefined) => (s ?? "").replace(/[\s\u00a0]+/g, " ").trim();
const normName = (s: string | undefined) => norm(s).replace(/^["']|["']$/g, "");

export interface Zaehler {
  n: number;
  trenn: number;
  eingebettet: number;
  signatur: number;
  hinweis: number;
  kette: number;
  stil: number;
  verlust: number;
  /** je Feld: [richtig, vorhergesagt, Wahrheit] */
  felder: Record<string, [number, number, number]>;
}

export const neuerZaehler = (): Zaehler => ({ n: 0, trenn: 0, eingebettet: 0, signatur: 0, hinweis: 0, kette: 0, stil: 0, verlust: 0, felder: {} });

function feld(z: Zaehler, name: string, wahr: string | undefined, ist: string | undefined) {
  const f = (z.felder[name] ??= [0, 0, 0]);
  const w = wahr ?? "";
  const i = ist ?? "";
  if (i) f[1]++;
  if (w) f[2]++;
  if (i && w && i === w) f[0]++;
}

const emails = (xs: { email: string }[] | undefined) => (xs ?? []).map((x) => x.email.toLowerCase()).filter(Boolean).sort().join(",");
const namen = (xs: { name: string }[] | undefined) => (xs ?? []).map((x) => normName(x.name)).sort().join(";");

function kopfVergleich(z: Zaehler, w: WahrGlied, e: Eingebettet | undefined) {
  const k = e?.kopf;
  feld(z, "von.name", normName(w.from?.name), normName(k?.from?.name));
  feld(z, "von.email", w.from?.email?.toLowerCase(), k?.from?.email?.toLowerCase());
  if (w.to) {
    feld(z, "an", emails(w.to) || namen(w.to), emails(k?.to) || namen(k?.to));
  }
  if (w.cc && w.cc.length) feld(z, "cc", emails(w.cc) || namen(w.cc), emails(k?.cc) || namen(k?.cc));
  else if (k?.cc?.length) feld(z, "cc", "", emails(k.cc) || namen(k.cc));
  feld(z, "datum", w.dateIso, k?.date?.iso);
  feld(z, "betreff", norm(w.subject), norm(k?.subject));
}

export interface Fehler {
  id: string;
  was: string;
  ist: string;
  soll: string;
}

/** einen Fall messen; liefert die Abweichungen (für die Fehlerklassen) */
export function messeFall(f: Fall, z: Zaehler, fehler?: Fehler[]): Zerlegung {
  const r = zerlege(f.eingabe);
  z.n++;
  const w = f.wahr;
  const soll = (was: string, ist: string, s: string) => fehler && fehler.length < 400 && fehler.push({ id: f.id, was, ist: ist.slice(0, 300), soll: s.slice(0, 300) });
  if (norm(r.eigen.text) === norm(w.eigen)) z.trenn++;
  else soll("trenn", r.eigen.text, w.eigen);
  if (!!r.eingebettet === w.kette.length > 0) z.eingebettet++;
  else soll("eingebettet", String(!!r.eingebettet), String(w.kette.length > 0));
  if (norm(r.signatur?.text) === norm(w.signatur)) z.signatur++;
  else soll("signatur", r.signatur?.text ?? "∅", w.signatur ?? "∅");
  if (norm(r.hinweis?.text) === norm(w.hinweis)) z.hinweis++;
  else soll("hinweis", r.hinweis?.text ?? "∅", w.hinweis ?? "∅");
  const ch = kette(r);
  const ketteOk = ch.length === w.kette.length && w.kette.every((g, i) => norm(ch[i]!.inhalt.eigen.text) === norm(g.eigen));
  if (ketteOk) z.kette++;
  else soll("kette", ch.map((e) => `[${e.stil}] ${norm(e.inhalt.eigen.text).slice(0, 60)}`).join(" | "), w.kette.map((g) => `[${g.stil}] ${norm(g.eigen).slice(0, 60)}`).join(" | "));
  if (w.kette.length) {
    if (ch[0]?.stil === w.kette[0]!.stil) z.stil++;
    else soll("stil", ch[0]?.stil ?? "∅", w.kette[0]!.stil);
    kopfVergleich(z, w.kette[0]!, ch[0]);
  } else z.stil++;
  const v = nieVerlust(f.eingabe, r);
  if (v.fehlt || v.zuviel) {
    z.verlust++;
    soll("verlust", v.zuviel, v.fehlt);
  }
  return r;
}

export const quote = (a: number, n: number) => (n ? (100 * a) / n : 100);

export function tabelle(je: Map<string, Zaehler>): string {
  const felder = ["von.name", "von.email", "an", "cc", "datum", "betreff"];
  const zeilen = [["Stil", "n", "Trenn", "Eingeb.", "Sig", "Hinw", "Kette", "Stil", ...felder.map((f) => `${f} P/R`), "Verlust"].join(" | ")];
  for (const [k, z] of [...je].sort()) {
    zeilen.push(
      [
        k,
        z.n,
        quote(z.trenn, z.n).toFixed(1),
        quote(z.eingebettet, z.n).toFixed(1),
        quote(z.signatur, z.n).toFixed(1),
        quote(z.hinweis, z.n).toFixed(1),
        quote(z.kette, z.n).toFixed(1),
        quote(z.stil, z.n).toFixed(1),
        ...felder.map((f) => {
          const x = z.felder[f];
          return x ? `${quote(x[0], x[1]).toFixed(0)}/${quote(x[0], x[2]).toFixed(0)}` : "–";
        }),
        z.verlust,
      ].join(" | "),
    );
  }
  return zeilen.join("\n");
}
