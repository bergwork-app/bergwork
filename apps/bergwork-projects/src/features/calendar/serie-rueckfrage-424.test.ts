// #424: „Ganze Serie“ ändert Zeit, Dauer oder Ganztägig → Exchange setzt einzeln geänderte Termine zurück. Vorher fragt
// die App (vorhandenes Rückfragefenster). Ohne einzeln geänderte Termine und bei Titel, Ort, Beschreibung oder Erinnerung
// fragt sie nicht. Abbrechen lässt alles, wie es war. Desktop und Handy nutzen dasselbe Termindetail (`upd` → `serieAendern`);
// der Zeit-Dialog des Handys (CalendarView, `commitTimes`) verschiebt nur ein Vorkommen und schreibt die Serie nicht.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, State } from "../../domain/types";

const rueckfragen: { title: string; confirm: string; onConfirm: () => void }[] = [];
vi.mock("../../store/ui", async (orig) => ({
  ...(await orig<typeof import("../../store/ui")>()),
  confirmAction: (title: string, confirm: string, onConfirm: () => void) => void rueckfragen.push({ title, confirm, onConfirm }),
}));

const { seed } = await import("../../domain/seed");
const { serieAendern } = await import("./commands");
const { detachOccurrence } = await import("../../domain/calendar-series");
const { occurrenceId } = await import("../../domain/recurrence");

const S = "ev-serie-424";
const OCC = occurrenceId(S, "2026-12-28");
const zeit = { start: new Date(2026, 11, 28, 11, 30).toISOString(), end: new Date(2026, 11, 28, 13).toISOString() };
function start(einzeln: "keine" | "ausnahme" | "geloest"): State {
  const s = seed();
  s.events.push({ id: S, ownerId: s.me, title: "Jour fixe", start: new Date(2026, 10, 2, 9).toISOString(), end: new Date(2026, 10, 2, 10).toISOString(), attendeeIds: [], recurrence: { freq: "weekly", interval: 1, ...(einzeln === "ausnahme" ? { exceptions: ["2026-11-16"] } : {}) } } as CalendarEvent);
  if (einzeln === "geloest") {
    detachOccurrence(s, occurrenceId(S, "2026-11-23"), { title: "Jour fixe, verlegt" });
    // gelöst trägt die Serie den Tag als Ausnahme; hier nur der Einzeltermin selbst
    delete s.events.find((e) => e.id === S)!.recurrence!.exceptions;
  }
  return s;
}

beforeEach(() => void (rueckfragen.length = 0));

describe("Rückfrage vor „Ganze Serie“", () => {
  it("ohne einzeln geänderte Termine: keine Rückfrage, gleich geschrieben", () => {
    const lauf = vi.fn();
    serieAendern(start("keine"), OCC, zeit, lauf);
    expect(rueckfragen).toEqual([]);
    expect(lauf).toHaveBeenCalledOnce();
  });

  it.each(["ausnahme", "geloest"] as const)("mit einzeln geändertem Termin (%s): erst fragen, „Ganze Serie ändern“ schreibt", (art) => {
    const lauf = vi.fn();
    serieAendern(start(art), OCC, zeit, lauf);
    expect(lauf).not.toHaveBeenCalled();
    expect(rueckfragen).toHaveLength(1);
    expect(rueckfragen[0]).toMatchObject({ title: "Einzeln geänderte Termine dieser Serie werden dabei zurückgesetzt.", confirm: "Ganze Serie ändern" });
    rueckfragen[0]!.onConfirm();
    expect(lauf).toHaveBeenCalledOnce();
  });

  it("Abbrechen: nichts geschrieben, Serie unverändert", () => {
    const s = start("ausnahme");
    const vorher = structuredClone(s.events.find((e) => e.id === S));
    const lauf = vi.fn();
    serieAendern(s, OCC, zeit, lauf);
    expect(rueckfragen).toHaveLength(1);
    // Abbrechen ruft onConfirm nicht auf
    expect(lauf).not.toHaveBeenCalled();
    expect(s.events.find((e) => e.id === S)).toEqual(vorher);
  });

  it("Ganztägig umschalten zählt wie Zeit", () => {
    serieAendern(start("ausnahme"), OCC, { allDay: true }, vi.fn());
    expect(rueckfragen).toHaveLength(1);
  });

  it.each([{ title: "Neu" }, { location: "Raum 2" }, { description: "Text" }, { reminderMin: 30 }])("%o für die ganze Serie: keine Rückfrage", (patch) => {
    const lauf = vi.fn();
    serieAendern(start("ausnahme"), OCC, patch as Partial<CalendarEvent>, lauf);
    expect(rueckfragen).toEqual([]);
    expect(lauf).toHaveBeenCalledOnce();
  });
});
