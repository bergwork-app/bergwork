// Neuzeichnungen einer Ansicht zählen (#392): unabhängig von der Last der Maschine, je Änderung am Zustand. Nur für Prüfungen.
import { createElement, Profiler, type ReactElement } from "react";
import { act, render } from "@testing-library/react";
import type { State } from "../domain/types";
import { applyExternal, mutate } from "../store/store";

const bild = () => act(async () => void (await new Promise((r) => setTimeout(r, 120))));

/** Ansicht einhängen; `nach(änderung)` = wie oft sie dadurch zeichnet */
export async function zeichnungen(ansicht: ReactElement) {
  let n = 0;
  const r = render(createElement(Profiler, { id: "ansicht", onRender: () => void (n += 1) }, ansicht));
  await bild();
  const nach = async (tue: () => void) => {
    n = 0;
    act(tue);
    await bild();
    return n;
  };
  return {
    text: () => r.container.textContent ?? "",
    container: r.container,
    /** Änderung von außen (Abgleich) */
    extern: (fn: (d: State) => void) => nach(() => applyExternal((d) => void fn(d))),
    /** eigene Änderung */
    selbst: (fn: (d: State) => void) => nach(() => mutate("Prüfung", (d) => void fn(d))), // i18n-ignore (Prüfung)
  };
}

const kopie = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Was im Büro laufend kommt und die meisten Ansichten nichts angeht */
export const LAUFEND: Record<"abgleich" | "datei" | "mail" | "chat", (d: State) => void> = {
  abgleich: (d) => void (d.graph = { pending: 0, ...d.graph, lastSync: new Date().toISOString() }),
  datei: (d) => void d.files.push({ ...kopie(d.files[d.files.length - 1]!), id: `f-392-${d.files.length}` }),
  mail: (d) => void d.mails.push({ ...kopie(d.mails.find((m) => m.direction === "in" && !m.isDraft)!), id: `m-392-${d.mails.length}`, conversationId: `c-392-${d.mails.length}`, date: new Date().toISOString() }),
  chat: (d) => void d.chat.push({ ...kopie(d.chat[d.chat.length - 1]!), id: `n-392-${d.chat.length}`, at: new Date().toISOString() }),
};
