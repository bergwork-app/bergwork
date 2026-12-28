// Performance-Budget (docs/PERFORMANCE.md): Kernoperationen auf dem großen Prüfmandanten (`seedGross`, 300 Projekte,
// 30 000 Mails, 8 000 Aufgaben, 47 000 Zeitsegmente …) dürfen nicht wieder langsam werden. Gemessen wird der schnellste
// von drei Läufen; die Schwellen liegen mit großem Puffer (≈ 5–10×) über dem Stand vom 12.11.2026 auf dem ruhigen
// Linux-PC: eine Rückkehr zu „über alle Daten je Zeile“ (Sekunden) fällt sicher, Rauschen nicht. Ist die Maschine zu
// voll zum Messen, gibt es kein Urteil statt Rot („nicht gemessen“, testing/tempo.ts, #385). Browserseitige Werte
// (Kaltstart, Reiterwechsel, Tippen) misst `scripts/perf.mjs`.

import { afterAll, beforeAll, describe, expect } from "vitest";
import type { State } from "./types";
import { seedGross } from "./seed-gross";
import { mailIndex, markStateCommitted } from "./indexes";
import { companyGroup, openCountOf, personalGroup, progressOf, visibleProjects } from "./selectors";
import { contextMailboxes, listConversations } from "./mail-actions";
import { assignConversation, folderId } from "./mail";
import { searchAll } from "./search";
import { segments, totals, workDays } from "./insights";
import { trackedTime } from "./time";
import { timeSummary } from "./calendar";
import { addDays, startOfDay } from "./dates";
import { applyPatches, diff, produce } from "../store/patches";
import { serialize } from "../platform/persist";
import { decodeLines, hydrateStep, hydrating } from "../platform/sections";
import { computeDigest } from "./digest-compute";
import { eventsBetween } from "./calendar";
import { faktorVon, schnellster as best, starte, tempoIt, uhr, type Messwert, type Tempo } from "../testing/tempo";

let s: State;
/** gemessene Werte (für docs/PERFORMANCE.md, Ausgabe am Ende) */
const measured: Record<string, [ms: number, probe: number]> = {};

/** Wert merken und gegen das Budget prüfen (Kapazität wird mitgemessen, testing/tempo.ts) */
function within(t: Tempo, name: string, wert: Messwert, budget: number) {
  measured[name] = [Math.round(wert.ms * 10) / 10, Math.round((faktorVon(wert) ?? 0) * 100) / 100];
  t.unter(name, wert, budget);
}

/** Zustand übernehmen wie der Store (Indexe dürfen zwischenspeichern) */
function commit(next: State): State {
  markStateCommitted(next);
  return next;
}

