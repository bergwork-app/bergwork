// #343 (Entwurf #342): Kopf-Urteil des Überblicks – Satz und Ampel aus allen Lagen (alles gut, Problem bei mir, Problem
// im Team, Drosselung nur Hinweis), „Zu beheben“ mit einer Zeile je gezähltem Problem (#359), Team-Zeilen aus den Geräteberichten, Verlauf aus dem,
// was die App schon weiß. Nur Beispieldaten.
import { describe, expect, it } from "vitest";
import { aktionen } from "../ablagen/modell";
import type { AblageZustand } from "../ablagen/schnittstelle";
import type { Anfrage } from "../../graph/anfragen";
import type { Hinweis } from "../../platform/hinweise";
import { dienste, kopf, type Dienst, type DienstId, type KopfInput } from "./modell";
import type { Knoten } from "../m365/struktur";
import { eigeneAblagen, teamZeilen, type TeamInput } from "./team";
import type { GeraeteBericht } from "./team-quelle";
import { verlauf } from "./verlauf";

const NOW = new Date(2026, 11, 18, 16, 36, 0).getTime();
const MIN = 60_000;
const PC = { lokal: true };

function ablage(patch: Partial<AblageZustand> = {}): AblageZustand {
  return {
    id: "company",
    art: "company",
    name: "Unternehmen",
    m365: { kind: "sharepoint", site: "Unternehmen", library: "Dokumente", path: "", webUrl: "https://contoso.sharepoint.com/sites/Unternehmen/Dokumente", zustand: "ok" },
    lokal: { zustand: "synced", pfad: "D:\\Büro\\Unternehmen" },
    liest: { weg: "local" },
    ...patch,
  };
}
const main = () => ablage({ id: "main", art: "main", name: "Projekte › Dokumente", lokal: { zustand: "notSynced" }, liest: { weg: "online", fix: true } });
const projekt = (i: number, patch: Partial<AblageZustand> = {}) => ablage({ id: `root-p${i}`, art: "project", name: `26-${String(i).padStart(3, "0")} Beispielweg ${i}`, lokal: { zustand: "synced", pfad: `C:\\Beispiel\\Projekte\\26-${i}` }, ...patch });
const mit = (list: AblageZustand[]) => list.map((a) => ({ ablage: a, aktionen: aktionen(a, PC) }));

function dienst(id: DienstId, patch: Partial<Dienst> = {}): Dienst {
  return { id, zustand: "ok", zahl: { n: 1 }, stunden: Array.from({ length: 24 }, () => ({ ok: 3, thr: 0, err: 0 })), fehlerStunde: 0, quellen: [], ...patch };
}
const DIENSTE = (patch: Partial<Record<DienstId, Partial<Dienst>>> = {}) => (["mail", "calendar", "teams", "planner", "onenote", "files"] as DienstId[]).map((id) => dienst(id, patch[id]));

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
      { id: "root-p1", art: "project", lokal: "sync", liest: "lokal" },
      { id: "company", art: "company", lokal: "sync", liest: "lokal" },
    ],
    ...patch,
  };
}

function team(berichte: GeraeteBericht[], eigene: AblageZustand[] = [main(), projekt(1), ablage()]) {
  return teamZeilen({ s: { people: PEOPLE, me: "u-me" }, berichte, now: NOW, meinAad: "aad-me", ich: { geraet: "g-hier", name: "Büro-PC", app: "0.1.78", seen: NOW - MIN, ablagen: eigeneAblagen(eigene) } });
}

function input(over: Partial<KopfInput> = {}): KopfInput {
  return { now: NOW, ablagen: mit([main(), projekt(1), projekt(2), ablage()]), dienste: DIENSTE(), team: team([bericht("aad-lena"), bericht("aad-alex")]), zuletzt: NOW, ...over };
}

