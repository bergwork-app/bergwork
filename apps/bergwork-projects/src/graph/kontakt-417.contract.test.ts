// #417: Kontakt ändern. Bis 0.1.104 schrieb jede Änderung alle Felder, samt `mobilePhone: null` und `homePhones: []`: Schon eine
// neue Stelle schob Handy- und Privatnummern in Outlook zu den geschäftlichen, setzte Land und Bundesland zurück und überschrieb,
// was dort inzwischen geändert war. Jetzt gehen nur geänderte Felder hinaus, Listen als eigener Unterschied.
import { afterAll, describe, expect, it } from "vitest";
import type { Contact, State } from "../domain/types";
import { dumpableKv } from "./bestand-fixture";
import { dumpRequests, harness, type Harness } from "./testing";
import { PROP_PROJECT } from "./util";
import { noticeText } from "../shell/AccountBanner";
import { recentLog } from "../platform/applog";

afterAll(() => dumpRequests());

const C = "c-417";
const KONTAKT = /\/contacts\/[^/?]+(\?|$)/;
type G = Record<string, unknown> & {
  id: string;
  changeKey: string;
  businessPhones: string[];
  mobilePhone: string | null;
  homePhones: string[];
  emailAddresses: { name?: string; address: string }[];
  businessAddress: Record<string, string>;
  singleValueExtendedProperties?: { id: string; value: string }[];
};
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const kontakt = (h: Harness): Contact => h.store.getState().contacts.find((c) => c.id === C)!;
const kaesten = (h: Harness) => [...h.mock.tenant.mailboxes.values()].map((m) => m.contacts as unknown as Map<string, G>);
const inOutlook = (h: Harness, id = kontakt(h).graph!.id) => kaesten(h).find((m) => m.has(id))!.get(id)!;
const outlookAendert = (h: Harness, fn: (g: G) => void) => {
  const g = inOutlook(h);
  fn(g);
  g.changeKey = `K-${Math.random()}`;
};
const aendern = (fn: (c: Contact, d: State) => void) => (d: State) => fn(d.contacts.find((c) => c.id === C)!, d);
const projekt = (g: G) => g.singleValueExtendedProperties?.find((p) => p.id.toLowerCase() === PROP_PROJECT.toLowerCase())?.value ?? "";
function mitlesen(h: Harness) {
  const koerper: Record<string, unknown>[] = [];
  h.mock.inject({ method: "PATCH", path: KONTAKT, status: 500, when: (b) => (koerper.push(b as Record<string, unknown>), false) });
  return koerper;
}

/** Kontakt, den jemand in Outlook gepflegt hat: Nummern jeder Art, eigene Anzeigenamen, volle Adresse */
async function start(eigen = true, now?: () => number) {
  const h = await harness({ kv: dumpableKv({}), now });
  await h.change((d) => void d.contacts.push({ id: C, name: "Kim Muster", emails: ["kim@muster.example"], phones: ["030 1000"], status: "confirmed", projectIds: [], source: "manual", createdAt: new Date().toISOString(), ...(eigen ? { ownerId: d.me } : {}) }));
  await abarbeiten(h);
  outlookAendert(h, (g) => {
    g.displayName = "Dr. Kim Anna von Muster";
    g.givenName = "Kim Anna";
    g.surname = "von Muster";
    g.jobTitle = "Leitung";
    g.companyName = "Muster GmbH";
    g.businessPhones = ["030 1000"];
    g.mobilePhone = "0171 2000";
    g.homePhones = ["030 3000"];
    g.emailAddresses = [{ name: "Kim (Büro)", address: "kim@muster.example" }];
    g.businessAddress = { street: "Weg 1", postalCode: "10115", city: "Berlin", state: "Berlin", countryOrRegion: "Deutschland" };
  });
  await h.pull();
  expect(kontakt(h).phones).toEqual(["030 1000", "0171 2000", "030 3000"]);
  return h;
}
const nummern = (g: G) => ({ geschaeftlich: g.businessPhones, handy: g.mobilePhone, privat: g.homePhones });

