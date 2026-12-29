// @vitest-environment happy-dom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../domain/types";
import { eventById, occurrenceId } from "../../domain/calendar-series";
import { visibleProjects } from "../../domain/selectors";
import { applyExternal, getState, startDemo } from "../../store/store";
import { getUI } from "../../store/ui";
import { getAppClipboard, pasteNow, setAppClipboard } from "../../ui/clipboard";
import { t } from "../../i18n";
import CalendarView from "./CalendarView";
import { EventDetail } from "./Detail";
import { EventSheet } from "./MobileCal";

// Projekt-Emoji würden nach dem Aushängen noch Bilddaten laden.
vi.mock("../../ui/emoji", async (orig) => ({ ...(await orig<typeof import("../../ui/emoji")>()), Emoji: () => null }));

afterEach(cleanup);
beforeEach(async () => { await startDemo(); });

function termin(readOnly: boolean, isOrganizer: boolean) {
  const s = getState();
  const ev: CalendarEvent = {
    id: "ev-425", ownerId: readOnly ? s.people.find((p) => p.id !== s.me)!.id : s.me, title: "Wochenrunde", attendeeIds: [],
    start: new Date(2026, 11, 28, 10).toISOString(), end: new Date(2026, 11, 28, 11).toISOString(),
    recurrence: { freq: "weekly", interval: 1 }, readOnly, isOrganizer,
  };
  applyExternal((d) => { d.events = [ev]; });
  return eventById(getState(), occurrenceId(ev.id, "2026-12-28"))!;
}

it("Lesefreigabe: weder Vorkommen noch Serie löschen, antworten oder Muster ändern", () => {
  const ev = termin(true, false);
  render(createElement(EventDetail, { s: getState(), ev, mobile: false, onClose: vi.fn() }));
  expect(document.querySelector(".cal-readonly")).toBeTruthy();
  expect.soft(screen.queryByText(t("calendar.deleteThisOccurrence"))).toBeNull();
  expect.soft(screen.queryByText(t("calendar.deleteSeries"))).toBeNull();
  expect.soft(screen.queryByText(t("calendar.decline"))).toBeNull();
  expect.soft(document.querySelector(".cal-repeat")).toBeNull();
  fireEvent.click(screen.getByLabelText(t("common.menu")));
  expect(screen.getByText(t("common.copy"))).toBeTruthy();
  expect(screen.queryByText(t("common.cut"))).toBeNull();
  expect(screen.queryAllByText(t("calendar.deleteSeries"))).toHaveLength(0);
  expect(screen.queryAllByText(t("calendar.deleteThisOccurrence"))).toHaveLength(0);
});

it("Einzeltermin bei Lesefreigabe auch als Organisator nicht löschbar", () => {
  termin(true, true);
  applyExternal((d) => { delete d.events[0]!.recurrence; });
  render(createElement(EventDetail, { s: getState(), ev: getState().events[0]!, mobile: true, onClose: vi.fn() }));
  expect(screen.queryByText(t("calendar.deleteEvent"))).toBeNull();
  expect(document.querySelector(".cal-repeat")).toBeNull();
  fireEvent.click(screen.getByLabelText(t("common.menu")));
  expect(screen.getByText(t("common.copy"))).toBeTruthy();
  expect(screen.queryByText(t("common.cut"))).toBeNull();
  expect(screen.queryByText(t("common.delete"))).toBeNull();
});

it("Projekt am schreibgeschützten Termin zuordnen", async () => {
  const ev = termin(true, false);
  const p = visibleProjects(getState())[0]!;
  render(createElement(EventDetail, { s: getState(), ev, mobile: false, onClose: vi.fn() }));
  fireEvent.click(screen.getByText(t("common.noProject")));
  fireEvent.click(await screen.findByText(p.name));
  expect(getState().events[0]?.projectId).toBe(p.id);
});

it("Abhaken schreibt bei Lesefreigabe auch mit Projekt nicht in die Serie", () => {
  const id = termin(true, false).id;
  const projekt = visibleProjects(getState())[0]!.id;
  applyExternal((d) => { d.events[0]!.projectId = projekt; });
  const s = getState();
  render(createElement(EventDetail, { s, ev: eventById(s, id)!, mobile: false, onClose: vi.fn() }));
  const haken = screen.getByRole("checkbox", { name: t("termine.done") });
  fireEvent.click(haken);
  expect(getState().events).toEqual(s.events);
  expect(haken.hasAttribute("disabled")).toBe(true);
});

