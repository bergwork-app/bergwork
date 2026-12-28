// Senden hält an, wenn im Outlook-Entwurf etwas anderes steht, als die App zeigt. Bis 0.1.104 löschte die App dabei jeden fremden
// Anhang, überschrieb Text und Empfänger und sendete ohne Rückfrage.
import { afterAll, describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { type DraftInput, replyInput, saveDraft, sendMail } from "../domain/mail-actions";
import { noticeFeed } from "../domain/notices";
import { noticeText } from "../shell/AccountBanner";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KUNDE = { name: "Kunde", email: "kunde@extern.example" };
const ZWEITE = "zweite@extern.example";
const datei = (id: string, text: string, name = "Plan.txt") => ({ id, name, mime: "text/plain", size: text.length, content: { type: "text" as const, text } });
const fremd = (text = "Fremd", name = "Fremd.txt", id = `att-fremd-${name}-${text}`) => ({ id, name, contentType: "text/plain", size: text.length, isInline: false, _content: btoa(text) });
const postfach = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const sendungen = (h: Harness) => h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path)).length;
const inhalte = (g: Json) => (g._attachments as Json[]).filter((a) => !a.isInline).map((a) => `${a.name}:${atob(a._content)}`).sort();
const gesendet = (h: Harness) => [...h.mock.mailbox(postfach(h.store.getState()).address).messages.values()].filter((m: Json) => !m.isDraft && (m.toRecipients ?? []).some((r: Json) => r.emailAddress.address === KUNDE.email)) as Json[];
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

/** gespeicherter Entwurf; `inOutlook` ändert ihn dort wie eine andere Sitzung */
async function start(extra: Partial<DraftInput> = {}, options: Parameters<typeof harness>[0] = {}, vorher: (h: Harness) => void = () => {}) {
  const h = await harness(options);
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
  const senden = async (aenderung: Partial<DraftInput> = {}) => {
    const m = mail();
    await h.change((d) => void sendMail(d, { id, mailboxId: m.mailboxId, to: m.to, cc: m.cc, bcc: m.bcc ?? [], subject: m.subject, body: m.body, html: m.html, quoted: m.quoted, attachments: m.attachments, conversationId: m.conversationId, inReplyTo: m.inReplyTo, ...aenderung }));
    await abarbeiten(h);
  };
  expect(g().isDraft).toBe(true);
  h.mock.clearRequests();
  return { h, mail, g, inOutlook, senden, box };
}
const angehalten = (h: Harness, m: MailMessage, was: string) => {
  expect(sendungen(h)).toBe(0);
  expect(m.isDraft).toBe(true);
  expect(m.sendError).toMatchObject({ text: `In Outlook geändert: ${was}`, pruefen: true });
  expect(h.sync.queue.size).toBe(0);
};