describe("ohne gleichzeitige Änderung", () => {
  it.each([["eigener Kontakt", true], ["Kontakt im gemeinsamen Postfach", false]])("nur die Stelle geändert: sonst bleibt alles (%s)", async (_, eigen) => {
    const h = await start(eigen);
    const vorher = structuredClone(inOutlook(h));
    const koerper = mitlesen(h);
    await h.change(aendern((c) => void (c.jobTitle = "Geschäftsführung")));
    await abarbeiten(h);
    const { changeKey: _a, jobTitle, singleValueExtendedProperties: _p, ...rest } = inOutlook(h);
    const { changeKey: _b, jobTitle: _alt, singleValueExtendedProperties: _q, ...restVorher } = vorher;
    void [_a, _b, _alt, _p, _q];
    expect(jobTitle).toBe("Geschäftsführung");
    expect(rest).toEqual(restVorher);
    expect(Object.keys(koerper[0]!).filter((k) => k !== "singleValueExtendedProperties")).toEqual(["jobTitle", "displayName"]);
    expect(koerper[0]!.displayName).toBe(vorher.displayName);
  });

  it("Anzeigename aus der aktuellen Antwort bleibt erhalten, auch wenn ihn jemand in Outlook geändert hat", async () => {
    const h = await start();
    const koerper = mitlesen(h);
    outlookAendert(h, (g) => { g.displayName = "Planung – Team Nord"; });
    await h.change(aendern((c) => { c.jobTitle = "Entwurf"; }));
    await abarbeiten(h);
    expect(koerper).toHaveLength(1);
    expect(koerper[0]).toMatchObject({ displayName: "Planung – Team Nord", jobTitle: "Entwurf" });
    expect(inOutlook(h)).toMatchObject({ displayName: "Planung – Team Nord", givenName: "Kim Anna", surname: "von Muster" });
  });

  it("neue Nummer: geschäftlich dazu; Handy entfernt: nur das Handy; Privatnummer entfernt: nur sie", async () => {
    const h = await start();
    await h.change(aendern((c) => void c.phones.push("030 4000")));
    await abarbeiten(h);
    expect(nummern(inOutlook(h))).toEqual({ geschaeftlich: ["030 1000", "030 4000"], handy: "0171 2000", privat: ["030 3000"] });
    await h.change(aendern((c) => void (c.phones = c.phones.filter((p) => p !== "0171 2000"))));
    await abarbeiten(h);
    expect(nummern(inOutlook(h))).toEqual({ geschaeftlich: ["030 1000", "030 4000"], handy: null, privat: ["030 3000"] });
    await h.change(aendern((c) => void (c.phones = c.phones.filter((p) => p !== "030 3000"))));
    await abarbeiten(h);
    expect(nummern(inOutlook(h))).toEqual({ geschaeftlich: ["030 1000", "030 4000"], handy: null, privat: [] });
  });

  it("Handynummer nur anders geschrieben: bleibt das Handy", async () => {
    const h = await start();
    await h.change(aendern((c) => void (c.phones = ["030 1000", "0171/2000", "030 3000"])));
    await abarbeiten(h);
    expect(nummern(inOutlook(h))).toEqual({ geschaeftlich: ["030 1000"], handy: "0171/2000", privat: ["030 3000"] });
  });

  it("Mailadresse dazu: der vorhandene Anzeigename bleibt; erste ersetzt: die neue steht an ihrer Stelle", async () => {
    const h = await start();
    await h.change(aendern((c) => void c.emails.push("zweite@muster.example")));
    await abarbeiten(h);
    expect(inOutlook(h).emailAddresses[0]).toEqual({ name: "Kim (Büro)", address: "kim@muster.example" });
    expect(inOutlook(h).emailAddresses.map((e) => e.address)).toEqual(["kim@muster.example", "zweite@muster.example"]);
    await h.change(aendern((c) => void (c.emails = ["neu@muster.example", "zweite@muster.example"])));
    await abarbeiten(h);
    expect(inOutlook(h).emailAddresses.map((e) => e.address)).toEqual(["neu@muster.example", "zweite@muster.example"]);
  });

  it("Name geändert: Vor- und Nachname neu; Adresse geändert: Land und Bundesland bleiben; Adresse gelöscht: ganz leer", async () => {
    const h = await start();
    await h.change(aendern((c) => void (c.name = "Kim Beispiel")));
    await abarbeiten(h);
    expect(inOutlook(h)).toMatchObject({ displayName: "Kim Beispiel", givenName: "Kim", surname: "Beispiel" });
    await h.change(aendern((c) => void (c.address = "Allee 2, 10117 Berlin")));
    await abarbeiten(h);
    expect(inOutlook(h).businessAddress).toEqual({ street: "Allee 2", postalCode: "10117", city: "Berlin", state: "Berlin", countryOrRegion: "Deutschland" });
    await h.change(aendern((c) => void delete c.address));
    await abarbeiten(h);
    expect(Object.values(inOutlook(h).businessAddress).filter(Boolean)).toEqual([]);
  });
});