describe("Kopf: Satz und Ampel aus allen Bereichen", () => {
  it("alles gut: „Alles aktuell“, grün, nichts zu beheben, drei grüne Chips", () => {
    const k = kopf(input());
    expect(k.stufe).toBe("ok");
    expect(k.satz).toBe("Alles aktuell");
    expect(k.unterzeile).toBe("Abgeglichen um 16:36 · alle 3 im Team aktuell");
    expect(k.zuBeheben).toEqual([]);
    expect(k.hinweise).toEqual([]);
    expect(k.bereiche.map((b) => [b.id, b.stufe, b.wort])).toEqual([
      ["ablagen", "ok", "Aktuell"],
      ["m365", "ok", "Verbunden"],
      ["team", "ok", "3 aktuell"],
    ]);
  });

  it("Problem bei mir: ein Projektordner fehlt → gelb, Satz in Alltagssprache, „Zu beheben“ mit „Ordner zuordnen …“", () => {
    const fehlt = projekt(2, { lokal: { zustand: "missing", pfad: "C:\\Beispiel\\Projekte\\26-2", seit: NOW - 154 * MIN } });
    const k = kopf(input({ ablagen: mit([main(), projekt(1), fehlt, ablage()]) }));
    expect(k.stufe).toBe("hinweis");
    expect(k.satz).toBe("Ein Projektordner fehlt auf diesem PC");
    expect(k.unterzeile).toBe("Seit 14:02 · sonst alles aktuell");
    expect(k.zuBeheben).toHaveLength(1);
    const p = k.zuBeheben[0]!;
    expect(p.titel).toBe("Ordner fehlt auf diesem PC");
    expect(p.teile).toEqual(["26-002 Beispielweg 2", "Projektordner", "seit 14:02"]);
    expect(p.knopf).toMatchObject({ art: "aktion", id: "zuordnen" });
    expect(p.ziel).toEqual({ abschnitt: "ablagen", id: "projects" });
    expect(k.bereiche.find((b) => b.id === "ablagen")).toMatchObject({ stufe: "hinweis", wort: "1 Ordner fehlt" });
  });

  it("Problem im Team: Kollege mit anderem OneDrive-Konto → rot, „Bei … stockt der Abgleich“, Knopf „Nachricht an …“, Drosselung darunter als Hinweis", () => {
    const lena = bericht("aad-lena", { app: "0.1.74", seen: new Date(NOW - 3 * 86_400_000).toISOString(), ablagen: [{ id: "main", art: "main", lokal: "anderes Konto", liest: "lokal" }], konflikte: [{ datei: "projekt.json" }, { datei: "Aufmaß.xlsx" }] });
    const k = kopf(input({ team: team([lena, bericht("aad-alex")]), dienste: DIENSTE({ mail: { zustand: "throttled", bis: NOW + 12 * MIN } }) }));
    expect(k.stufe).toBe("fehler");
    expect(k.satz).toBe("Bei Lena Muster stockt der Abgleich");
    expect(k.unterzeile).toMatch(/^Seit .+ · bei dir alles aktuell$/);
    expect(k.hinweise).toEqual(["Microsoft 365 drosselt Mail · geht um 16:48 weiter"]);
    expect(k.zuBeheben).toHaveLength(1);
    expect(k.zuBeheben[0]).toMatchObject({ abschnitt: "team", ton: "bad", titel: "Lena Muster: OneDrive mit anderem Konto", knopf: { art: "nachricht", email: "lena@contoso.example", vorname: "Lena" } });
    expect(k.zuBeheben[0]!.teile).toContain("2 Konflikte");
    expect(k.bereiche.map((b) => [b.id, b.stufe, b.wort])).toEqual([
      ["ablagen", "ok", "Aktuell"],
      ["m365", "hinweis", "Gedrosselt"],
      ["team", "fehler", "2 von 3 aktuell"],
    ]);
  });

  it("Fehler ohne Auslöser: „Microsoft 365 meldet Fehler“, Unterzeile nennt den Dienst, kein Sprung", () => {
    const k = kopf(input({ dienste: DIENSTE({ mail: { fehlerStunde: 4 } }) }));
    expect(k.stufe).toBe("hinweis");
    expect(k.satz).toBe("Microsoft 365 meldet Fehler");
    expect(k.unterzeile).toBe("Mail · sonst alles aktuell");
    expect(k.sprung).toBeUndefined();
  });

  // #348: „Nachholen Gesendet“ fragte im freigegebenen Postfach dauerhaft vergeblich – die Kopfzeile sagte nur „Mail“
  it("Fehler aus einer Automation: Unterzeile nennt sie, Sprung zur Automation; nur die laufende Stunde zählt (#348)", () => {
    const HOUR = 3_600_000;
    const wurzel: Knoten = { id: "account", art: "account", zustand: "ok", filter: {} };
    const jetzt = Math.floor(NOW / HOUR) * HOUR;
    const zaehler = [
      { hour: jetzt, what: "mail", klasse: "4xx" as const, n: 6 },
      { hour: jetzt - HOUR, what: "calendar", klasse: "5xx" as const, n: 2 },
    ];
    const fq = [
      { hour: jetzt, area: "mail" as const, quelle: "auto-gesendet", n: 5 },
      { hour: jetzt, area: "mail" as const, quelle: "auto-geloescht", n: 1 },
      // vorige Stunde: zählt nicht mehr (wie `fehlerStunde`)
      { hour: jetzt - HOUR, area: "calendar" as const, quelle: "auto-kalender", n: 2 },
    ];
    const ds = dienste(wurzel, zaehler, NOW, true, fq);
    expect(ds.find((d) => d.id === "mail")).toMatchObject({ fehlerStunde: 6, quellen: [{ id: "auto-gesendet", n: 5 }, { id: "auto-geloescht", n: 1 }] });
    expect(ds.find((d) => d.id === "calendar")).toMatchObject({ fehlerStunde: 0, quellen: [] });
    const namen = { "auto-gesendet": "Nachholen Gesendet", "auto-kalender": "Termine nachtragen" };
    const k = kopf(input({ dienste: ds, automationen: namen }));
    expect(k.satz).toBe("Microsoft 365 meldet Fehler");
    expect(k.unterzeile).toBe("Mail · Automation „Nachholen Gesendet“");
    expect(k.sprung).toEqual({ art: "automation", id: "auto-gesendet", text: "Automation „Nachholen Gesendet“" });
    // gelöschte Automation (kein Name mehr): wie ohne Auslöser
    const ohne = kopf(input({ dienste: dienste(wurzel, zaehler, NOW, true, [fq[1]!]), automationen: namen }));
    expect(ohne.unterzeile).toBe("Mail · sonst alles aktuell");
    expect(ohne.sprung).toBeUndefined();
    // nächste Stunde ohne neue Fehler: kein Fehler, kein Auslöser mehr
    expect(dienste(wurzel, zaehler, NOW + HOUR, true, fq).find((d) => d.id === "mail")).toMatchObject({ fehlerStunde: 0, quellen: [] });
    expect(kopf(input({ dienste: dienste(wurzel, zaehler, NOW + HOUR, true, fq), automationen: namen })).sprung).toBeUndefined();
  });

  it("Drosselung allein ist ein Hinweis mit Endzeit, kein Problem: gelb, nichts zu beheben", () => {
    const k = kopf(input({ dienste: DIENSTE({ mail: { zustand: "throttled", bis: NOW + 12 * MIN } }) }));
    expect(k.stufe).toBe("hinweis");
    expect(k.satz).toBe("Microsoft 365 drosselt Mail");
    expect(k.unterzeile).toBe("Geht um 16:48 weiter · sonst alles aktuell");
    expect(k.probleme).toEqual([]);
    expect(k.zuBeheben).toEqual([]);
    expect(k.hinweise).toEqual([]);
  });

  it("gedrosselte Ablage, die schon lokal liest: kein Knopf → Hinweis statt „Zu beheben“; liest sie online, gibt es „Lokal lesen“", () => {
    const lokal = ablage({ m365: { ...ablage().m365!, zustand: "throttled", bis: NOW + 5 * MIN } });
    const k1 = kopf(input({ ablagen: mit([main(), lokal]) }));
    expect(k1.zuBeheben).toEqual([]);
    expect(k1.satz).toBe("Microsoft 365 drosselt Unternehmensablage");
    const online = ablage({ m365: { ...ablage().m365!, zustand: "throttled", bis: NOW + 5 * MIN }, liest: { weg: "online" } });
    const k2 = kopf(input({ ablagen: mit([main(), online]) }));
    expect(k2.zuBeheben.map((p) => p.knopf && p.knopf.art === "aktion" && p.knopf.id)).toEqual(["lokal"]);
  });

  it("Problem ohne Knopf (#359): nicht lesbarer Dienst zählt im Satz und hat eine Zeile unter „Zu beheben“ – ohne Knopf, mit Sprung zum Dienst", () => {
    const k = kopf(input({ dienste: DIENSTE({ planner: { zustand: "blocked", seit: NOW - 30 * MIN } }) }));
    expect(k.stufe).toBe("fehler");
    expect(k.probleme).toHaveLength(1);
    expect(k.satz).toBe("Planner in Microsoft 365 nicht lesbar");
    expect(k.zuBeheben).toHaveLength(1);
    expect(k.zuBeheben[0]).toMatchObject({ id: "dienst:planner", knopf: null, ziel: { abschnitt: "m365", id: "planner" } });
    // Kollege ohne Adresse: kein Chat möglich → kein Knopf, Zeile führt zu ihm im Team
    const ohne = teamZeilen({ s: { people: [], me: "u-me" }, berichte: [bericht("aad-x", { person: { aad: "aad-x", name: "Jonas Probe" }, ablagen: [{ id: "main", art: "main", lokal: "fehlt", liest: "lokal" }] })], now: NOW, ich: null });
    const k2 = kopf(input({ team: ohne }));
    expect(k2.probleme.map((p) => p.abschnitt)).toEqual(["team"]);
    expect(k2.zuBeheben).toHaveLength(1);
    expect(k2.zuBeheben[0]).toMatchObject({ abschnitt: "team", knopf: null, ziel: { abschnitt: "team" } });
  });

  it("mehrere Probleme: „2 Sachen zu beheben“, Unterzeile nennt die Bereiche", () => {
    const fehlt = projekt(2, { lokal: { zustand: "missing", seit: NOW - MIN } });
    const lena = bericht("aad-lena", { ablagen: [{ id: "main", art: "main", lokal: "passt nicht", liest: "lokal" }] });
    const k = kopf(input({ ablagen: mit([main(), fehlt]), team: team([lena]) }));
    expect(k.satz).toBe("2 Sachen zu beheben");
    expect(k.unterzeile).toBe("Ablagen · Team");
    expect(k.zuBeheben.map((p) => p.abschnitt)).toEqual(["team", "ablagen"]);
  });

  it("viele fehlende Projektordner auf einmal: eine Zeile mit Zahl, Knopf „Neu einlesen“ an der Hauptablage", () => {
    const viele = Array.from({ length: 6 }, (_, i) => projekt(i + 1, { lokal: { zustand: "missing", seit: NOW - MIN } }));
    const k = kopf(input({ ablagen: mit([ablage({ id: "main", art: "main", name: "Projekte › Dokumente", lokal: { zustand: "synced", pfad: "C:\\P" }, liest: { weg: "local", fix: true } }), ...viele]) }));
    expect(k.satz).toBe("6 Projektordner fehlen auf diesem PC");
    expect(k.zuBeheben).toHaveLength(1);
    expect(k.zuBeheben[0]).toMatchObject({ id: "gruppe:ordnerFehlt", knopf: { art: "aktion", id: "einlesen" } });
    expect(k.bereiche[0]!.wort).toBe("6 Ordner fehlen");
  });

  it("Hauptablage nur noch als Verknüpfung, die Projektordner mit ihr (#355): eine Zeile mit „In OneDrive synchronisieren“", () => {
    const link = { zustand: "shortcut" as const, pfad: "C:\\Users\\m\\OneDrive - Contoso\\Projekte - Dokumente" };
    const viele = Array.from({ length: 6 }, (_, i) => projekt(i + 1, { lokal: link }));
    const k = kopf(input({ ablagen: mit([ablage({ id: "main", art: "main", name: "Projekte › Dokumente", lokal: link, liest: { weg: "local", fix: true } }), ...viele]) }));
    expect(k.zuBeheben).toHaveLength(1);
    expect(k.zuBeheben[0]).toMatchObject({ id: "ablage:main", lage: "verknuepft", knopf: { art: "aktion", id: "sync" } });
    expect(k.zuBeheben[0]!.teile).toContain("6 Projektordner");
  });

  it("ohne Team-Daten: kein Team-Chip, Satz ohne Team", () => {
    const k = kopf(input({ team: [] }));
    expect(k.bereiche.map((b) => b.id)).toEqual(["ablagen", "m365"]);
    expect(k.unterzeile).toBe("Abgeglichen um 16:36");
  });
});

