// Zweiter Beispielmandant (`?seed=agentur`): zusammenhängend, rechnet über Bedeutungen statt Namen und enthält
// nichts aus den Standard-Beispieldaten (docs/VERALLGEMEINERUNG.md §5.1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedAgentur } from "./seed-agentur";
import { companyGroup, openCountOf, personalGroup, progressOf, waitingGroupLabel } from "./selectors";
import { kindLabel } from "./status";
import { openActivity, openWork } from "./time";
import { assignConversation } from "./mail";
import { demoProfile } from "../demo/profiles";
import { docData, sheetData } from "../demo/generated";
import type { State } from "./types";
import { MAILS_COUNT_AS_OPEN, setPersonalBehavior } from "./behavior";

/** Wörter des Standard-Mandanten (Vermessungsbüro), die im Agentur-Mandanten nirgends stehen dürfen */
const STANDARD_WORDS = /Vermess|Gemarkung|Flurst|Kataster|ÖbVI|Absteck|Schnurgerüst|Baulast|Lageplan|Kanaldeckel|Tachymeter|Behörde|\bAmt\b|Außendienst|Auftraggeber|Bauherr|Kerbler|Sonnenhain|Alex Weber|0\d_(Eingang|Ausgang)|Bearbeitung Extern/i;

describe("Agentur-Mandant", () => {
  it("ist zusammenhängend", () => {
    const s = seedAgentur();
    expect(s.demoFlavor).toBe("agentur");
    expect(s.projects).toHaveLength(6);
    expect(s.company.name).toBe("Studio Nordlicht");
    expect(openWork(s)).toBeTruthy();
    expect(openActivity(s)?.projectId).toBe("p-northwind");
  });

  it("enthält keine Begriffe oder Namen des Standard-Mandanten", () => {
    const s = seedAgentur();
    const text = JSON.stringify(s);
    expect(text.match(STANDARD_WORDS)?.[0] ?? null).toBeNull();
  });

  it("rechnet mit eigenem Ablauf: Verworfen zählt nicht, Abgerechnet ist erledigt, Produktion parkt nicht", () => {
    const s = seedAgentur();
    // Ammann: alles abgerechnet → 100 %
    expect(progressOf(s, "p-ammann").percent).toBe(100);
    // Kranich: alles Offene liegt beim Kunden → Projekt wartet; der verworfene Druck zählt nicht
    expect(personalGroup(s, "p-kranich")).toBe("waiting");
    expect(companyGroup(s, s.projects.find((p) => p.id === "p-kranich")!)).toBe("waiting");
    const kranich = progressOf(s, "p-kranich");
    expect(kranich.total).toBe(4);
    expect(kranich.done).toBe(2);
    // Alpenmilch: Druck läuft extern (nicht handlungsfähig), das Projekt ist trotzdem aktiv
    expect(companyGroup(s, s.projects.find((p) => p.id === "p-alpenmilch")!)).toBe("active");
    // persönlich: Sinas eigenes Offenes liegt beim Kunden; die offene Proof-Mail zählt im Mandanten nicht als Arbeit
    expect(personalGroup(s, "p-alpenmilch")).toBe("waiting");
    setPersonalBehavior(s, MAILS_COUNT_AS_OPEN, true);
    expect(personalGroup(s, "p-alpenmilch")).toBe("active");
    // Gruppe „wartet“ heißt im Mandanten „Beim Kunden“
    expect(kindLabel("waiting", s)).toBe("Beim Kunden");
    expect(waitingGroupLabel(s, ["p-kranich"], false)).toBe("Beim Kunden");
  });

  it("Mails zählen nur, wo sie zugeordnet sind; Anhänge landen nach der Regel der Vorlage", () => {
    const s = seedAgentur();
    const root = "root:p-alpenmilch";
    const briefing = s.files.find((f) => f.rootId === root && f.name === "Briefing" && !f.parentId)!;
    const kunde = s.files.find((f) => f.rootId === root && f.name === "Kunde" && f.parentId === briefing.id)!;
    expect(s.files.some((f) => f.parentId === kunde.id && f.kind === "folder")).toBe(true);
    // Social-Vorlage hat keine Anhangsregel, Unternehmensstandard ist aus → keine Ablage
    const before = s.files.length;
    assignConversation(s, "conv-korn-fotos", "p-korn");
    expect(s.files.length).toBe(before);
    // Mails zählen im Mandanten nicht als offene Arbeit – wer persönlich abweicht, sieht sie
    expect(openCountOf(s, "p-korn", "personal").mails).toBe(0);
    setPersonalBehavior(s, MAILS_COUNT_AS_OPEN, true);
    expect(openCountOf(s, "p-korn", "personal").mails).toBe(1);
  });

  it("ohne OneNote, nicht jedes Projekt mit Kanal, Projekt ohne Nummer", () => {
    const s = seedAgentur();
    expect(s.notebooks).toEqual([]);
    expect(s.projects.every((p) => !p.notebookId)).toBe(true);
    expect(s.projects.filter((p) => !p.teamsChannelId).map((p) => p.id).sort()).toEqual(["p-korn", "p-website"]);
    expect(s.projects.find((p) => p.id === "p-website")!.number).toBe("");
    // Ordnername = Bezeichnung, die Nummer steht nur im Feld
    const root = s.fileRoots.find((r) => r.id === "root:p-alpenmilch")!;
    expect(root.storage?.path).toBe("Herbstkampagne Alpenmilch");
    expect(s.projects.find((p) => p.id === "p-alpenmilch")!.number).toBe("NL-2026-041");
  });

  it("stempelt nur bei zwei Personen", () => {
    const s = seedAgentur();
    const on = Object.entries(s.personalSetup!).filter(([, p]) => p.timeTracking).map(([id]) => id).sort();
    expect(on).toEqual(["u-ben", "u-sina"]);
    expect(new Set(s.work.map((w) => w.userId))).toEqual(new Set(["u-ben", "u-sina"]));
  });
});