describe("gleichzeitig in Outlook geändert", () => {
  it("dort die Telefonnummer, hier die Stelle: beides steht", async () => {
    const h = await start();
    outlookAendert(h, (g) => void (g.businessPhones = ["030 9999"]));
    await h.change(aendern((c) => void (c.jobTitle = "Geschäftsführung")));
    await abarbeiten(h);
    expect(inOutlook(h)).toMatchObject({ jobTitle: "Geschäftsführung", businessPhones: ["030 9999"], mobilePhone: "0171 2000" });
  });

  it("beide ergänzen eine Nummer, beide eine Adresse: alle stehen, auch in meinem Stand", async () => {
    const h = await start();
    outlookAendert(h, (g) => {
      g.businessPhones = [...g.businessPhones, "030 5555"];
      g.emailAddresses = [...g.emailAddresses, { name: "Zentrale", address: "zentrale@muster.example" }];
    });
    await h.change(aendern((c) => {
      c.phones.push("030 4000");
      c.emails.push("privat@muster.example");
    }));
    await abarbeiten(h);
    expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 5555", "030 4000"]);
    expect(inOutlook(h).emailAddresses.map((e) => e.address)).toEqual(["kim@muster.example", "zentrale@muster.example", "privat@muster.example"]);
    expect(kontakt(h).phones).toEqual(expect.arrayContaining(["030 5555", "030 4000", "0171 2000"]));
    expect(kontakt(h).emails).toEqual(expect.arrayContaining(["zentrale@muster.example", "privat@muster.example"]));
  });

  it("beide dieselbe Stelle: Outlook gilt, sichtbar als Konflikt; die übrige Änderung kommt an", async () => {
    const h = await start();
    outlookAendert(h, (g) => void (g.jobTitle = "Stelle aus Outlook"));
    await h.change(aendern((c) => {
      c.jobTitle = "Meine Stelle";
      c.phones.push("030 4000");
    }));
    await abarbeiten(h);
    expect(inOutlook(h).jobTitle).toBe("Stelle aus Outlook");
    expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 4000"]);
    expect(kontakt(h).graph?.conflict).toBeTruthy();
    expect(kontakt(h).jobTitle).toBe("Stelle aus Outlook");
  });

  it("Kollege ordnet den gemeinsamen Kontakt Projekt A zu, ich Projekt B: beide Zuordnungen stehen", async () => {
    const h = await start(false);
    const [a, b] = h.store.getState().projects.map((p) => p.id);
    outlookAendert(h, (g) => void (g.singleValueExtendedProperties = [...(g.singleValueExtendedProperties ?? []).filter((p) => p.id.toLowerCase() !== PROP_PROJECT.toLowerCase()), { id: PROP_PROJECT, value: a! }]));
    await h.change(aendern((c) => void c.projectIds.push(b!)));
    await abarbeiten(h);
    expect(projekt(inOutlook(h)).split(",").sort()).toEqual([a, b].sort());
    expect([...kontakt(h).projectIds].sort()).toEqual([a, b].sort());
  });

  it("genau zwischen Lesen und Schreiben (412): neu gelesen, beide Nummern stehen", async () => {
    const h = await start();
    let einmal = true;
    h.mock.inject({
      method: "PATCH",
      path: KONTAKT,
      status: 500,
      when: () => {
        if (einmal) outlookAendert(h, (g) => void (g.businessPhones = [...g.businessPhones, "030 5555"]));
        return (einmal = false);
      },
    });
    await h.change(aendern((c) => void c.phones.push("030 4000")));
    await abarbeiten(h);
    expect(einmal).toBe(false);
    expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 5555", "030 4000"]);
  });
});

