// Aufgeklappte Aktivität (Rückmeldung 24.11.2026: die Aktivitäten ausklappbar machen und dort genauer zeigen, was
// gerade läuft): Schritt, woran, Fortschritt, seit wann, warum es wartet, letzter Fehler mit Ausweg, Aufträge an
// Microsoft 365 – in Bürosprache, ohne IDs, aus den bestehenden Quellen.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityDetails, ago, areaText, liveRunDetails, m365Text, opLabel, syncAmount, transferDetails } from "./ActivityDetails";
import { PRIORITY } from "../graph/ops";
import type { QueuedOp } from "../graph/queue";
import { emptyState } from "../graph/map";
import { getSyncProgress, setSyncDetail, setSyncProgress, useSyncProgress } from "../graph/progress";
import { createGraphHttp, graphWait } from "../graph/http";
import { getActivities, resetActivities, startActivity, type Activity } from "../platform/activity";
import { auswege } from "../ui/Hinweis";
import type { State } from "../domain/types";

const NOW = Date.UTC(2026, 10, 24, 8, 0, 0);

function op(p: Partial<QueuedOp> & Pick<QueuedOp, "kind" | "ref">): QueuedOp {
  return { key: `${p.kind}:${p.ref}`, id: `op-${p.kind}-${p.ref}`, createdAt: NOW - 60_000, attempts: 0, waits: 0, nextAt: NOW, ...p };
}

function state(): State {
  const s = emptyState() as State;
  s.projects.push({ id: "p-1", name: "Musterhaus", number: "26-001" } as State["projects"][number]);
  return s;
}

const act = (p: Partial<Activity> & Pick<Activity, "key" | "kind">): Activity => ({ id: "ac1", state: "running", startedAt: NOW - 3 * 60_000, progressAt: NOW, stallMs: 120_000, showAfter: 1500, shown: true, ...p });
const src = (extra: Partial<Parameters<typeof activityDetails>[2]> = {}) => ({ sync: { step: null, at: 0 }, wait: { open: 0 }, ops: null, state: state(), ...extra });
const fact = (d: { facts: { label: string; value: string }[] }, label: string) => d.facts.find((f) => f.label === label)?.value;

beforeEach(() => resetActivities());
afterEach(() => vi.useRealTimers());

describe("Texte", () => {
  it("Dauer kurz", () => {
    expect(ago(12_000)).toBe("12 s");
    expect(ago(3 * 60_000 + 5_000)).toBe("3 min");
    expect(ago(65 * 60_000)).toBe("1:05 h");
  });

  it("jeder Auftrag an Microsoft 365 hat einen Namen in Bürosprache", () => {
    const missing = Object.keys(PRIORITY).filter((k) => opLabel(k) === opLabel("gibt-es-nicht"));
    expect(missing).toEqual([]);
    expect(opLabel("project.doc")).toBe("projekt.json schreiben");
    expect(opLabel("channel.create")).toBe("Kanal anlegen");
  });

  it("Bereich und Teilfortschritt des Abgleichs", () => {
    expect(areaText({ step: "tasks", area: "planner" })).toBe("Planner-Aufgaben");
    expect(areaText({ step: "calendar", area: "calendar:anna@firma.de" })).toBe("Kalender von anna@firma.de");
    expect(areaText({ step: "save" })).toBe("Speichern");
    expect(syncAmount({ step: "tasks", area: "planner", done: 3, total: 12, at: 0 })).toBe("3/12 Projekte");
    expect(syncAmount({ step: "mail", area: "mail", count: 120, at: 0 })).toBe("120 Mails");
  });

  it("wartet auf Microsoft 365: Neuversuch mit Status bzw. ausbleibende Antwort", () => {
    expect(m365Text({ open: 1, oldest: NOW - 1000, retry: { status: 412, until: NOW + 5000 } }, NOW)).toBe("wartet auf Antwort von Microsoft 365 (412, neuer Versuch in 5 s)");
    expect(m365Text({ open: 1, retry: { status: 0, until: NOW + 2000 } }, NOW)).toBe("keine Antwort von Microsoft 365, neuer Versuch in 2 s");
    expect(m365Text({ open: 2, oldest: NOW - 40_000 }, NOW)).toBe("wartet auf Antwort von Microsoft 365 · 40 s");
    // kurze Anfragen sind kein Warten
    expect(m365Text({ open: 2, oldest: NOW - 1000 }, NOW)).toBeUndefined();
  });
});