describe("Team-Zeilen aus den Geräteberichten", () => {
  it("ohne Berichte anderer Geräte: leer (Bereich ausgeblendet)", () => {
    expect(team([])).toEqual([]);
  });

  it("Personen mit Problem oben, dann ich, dann nach „zuletzt gesehen“; Zellen je Ablage, Version und Abgleich", () => {
    const lena = bericht("aad-lena", { app: "0.1.74", seen: new Date(NOW - 2 * 86_400_000).toISOString(), ablagen: [{ id: "main", art: "main", lokal: "anderes Konto", liest: "lokal" }, { id: "company", art: "company", lokal: null, liest: "online" }], konflikte: [{ datei: "projekt.json" }] });
    const alex = bericht("aad-alex", { seen: new Date(NOW - 10 * MIN).toISOString(), ablagen: [...bericht("aad-alex").ablagen, { id: "root-p2", art: "project", lokal: "sync", liest: "lokal" }] });
    const laptop = bericht("aad-me", { geraet: "g-laptop", name: "Laptop", seen: new Date(NOW - 22 * 3600_000).toISOString() });
    const list = team([alex, laptop, lena], [main(), projekt(1), projekt(2, { lokal: { zustand: "missing" } }), ablage()]);
    expect(list.map((p) => [p.name, p.ich, !!p.problem])).toEqual([
      ["Lena Muster", false, true],
      ["Tobias Beispiel", true, false],
      ["Alex Probe", false, false],
    ]);
    const [l, ich, a] = list;
    expect(l!.problem).toMatchObject({ lage: "anderesKonto", art: "main", konflikte: 1 });
    expect(l!.geraete[0]).toMatchObject({ app: "0.1.74", alt: true, veraltet: true, zellen: { main: { ton: "bad", text: "anderesKonto" }, company: { ton: "ok", text: "online" } } });
    expect(l!.geraete[0]!.zellen.project).toBeUndefined();
    // ich: dieses Gerät zuerst (mit dem fehlenden Projektordner), das Laptop als zweites Gerät
    expect(ich!.geraete.map((g) => g.name)).toEqual(["Büro-PC", "Laptop"]);
    expect(ich!.geraete[0]!.zellen).toMatchObject({ main: { ton: "ok", text: "online" }, project: { ton: "warn", text: "nFehlt", n: 1 }, company: { ton: "ok", text: "lokal" } });
    expect(ich!.problem).toBeNull();
    expect(a!.geraete[0]!.zellen.project).toEqual({ ton: "ok", text: "nLokal", n: 2 });
    expect(a!.geraete[0]!.alt).toBe(false);
  });

  it("Berichte älter als 30 Tage zählen nicht", () => {
    expect(team([bericht("aad-lena", { seen: new Date(NOW - 31 * 86_400_000).toISOString() })])).toEqual([]);
  });
});

