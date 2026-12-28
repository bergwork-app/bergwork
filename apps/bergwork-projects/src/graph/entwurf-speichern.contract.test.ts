// Entwurf speichern: nur, was in der App geändert wurde, auf den frisch gelesenen Stand. Bis 0.1.104 schrieb jedes Speichern Betreff,
// Text und alle Empfänger und löschte jeden Anhang, den die App nicht kannte.
import { afterAll, describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { type DraftInput, replyInput, saveDraft } from "../domain/mail-actions";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KUNDE = { name: "Kunde", email: "kunde@extern.example" };
const ZWEITE = "zweite@extern.example";
const MAIL = /\/messages\/[^/?]+(\?|$)/;
const datei = (id: string, text: string, name = "Plan.txt") => ({ id, name, mime: "text/plain", size: text.length, content: { type: "text" as const, text } });
const fremd = (text = "Fremd", name = "Fremd.txt") => ({ id: `att-${name}-${text}`, name, contentType: "text/plain", size: text.length, isInline: false, _content: btoa(text) });
const postfach = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const inhalte = (g: Json) => (g._attachments as Json[]).filter((a) => !a.isInline).map((a) => `${a.name}:${atob(a._content)}`).sort();
const adressen = (list: Json[] | undefined) => (list ?? []).map((a) => a.emailAddress.address).sort();
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const entwuerfe = (h: Harness) => ([...h.mock.mailbox(postfach(h.store.getState()).address).messages.values()] as Json[]).filter((m) => m.isDraft && adressen(m.toRecipients).includes(KUNDE.email));

/** wie Outlook im Web: eigener Aufruf derselben Person, der Abgleich bekommt ihn über das Delta */
async function dortAendern(h: Harness, id: string, body: Json) {
  const token = h.mock.issueToken(postfach(h.store.getState()).address);
  const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${id}`, { method: "PATCH", headers: { authorization: `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}

async function start(extra: Partial<DraftInput> = {}, vorher: (h: Harness) => void = () => {}, now?: () => number) {
  const h = await harness(now ? { now } : {});
  vorher(h);
  const box = postfach(h.store.getState());
  const input: DraftInput = { mailboxId: box.id, to: [KUNDE], cc: [], bcc: [], subject: "Angebot", body: "Guten Tag", attachments: [], ...extra };
  let id = "";
  await h.change((d) => void (id = saveDraft(d, input)));
  await abarbeiten(h);
  const mail = () => h.store.getState().mails.find((m) => m.id === id)!;
  const g = () => h.mock.mailbox(box.address).messages.get(mail().graph!.id) as Json;
  const inOutlook = (fn: (g: Json) => void) => {
    fn(g());
    g().changeKey = `X-${Math.random()}`;
  };
  const speichern = async (fn: (m: MailMessage) => void) => {
    await h.change((d) => fn(d.mails.find((m) => m.id === id)!));
    await abarbeiten(h);
  };
  h.mock.clearRequests();
  const patches = () => h.mock.requests.filter((r) => r.method === "PATCH" && MAIL.test(r.path)).map((r) => r.body as Json);
  return { h, mail, g, inOutlook, speichern, patches };
}

describe("gleichzeitig in Outlook geändert", () => {
  it("dort Text, Empfänger und Anhang, hier nur der Betreff: alles steht, auch in der App", async () => {
    const { h, mail, g, inOutlook, speichern, patches } = await start({ attachments: [datei("a1", "Eigen")] });
    inOutlook((m) => {
      m.body = { contentType: "html", content: "<p>Guten Tag, <b>ergänzt</b></p>" };
      m.ccRecipients = [{ emailAddress: { name: "Zweite", address: ZWEITE } }];
      m._attachments.push(fremd());
    });
    await speichern((m) => void (m.subject = "Neues Angebot"));
    expect(g()).toMatchObject({ subject: "Neues Angebot", body: { contentType: "html", content: "<p>Guten Tag, <b>ergänzt</b></p>" } });
    expect(adressen(g().ccRecipients)).toEqual([ZWEITE]);
    expect(inhalte(g())).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
    expect(Object.keys(patches()[0]!).filter((k) => k !== "singleValueExtendedProperties")).toEqual(["subject"]);
    expect(mail()).toMatchObject({ subject: "Neues Angebot", body: "Guten Tag, ergänzt" });
    expect(mail().cc.map((a) => a.email)).toEqual([ZWEITE]);
    expect(mail().attachments.map((a) => a.name).sort()).toEqual(["Fremd.txt", "Plan.txt"]);
    expect(entwuerfe(h)).toHaveLength(1);
  });

  it("dort ein Empfänger dazu, hier einer dazu und einer weg", async () => {
    const { mail, g, inOutlook, speichern } = await start({ to: [KUNDE, { name: "Alt", email: "alt@extern.example" }] });
    inOutlook((m) => m.toRecipients.push({ emailAddress: { address: ZWEITE } }));
    await speichern((m) => void (m.to = [KUNDE, { name: "Neu", email: "neu@extern.example" }]));
    expect(adressen(g().toRecipients)).toEqual([KUNDE.email, "neu@extern.example", ZWEITE]);
    expect(mail().to.map((a) => a.email).sort()).toEqual([KUNDE.email, "neu@extern.example", ZWEITE]);
  });

  it("eigener Anhang entfernt: nur er geht; der fremde mit gleichem Namen bleibt", async () => {
    const { g, inOutlook, speichern } = await start({ attachments: [datei("a1", "Gel")] });
    inOutlook((m) => m._attachments.push(fremd("Rot", "Plan.txt")));
    await speichern((m) => void (m.attachments = []));
    expect(inhalte(g())).toEqual(["Plan.txt:Rot"]);
  });

  it("Text auf beiden Seiten: Outlook bleibt unberührt, die eigene Fassung ist ein zweiter Entwurf in derselben Unterhaltung", async () => {
    const { h, mail, g, inOutlook, speichern } = await start();
    inOutlook((m) => (m.body = { contentType: "text", content: "Aus Outlook" }));
    await speichern((m) => void (m.body = "Von mir"));
    expect(g().body.content).toBe("Aus Outlook");
    expect(mail().body).toBe("Aus Outlook");
    const eigene = h.store.getState().mails.filter((m) => m.isDraft && m.body === "Von mir");
    expect(eigene).toHaveLength(1);
    expect(eigene[0]!.conversationId).toBe(mail().conversationId);
    expect(eigene[0]!.graph?.id).toBeTruthy();
    expect(entwuerfe(h).map((m) => m.body.content).sort()).toEqual(["Aus Outlook", "Von mir"]);
    expect(h.store.getState().graph?.notices?.map((n) => n.kind)).toContain("draft");
    await h.pull();
    expect(h.store.getState().mails.filter((m) => m.isDraft && ["Von mir", "Aus Outlook"].includes(m.body))).toHaveLength(2);
  });

  it("genau zwischen Lesen und Schreiben (412): neu gelesen, beides steht", async () => {
    const { h, g, inOutlook, speichern } = await start();
    let einmal = true;
    h.mock.inject({ method: "PATCH", path: MAIL, status: 500, when: () => (einmal && ((einmal = false), inOutlook((m) => (m.ccRecipients = [{ emailAddress: { address: ZWEITE } }]))), false) });
    await speichern((m) => void (m.subject = "Neu"));
    expect(g().subject).toBe("Neu");
    expect(adressen(g().ccRecipients)).toEqual([ZWEITE]);
  });

  it("dort schon gesendet: nichts überschrieben, kein neuer Entwurf der alten Fassung, meine bleibt als eigener", async () => {
    const { h, mail, g, inOutlook, speichern, patches } = await start();
    inOutlook((m) => (m.isDraft = false));
    await speichern((m) => void (m.body = "Weiter"));
    expect(patches().filter((b) => "body" in b)).toEqual([]);
    expect(g().body.content).toBe("Guten Tag");
    expect(mail().isDraft).toBeFalsy();
    expect(h.store.getState().mails.filter((m) => m.isDraft && m.body === "Weiter").map((m) => m.sendError?.text)).toEqual(["Schon in Outlook gesendet"]);
  });
});

describe("eigene Änderungen kurz hintereinander", () => {
  it.each([["Outlook liefert noch die vorige Fassung", 1], ["Exchange schreibt das HTML um", 0]] as const)("%s: kein falscher Konflikt, der letzte Stand steht", async (_n, alt) => {
    const { h, mail, g, speichern } = await start({ html: "<p>Eins</p>", body: "Eins" }, (h) => alt === 0 && h.mock.exchangeSchreibtUm());
    if (alt) h.mock.lieferAlteFassung(/\/messages\/[^/]+\?\$select=id,changeKey/, 0);
    for (const x of ["Zwei", "Drei", "Vier"]) {
      await speichern((m) => Object.assign(m, { html: `<p>${x}, und weiter</p>`, body: `${x}, und weiter` }));
      if (alt) h.mock.lieferAlteFassung(/\/messages\/[^/]+\?\$select=id,changeKey/, 1);
    }
    expect(g().body.content).toContain("Vier");
    expect(mail().html).toBe("<p>Vier, und weiter</p>");
    expect(entwuerfe(h)).toHaveLength(1);
    await h.pull();
    expect(mail().html).toBe("<p>Vier, und weiter</p>");
  });

  it("Antwort auf das Schreiben verloren, danach weitergeschrieben: ein Entwurf, der letzte Text", async () => {
    const { h, g, speichern } = await start();
    h.mock.inject({ method: "PATCH", path: MAIL, status: 504, after: true });
    await speichern((m) => void (m.body = "Zwei"));
    await speichern((m) => void (m.body = "Drei"));
    expect(g().body.content).toBe("Drei");
    expect(entwuerfe(h)).toHaveLength(1);
  });
});

describe("Abgleich", () => {
  it("formatierter Entwurf, Text in Outlook geändert: die App zeigt die Outlook-Fassung, die alte formatierte geht nicht mehr hinaus", async () => {
    const { h, mail, g, speichern } = await start({ html: "<p>Alt</p>", body: "Alt" });
    await dortAendern(h, g().id, { body: { contentType: "html", content: "<p>Neu aus <i>Outlook</i></p>" } });
    await h.pull();
    expect(mail()).toMatchObject({ body: "Neu aus Outlook" });
    expect(mail().html).toBeUndefined();
    await speichern((m) => void (m.subject = "Anders"));
    expect(g().body.content).toBe("<p>Neu aus <i>Outlook</i></p>");
  });
});

it("Weiterleitung mit eingebettetem Bild: gespeichert, erneut gespeichert – Bild und Verlauf bleiben, der entfernte Anhang fehlt", async () => {
  const h = await harness();
  const box = postfach(h.store.getState());
  const msg = h.mock.receive(box.address, { subject: "Mit Bild", from: "wer@extern.example" }) as Json;
  Object.assign(msg, { hasAttachments: true, body: { contentType: "html", content: '<p>Siehe Foto</p><p><img src="cid:foto@01"></p>' } });
  msg._attachments.push({ ...fremd("JPG", "foto.jpg"), contentType: "image/jpeg", isInline: true, contentId: "foto@01" }, fremd("A", "A.txt"), fremd("B", "B.txt"));
  await h.pull();
  const s = h.store.getState();
  const fwd = { ...replyInput(s, s.mails.find((m) => m.graph?.id === msg.id)!, "forward"), to: [KUNDE], html: "<p>Zur Info</p>", quoted: true };
  let id = "";
  await h.change((d) => void (id = saveDraft(d, { ...fwd, attachments: fwd.attachments.filter((a) => a.name !== "B.txt") })));
  await abarbeiten(h);
  await h.change((d) => void Object.assign(d.mails.find((m) => m.id === id)!, { html: "<p>Zur Info, neu</p>", body: "Zur Info, neu" }));
  await abarbeiten(h);
  expect(entwuerfe(h)).toHaveLength(1);
  const g = entwuerfe(h)[0]!;
  expect(inhalte(g)).toEqual(["A.txt:A"]);
  expect(g._attachments.filter((a: Json) => a.isInline)).toHaveLength(1);
  expect(g.body.content).toContain("Zur Info, neu");
  expect(g.body.content.split("Siehe Foto")).toHaveLength(2);
});

it("Entwurf ohne gemerkten Outlook-Stand: Speichern löscht nichts", async () => {
  const { h, mail, g, inOutlook, speichern } = await start({ attachments: [datei("a1", "Eigen")] });
  h.store.applyExternal((d) => void delete d.mails.find((m) => m.id === mail().id)!.graph!.entwurf);
  inOutlook((m) => (m._attachments.push(fremd()), (m.ccRecipients = [{ emailAddress: { address: ZWEITE } }])));
  await speichern((m) => Object.assign(m, { subject: "Neu", attachments: [] }));
  expect(inhalte(g())).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
  expect(adressen(g().ccRecipients)).toEqual([ZWEITE]);
  expect(g().subject).toBe("Neu");
});

it("Kennung dauerhaft abgelehnt (412): wartet, geht nach 10 Minuten einmal ohne If-Match hinaus", async () => {
  let t = Date.now();
  const { h, mail, g, speichern } = await start({}, () => {}, () => t);
  h.mock.inject({ method: "PATCH", path: MAIL, header: "if-match", status: 412, times: 500 });
  await speichern((m) => void (m.subject = "Neu"));
  expect(g().subject).toBe("Angebot");
  expect(h.sync.queue.ops.map((o) => o.kind)).toEqual(["mail.draft"]);
  t += 10 * 60_000;
  await abarbeiten(h);
  expect(g().subject).toBe("Neu");
  expect(h.sync.queue.size).toBe(0);
  expect(mail().subject).toBe("Neu");
});
