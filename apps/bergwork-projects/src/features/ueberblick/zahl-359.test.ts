// #359 (Windows-Abnahme 0.1.83): Projektordner in Microsoft 365 gelöscht. Unter „Zu beheben“ stand eine Zeile, der Kopf
// sagte aber „2 Sachen zu beheben“ mit „Microsoft 365 · Nicht lesbar“: die 404-Pause des Projektordners
// (`files:<Ablage>`, graph/pull.ts) machte den ganzen Abschnitt „Dateien“ nicht lesbar, und der Dienst zählte als
// zweites Problem ohne Zeile. Regeln: (a) eine Pause, die eine eigene Ablage-Zeile hat, gilt nur dort, nicht für den
// Dienst „Dateien“; (b) die Zahl im Kopf ist die Zahl der Zeilen unter „Zu beheben“ – für jede Kombination der
// Problemquellen (Ablagen, Team, Dienste, Drosselung). Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { aktionen, type Umgebung } from "../ablagen/modell";
import type { AblageZustand } from "../ablagen/schnittstelle";
import { alleKnoten, struktur, type Knoten, type StrukturInput } from "../m365/struktur";
import { dienste, kopf, type Dienst, type DienstId, type Kopf, type KopfInput } from "./modell";
import { teamZeilen, type TeamInput } from "./team";
import type { GeraeteBericht } from "./team-quelle";

const NOW = new Date(2026, 11, 18, 16, 36, 0).getTime();
const MIN = 60_000;
const PC: Umgebung = { lokal: true };
const WEB: Umgebung = { lokal: false };

// ---------------------------------------------------------------- Strukturmodell aus den Beispieldaten

function base(): State {
  const s = seed();
  s.setup!.projectsStorage = { ...s.setup!.projectsStorage, driveId: "b!hauptablage-drive", itemId: "root-item", crumbs: ["Projekte", "Dokumente"] };
  s.graph = { pending: 0, account: { name: "Alex", email: "alex@contoso.example", tenantId: "t" }, lastSync: new Date(NOW - MIN).toISOString() };
  return s;
}
const sInput = (s: State, over: Partial<StrukturInput> = {}): StrukturInput => ({ state: s, now: NOW, native: true, pauses: [], limited: [], synced: new Set(), online: new Set(), missing: new Map(), mainLocal: true, anfragen: [], zaehler: [], ...over });
const find = (k: Knoten, id: string) => alleKnoten(k).find((x) => x.id === id)!;
const pause = (name: string, status: number) => ({ name, until: NOW + 5 * MIN, status, code: status === 404 ? "itemNotFound" : "accessDenied", fails: 1 });
const dateien = (w: Knoten) => dienste(w, [], NOW, true).find((d) => d.id === "files")!;

// ---------------------------------------------------------------- Ablagen, Team, Dienste (wie modell.test.ts, #356, #357)

