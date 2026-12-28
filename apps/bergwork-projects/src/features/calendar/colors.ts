// Farben der Kalenderblöcke (Notion-Farbflächen): eigene Einträge in der Projekt- bzw. Aufgabenfarbe,
// Termine ohne Projekt grau; liegen mehrere Personen übereinander, trägt die Personenfarbe (= Avatarfarbe).

import type { CSSProperties } from "react";
import type { State, TaskColor } from "../../domain/types";
import { project as projectOf } from "../../domain/selectors";
import { eventById } from "../../domain/calendar-series";
import { colorBg, colorSoft, colorVar, projectColor } from "../../ui/primitives";
import { personCalendarColor } from "../../domain/calendar-colors";
import type { Block } from "./model";
import { activityById, taskById } from "../../domain/indexes";

export function blockColor(s: State, b: Pick<Block, "kind" | "id" | "userId" | "userIds">, byPerson: boolean): TaskColor {
  if (b.kind === "work") return "grey";
  if (byPerson) {
    if (b.userIds.length > 1) return "grey";
    const who = s.people.find((p) => p.id === b.userId);
    return who ? personCalendarColor(s, who.id) : "grey";
  }
  if (b.kind === "event") {
    const ev = eventById(s, b.id);
    const p = ev?.projectId ? projectOf(s, ev.projectId) : undefined;
    return p ? projectColor(p) : "grey";
  }
  const a = activityById(s, b.id);
  const t = a?.taskId ? taskById(s, a.taskId) : undefined;
  if (t && t.color !== "default") return t.color;
  const p = a ? projectOf(s, a.projectId) : undefined;
  return p ? projectColor(p) : "grey";
}

/** CSS-Variablen für einen farbigen Block: --c (Text/Balken), --c-soft (Fläche), --c-bg (Tag) */
export function colorStyle(c: TaskColor): CSSProperties {
  return { "--c": colorVar(c), "--c-soft": colorSoft(c), "--c-bg": colorBg(c) } as CSSProperties;
}