describe("in Outlook geändert, danach in der App gesendet", () => {
  it("Anhang dazu: nicht gesendet, nichts gelöscht, er steht in der Mail; danach geht genau das Gezeigte hinaus", async () => {
    const { h, mail, g, inOutlook, senden } = await start({ attachments: [datei("a1", "Eigen")] });
    inOutlook((m) => m._attachments.push(fremd()));
    await senden();
    angehalten(h, mail(), "Anhänge");
    expect(inhalte(g())).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
    expect(mail().attachments.map((a) => a.name).sort()).toEqual(["Fremd.txt", "Plan.txt"]);
    await senden();
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
  });

  it("den fremden Anhang danach bewusst entfernt: er geht nicht mit", async () => {
    const { h, mail, inOutlook, senden } = await start({ attachments: [datei("a1", "Eigen")] });
    inOutlook((m) => m._attachments.push(fremd()));
    await senden();
    await senden({ attachments: mail().attachments.filter((a) => a.name !== "Fremd.txt") });
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Plan.txt:Eigen"]);
  });

  it.each([
    ["An", "toRecipients", "to"],
    ["Cc", "ccRecipients", "cc"],
    ["Bcc", "bccRecipients", "bcc"],
  ] as const)("Empfänger dazu (%s): angehalten, er steht in der Mail", async (_n, dort, hier) => {
    const { h, mail, inOutlook, senden } = await start();
    inOutlook((m) => (m[dort] = [...(m[dort] ?? []), { emailAddress: { name: "Zweite", address: ZWEITE } }]));
    await senden();
    angehalten(h, mail(), "Empfänger");
    expect(mail()[hier]!.map((a) => a.email)).toContain(ZWEITE);
    await senden();
    expect(sendungen(h)).toBe(1);
    expect(gesendet(h)[0]![dort].map((a: Json) => a.emailAddress.address)).toContain(ZWEITE);
  });

  it("Text und Betreff dort, hier nichts: angehalten, die App zeigt die Outlook-Fassung und sendet dann sie", async () => {
    const { h, mail, inOutlook, senden } = await start();
    inOutlook((m) => Object.assign(m, { subject: "Neues Angebot", body: { contentType: "html", content: "<p>Guten Tag, <b>neu</b></p>" } }));
    await senden();
    angehalten(h, mail(), "Betreff, Text");
    expect(mail()).toMatchObject({ subject: "Neues Angebot", body: "Guten Tag, neu" });
    await senden();
    expect(sendungen(h)).toBe(1);
    expect(gesendet(h)[0]!.subject).toBe("Neues Angebot");
  });

  it("Text auf beiden Seiten: beide Fassungen bleiben, keine geht von selbst; danach geht nur die gesendete hinaus", async () => {
    const { h, mail, g, inOutlook, senden } = await start();
    inOutlook((m) => (m.body = { contentType: "text", content: "Aus Outlook" }));
    await senden({ body: "Von mir", subject: "Angebot" });
    expect(sendungen(h)).toBe(0);
    expect(g().body.content).toBe("Aus Outlook");
    expect(mail()).toMatchObject({ isDraft: true, body: "Aus Outlook" });
    expect(mail().sendError).toBeUndefined();
    const eigene = h.store.getState().mails.filter((m) => m.isDraft && m.body === "Von mir");
    expect(eigene).toHaveLength(1);
    expect(eigene[0]!.id).not.toBe(mail().id);
    expect(eigene[0]!.conversationId).toBe(mail().conversationId);
    expect(eigene[0]!.sendError?.text).toBe("In Outlook geändert: Text");
    expect(noticeText(h.store.getState().graph!.notices!.find((n) => n.kind === "draft")!)).toBe("In Outlook geändert, deine Fassung ist ein eigener Entwurf: Angebot");
    const e = eigene[0]!;
    await h.change((d) => void sendMail(d, { id: e.id, mailboxId: e.mailboxId, to: e.to, cc: e.cc, bcc: e.bcc ?? [], subject: e.subject, body: e.body, attachments: e.attachments, conversationId: e.conversationId }));
    await abarbeiten(h);
    expect(sendungen(h)).toBe(1);
    expect(gesendet(h).map((m) => m.body.content)).toEqual(["Von mir"]);
    expect(mail().isDraft).toBe(true);
    await senden();
    expect(sendungen(h)).toBe(2);
    expect(gesendet(h).map((m) => m.body.content).sort()).toEqual(["Aus Outlook", "Von mir"]);
  });

  it("erst zwischen Vorbereitung und Sendeaufruf geändert: angehalten, Merker zurück", async () => {
    let einmal: (() => void) | undefined;
    const { h, mail, inOutlook, senden } = await start({}, { persistDurably: async () => (einmal?.(), true) });
    einmal = () => ((einmal = undefined), inOutlook((m) => (m.bccRecipients = [{ emailAddress: { address: ZWEITE } }])));
    await senden();
    angehalten(h, mail(), "Empfänger");
    expect(mail().sendAbgesetzt).toBeUndefined();
    expect(mail().bcc!.map((a) => a.email)).toEqual([ZWEITE]);
  });

  it("fremder Anhang mit gleichem Namen wie ein neuer eigener: nicht verwechselt", async () => {
    const { h, mail, g, inOutlook, senden } = await start();
    inOutlook((m) => m._attachments.push(fremd("Rot", "Plan.txt")));
    await senden({ attachments: [datei("a1", "Gel")] });
    angehalten(h, mail(), "Anhänge");
    expect(inhalte(g())).toEqual(["Plan.txt:Rot"]);
    expect(mail().attachments.filter((a) => a.name === "Plan.txt")).toHaveLength(2);
    await senden();
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Plan.txt:Gel", "Plan.txt:Rot"]);
  });
});

