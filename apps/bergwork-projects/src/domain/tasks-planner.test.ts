import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { addTask, completeTask } from "./tasks";
import { addComment, attachFiles, attachLink, deleteComment, moveChecklistItem, nextDue, priorityRank, removeAttachment, setPriority, setReminder, setRepeat } from "./tasks-planner";
import { addChecklistItem } from "./tasks";
import { isCompleted } from "./selectors";

const newTask = (s: ReturnType<typeof seed>) => addTask(s, { projectId: "p-sonnenhain", title: "Monatsabschluss", due: "2026-11-30" });

describe("Planner-Funktionen", () => {
  it("Priorität: Mittel ist Standard, dringend sortiert zuerst", () => {
    const s = seed();
    const id = newTask(s);
    setPriority(s, id, "urgent");
    const t = s.tasks.find((x) => x.id === id)!;
    expect(t.priority).toBe("urgent");
    setPriority(s, id, "medium");
    expect(t.priority).toBeUndefined();
    expect(priorityRank("urgent")).toBeLessThan(priorityRank(undefined));
    expect(priorityRank(undefined)).toBeLessThan(priorityRank("low"));
  });

  it("Erinnerung setzen und entfernen", () => {
    const s = seed();
    const id = newTask(s);
    setReminder(s, id, "2026-11-29T08:00");
    expect(s.tasks.find((x) => x.id === id)!.reminder).toBe(new Date("2026-11-29T08:00").toISOString());
    setReminder(s, id, undefined);
    expect(s.tasks.find((x) => x.id === id)!.reminder).toBeUndefined();
  });

  it("berechnet die nächste Fälligkeit", () => {
    expect(nextDue("monthly", "2026-01-31")).toBe("2026-02-28");
    expect(nextDue("weekly", "2026-11-30")).toBe("2026-12-07");
    expect(nextDue("weekdays", "2026-11-13")).toBe("2026-11-16");
    expect(nextDue("yearly", "2026-11-30")).toBe("2027-11-30");
  });

  it("abhaken einer wiederkehrenden Aufgabe legt die nächste an", () => {
    const s = seed();
    const id = newTask(s);
    addChecklistItem(s, id, "Belege");
    s.tasks.find((x) => x.id === id)!.checklist[0]!.done = true;
    setRepeat(s, id, "monthly");
    expect(completeTask(s, id).ok).toBe(true);
    const done = s.tasks.find((x) => x.id === id)!;
    expect(isCompleted(s, done)).toBe(true);
    expect(done.repeat).toBeUndefined();
    const next = s.tasks.find((x) => x.title === "Monatsabschluss" && x.id !== id)!;
    expect(next.due).toBe("2026-12-30");
    expect(next.repeat).toBe("monthly");
    expect(next.checklist.map((c) => c.done)).toEqual([false]);
    expect(isCompleted(s, next)).toBe(false);
  });

  it("Kommentare: nur eigene löschbar", () => {
    const s = seed();
    const id = newTask(s);
    const c = addComment(s, id, "  Belege fehlen noch ")!;
    expect(s.tasks.find((x) => x.id === id)!.comments![0]!.text).toBe("Belege fehlen noch");
    expect(addComment(s, id, "  ")).toBeUndefined();
    s.tasks.find((x) => x.id === id)!.comments!.push({ id: "fremd", by: "u-lukas", at: new Date().toISOString(), text: "x" });
    expect(deleteComment(s, id, "fremd")).toBe(false);
    expect(deleteComment(s, id, c)).toBe(true);
  });

  it("Anlagen: Dateien ohne Doppelte, Links nur mit Adresse", () => {
    const s = seed();
    const id = newTask(s);
    const file = s.files.find((f) => f.kind === "file" && f.rootId === "root:p-sonnenhain")!;
    attachFiles(s, id, [file.id, file.id]);
    expect(s.tasks.find((x) => x.id === id)!.attachments).toHaveLength(1);
    expect(attachLink(s, id, "kein link")).toBeUndefined();
    const l = attachLink(s, id, "https://geoportal.example/karte/")!;
    expect(s.tasks.find((x) => x.id === id)!.attachments!.at(-1)!.name).toBe("geoportal.example/karte");
    removeAttachment(s, id, l);
    expect(s.tasks.find((x) => x.id === id)!.attachments).toHaveLength(1);
  });

  it("Checkliste umsortieren", () => {
    const s = seed();
    const id = newTask(s);
    const a = addChecklistItem(s, id, "A")!;
    addChecklistItem(s, id, "B");
    addChecklistItem(s, id, "C");
    moveChecklistItem(s, id, a, 2);
    expect(s.tasks.find((x) => x.id === id)!.checklist.map((c) => c.text)).toEqual(["B", "C", "A"]);
  });
});

// Audit Aufgaben P3 #12 (20.11.2026): „monatlich am 31.“ driftete, die Erinnerung ging bei der nächsten Aufgabe verloren
describe("Wiederholung: Monatstag und Erinnerung", () => {
  it("monatlich am 31. bleibt am Monatsletzten statt auf den 28. zu rutschen", () => {
    expect(nextDue("monthly", "2026-02-28", undefined, 31)).toBe("2026-03-31");
    expect(nextDue("monthly", "2026-03-31", undefined, 31)).toBe("2026-04-30");
    expect(nextDue("yearly", "2027-02-28", undefined, 29)).toBe("2028-02-29");
  });

  it("Abhaken: neue Aufgabe mit Monatstag und verschobener Erinnerung", async () => {
    const { seed } = await import("./seed");
    const { completeTask } = await import("./tasks");
    const { isOpenTask } = await import("./selectors");
    const s = seed();
    const t = s.tasks.find((x) => !x.deleted && isOpenTask(s, x))!;
    t.due = "2026-01-31";
    t.repeat = "monthly";
    t.reminder = new Date(2026, 0, 30, 9, 0).toISOString(); // Vortag 9 Uhr
    const before = new Set(s.tasks.map((x) => x.id));
    expect(completeTask(s, t.id, new Date(2026, 0, 31, 12)).ok).toBe(true);
    const feb = s.tasks.find((x) => !before.has(x.id))!;
    expect(feb.due).toBe("2026-02-28");
    expect(feb.repeatDay).toBe(31);
    expect(new Date(feb.reminder!).getTime()).toBe(new Date(2026, 1, 27, 9, 0).getTime());
    const before2 = new Set(s.tasks.map((x) => x.id));
    completeTask(s, feb.id, new Date(2026, 1, 28, 12));
    const mar = s.tasks.find((x) => !before2.has(x.id))!;
    expect(mar.due).toBe("2026-03-31");
    expect(new Date(mar.reminder!).getTime()).toBe(new Date(2026, 2, 30, 9, 0).getTime());
  });
});