describe("Verlauf aus dem, was die App schon weiß", () => {
  it("Ordner fehlt (offen), Drosselung vorbei mit Dauer bzw. offen mit Endzeit, angelegte Orte zusammengefasst, Kollege mit Problem", () => {
    const fehlt = projekt(2, { lokal: { zustand: "missing" } });
    const hinweis = { key: "ordner:root-p2", bereich: "dateien", was: "x", id: "h1", seit: NOW - 154 * MIN, at: NOW, anzahl: 1 } as unknown as Hinweis;
    const thr = (at: number, ra = 60): Anfrage => ({ at, m: "GET", tpl: "/me/messages/delta", area: "mail", s: 429, ms: 10, thr: true, w: false, ra });
    const anfragen = [thr(NOW - 4 * 3600_000), thr(NOW - 4 * 3600_000 + 3 * MIN), thr(NOW - 16 * MIN, 28 * 60)];
    const angelegt = [
      { id: "a", name: "26-001 Neubau › 02 Planung", ablageId: "root-p1", at: NOW - 84 * MIN },
      { id: "b", name: "26-001 Neubau › 01 Vermessung", ablageId: "root-p1", at: NOW - 84 * MIN },
    ];
    const lena = bericht("aad-lena", { ablagen: [{ id: "main", art: "main", lokal: "anderes Konto", liest: "lokal" }] });
    const e = verlauf({ now: NOW, hinweise: [hinweis], anfragen, angelegt, ablagen: [main(), fehlt], team: team([lena]) });
    const text = (i: number) => e[i]!.teile.map((x) => (typeof x === "string" ? x : x.b)).join("") + (e[i]!.zusatz ? ` · ${e[i]!.zusatz}` : "");
    expect(e.map((x) => x.art)).toEqual(["team", "drossel", "angelegt", "fehlt", "drossel"]);
    expect(text(1)).toBe("Microsoft 365 drosselt Mail · bis 16:48");
    expect(e[1]!.vorbei).toBe(false);
    expect(text(2)).toBe("02 Planung, 01 Vermessung angelegt · 26-001 Neubau");
    expect(text(3)).toBe("Ordner fehlt: 26-002 Beispielweg 2");
    expect(text(4)).toBe("Microsoft 365 drosselte Mail · 4 min");
    expect(e[4]!.vorbei).toBe(true);
    expect(text(0)).toBe("Lena Muster: OneDrive mit anderem Konto");
  });
});