it("Entf lässt das schreibgeschützte Vorkommen stehen", () => {
  const ev = termin(true, true);
  render(createElement(CalendarView, { scope: "personal", projectId: null, item: ev.id }));
  fireEvent.keyDown(document.body, { key: "Delete" });
  expect(eventById(getState(), ev.id)?.title).toBe(ev.title);
  const owner = getState().people.find((p) => p.id === ev.ownerId)!;
  expect(getUI().toasts.at(-1)?.text).toBe(t("termine.readOnly", { name: owner.name }));
});

it("Kontextmenü am schreibgeschützten Termin ohne Löschen", () => {
  const ev = termin(true, true);
  render(createElement(CalendarView, { scope: "personal", projectId: null, item: null }));
  const block = document.createElement("div");
  block.dataset.clipKind = "event";
  block.dataset.clipId = ev.id;
  document.querySelector(".cal-main")!.append(block);
  fireEvent.contextMenu(block);
  expect(screen.getByText(t("common.copy"))).toBeTruthy();
  expect(screen.queryByText(t("common.cut"))).toBeNull();
  expect(screen.queryByText(t("common.delete"))).toBeNull();
});

it.each([true, false])("Handy: Gast darf nur im eigenen Kalender absagen (readOnly %s)", (readOnly) => {
  const ev = termin(readOnly, false);
  render(createElement(EventSheet, { s: getState(), ev, onClose: vi.fn(), onEdit: vi.fn(), menu: () => [] }));
  expect(screen.getByText(ev.title)).toBeTruthy();
  if (readOnly) {
    expect(screen.queryByText(t("calendar.decline"))).toBeNull();
    const owner = getState().people.find((p) => p.id === ev.ownerId)!;
    expect(screen.getByText(t("termine.readOnly", { name: owner.name }))).toBeTruthy();
  } else {
    fireEvent.click(screen.getByText(t("calendar.decline")));
    expect(getState().events[0]?.response).toBe("declined");
  }
});

it("Gast im eigenen Kalender: absagen und löschen, kein Serienmuster ändern", () => {
  const ev = termin(false, false);
  render(createElement(EventDetail, { s: getState(), ev, mobile: false, onClose: vi.fn() }));
  fireEvent.click(screen.getByText(t("calendar.decline")));
  expect(getState().events[0]?.response).toBe("declined");
  expect(screen.getByText(t("calendar.deleteThisOccurrence"))).toBeTruthy();
  expect(document.querySelector(".cal-repeat")).toBeNull();
});

it("Eigene Serie bleibt bearbeitbar und löschbar", () => {
  const ev = termin(false, true);
  render(createElement(EventDetail, { s: getState(), ev, mobile: false, onClose: vi.fn() }));
  expect(document.querySelector(".cal-repeat")).toBeTruthy();
  fireEvent.click(screen.getByText(t("calendar.deleteSeries")));
  expect(getState().events).toHaveLength(0);
});

it("Strg X und Einfügen nach Rechteentzug zeigen die Lesefreigabe an, Strg C bleibt möglich", () => {
  const ev = termin(true, true);
  setAppClipboard(null);
  render(createElement(CalendarView, { scope: "personal", projectId: null, item: ev.id }));
  const owner = getState().people.find((p) => p.id === ev.ownerId)!;
  const hinweis = t("termine.readOnly", { name: owner.name });
  fireEvent.keyDown(document.body, { key: "x", ctrlKey: true });
  expect(getAppClipboard()).toBeNull();
  expect(getUI().toasts.at(-1)?.text).toBe(hinweis);
  fireEvent.keyDown(document.body, { key: "c", ctrlKey: true });
  expect(getAppClipboard()?.mode).toBe("copy");
  setAppClipboard({ ...getAppClipboard()!, mode: "cut" });
  pasteNow();
  expect(getUI().toasts.at(-1)?.text).toBe(hinweis);
  expect(getState().events).toHaveLength(1);
  expect(eventById(getState(), ev.id)?.start).toBe(ev.start);
  setAppClipboard(null);
});
