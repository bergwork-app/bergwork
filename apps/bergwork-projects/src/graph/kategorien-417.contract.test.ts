// #417: Kategorien einer Mail. Outlook ersetzt die Liste beim Schreiben ganz; die App schreibt deshalb nur den eigenen Unterschied
// auf die frisch gelesene. Dazu die Messung, was das bei vielen Mails auf einmal kostet.
import { afterAll, describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { dumpableKv } from "./bestand-fixture";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());

const MAIL = /\/messages\/[^/?]+(\?|$)/;
type G = { id: string; categories: string[]; changeKey: string; isRead: boolean };
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
async function start(kategorien: string[] = ["Kunde"], now?: () => number) {
  const h = await harness({ kv: dumpableKv({}), now });
  const adresse = h.sync.status().account!.email;
  const g = h.mock.receive(adresse, { subject: "Kategorien 417", from: "kunde@extern.example", internetMessageId: "<kat-417@extern.example>" }) as unknown as G;
  Object.assign(g, { categories: kategorien });
  await h.pull();
  const id = h.store.getState().mails.find((m) => m.graph?.id === g.id)!.id;
  const mail = (): MailMessage => h.store.getState().mails.find((m) => m.id === id)!;
  const inOutlook = () => h.mock.mailbox(adresse).messages.get(mail().graph!.id) as unknown as G;
  const outlookAendert = (fn: (g: G) => void) => {
    fn(inOutlook());
    inOutlook().changeKey = `M-${Math.random()}`;
  };
  const aendern = (fn: (m: MailMessage) => void) => (d: State) => fn(d.mails.find((m) => m.id === id)!);
  const seit = h.mock.requests.length;
  const anfragen = (methode: string) => h.mock.requests.slice(seit).filter((r) => r.method === methode && r.path.includes(encodeURI(g.id)) && MAIL.test(r.path));
  expect(mail().categories ?? []).toEqual(kategorien);
  return { h, mail, inOutlook, outlookAendert, aendern, anfragen };
}

describe("Kategorien gleichzeitig geändert", () => {
  it("Regel in Outlook setzt eine, ich setze eine andere: beide stehen, auch in meinem Stand", async () => {
    const { h, mail, inOutlook, outlookAendert, aendern } = await start();
    outlookAendert((g) => g.categories.push("Rechnung"));
    await h.change(aendern((m) => void (m.categories = ["Kunde", "Wichtig"])));
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde", "Rechnung", "Wichtig"]);
    expect([...mail().categories!].sort()).toEqual(["Kunde", "Rechnung", "Wichtig"]);
  });

  it("dort eine entfernt, ich ergänze: Entferntes kommt nicht zurück; ich entferne die letzte: leer", async () => {
    const { h, mail, inOutlook, outlookAendert, aendern } = await start(["Kunde", "Alt"]);
    outlookAendert((g) => void (g.categories = ["Kunde"]));
    await h.change(aendern((m) => void m.categories!.push("Neu")));
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde", "Neu"]);
    expect(mail().categories).toEqual(["Kunde", "Neu"]);
    await h.change(aendern((m) => void delete m.categories));
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual([]);
    expect(mail().categories).toBeUndefined();
  });

  it("genau zwischen Lesen und Schreiben geändert (412): neu gelesen, beide stehen", async () => {
    const { h, inOutlook, outlookAendert, aendern } = await start();
    let einmal = true;
    h.mock.inject({ method: "PATCH", path: MAIL, status: 500, when: () => (einmal && ((einmal = false), outlookAendert((g) => g.categories.push("Dazwischen"))), false) });
    await h.change(aendern((m) => void m.categories!.push("Neu")));
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde", "Dazwischen", "Neu"]);
  });

  it("Outlook liefert nach dem eigenen Schreiben noch die vorige Fassung: nichts geht verloren", async () => {
    const { h, inOutlook, aendern } = await start();
    h.mock.lieferAlteFassung(MAIL, 0);
    await h.change(aendern((m) => void m.categories!.push("Eins")));
    h.mock.lieferAlteFassung(MAIL, 1);
    await h.change(aendern((m) => void m.categories!.push("Zwei")));
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde", "Eins", "Zwei"]);
  });

  it("If-Match immer abgelehnt: geht trotzdem genau einmal hinaus", async () => {
    let uhr = Date.now();
    const { h, inOutlook, aendern, anfragen } = await start(undefined, () => uhr);
    h.mock.inject({ method: "PATCH", path: MAIL, header: "if-match", status: 412, times: 50 });
    await h.change(aendern((m) => void m.categories!.push("Neu")));
    expect(inOutlook().categories).toEqual(["Kunde"]);
    uhr += 10 * 60_000 - 1;
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde"]);
    expect(h.sync.queue.ops.find((o) => o.kind === "mail.patch")?.data?.abgewiesen).toBeTruthy();
    uhr++;
    await abarbeiten(h);
    expect(inOutlook().categories).toEqual(["Kunde", "Neu"]);
    expect(anfragen("PATCH").filter((r) => r.status < 300)).toHaveLength(1);
  });

  it("nur gelesen/gekennzeichnet: keine zusätzliche Anfrage", async () => {
    const { h, inOutlook, aendern, anfragen } = await start();
    await h.change(aendern((m) => void (m.read = !m.read)));
    await abarbeiten(h);
    expect(anfragen("GET")).toEqual([]);
    expect(anfragen("PATCH")).toHaveLength(1);
    expect(inOutlook().categories).toEqual(["Kunde"]);
  });
});