describe("Performance-Budget (großer Mandant)", () => {
  beforeAll(() => {
    s = commit(seedGross());
  });
  afterAll(() => console.info(`Performance-Budget ([ms, Probe × Ruhewert]): ${JSON.stringify(measured)}`));

  tempoIt("Projektleiste: Kennzahlen aller Projekte", (t) => {
    const all = () => {
      for (const p of s.projects) {
        progressOf(s, p.id);
        openCountOf(s, p.id, "personal");
        personalGroup(s, p.id);
        companyGroup(s, p);
      }
      visibleProjects(s);
    };
    // erster Aufruf baut die Indexe, danach aus dem Zwischenspeicher
    const first = best(all, 1);
    const warm = best(all);
    within(t, "projektleiste.erst", first, 800);
    within(t, "projektleiste", warm, 40);
    // nach einer Änderung an Dateien (Abgleich) bleiben die Kennzahlen gültig
    const filesChanged = commit({ ...s, files: [...s.files] });
    within(t, "projektleiste.nachDateien", best(() => s.projects.forEach((p) => personalGroup(filesChanged, p.id)), 1), 20);
  });

  tempoIt("Nach einer Mail-Änderung: Indexe fortschreiben, nur betroffene Projekte neu (Phase D2)", (t) => {
    const touch = (x: State) => {
      const ix = mailIndex(x)!;
      return [ix.byProject.size, ix.byConversation.size, ix.byFolder.size, ix.byMailbox.size];
    };
    // eine Mail gelesen (Eintrag an Ort und Stelle ersetzt, wie `mutate`)
    const read = (x: State, k: number): State => {
      const i = x.mails.findIndex((m) => !m.read && !m.shared);
      const mails = x.mails.slice();
      mails[i] = { ...mails[i]!, read: true, subject: `${mails[i]!.subject} ${k}` };
      return commit({ ...x, mails });
    };
    touch(s);
    s.projects.forEach((p) => openCountOf(s, p.id, "personal"));
    // erste Änderung legt die Stellen-Karte an (einmal je Sitzung), gemessen wird die nächste
    const first = read(s, 1);
    touch(first);
    first.projects.forEach((p) => openCountOf(first, p.id, "personal"));
    const next = read(first, 2);
    within(t, "mail.indexFortschreiben", best(() => touch(next), 1), 20);
    within(t, "projektleiste.nachMail", best(() => next.projects.forEach((p) => openCountOf(next, p.id, "personal")), 1), 20);
  });

  tempoIt("Kalender: Tagessummen einer Woche über den Zeitindex", (t) => {
    const day = startOfDay(new Date());
    const week = () => {
      for (let k = 0; k < 7; k += 1) timeSummary(s, addDays(day, k - 7), addDays(day, k - 6), s.people.map((p) => p.id));
    };
    best(week, 1); // Index bauen
    within(t, "kalender.tagessummenWoche", best(week), 20);
  });

  tempoIt("Mail: Posteingang und Postfach-Liste", (t) => {
    const personal = contextMailboxes(s, { scope: "personal", projectId: null });
    const company = contextMailboxes(s, { scope: "company", projectId: null });
    within(t, "mail.posteingang", best(() => listConversations(s, personal, folderId(personal[0]!, "inbox"), null)), 150);
    within(t, "mail.firmaAlle", best(() => listConversations(s, company, `${company[0]!}:all`, null)), 300);
  });

  tempoIt("Suche über alles (Strg K)", (t) => {
    best(() => searchAll(s, "x"), 1); // Suchtexte anlegen
    for (const q of ["rückfrage", "sonnen", "zzzz-nichts", "abgabe lindenweg"]) within(t, `suche.${q}`, best(() => searchAll(s, q, { limit: 60 })), 80);
  });

  tempoIt("Auswertung: Unternehmen, ein Jahr", (t) => {
    const to = new Date();
    const from = new Date(to.getFullYear() - 1, to.getMonth(), to.getDate());
    within(t, "auswertung.segmente", best(() => totals(s, segments(s, { from, to }, { reach: "people" }))), 600);
    within(t, "auswertung.arbeitstage", best(() => s.people.forEach((p) => workDays(s, p.id, from, to))), 800);
    within(t, "auswertung.projektzeiten", best(() => s.projects.forEach((p) => trackedTime(s, { projectId: p.id }))), 250);
  });

  tempoIt("Ändern, Rückgängig und inkrementelles Speichern bleiben klein", (t) => {
    const conv = s.mails[s.mails.length - 1]!.conversationId;
    const target = s.projects[10]!.id;
    let next = s;
    within(t, "aendern.mailZuordnen", best(() => (next = produce(s, (d) => assignConversation(d, conv, target)).next as State), 1), 400);
    commit(next);
    // Gegenänderung (Rückgängig) und Journaleintrag
    let back: ReturnType<typeof diff> = [];
    within(t, "rueckgaengig.diff", best(() => (back = diff(next, s))), 120);
    within(t, "journal.diff", best(() => diff(s, next)), 120);
    within(t, "rueckgaengig.anwenden", best(() => produce(next, (d) => applyPatches(d, back)), 1), 300);
  });

  tempoIt("Start (Phase D3): nur den Kern parsen, Bereiche in kleinen Blöcken, Auszug je Speichern", async (t) => {
    const text = (await serialize({ format: 1, mode: "demo", state: s, known: [], digest: computeDigest(s) }, 1000)).join("");
    const lines = text.split("\n");
    expect(lines.length).toBeGreaterThan(20);
    // Kern (Hülle, Aufgaben, Projekte, Dateien …) – große Bereiche bleiben Text
    within(t, "start.kern", best(() => decodeLines(lines)), 250);
    expect(lines[0]!.length).toBeLessThan(text.length / 4);
    // ein Block eines Bereichs (Leerlauf nach der ersten Ansicht)
    decodeLines(lines);
    let worst = 0;
    const bloecke = starte();
    while (hydrating()) {
      const block = uhr();
      hydrateStep();
      worst = Math.max(worst, block());
    }
    within(t, "start.bereichsblock.max", { ...bloecke(), ms: worst }, 120);
    // Auszug nach einer Änderung (je Speichern): nur Betroffenes rechnet neu
    computeDigest(s);
    const conv = s.mails[s.mails.length - 2]!.conversationId;
    const next = commit(produce(s, (d) => assignConversation(d, conv, s.projects[20]!.id)).next as State);
    within(t, "start.auszugJeSpeichern", best(() => computeDigest(next), 1), 150);
  });

  tempoIt("Kalender: Termine einer Woche über den Zeitindex (Unternehmen)", (t) => {
    const from = startOfDay(new Date());
    const to = addDays(from, 7);
    best(() => eventsBetween(s, from, to), 1); // Index bauen
    within(t, "kalender.termineWoche", best(() => eventsBetween(s, from, to)), 15);
  });

  tempoIt("Schnappschuss in Scheiben (Gesamtzeit)", async (t) => {
    const ende = starte("wand");
    const parts = await serialize({ format: 1, mode: "demo", state: s, known: [] });
    within(t, "schnappschuss.gesamt", ende(), 6000);
    expect(parts.length).toBeGreaterThan(100);
  });
});
