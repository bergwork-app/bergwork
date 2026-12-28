// #268, Frage der Wache 27.11.2026: Nach dem Aufwachen endet jede laufende Änderung als „keine Antwort“ und geht an die
// Warteschlange, die vor einem zweiten Versuch sucht. Vertrag je Art mit Außenwirkung ohne eigene Suche bis dahin:
// - OneNote-Seite (Team-Notizbuch, Kollegen sehen sie): erst über die vorher gemerkten IDs suchen (#269); OneNote listet
//   verzögert, also einmal warten und wieder suchen, erst dann anlegen – nie zwei Seiten
// - Antwort auf eine Einladung (Mail an den Organisator): steht sie schon, keine zweite (gleich wie #261)

import { describe, expect, it } from "vitest";
import { executeOp, PAGE_LIST_DELAY_MS, type ExecContext } from "./exec";
import { emptyState } from "./map";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";
import type { State } from "../domain/types";

function transport(answer: (req: GraphRequest) => GraphResponse | undefined) {
  const seen: GraphRequest[] = [];
  const t: GraphTransport = {
    request: async <T,>(req: GraphRequest) => {
      seen.push(req);
      return (answer(req) ?? { status: 200, headers: {}, body: {} }) as GraphResponse<T>;
    },
  };
  return { t, seen };
}

function pageState(): State {
  const s = emptyState();
  s.me = "me";
  s.notebooks = [{ id: "nb", name: "Projekt", scope: "project", graph: { id: "g-nb", extra: { owner: "team1" } } }];
  s.sections = [{ id: "sec", notebookId: "nb", name: "Notizen", order: 0, graph: { id: "g-sec", extra: { owner: "team1" } } }];
  s.pages = [
    { id: "pg-alt", sectionId: "sec", title: "Besprechung", blocks: [], createdAt: "2026-11-27T08:00:00Z", updatedAt: "2026-11-27T08:00:00Z", updatedBy: "me", order: 0, graph: { id: "g-alt" } },
    { id: "pg", sectionId: "sec", title: "Besprechung", blocks: [], createdAt: "2026-11-27T11:20:00Z", updatedAt: "2026-11-27T11:20:00Z", updatedBy: "me", order: 1 },
  ];
  return s;
}

const caps = {} as ExecContext["caps"];
const op = { key: "page.create:pg", kind: "page.create" as const, ref: "pg" };
const listPath = /\/groups\/team1\/onenote\/sections\/g-sec\/pages\?/;

describe("Unklare Änderung nach dem Aufwachen: Suche je Art (#268)", () => {
  it("OneNote-Seite schon angelegt: über die vorher gemerkten IDs übernommen (#269), nicht doppelt", async () => {
    const { t, seen } = transport((r) =>
      r.method === "GET" && listPath.test(r.path)
        ? { status: 200, headers: {}, body: { value: [{ id: "g-alt", title: "Besprechung" }, { id: "g-neu", title: "Besprechung", links: { oneNoteWebUrl: { href: "https://onenote.example/neu" } } }] } }
        : undefined,
    );
    const state = pageState();
    const res = await executeOp({ ...op, data: { knownIds: ["g-alt"] } }, { t, state, caps, unknown: true, merke: async () => false });
    expect(res.status).toBe("done");
    expect(seen.some((r) => r.method === "POST")).toBe(false);
    if (res.status === "done") res.apply?.(state);
    expect(state.pages.find((p) => p.id === "pg")?.graph?.id).toBe("g-neu");
  });

  it("OneNote-Seite nicht gefunden: einmal nach der Wartezeit erneut suchen (OneNote listet verzögert), dann genau einmal anlegen", async () => {
    let listed: unknown[] = [{ id: "g-alt", title: "Besprechung" }];
    const { t, seen } = transport((r) => (r.method === "GET" && listPath.test(r.path) ? { status: 200, headers: {}, body: { value: listed } } : r.method === "POST" ? { status: 201, headers: {}, body: { id: "g-neu2" } } : undefined));
    const data: Record<string, unknown> = { knownIds: ["g-alt"] };
    const merke: ExecContext["merke"] = async (p) => (Object.assign(data, p.data), false);
    const first = await executeOp({ ...op, data }, { t, state: pageState(), caps, unknown: true, merke });
    expect(first).toMatchObject({ status: "retry", unknown: true, afterMs: PAGE_LIST_DELAY_MS });
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(0);
    // jetzt gelistet: übernommen
    listed = [{ id: "g-alt", title: "Besprechung" }, { id: "g-spaet", title: "Besprechung" }];
    const later = await executeOp({ ...op, data }, { t, state: pageState(), caps, unknown: true, merke });
    expect(later.status).toBe("done");
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(0);
    // anderer Fall: auch nach der Wartezeit nicht da → genau einmal anlegen
    listed = [{ id: "g-alt", title: "Besprechung" }];
    const again = await executeOp({ ...op, data }, { t, state: pageState(), caps, unknown: true, merke });
    expect(again.status).toBe("done");
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("Antwort auf eine Einladung steht schon: keine zweite Antwort-Mail an den Organisator", async () => {
    const s = emptyState();
    s.me = "me";
    s.events = [{ id: "ev", ownerId: "me", title: "Baubesprechung", start: "2026-11-28T08:00:00Z", end: "2026-11-28T09:00:00Z", response: "accepted", isOrganizer: false, organizer: { name: "Bauherr", email: "bauherr@example.com" }, graph: { id: "g-ev" } } as State["events"][number]];
    const { t, seen } = transport((r) => (r.method === "GET" && /\/me\/events\/g-ev\?\$select=responseStatus/.test(r.path) ? { status: 200, headers: {}, body: { responseStatus: { response: "accepted" } } } : undefined));
    const res = await executeOp({ key: "event.respond:ev", kind: "event.respond", ref: "ev", data: { aussen: { ok: true, an: [{ name: "Bauherr", email: "bauherr@example.com", art: "response" }] } } }, { t, state: s, caps, unknown: true });
    expect(res.status).toBe("done");
    expect(seen.some((r) => r.method === "POST")).toBe(false);
  });
});