describe("anderswo gesendet bzw. verschwunden", () => {
  it("dort schon gesendet, hier nichts anderes: nicht noch einmal, gilt als gesendet", async () => {
    const { h, mail, inOutlook, senden } = await start();
    inOutlook((m) => (m.isDraft = false));
    await senden();
    expect(sendungen(h)).toBe(0);
    expect(mail().isDraft).toBeFalsy();
    expect(mail().sendError).toBeUndefined();
  });

  it("dort schon gesendet, hier weitergeschrieben: nicht gesendet, meine Fassung bleibt als eigener Entwurf", async () => {
    const { h, mail, inOutlook, senden } = await start();
    inOutlook((m) => (m.isDraft = false));
    await senden({ body: "Weitergeschrieben" });
    expect(sendungen(h)).toBe(0);
    expect(mail().isDraft).toBeFalsy();
    const eigene = h.store.getState().mails.filter((m) => m.isDraft && m.body === "Weitergeschrieben");
    expect(eigene.map((m) => m.sendError?.text)).toEqual(["Schon in Outlook gesendet"]);
  });

  it("Entwurf verschwunden: nicht neu angelegt, nicht gesendet, „Nicht sicher, ob gesendet“", async () => {
    let t = Date.now();
    const { h, mail, g, senden, box } = await start({}, { now: () => t });
    h.mock.mailbox(box.address).messages.delete(g().id);
    await senden();
    t += 3 * 60_000;
    await abarbeiten(h);
    expect(h.mock.requests.filter((r) => r.method === "POST")).toEqual([]);
    expect(mail().sendError).toMatchObject({ unsicher: true });
  });
});

describe("ohne fremde Änderung geht die Mail hinaus", () => {
  it("Exchange schreibt das HTML nach jedem Speichern um: kein falscher Halt, auch nicht nach dem Abgleich", async () => {
    const { h, mail, senden } = await start({ html: "<p>Guten Tag, Herr Muster</p><p>Gruß</p>", body: "Guten Tag, Herr Muster\n\nGruß", attachments: [datei("a1", "Eigen")] }, {}, (h) => h.mock.exchangeSchreibtUm());
    await h.pull();
    expect(mail().html).toBe("<p>Guten Tag, Herr Muster</p><p>Gruß</p>");
    await senden({ html: "<p>Guten Tag, Herr Muster</p><p>Schöne Grüße</p>", body: "Guten Tag, Herr Muster\n\nSchöne Grüße" });
    expect(mail().sendError).toBeUndefined();
    expect(sendungen(h)).toBe(1);
    expect(gesendet(h)[0]!.body.content).toContain("Schöne Grüße");
  });

  it("Outlook liefert noch die Fassung von vor dem eigenen Schreiben: kein falscher Halt", async () => {
    const { h, senden } = await start();
    h.mock.lieferAlteFassung(/\/messages\/[^/]+\?\$select=id,changeKey/, 1);
    await senden({ body: "Neuer Text" });
    expect(sendungen(h)).toBe(1);
  });

  it("weitergeleitet, ein Anhang entfernt: er geht nicht mit – auch bei zwei gleichnamigen", async () => {
    const h = await harness();
    const msg = h.mock.receive(postfach(h.store.getState()).address, { subject: "Unterlagen", from: KUNDE.email }) as Json;
    msg.hasAttachments = true;
    msg._attachments.push(fremd("Rot", "Plan.txt", "o1"), fremd("Gel", "Plan.txt", "o2"), fremd("Weg", "Weg.txt", "o3"));
    await h.pull();
    const s = h.store.getState();
    const fwd = replyInput(s, s.mails.find((m) => m.graph?.id === msg.id)!, "forward");
    const zweite = fwd.attachments.find((a) => a.graph?.id === "o2")!;
    await h.change((d) => void sendMail(d, { ...fwd, to: [KUNDE], attachments: [zweite] }));
    await abarbeiten(h);
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Plan.txt:Gel"]);
  });

  it("Upload mit verlorener Antwort: der eigene Anhang geht genau einmal mit", async () => {
    const { h, mail, senden } = await start();
    h.mock.inject({ method: "POST", path: /\/attachments$/, status: 504, after: true });
    await senden({ attachments: [datei("a1", "Eigen")] });
    expect(mail().sendError).toBeUndefined();
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Plan.txt:Eigen"]);
  });
});