describe("Demo-Inhalte je Mandant", () => {
  it("Vorschauen der Agentur nutzen Agentur-Texte", () => {
    const p = demoProfile("agentur");
    const text = JSON.stringify([docData(1104, p, "x"), sheetData(1107, p, "x"), p.samples(), p.plan, p.tagline, p.docTable.head(), p.docTable.row(1, 1)]);
    expect(text.match(STANDARD_WORDS)?.[0] ?? null).toBeNull();
  });

  it("Standard bleibt unverändert", () => {
    const p = demoProfile(undefined);
    expect(p.flavor).toBe("standard");
    expect(demoProfile("standard").plan.areaLabel).toBe("Gemarkung");
  });
});

describe.each(["2026-11-12T00:30", "2026-11-12T08:00", "2026-11-13T12:00", "2026-11-14T23:30", "2026-11-16T00:30"])("Agentur-Mandant um %s", (time) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(time));
  });
  afterEach(() => vi.useRealTimers());

  it("Vergangenes liegt nicht in der Zukunft, Arbeitszeiten überschneiden sich nicht", () => {
    const s: State = seedAgentur();
    const now = Date.now();
    const future: string[] = [];
    const walk = (v: unknown, path: string) => {
      if (typeof v === "string") {
        if (/^\d{4}-\d{2}-\d{2}T/.test(v) && Date.parse(v) > now && !path.startsWith(".events[")) future.push(`${path} = ${v}`);
      } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(s, "");
    expect(future).toEqual([]);
    for (const p of s.people) {
      const work = s.work.filter((w) => w.userId === p.id).sort((a, b) => a.start.localeCompare(b.start));
      for (let i = 1; i < work.length; i += 1) expect(work[i]!.start >= (work[i - 1]!.end ?? "~"), `${p.id} ${work[i]!.start}`).toBe(true);
    }
  });
});