describe("Aufgeklappte Aktivität", () => {
  it("Abgleich: Bereich, Projekt, „3/12 Projekte“, seit wann, wartet auf Microsoft 365", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const d = activityDetails(act({ key: "sync", kind: "sync" }), NOW, src({ sync: { step: "tasks", area: "planner", done: 3, total: 12, item: "26-001 Musterhaus", at: NOW }, wait: { open: 1, retry: { status: 429, until: NOW + 5000 } } }));
    expect(fact(d, "Schritt")).toBe("Abgleich: Planner-Aufgaben · 26-001 Musterhaus");
    expect(fact(d, "Fortschritt")).toBe("3/12 Projekte");
    expect(fact(d, "Seit")).toMatch(/^\d\d:\d\d · 3 min$/);
    expect(fact(d, "Wartet")).toBe("wartet auf Antwort von Microsoft 365 (429, neuer Versuch in 5 s)");
  });

  it("Projekte aus der Hauptablage einlesen: 140/300 Ordner", () => {
    const d = activityDetails(act({ key: "projects:main", kind: "projects", scope: "Projekte 2026", done: 140, total: 300 }), NOW, src());
    expect(fact(d, "Schritt")).toBe("Projekte aus Projekte 2026 einlesen");
    expect(fact(d, "Fortschritt")).toBe("140/300 Ordner");
  });

  it("Warteschlange: laufender Auftrag als Schritt, Grund des Wartens mit Dauer, Aufträge mit hängenden", () => {
    const ops = [op({ kind: "project.doc", ref: "p-1", started: true }), op({ kind: "channel.create", ref: "c", paused: "member" })];
    const d = activityDetails(act({ key: "queue", kind: "queue", done: 1, total: 3, waiting: "wartet auf Verbindung", waitingAt: NOW - 20_000 }), NOW, src({ ops }));
    // der laufende Auftrag steht unter „Läuft gerade“, nicht noch einmal als Schritt
    expect(fact(d, "Schritt")).toBeUndefined();
    expect(fact(d, "Wartet")).toBe("wartet auf Verbindung · 20 s");
    expect(d.queue?.laeuft.map((x) => x.was)).toEqual(["Projektdaten Musterhaus"]);
    expect(d.queue?.wartet.map((x) => [x.was, x.text])).toEqual([["Kanal", "wartet auf Aufnahme ins Firmenteam"]]);
    expect(d.queue?.haengen).toBe(1);
    // „1 von 3 · 33 %“ steht schon in der Zeile darüber
    expect(fact(d, "Fortschritt")).toBeUndefined();
  });

  it("hängender Auftrag: letzter Fehler in Bürosprache mit Ausweg „In Planner öffnen“", () => {
    const s = state();
    s.tasks.push({ id: "t-1", title: "Dach prüfen", projectId: "p-1", graph: { id: "g", webUrl: "https://planner.cloud.microsoft/x" } } as unknown as State["tasks"][number]);
    const ops = [op({ kind: "task.patch", ref: "t-1", attempts: 3, error: "PATCH /planner/tasks/g: 403 Forbidden", nextAt: NOW + 60_000 })];
    const d = activityDetails(act({ key: "queue", kind: "queue", canRetry: true }), NOW, src({ ops, state: s }));
    expect(fact(d, "Letzter Fehler")).toBe("kein Zugriff (403)");
    expect(d.queue?.wartet[0]).toMatchObject({ was: "Aufgabe Dach prüfen", aktion: "geändert", haengt: true });
    const labels = auswege(d.hint!).map((a) => a.label);
    expect(labels).toContain("Erneut versuchen");
    expect(labels.some((l) => /Planner/.test(l))).toBe(true);
  });

  it("fehlgeschlagene Arbeit: Grund statt Rohtext, „Erneut versuchen“ ruft die Arbeit erneut", () => {
    const retry = vi.fn();
    const h = startActivity({ key: "projects:main", kind: "projects", retry });
    h.fail(new Error("os error 5: Zugriff verweigert"));
    const a = getActivities()[0]!;
    const d = activityDetails(a, NOW, src());
    expect(fact(d, "Letzter Fehler")).toBe("kein Zugriff");
    void auswege(d.hint!).find((x) => x.key === "erneut")!.run();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("Schritt und Projekt meldet die Arbeit selbst (z. B. Kanal prüfen)", () => {
    const h = startActivity({ key: "check:p-1", kind: "sync", scope: "26-001 Musterhaus" });
    expect(activityDetails(getActivities()[0]!, NOW, src()).facts[0]).toEqual({ label: "Schritt", value: "Kanal und Notizbuch prüfen" });
    h.step("Kanal anlegen", "26-001 Musterhaus");
    h.wait("wartet auf Verbindung");
    const a = getActivities()[0]!;
    expect(a).toMatchObject({ step: "Kanal anlegen", item: "26-001 Musterhaus", waiting: "wartet auf Verbindung" });
    expect(a.waitingAt).toBeTypeOf("number");
    expect(fact(activityDetails(a, NOW, src()), "Schritt")).toBe("Kanal anlegen · 26-001 Musterhaus");
    h.done();
  });

  it("Übertragung und Automation", () => {
    const t = transferDetails({ id: "x", name: "Plan.pdf", kind: "download", state: "error", loaded: 0, error: "os error 112", path: "C:/Downloads/Plan.pdf", startedAt: NOW - 5000, endedAt: NOW }, NOW);
    expect(fact(t, "Ziel")).toBe("C:/Downloads/Plan.pdf");
    expect(fact(t, "Letzter Fehler")).toBe("Laufwerk voll");
    const r = liveRunDetails({ id: "r", automationId: "a", name: "Rechnungen ablegen", subject: "Rechnung 4711", step: "Mail verschoben", startedAt: NOW - 30_000, kind: "run" }, NOW);
    expect(r.facts.map((f) => f.label)).toEqual(["Worum", "Schritt", "Seit"]);
  });
});

describe("Quellen", () => {
  it("Teilfortschritt des Abgleichs benachrichtigt niemanden und fällt beim nächsten Bereich weg", () => {
    expect(useSyncProgress).toBeTypeOf("function");
    setSyncProgress("tasks", undefined, "planner");
    const before = getSyncProgress();
    setSyncDetail(3, 12, "26-001 Musterhaus");
    expect(getSyncProgress()).toMatchObject({ step: "tasks", area: "planner", done: 3, total: 12, item: "26-001 Musterhaus" });
    expect(getSyncProgress()).not.toBe(before);
    setSyncProgress("notes", undefined, "onenote");
    expect(getSyncProgress()).toMatchObject({ step: "notes", area: "onenote" });
    expect(getSyncProgress().done).toBeUndefined();
    setSyncProgress(null);
  });

  it("Microsoft 365: offene Anfrage und wartender Neuversuch sind abfragbar", async () => {
    const seen: ReturnType<typeof graphWait>[] = [];
    let calls = 0;
    const http = createGraphHttp({
      baseUrl: "https://graph.microsoft.com/v1.0",
      getToken: async () => "tok",
      fetch: (async () => {
        calls += 1;
        return calls === 1 ? new Response("", { status: 429, headers: { "retry-after": "3" } }) : new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
      sleep: async () => void seen.push(graphWait()),
    });
    const res = await http.request({ method: "GET", path: "/me" });
    expect(res.status).toBe(200);
    expect(seen[0]).toMatchObject({ open: 1, retry: { status: 429 } });
    expect(seen[0]!.retry!.until - Date.now()).toBeGreaterThan(2000);
    expect(graphWait()).toEqual({ open: 0 });
  });
});