it("Upload bricht ab, nachdem Betreff, Empfänger und Text schon geschrieben sind: kein falscher Halt, genau einmal gesendet", async () => {
  const { h, mail, senden } = await start({ html: "<p>Guten Tag</p>" });
  h.mock.inject({ method: "POST", path: /\/attachments$/, status: 503, times: 5 });
  await senden({ subject: "Neu", to: [KUNDE, { name: "Zweite", email: ZWEITE }], html: "<p>Ganz anders</p>", body: "Ganz anders", attachments: [datei("a1", "Eigen")] });
  expect(mail().sendError).toBeUndefined();
  expect(sendungen(h)).toBe(1);
  expect(gesendet(h)[0]!).toMatchObject({ subject: "Neu" });
  expect(inhalte(gesendet(h)[0]!)).toEqual(["Plan.txt:Eigen"]);
});

describe("Entwurf aus einer früheren Fassung, ohne gemerkten Outlook-Stand", () => {
  const vergiss = (h: Harness, id: string) => h.store.applyExternal((d) => void delete d.mails.find((m) => m.id === id)!.graph!.entwurf);

  it("unverändert: geht hinaus; fremder Anhang: hält an, nichts gelöscht", async () => {
    const a = await start({ attachments: [datei("a1", "Eigen")] });
    vergiss(a.h, a.mail().id);
    await a.senden();
    expect(sendungen(a.h)).toBe(1);
    const b = await start({ attachments: [datei("a1", "Eigen")] });
    vergiss(b.h, b.mail().id);
    b.inOutlook((m) => m._attachments.push(fremd()));
    await b.senden();
    angehalten(b.h, b.mail(), "Anhänge");
    expect(inhalte(b.g())).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
  });

  it("Antwort mit Bild im Verlauf: das Bild gilt nicht als fremd", async () => {
    const h = await harness();
    const box = postfach(h.store.getState());
    const msg = h.mock.receive(box.address, { subject: "Mit Bild", from: KUNDE.email }) as Json;
    Object.assign(msg, { hasAttachments: true, body: { contentType: "html", content: '<p>Siehe Foto</p><p><img src="cid:foto@01"></p>' } });
    msg._attachments.push({ ...fremd("JPG", "foto.jpg"), contentType: "image/jpeg", isInline: true, contentId: "foto@01" });
    await h.pull();
    const s = h.store.getState();
    const input = { ...replyInput(s, s.mails.find((m) => m.graph?.id === msg.id)!, "reply"), html: "<p>Danke</p>", quoted: true };
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    vergiss(h, id);
    h.mock.clearRequests();
    await h.change((d) => void sendMail(d, { ...input, id }));
    await abarbeiten(h);
    expect(sendungen(h)).toBe(1);
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendError).toBeUndefined();
  });

  it("Text dort anders: hält an, beide Fassungen bleiben", async () => {
    const { h, mail, g, inOutlook, senden } = await start();
    vergiss(h, mail().id);
    inOutlook((m) => (m.body = { contentType: "text", content: "Aus Outlook" }));
    await senden();
    expect(sendungen(h)).toBe(0);
    expect(g().body.content).toBe("Aus Outlook");
    expect(h.store.getState().mails.filter((m) => m.isDraft).map((m) => m.body)).toEqual(expect.arrayContaining(["Aus Outlook", "Guten Tag"]));
  });
});