describe("eine Nummer ersetzt", () => {
  const nummern = (h: Harness): { businessPhones: string[]; mobilePhone: string | null; homePhones: string[] } => (({ businessPhones, mobilePhone, homePhones }) => ({ businessPhones, mobilePhone, homePhones }))(inOutlook(h));
  it.each([
    ["Handy geändert: bleibt Handy", (p: string[]) => p.map((n) => (n === "0171 2000" ? "0172 9000" : n)), { businessPhones: ["030 1000"], mobilePhone: "0172 9000", homePhones: ["030 3000"] }],
    ["Privatnummer geändert: bleibt privat", (p: string[]) => p.map((n) => (n === "030 3000" ? "030 9000" : n)), { businessPhones: ["030 1000"], mobilePhone: "0171 2000", homePhones: ["030 9000"] }],
    ["Handy gelöscht, am Ende eine ergänzt: die neue ist geschäftlich", (p: string[]) => [...p.filter((n) => n !== "0171 2000"), "030 9000"], { businessPhones: ["030 1000", "030 9000"], mobilePhone: null, homePhones: ["030 3000"] }],
    ["zwei ersetzt: beide neuen geschäftlich", (p: string[]) => p.map((n) => ({ "0171 2000": "0172 9000", "030 3000": "030 9000" })[n] ?? n), { businessPhones: ["030 1000", "0172 9000", "030 9000"], mobilePhone: null, homePhones: [] }],
  ] as const)("%s", async (_name, fn, soll) => {
    const h = await start();
    await h.change(aendern((c) => void (c.phones = fn([...c.phones]))));
    await abarbeiten(h);
    expect(nummern(h)).toEqual(soll);
    expect([...kontakt(h).phones].sort()).toEqual([...soll.businessPhones, ...(soll.mobilePhone ? [soll.mobilePhone] : []), ...soll.homePhones].sort());
  });

  it("ich ersetze das Handy, in Outlook wurde es gelöscht: die neue geht nicht verloren", async () => {
    const h = await start();
    outlookAendert(h, (g) => void (g.mobilePhone = null));
    await h.change(aendern((c) => void (c.phones = c.phones.map((n) => (n === "0171 2000" ? "0172 9000" : n)))));
    await abarbeiten(h);
    expect(nummern(h)).toEqual({ businessPhones: ["030 1000", "0172 9000"], mobilePhone: null, homePhones: ["030 3000"] });
  });
});

it("Konflikt: meine Eingabe bleibt vollständig lesbar und kopierbar, zwei Kontakte sammeln sich, im Protokoll steht kein Wert", async () => {
  const h = await start();
  const lang = `Zeile 1\n${"sehr lang ".repeat(60)}Ende`;
  outlookAendert(h, (g) => Object.assign(g, { personalNotes: "Aus Outlook", jobTitle: "Stelle aus Outlook" }));
  await h.change(aendern((c) => Object.assign(c, { notes: lang, jobTitle: "Geheime Stelle" })));
  await abarbeiten(h);
  const hinweis = () => (h.store.getState().graph!.notices ?? []).filter((n) => n.kind === "contact");
  expect(hinweis()).toHaveLength(1);
  expect(hinweis()[0]!.detail).toContain(lang);
  expect(hinweis()[0]!.detail).toContain("Position: Geheime Stelle");
  const text = noticeText(hinweis()[0]!);
  expect(text).toMatch(/Position, Notizen/);
  expect(text).not.toContain("Geheime Stelle");
  outlookAendert(h, (g) => void (g.jobTitle = "Noch eine aus Outlook"));
  await h.change(aendern((c) => void (c.jobTitle = "Zweite Eingabe")));
  await abarbeiten(h);
  expect(hinweis()).toHaveLength(1);
  expect(hinweis()[0]!.detail).toMatch(/Geheime Stelle[\s\S]*Zweite Eingabe/);
  const protokoll = JSON.stringify([recentLog(), h.store.getState().sync]);
  expect(protokoll).not.toMatch(/Geheime Stelle|Zweite Eingabe|sehr lang/);
});