const M365 = { kind: "sharepoint" as const, site: "Unternehmen", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/sites/Unternehmen/Dokumente", zustand: "ok" as const };
function ablage(patch: Partial<AblageZustand> = {}): AblageZustand {
  return { id: "company", art: "company", name: "Unternehmen", m365: M365, lokal: { zustand: "synced", pfad: "D:\\Beispiel\\Unternehmen" }, liest: { weg: "local" }, ...patch };
}
const main = (patch: Partial<AblageZustand> = {}) => ablage({ id: "main", art: "main", name: "Projekte › Dokumente", lokal: { zustand: "notSynced" }, liest: { weg: "online", fix: true }, ...patch });
const projekt = (i: number, patch: Partial<AblageZustand> = {}) => ablage({ id: `root:p${i}`, art: "project", name: `26-${String(i).padStart(3, "0")} Beispielweg ${i}`, projectId: `p${i}`, lokal: { zustand: "synced", pfad: `C:\\Beispiel\\Projekte\\26-${i}` }, ...patch });
const geloescht = (i = 1) => projekt(i, { m365: { ...M365, path: `Projekte/26-${i}`, zustand: "missing", seit: NOW - 5 * MIN, geloescht: true }, lokal: { zustand: "missing", pfad: `C:\\Beispiel\\Projekte\\26-${i}`, seit: NOW } });
const nieAngelegt = (i = 1) => projekt(i, { m365: { ...M365, path: `Projekte/26-${i}`, zustand: "missing", seit: NOW - 5 * MIN }, liest: { weg: "online" } });
const viele = (n: number, patch: Partial<AblageZustand>) => Array.from({ length: n }, (_, i) => projekt(i + 1, patch));
const LINK = { zustand: "shortcut" as const, pfad: "C:\\Users\\m\\OneDrive - Contoso\\Projekte - Dokumente" };

const ABLAGEN: Record<string, AblageZustand[]> = {
  "alles aktuell": [main(), projekt(1), projekt(2), ablage()],
  "ein Projektordner fehlt lokal": [main(), projekt(1), projekt(2, { lokal: { zustand: "missing", seit: NOW - MIN } }), ablage()],
  "sechs Projektordner fehlen lokal": [main({ lokal: { zustand: "synced", pfad: "C:\\P" }, liest: { weg: "local", fix: true } }), ...viele(6, { lokal: { zustand: "missing", seit: NOW - MIN } })],
  "Hauptablage nur Verknüpfung (#355)": [main({ lokal: LINK, liest: { weg: "local", fix: true } }), ...viele(6, { lokal: LINK })],
  "Projektordner gelöscht (#357)": [main(), geloescht(), ablage()],
  "Projektordner nie angelegt (#356)": [main(), nieAngelegt(), ablage()],
  "vier Projektordner fehlen in Microsoft 365": [main(), ...[1, 2, 3, 4].map(nieAngelegt)],
  "Hauptablage nicht lesbar, Projektordner fehlt mit": [main({ m365: { ...M365, zustand: "blocked", seit: NOW - 9 * MIN } }), nieAngelegt()],
  "Unternehmensablage nicht lesbar": [main(), projekt(1), ablage({ m365: { ...M365, zustand: "blocked", seit: NOW - 9 * MIN } })],
  "Ablage gedrosselt, liest lokal": [main(), ablage({ m365: { ...M365, zustand: "throttled", bis: NOW + 5 * MIN } })],
  "Ablage gedrosselt, liest online": [main(), ablage({ m365: { ...M365, zustand: "throttled", bis: NOW + 5 * MIN }, liest: { weg: "online" } })],
};

const PEOPLE = [
  { id: "u-me", name: "Tobias Beispiel", initials: "TB", email: "tobias@contoso.example", title: "", graph: { id: "aad-me" } },
  { id: "u-lena", name: "Lena Muster", initials: "LM", email: "lena@contoso.example", title: "", graph: { id: "aad-lena" } },
  { id: "u-alex", name: "Alex Probe", initials: "AP", email: "alex@contoso.example", title: "", graph: { id: "aad-alex" } },
] as TeamInput["s"]["people"];
function bericht(aad: string, patch: Partial<GeraeteBericht> = {}): GeraeteBericht {
  return {
    geraet: `g-${aad}`,
    person: { aad },
    name: "Laptop",
    app: "0.1.78",
    plattform: "windows",
    seen: new Date(NOW - 5 * MIN).toISOString(),
    drossel: false,
    ablagen: [
      { id: "main", art: "main", lokal: "keiner", liest: "online" },
      { id: "company", art: "company", lokal: "sync", liest: "lokal" },
    ],
    ...patch,
  };
}
const teamAus = (berichte: GeraeteBericht[]) => teamZeilen({ s: { people: PEOPLE, me: "u-me" }, berichte, now: NOW, meinAad: "aad-me", ich: { geraet: "g-hier", name: "Büro-PC", app: "0.1.78", seen: NOW - MIN, ablagen: [] } });
const TEAM: Record<string, KopfInput["team"]> = {
  "ohne Team-Daten": null,
  "Team leer": [],
  "Team aktuell": teamAus([bericht("aad-lena"), bericht("aad-alex")]),
  "Kollegin mit anderem Konto und Konflikten": teamAus([bericht("aad-lena", { ablagen: [{ id: "main", art: "main", lokal: "anderes Konto", liest: "lokal" }], konflikte: [{ datei: "projekt.json" }] }), bericht("aad-alex")]),
  "Kollege ohne Adresse": teamZeilen({ s: { people: [], me: "u-me" }, berichte: [bericht("aad-x", { person: { aad: "aad-x", name: "Jonas Probe" }, ablagen: [{ id: "main", art: "main", lokal: "fehlt", liest: "lokal" }] })], now: NOW, ich: null }),
};

const dienst = (id: DienstId, patch: Partial<Dienst> = {}): Dienst => ({ id, zustand: "ok", zahl: { n: 1 }, stunden: Array.from({ length: 24 }, () => ({ ok: 3, thr: 0, err: 0 })), fehlerStunde: 0, quellen: [], ...patch });
const DIENSTE = (patch: Partial<Record<DienstId, Partial<Dienst>>> = {}) => (["mail", "calendar", "teams", "planner", "onenote", "files"] as DienstId[]).map((id) => dienst(id, patch[id]));
const DIENSTLAGEN: Record<string, Dienst[]> = {
  "alle verbunden": DIENSTE(),
  "Mail gedrosselt": DIENSTE({ mail: { zustand: "throttled", bis: NOW + 12 * MIN } }),
  "Mail mit Fehlern": DIENSTE({ mail: { fehlerStunde: 4 } }),
  "Planner nicht lesbar": DIENSTE({ planner: { zustand: "blocked", seit: NOW - 30 * MIN } }),
  "Planner und Dateien nicht lesbar": DIENSTE({ planner: { zustand: "blocked" }, files: { zustand: "blocked", seit: NOW - 2 * MIN } }),
  "abgemeldet": (["mail", "calendar", "teams", "planner", "onenote", "files"] as DienstId[]).map((id) => dienst(id, { zustand: "off" })),
};

/** Zahl, die der Kopf nennt: „N Sachen zu beheben“, ein einzelnes Problem (sein Satz) oder keins */
function zahlImKopf(k: Kopf): number {
  const m = /^(\d+) Sachen zu beheben$/.exec(k.satz);
  if (m) return Number(m[1]);
  return k.zuBeheben.length === 1 && k.satz === k.zuBeheben[0]!.satz ? 1 : 0;
}

/** Regel (b): Zahl im Kopf = Zeilen unter „Zu beheben“; jede Zeile hat Knopf oder Sprung; roter Chip ⇒ Zeile darunter */
function pruefeZahl(k: Kopf, fall: string) {
  expect(zahlImKopf(k), fall).toBe(k.zuBeheben.length);
  expect(k.zuBeheben.map((p) => p.id).sort(), fall).toEqual(k.probleme.map((p) => p.id).sort());
  for (const p of k.zuBeheben) expect(!!p.knopf || !!p.ziel?.id, `${fall}: ${p.id}`).toBe(true);
  if (!k.zuBeheben.length) expect(k.satz, fall).not.toMatch(/zu beheben/);
  for (const b of k.bereiche) if (b.stufe === "fehler") expect(k.zuBeheben.some((p) => p.abschnitt === b.id), `${fall}: Chip ${b.id}`).toBe(true);
}

describe("Zahl im Kopf und „Zu beheben“ (#359)", () => {
  it("Bild der Abnahme 0.1.83: Projektordner in Microsoft 365 gelöscht (404-Pause) – eine Sache, eine Zeile, Microsoft 365 verbunden", () => {
    const s = base();
    const r = s.fileRoots.find((x) => x.kind === "project" && !x.linked && x.storage && !s.projects.find((p) => p.id === x.projectId)?.archived)!;
    // wie im Protokoll der Abnahme: „files:<Ablage>: ausgelassen für 5 min (HTTP 404)“, „eingeschränkt: files:<Ablage>“
    const w = struktur(sInput(s, { pauses: [pause(`files:${r.id}`, 404)], limited: [`files:${r.id}`] }));
    const k = kopf({ now: NOW, ablagen: ABLAGEN["Projektordner gelöscht (#357)"]!.map((a) => ({ ablage: a, aktionen: aktionen(a, PC) })), dienste: dienste(w, [], NOW, true), team: null, zuletzt: NOW });
    // bis 0.1.83: „2 Sachen zu beheben“ über einer Zeile
    expect(zahlImKopf(k)).toBe(1);
    expect(k.zuBeheben).toHaveLength(1);
    // die Pause gehört dem Projektordner, nicht dem Dienst „Dateien“
    expect(find(w, `project:${r.id}`).zustand).toBe("blocked");
    expect(find(w, "storages").zustand).not.toBe("blocked");
    expect(dateien(w).zustand).toBe("ok");
    expect(k.satz).toBe("Projektordner 26-001 Beispielweg 1 in Microsoft 365 gelöscht");
    expect(k.unterzeile).toBe("Seit 16:31 · sonst alles aktuell");
    expect(k.zuBeheben.map((p) => p.id)).toEqual(["ablage:root:p1"]);
    expect(k.bereiche.map((b) => [b.id, b.stufe, b.wort])).toEqual([
      ["ablagen", "fehler", "1 zu beheben"],
      ["m365", "ok", "Verbunden"],
    ]);
    pruefeZahl(k, "Abnahme 0.1.83");
  });

  it("Pausen mit eigener Ablage-Zeile machen „Dateien“ nicht unlesbar: Projektordner, Unternehmensablage, persönliches OneDrive, Hauptablage", () => {
    const s = base();
    const w0 = struktur(sInput(s));
    const kinder = find(w0, "storages").kinder!;
    const firma = kinder.find((k) => k.art === "companyStorage")!;
    const onedrive = kinder.find((k) => k.art === "onedrive")!;
    const projekt = alleKnoten(w0).find((k) => k.art === "project")!;
    const fall: [string, string][] = [
      [`files:${projekt.id.slice("project:".length)}`, projekt.id],
      [`files:${firma.id.slice("ablage:".length)}`, firma.id],
      [`files:${onedrive.id.slice("ablage:".length)}`, onedrive.id],
      ["personal", onedrive.id],
      ["projectsDrive", "mainStorage"],
    ];
    for (const [name, knoten] of fall) {
      for (const status of [403, 404]) {
        const w = struktur(sInput(s, { pauses: [pause(name, status)] }));
        expect(find(w, knoten).zustand, `${name} ${status}`).toBe("blocked");
        expect(dateien(w).zustand, `${name} ${status}`).toBe("ok");
      }
      // nur eingeschränkt (403/404 im letzten Abgleich, ohne Pause) bei Ablagen mit eigener Kennung
      if (name.startsWith("files:")) {
        const w = struktur(sInput(s, { limited: [name] }));
        expect(find(w, knoten).zustand, `${name} eingeschränkt`).toBe("blocked");
        expect(dateien(w).zustand, `${name} eingeschränkt`).toBe("ok");
      }
    }
  });

  it("ohne eigene Zeile bleibt es ein Dienstproblem: persönlicher Projekt-Überordner, unbekannte Ablage, Gelöscht-Liste", () => {
    const s = base();
    for (const name of ["projectFolder:b1", "files:root:unbekannt", "projectDeletions"]) {
      const w = struktur(sInput(s, { pauses: [pause(name, 403)] }));
      expect(dateien(w).zustand, name).toBe("blocked");
      const k = kopf({ now: NOW, ablagen: ABLAGEN["alles aktuell"]!.map((a) => ({ ablage: a, aktionen: aktionen(a, PC) })), dienste: dienste(w, [], NOW, true), team: null, zuletzt: NOW });
      expect(k.zuBeheben.map((p) => [p.id, p.knopf, p.ziel]), name).toEqual([["dienst:files", null, { abschnitt: "m365", id: "files" }]]);
      pruefeZahl(k, name);
    }
    // gedrosselt bleibt am Dienst (geht von selbst weiter, zählt nicht)
    const r = s.fileRoots.find((x) => x.kind === "project" && !x.linked && x.storage)!;
    expect(dateien(struktur(sInput(s, { pauses: [pause(`files:${r.id}`, 429)] }))).zustand).toBe("ok");
  });

  it("jede Kombination aus Ablagen × Team × Diensten × Gerät: Zahl im Kopf = Zeilen unter „Zu beheben“", () => {
    let n = 0;
    for (const [a, ablagen] of Object.entries(ABLAGEN))
      for (const [t, team] of Object.entries(TEAM))
        for (const [d, ds] of Object.entries(DIENSTLAGEN))
          for (const env of [PC, WEB]) {
            const k = kopf({ now: NOW, ablagen: ablagen.map((x) => ({ ablage: x, aktionen: aktionen(x, env) })), dienste: ds, team, zuletzt: NOW });
            pruefeZahl(k, `${a} · ${t} · ${d} · ${env.lokal ? "PC" : "Web"}`);
            n += 1;
          }
    expect(n).toBe(11 * 5 * 6 * 2);
  });
});