describe("wie am echten Exchange: nie falsch angehalten, genau einmal gesendet", () => {
  const HAUPT = "erika.haupt@extern.example";
  const EIGEN = '<p>Guten Tag, hier die Punkte:</p><ul><li>Lageplan</li><li>Höhen</li></ul><table><tr><td>Los 1</td><td>1.200 EUR</td></tr></table><blockquote>Zitat, wie besprochen</blockquote>';
  const LOGO = '<p>Gruß</p><p><img src="cid:logo@01" alt="Logo Muster"></p>';
  const bild = { id: "sig", name: "logo.png", mime: "image/png", size: 3, inline: true, contentId: "logo@01", content: { type: "text" as const, text: "PNG" } };
  type Art = "neu" | "Antwort" | "Weiterleitung";
  const faelle = (["neu", "Antwort", "Weiterleitung"] as Art[]).flatMap((art) => [true, false].flatMap((logo) => [true, false].map((antwortHtml) => [art, logo ? "mit Signaturbild" : "ohne Signaturbild", antwortHtml ? "Antwort als HTML" : "Antwort als Text", { art, logo, antwortHtml }] as const)));

  async function verfassen({ art, logo, antwortHtml }: { art: Art; logo: boolean; antwortHtml: boolean }) {
    const h = await harness();
    const box = postfach(h.store.getState());
    const msg = h.mock.receive(box.address, { subject: "Anfrage", from: KUNDE.email }) as Json;
    Object.assign(msg, { hasAttachments: true, body: { contentType: "html", content: '<p>Bitte um Angebot</p><table><tr><td>Feld</td><td>Wert</td></tr></table><p><img src="cid:foto@01" alt="Foto Baustelle"></p>' } });
    msg._attachments.push({ ...fremd("JPG", "foto.jpg"), contentType: "image/jpeg", isInline: true, contentId: "foto@01" }, fremd("Alt", "Alt.txt"));
    await h.pull();
    h.mock.exchangeSchreibtUm({ alias: { [ZWEITE]: HAUPT }, antwortHtml });
    const s = h.store.getState();
    const basis: DraftInput = art === "neu" ? { mailboxId: box.id, to: [], cc: [], bcc: [], subject: "Angebot", body: "", attachments: [] } : replyInput(s, s.mails.find((m) => m.graph?.id === msg.id)!, art === "Antwort" ? "reply" : "forward");
    const html = EIGEN + (logo ? LOGO : "");
    const input: DraftInput = { ...basis, to: [KUNDE, { name: "Erika", email: ZWEITE }], html, body: "Guten Tag, hier die Punkte", ...(art === "neu" ? {} : { quoted: true }), attachments: [...basis.attachments, datei("a1", "Eigen"), ...(logo ? [bild] : [])] };
    h.mock.clearRequests();
    return { h, input };
  }
  const geprueft = (h: Harness, id: string, art: Art) => {
    expect(h.store.getState().mails.find((m) => m.id === id)!.sendError).toBeUndefined();
    expect(sendungen(h)).toBe(1);
    const g = gesendet(h)[0]!;
    expect(g.toRecipients.map((a: Json) => a.emailAddress.address).sort()).toEqual([HAUPT, KUNDE.email].sort());
    expect(inhalte(g)).toEqual(art === "Weiterleitung" ? ["Alt.txt:Alt", "Plan.txt:Eigen"] : ["Plan.txt:Eigen"]);
    expect(h.store.getState().mails.filter((m) => m.isDraft && m.subject === g.subject)).toEqual([]);
  };

  it.each(faelle)("%s, %s, %s: gleich gesendet", async (_a, _b, _c, fall) => {
    const { h, input } = await verfassen(fall);
    let id = "";
    await h.change((d) => void (id = sendMail(d, input)));
    await abarbeiten(h);
    geprueft(h, id, fall.art);
  });

  it.each(faelle)("%s, %s, %s: gespeichert, abgeglichen, weitergeschrieben, abgeglichen, gesendet", async (_a, _b, _c, fall) => {
    const { h, input } = await verfassen(fall);
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    await abarbeiten(h);
    await h.pull();
    const m = () => h.store.getState().mails.find((x) => x.id === id)!;
    expect(m().html, "formatierte Fassung bleibt").toBe(input.html);
    const html = input.html!.replace("Lageplan", "Lageplan und Schnitt");
    await h.change((d) => void saveDraft(d, { ...input, id, html, attachments: m().attachments }));
    await abarbeiten(h);
    await h.pull();
    expect(m().html).toBe(html);
    await h.change((d) => void sendMail(d, { ...input, id, html, attachments: m().attachments }));
    await abarbeiten(h);
    geprueft(h, id, fall.art);
    expect(gesendet(h)[0]!.body.content).toContain("Lageplan und Schnitt");
  });

  it.each(faelle)("%s, %s, %s: Entwurf aus einer früheren Fassung, Fassung inzwischen gewechselt", async (_a, _b, _c, fall) => {
    const { h, input } = await verfassen(fall);
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    await abarbeiten(h);
    h.store.applyExternal((d) => {
      const g = d.mails.find((m) => m.id === id)!.graph!;
      delete g.entwurf;
      g.etag = "alt";
      d.mails.find((m) => m.id === id)!.to[1]!.email = HAUPT;
    });
    await h.change((d) => void sendMail(d, { ...input, to: [KUNDE, { name: "Erika", email: HAUPT }], id, attachments: h.store.getState().mails.find((m) => m.id === id)!.attachments }));
    await abarbeiten(h);
    geprueft(h, id, fall.art);
  });

  it("trotzdem: fremder Anhang und fremder Empfänger halten an", async () => {
    const { h, input } = await verfassen({ art: "Antwort", logo: true, antwortHtml: true });
    let id = "";
    await h.change((d) => void (id = saveDraft(d, input)));
    await abarbeiten(h);
    const m = () => h.store.getState().mails.find((x) => x.id === id)!;
    const g = h.mock.mailbox(postfach(h.store.getState()).address).messages.get(m().graph!.id) as Json;
    g._attachments.push(fremd());
    g.ccRecipients = [{ emailAddress: { address: "dritte@extern.example" } }];
    g.changeKey = "X";
    await h.change((d) => void sendMail(d, { ...input, id, attachments: m().attachments }));
    await abarbeiten(h);
    angehalten(h, m(), "Anhänge, Empfänger");
    expect(m().html, "eigener formatierter Text bleibt").toBe(input.html);
    await h.change((d) => void sendMail(d, { id, mailboxId: m().mailboxId, to: m().to, cc: m().cc, bcc: [], subject: m().subject, body: m().body, html: m().html, quoted: m().quoted, attachments: m().attachments, conversationId: m().conversationId, inReplyTo: m().inReplyTo }));
    await abarbeiten(h);
    expect(sendungen(h)).toBe(1);
    expect(inhalte(gesendet(h)[0]!)).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
  });
});