it("200 Mails auf einmal: je Mail ein Lesen und ein Schreiben, nie zwei Anfragen zugleich", async () => {
  let offen = 0;
  let hoechstens = 0;
  const h = await harness({
    kv: dumpableKv({}),
    wrapFetch: (f) => async (url, init) => {
      if (!MAIL.test(String(url instanceof Request ? url.url : url))) return f(url, init);
      hoechstens = Math.max(hoechstens, (offen += 1));
      try {
        return await f(url, init);
      } finally {
        offen -= 1;
      }
    },
  });
  const adresse = h.sync.status().account!.email;
  const ids = new Set<string>();
  for (let i = 0; i < 200; i += 1) ids.add(h.mock.receive(adresse, { subject: `Viele ${i}`, from: "kunde@extern.example", internetMessageId: `<viele-${i}@extern.example>` }).id as string);
  await h.pull();
  const seit = h.mock.requests.length;
  hoechstens = 0;
  const t0 = Date.now();
  await h.change((d) => {
    for (const m of d.mails) if (m.graph && ids.has(m.graph.id)) m.categories = [...(m.categories ?? []), "Neu"];
  });
  await abarbeiten(h);
  const neu = h.mock.requests.slice(seit).filter((r) => MAIL.test(r.path));
  const zahl = (methode: string) => neu.filter((r) => r.method === methode).length;
  console.log(`Messung 200 Mails: GET ${zahl("GET")}, PATCH ${zahl("PATCH")}, höchstens ${hoechstens} zugleich, ${Date.now() - t0} ms ohne Netz`);
  expect({ get: zahl("GET"), patch: zahl("PATCH"), zugleich: hoechstens }).toEqual({ get: 200, patch: 200, zugleich: 1 });
});

it("eine Runde lang veraltete Kategorien: bei 412 warten, dann beide behalten", async () => {
  const { h, inOutlook, outlookAendert, aendern, anfragen } = await start();
  const alt = structuredClone(inOutlook());
  outlookAendert((g) => g.categories.push("Eins"));
  h.mock.inject({ method: "GET", path: MAIL, status: 200, times: 5, body: { categories: alt.categories, changeKey: alt.changeKey } });
  await h.change(aendern((m) => void m.categories!.push("Zwei")));
  expect(inOutlook().categories).toEqual(["Kunde", "Eins"]);
  expect(h.sync.queue.ops.find((o) => o.kind === "mail.patch")?.data?.abgewiesen).toBeTruthy();
  await abarbeiten(h);
  expect(inOutlook().categories).toEqual(["Kunde", "Eins", "Zwei"]);
  expect(anfragen("PATCH").filter((r) => r.status < 300)).toHaveLength(1);
});

it("eine andere abgelehnte Fassung beginnt die Frist von vorn", async () => {
  let uhr = Date.now();
  const { h, inOutlook, outlookAendert, aendern } = await start(undefined, () => uhr);
  h.mock.inject({ method: "PATCH", path: MAIL, header: "if-match", status: 412, times: 100 });
  await h.change(aendern((m) => void m.categories!.push("Neu")));
  uhr += 10 * 60_000;
  outlookAendert((g) => g.categories.push("Zusatz"));
  await abarbeiten(h);
  expect(inOutlook().categories).toEqual(["Kunde", "Zusatz"]);
  uhr += 10 * 60_000;
  await abarbeiten(h);
  expect(inOutlook().categories).toEqual(["Kunde", "Zusatz", "Neu"]);
});