describe("Exchange schreibt nach: Zeilenenden, Leerraum und eine neue Fassung", () => {
  const nachschreiben = (h: Harness, fn: (g: G) => void) => outlookAendert(h, fn);
  it.each([
    ["Notizen", "notes", "Zeile 1\nZeile 2", "Zeile 1\nZeile 2\nZeile 3", (g: G): void => void (g.personalNotes = `${String(g.personalNotes).replace(/\n/g, " \r\n")}\r\n`)],
    ["Name", "name", "Kim  Muster ", "Kim Neu", (g: G): void => void (g.displayName = "Kim Muster")],
    ["Anschrift", "address", "Allee 2,12345  Musterstadt", "Allee 3, 12345 Musterstadt", (g: G): void => void (g.businessAddress = { ...g.businessAddress, street: "Allee 2", city: "Musterstadt" })],
  ] as const)("%s zweimal geändert vor dem nächsten Abgleich: kein falscher Konflikt, die zweite Fassung steht", async (_name, feld, erst, dann, exchange) => {
    const h = await start();
    await h.change(aendern((c) => void (c[feld] = erst)));
    await abarbeiten(h);
    nachschreiben(h, exchange);
    await h.change(aendern((c) => void (c[feld] = dann)));
    await abarbeiten(h);
    const g = inOutlook(h);
    const steht = { notes: g.personalNotes, name: g.displayName, address: `${g.businessAddress.street}, ${g.businessAddress.postalCode} ${g.businessAddress.city}` }[feld];
    expect(steht).toBe(dann);
    expect(kontakt(h)[feld]).toBe(dann);
    expect(kontakt(h).graph?.conflict ?? null).toBeNull();
  });

  it("Notizen in Outlook wirklich anders: weiter ein Konflikt, Outlook gilt", async () => {
    const h = await start();
    await h.change(aendern((c) => void (c.notes = "Zeile 1\nZeile 2")));
    await abarbeiten(h);
    nachschreiben(h, (g) => void (g.personalNotes = "Zeile 1\r\nAus Outlook"));
    await h.change(aendern((c) => void (c.notes = "Zeile 1\nVon mir")));
    await abarbeiten(h);
    expect(inOutlook(h).personalNotes).toBe("Zeile 1\r\nAus Outlook");
    expect(kontakt(h).graph?.conflict).toBeTruthy();
  });
});