describe("neue Mail angehalten, danach Abgleich", () => {
  it("Exchange gibt der Unterhaltung seine Kennung; die Benachrichtigung führt dorthin, bis die Mail hinausgeht", async () => {
    const { h, mail, inOutlook, senden } = await start({ attachments: [datei("a1", "Eigen")] });
    const vorher = mail().conversationId;
    inOutlook((g) => g._attachments.push(fremd()));
    await senden();
    angehalten(h, mail(), "Anhänge");
    await h.pull();
    expect(mail().conversationId).not.toBe(vorher);
    const eintraege = () => noticeFeed(h.store.getState(), { seen: {}, now: Date.now() }).filter((e) => e.kind === "unsent");
    expect(eintraege().map((e) => e.target?.id)).toEqual([mail().conversationId]);
    await senden({ attachments: mail().attachments.filter((a) => a.name !== "Fremd.txt") });
    expect(sendungen(h)).toBe(1);
    expect(eintraege()).toEqual([]);
  });
});

describe("gemeinsames Postfach", () => {
  async function verfasst(eigener = datei("a1", "Eigen")) {
    const h = await harness();
    const box = h.store.getState().mailboxes.find((m) => m.kind === "shared")!;
    let id = "";
    const input: DraftInput = { mailboxId: box.id, to: [KUNDE], cc: [], bcc: [], subject: "Aus dem Firmenpostfach", body: "Guten Tag", html: '<p>Guten Tag</p><p><img src="cid:logo@01" alt="Logo Muster"></p>', attachments: [eigener, { id: "sig", name: "logo.png", mime: "image/png", size: 3, inline: true, contentId: "logo@01", content: { type: "text", text: "PNG" } }] };
    await h.change((d) => void (id = saveDraft(d, input)));
    await abarbeiten(h);
    const mail = () => h.store.getState().mails.find((m) => m.id === id)!;
    const dort = () => [...h.mock.mailbox(box.address).messages.values()].filter((m: Json) => m.subject === input.subject) as Json[];
    const senden = async (attachments = mail().attachments) => {
      await h.change((d) => void sendMail(d, { ...input, id, to: mail().to, attachments }));
      await abarbeiten(h);
    };
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect(dort()).toHaveLength(1);
    return { h, mail, dort, senden };
  }

  it("Entwurf mit Anhang und Signaturbild: gespeichert, geht genau einmal hinaus", async () => {
    const { h, mail, dort, senden } = await verfasst();
    await senden();
    expect(mail().sendError).toBeUndefined();
    expect(sendungen(h)).toBe(1);
    expect(dort().filter((m) => !m.isDraft).map(inhalte)).toEqual([["Plan.txt:Eigen"]]);
    expect(dort().filter((m) => m.isDraft)).toEqual([]);
  });

  it("Anhang ab 3 MB (Upload-Sitzung): geht genau einmal hinaus", async () => {
    const { h, dort, senden } = await verfasst(datei("a1", "x".repeat(3 * 1024 * 1024 + 10), "Gross.txt"));
    expect(h.mock.allRequests().some((r) => /^\/users\/.*attachments\/createUploadSession$/.test(r.path))).toBe(true);
    await senden();
    expect(sendungen(h)).toBe(1);
    expect(dort().map((m) => [m.isDraft, m._attachments.map((a: Json) => a.name).sort()])).toEqual([[false, ["Gross.txt", "logo.png"]]]);
    expect(h.mock.violations).toEqual([]);
  });

  it("Kollege hängt dort etwas an: angehalten; entfernt man es, geht nur der eigene mit", async () => {
    const { h, mail, dort, senden } = await verfasst();
    dort()[0]!._attachments.push(fremd());
    await senden();
    angehalten(h, mail(), "Anhänge");
    expect(inhalte(dort()[0]!)).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
    await senden(mail().attachments.filter((a) => a.name !== "Fremd.txt"));
    expect(sendungen(h)).toBe(1);
    expect(dort().filter((m) => !m.isDraft).map(inhalte)).toEqual([["Plan.txt:Eigen"]]);
  });
});
