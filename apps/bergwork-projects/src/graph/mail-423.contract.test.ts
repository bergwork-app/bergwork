// Leerer Anhang geht mit, und reine Formatierung kommt im Outlook-Entwurf an, ohne dass Exchanges eigenes Umschreiben als
// fremde Änderung gilt.
import { describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { type DraftInput, saveDraft, sendMail } from "../domain/mail-actions";
import { harness, type Harness } from "./testing";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KUNDE = { name: "Kunde", email: "kunde@extern.example" };
const postfach = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
async function start(extra: Partial<DraftInput>, optionen: Parameters<typeof harness>[0] = {}, umschreiben = false) {
  const h = await harness(optionen);
  if (umschreiben) h.mock.exchangeSchreibtUm();
  const box = postfach(h.store.getState());
  const input: DraftInput = { mailboxId: box.id, to: [KUNDE], cc: [], bcc: [], subject: "Angebot 423", body: "Guten Tag", attachments: [], ...extra };
  let id: ID = "";
  await h.change((d) => void (id = saveDraft(d, input)));
  await abarbeiten(h);
  const mail = () => h.store.getState().mails.find((m) => m.id === id)!;
  const dort = () => [...h.mock.mailbox(box.address).messages.values()].filter((m: Json) => m.subject === "Angebot 423") as Json[];
  const aus = (): DraftInput => {
    const m = mail();
    return { id, mailboxId: m.mailboxId, to: m.to, cc: m.cc, bcc: m.bcc ?? [], subject: m.subject, body: m.body, html: m.html, quoted: m.quoted, attachments: m.attachments, conversationId: m.conversationId, inReplyTo: m.inReplyTo };
  };
  const speichern = async (x: Partial<DraftInput>) => {
    await h.change((d) => void saveDraft(d, { ...aus(), ...x }));
    await abarbeiten(h);
  };
  const senden = async (x: Partial<DraftInput> = {}) => {
    await h.change((d) => void sendMail(d, { ...aus(), ...x }));
    await abarbeiten(h);
  };
  const schreiben = () => h.mock.requests.filter((r) => r.method === "PATCH" && /\/messages\/[^/]+$/.test(r.path)).length;
  return { h, mail, dort, speichern, senden, schreiben };
}
const anhaenge = (m: Json) => (m._attachments as Json[]).map((a) => `${a.name}:${a._content}`);

describe("leerer Anhang (0 Byte)", () => {
  for (const [art, content] of [["Text", { type: "text", text: "" }], ["Datei vom Gerät", { type: "blob", key: "leer" }]] as const)
    it(`${art}: am Entwurf und in der gesendeten Mail`, async () => {
      const { h, mail, dort, senden } = await start({ attachments: [{ id: "a1", name: "Leer.txt", mime: "text/plain", size: 0, content: content as never }] }, { blob: async () => "" });
      expect(dort().map((m) => [!!m.isDraft, anhaenge(m)])).toEqual([[true, ["Leer.txt:"]]]);
      await senden();
      expect(mail().sendError).toBeUndefined();
      expect(dort().map((m) => [!!m.isDraft, anhaenge(m)])).toEqual([[false, ["Leer.txt:"]]]);
      await h.pull();
      expect(mail().attachments.map((a) => a.name)).toEqual(["Leer.txt"]);
    });

  it("Inhalt wirklich nicht da: weiter „fehlt“, nicht leer gesendet", async () => {
    const { mail, dort, senden } = await start({ attachments: [{ id: "a1", name: "Weg.txt", mime: "text/plain", size: 5, content: { type: "blob", key: "weg" } }] }, { blob: async () => null });
    await senden();
    expect(mail().sendError?.text).toContain("Weg.txt");
    expect(dort().filter((m) => !m.isDraft)).toEqual([]);
  });
});

for (const umschreiben of [false, true])
  describe(`nur Formatierung geändert${umschreiben ? ", Exchange schreibt HTML um" : ""}`, () => {
    it("steht im Outlook-Entwurf, wird genau einmal geschrieben und geht ohne Rückfrage hinaus", async () => {
      const { h, mail, dort, speichern, senden, schreiben } = await start({ html: "<p>Guten Tag</p>" }, {}, umschreiben);
      h.mock.clearRequests();
      await speichern({ html: "<p><b>Guten</b> Tag</p>" });
      expect(dort()[0]!.body.content).toMatch(/<b>Guten<\/b>/);
      expect(schreiben()).toBe(1);
      // noch einmal dasselbe gespeichert, Abgleich dazwischen: nichts zu schreiben
      await speichern({ html: "<p><b>Guten</b> Tag</p>" });
      await h.pull();
      await speichern({});
      expect(schreiben()).toBe(1);
      await speichern({ html: "<p><b>Guten</b> <i>Tag</i></p>" });
      expect(schreiben()).toBe(2);
      expect(mail().sendError).toBeUndefined();
      await senden();
      expect(mail().sendError).toBeUndefined();
      expect(dort().map((m) => !!m.isDraft)).toEqual([false]);
      expect(dort()[0]!.body.content).toMatch(/<i>Tag<\/i>/);
      expect((h.store.getState().graph?.notices ?? []).filter((n) => n.kind === "draft")).toEqual([]);
    });

    it("sofort mit neuer Formatierung gesendet: genau einmal", async () => {
      const { h, mail, dort, senden } = await start({ html: "<p>Guten Tag</p>" }, {}, umschreiben);
      await senden({ html: "<p><u>Guten Tag</u></p>" });
      await h.pull();
      expect(mail().sendError).toBeUndefined();
      expect(dort().map((m) => !!m.isDraft)).toEqual([false]);
      expect(dort()[0]!.body.content).toMatch(/<u>Guten Tag<\/u>/);
    });
  });