describe("Lesen und Wiederholen", () => {
  it("Outlook liefert kurz nach dem eigenen Schreiben noch die vorige Fassung: nichts geht verloren, kein Konflikt", async () => {
    const h = await start();
    h.mock.lieferAlteFassung(KONTAKT, 0);
    await h.change(aendern((c) => {
      c.phones.push("030 4000");
      c.jobTitle = "Zuerst";
    }));
    h.mock.lieferAlteFassung(KONTAKT, 2);
    await h.change(aendern((c) => {
      c.phones.push("030 5000");
      c.jobTitle = "Dann";
    }));
    await abarbeiten(h);
    expect(inOutlook(h)).toMatchObject({ businessPhones: ["030 1000", "030 4000", "030 5000"], jobTitle: "Dann", mobilePhone: "0171 2000" });
    expect(kontakt(h).graph?.conflict ?? null).toBeNull();
  });

  it("der Dienst nimmt unsere Fassung nie an (If-Match immer 412): die Änderung geht trotzdem genau einmal hinaus", async () => {
    let uhr = Date.now();
    const h = await start(false, () => uhr);
    h.mock.inject({ method: "PATCH", path: KONTAKT, header: "if-match", status: 412, times: 50 });
    const vorher = h.mock.requests.length;
    await h.change(aendern((c) => void c.phones.push("030 4000")));
    expect(inOutlook(h).businessPhones).toEqual(["030 1000"]);
    uhr += 10 * 60_000 - 1;
    await abarbeiten(h);
    expect(inOutlook(h).businessPhones).toEqual(["030 1000"]);
    expect(h.sync.queue.ops.find((o) => o.kind === "contact.patch")?.data?.abgewiesen).toBeTruthy();
    uhr++;
    await abarbeiten(h);
    expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 4000"]);
    expect(h.mock.requests.slice(vorher).filter((r) => r.method === "PATCH" && KONTAKT.test(r.path) && r.status < 300)).toHaveLength(1);
    expect(kontakt(h).graph?.conflict ?? null).toBeNull();
  });

  it("Lesen scheitert: nichts geschrieben, später genau einmal", async () => {
    const h = await start();
    const koerper = mitlesen(h);
    h.mock.inject({ method: "GET", path: KONTAKT, status: 0, times: 50 });
    h.store.mutate("Test", aendern((c) => void c.phones.push("030 4000")));
    await h.sync.flush();
    expect(koerper).toEqual([]);
    h.mock.clearInjections();
    await abarbeiten(h);
    expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 4000"]);
  });

  it("Kennung veraltet (404): über die berg:work-ID gefunden, dort zusammengeführt", async () => {
    const h = await start();
    const alt = kontakt(h).graph!.id;
    const kasten = kaesten(h).find((m) => m.has(alt))!;
    const g = kasten.get(alt)!;
    kasten.delete(alt);
    kasten.set("AAMkAD-con-umgezogen", { ...g, id: "AAMkAD-con-umgezogen", businessPhones: ["030 1000", "030 5555"] });
    h.store.mutate("Test", aendern((c) => void c.phones.push("030 4000")));
    await h.sync.flush();
    await abarbeiten(h);
    expect(inOutlook(h, "AAMkAD-con-umgezogen")).toMatchObject({ businessPhones: ["030 1000", "030 5555", "030 4000"], mobilePhone: "0171 2000" });
  });

  it("Auftrag aus einer früheren Fassung ohne Stand von vorher: entfernt keine Nummer", async () => {
    const h = await start();
    h.mock.inject({ path: KONTAKT, status: 0, times: 50 });
    h.store.mutate("Test", aendern((c) => void (c.phones = ["030 1000", "030 4000"])));
    await h.sync.flush();
    delete h.sync.queue.ops.find((o) => o.kind === "contact.patch")!.base;
    h.mock.clearInjections();
    await abarbeiten(h);
    expect(nummern(inOutlook(h))).toEqual({ geschaeftlich: ["030 1000", "030 4000"], handy: "0171 2000", privat: ["030 3000"] });
  });

  it("Anlegen, Antwort verloren, danach weiterbearbeitet: ein Kontakt, meine spätere Änderung kommt an", async () => {
    const h = await harness({ kv: dumpableKv({}) });
    h.mock.inject({ method: "POST", path: /\/contacts$/, status: 0, after: true });
    h.store.mutate("Test", (d) => void d.contacts.push({ id: C, name: "Kim Muster", emails: ["kim@muster.example"], phones: ["030 1000"], status: "confirmed", projectIds: [], source: "manual", createdAt: new Date().toISOString(), ownerId: d.me }));
    await h.sync.flush();
    h.store.mutate("Test", aendern((c) => {
      c.jobTitle = "Später ergänzt";
      c.phones.push("030 4000");
    }));
    await h.sync.flush();
    await abarbeiten(h);
    await h.pull();
    const da = kaesten(h).flatMap((m) => [...m.values()]).filter((g) => g.displayName === "Kim Muster");
    expect(da).toHaveLength(1);
    expect(da[0]).toMatchObject({ jobTitle: "Später ergänzt", businessPhones: ["030 1000", "030 4000"] });
    expect(kontakt(h)).toMatchObject({ jobTitle: "Später ergänzt", phones: ["030 1000", "030 4000"] });
  });
});

it("eine Runde lang veraltete Telefonnummern: bei 412 warten, dann beide behalten", async () => {
  const h = await start();
  const alt = structuredClone(inOutlook(h));
  outlookAendert(h, (g) => g.businessPhones.push("030 4000"));
  h.mock.inject({ method: "GET", path: KONTAKT, status: 200, times: 5, body: alt });
  await h.change(aendern((c) => void c.phones.push("030 5000")));
  expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 4000"]);
  expect(h.sync.queue.ops.find((o) => o.kind === "contact.patch")?.data?.abgewiesen).toBeTruthy();
  await abarbeiten(h);
  expect(inOutlook(h).businessPhones).toEqual(["030 1000", "030 4000", "030 5000"]);
});
