// Wie viel der Maschine war in einem Zeitfenster von FREMDEN belegt? Ergänzt die Eichung (tempo.mjs), wo der gemessene
// Code in anderen Prozessen weiterrechnet (Browser, Worker): dort bremst er die Eichaufgabe danach selbst, und eine echte
// Verlangsamung sähe wie Last aus. Außerdem sieht das Fenster Lastspitzen mitten in der Messung, die vor und nach ihr
// weg sind, und anders als Load hinkt es nicht nach.
// Quelle /proc/stat (belegte CPU-Zeit aller Threads, ohne `steal`: den gibt es getrennt aus) minus CPU-Zeit der eigenen
// Prozessfamilie (dieser Prozess und alle Nachkommen, z. B. der Browser eines Playwright-Workers). Andere Worker
// desselben Laufs sind fremd: sie nehmen der Messung Kapazität weg. Ohne /proc (macOS, Windows) null.
import { readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import process from "node:process";

/** belegt und gestohlen in Ticks (1/100 s) aus dem Text von /proc/stat */
export function belegtAus(text) {
  const [user, nice, system, , , irq, softirq, steal] = text.slice(0, text.indexOf("\n")).trim().split(/\s+/).slice(1).map(Number);
  return { belegt: user + nice + system + irq + softirq, gestohlen: steal };
}

/** pid, Elternprozess und CPU-Ticks samt beendeter Kinder aus dem Text von /proc/<pid>/stat (der Name darf Klammern enthalten) */
export function prozessAus(text) {
  const f = text.slice(text.lastIndexOf(")") + 2).split(" ");
  return { pid: Number.parseInt(text, 10), eltern: Number(f[1]), ticks: Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14]) };
}

/** Summe der Ticks von `wurzel` und allen Nachkommen */
export function familienTicks(prozesse, wurzel) {
  const kinder = new Map();
  let start = 0;
  for (const p of prozesse) {
    if (p.pid === wurzel) start = p.ticks;
    const g = kinder.get(p.eltern);
    if (g) g.push(p);
    else kinder.set(p.eltern, [p]);
  }
  let summe = start;
  const offen = [wurzel];
  while (offen.length) for (const k of kinder.get(offen.pop()) ?? []) {
    summe += k.ticks;
    offen.push(k.pid);
  }
  return summe;
}

function stand() {
  try {
    const cpu = belegtAus(readFileSync("/proc/stat", "utf8"));
    const prozesse = [];
    for (const name of readdirSync("/proc")) {
      if (name.charCodeAt(0) < 48 || name.charCodeAt(0) > 57) continue;
      try { prozesse.push(prozessAus(readFileSync(`/proc/${name}/stat`, "latin1"))); } catch { /* eben beendet */ }
    }
    return { zeit: performance.now(), ...cpu, eigen: familienTicks(prozesse, process.pid) };
  } catch {
    return null;
  }
}

/** Anteile der ganzen Maschine (0 bis 1) zwischen zwei Ständen */
export function anteile(a, b, threads = availableParallelism()) {
  const ticks = Math.max(1, (b.zeit - a.zeit) / 10) * threads;
  const teil = (x) => Math.min(1, Math.max(0, x / ticks));
  const eigen = Math.max(0, b.eigen - a.eigen);
  return { fremd: teil(b.belegt - a.belegt - eigen), eigen: teil(eigen), steal: teil(b.gestohlen - a.gestohlen) };
}

/** Startet ein Messfenster; die Rückgabe beendet es: { fremd, eigen, steal } als Anteil der Maschine, null ohne /proc */
export function fenster() {
  const a = stand();
  return () => {
    const b = a && stand();
    return b ? anteile(a, b) : null;
  };
}
