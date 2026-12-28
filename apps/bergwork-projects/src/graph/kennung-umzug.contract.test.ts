// Neue Projektmail: Bis zum Abgleich hat ihre Unterhaltung eine eigene Kennung, danach die von Exchange. „Nur für mich“ galt
// danach nicht mehr, und der nächste Abgleich teilte die Mail mit dem Projektteam.
import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { type DraftInput, replyInput, saveDraft, sendMail } from "../domain/mail-actions";
import { isPrivateConversation, setConversationSharing, setOwnAssigned } from "../domain/mail-share";
import { dumpRequests, harness, type Harness } from "./testing";

afterAll(() => dumpRequests());

const P = "p-uferbogen";
const BETREFF = "Vertraulich 421";
const adresse = (id: string) => seed().people.find((p) => p.id === id)!.email;
const flush = async (h: Harness) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};
const box = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const eingabe = (s: State): DraftInput => ({ mailboxId: box(s).id, to: [{ name: "Kunde", email: "kunde@extern.example" }], cc: [], bcc: [], subject: BETREFF, body: "Nur für mich", attachments: [], projectId: P });

async function team() {
  const a = await harness({ user: adresse("u-alex") });
  const b = await harness({ mock: a.mock, user: adresse("u-tobias") });
  const meB = b.store.getState().me;
  await a.change((d) => {
    d.setup!.shareProjectMails = true;
    const p = d.projects.find((x) => x.id === P)!;
    p.memberIds = [...new Set([...p.memberIds, d.me, meB])];
  });
  await flush(a);
  await b.pull();
  return { a, b };
}
/** Inhalt beim Kollegen: geteilte Kopien in dessen Zustand */
const beimKollegen = (h: Harness) => h.store.getState().mails.filter((m) => m.shared && m.subject === BETREFF).length;
/** ins Projekt geschrieben (Zuordnung `mails.json`, Kopien): Anfragen mit dem Betreff bzw. der Message-ID */
const insProjekt = (h: Harness, messageId: string) => h.mock.allRequests().filter((r) => r.method !== "GET" && /\.bergwork/.test(decodeURIComponent(r.path)) && !/einstellungen\.json/.test(r.path) && [BETREFF, messageId].some((x) => (typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? "")).includes(x)));

/** Firmenpostfach: die Sperre selbst steht fürs Team unter `private` in `mails.json` (Message-ID, wer, wann), sonst nichts */
function nichtsGeteilt(h: Harness, messageId: string, kind = "personal") {
  for (const r of insProjekt(h, messageId)) {
    const doc = (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as { mails?: object; private?: object };
    expect(kind, "eigenes Postfach: gar kein Schreibzugriff").toBe("shared");
    expect(decodeURIComponent(r.path)).toContain(".bergwork/mails.json");
    expect(Object.keys(doc.mails ?? {})).not.toContain(messageId);
    expect(Object.keys(doc.private ?? {})).toContain(messageId);
  }
}

describe("Exchange gibt der Unterhaltung eine neue Kennung", () => {
  for (const kind of ["personal", "shared"] as const)
    for (const nur of [false, true])
      it(`${kind === "shared" ? "Firmenpostfach" : "eigenes Postfach"}, ${nur ? "„nur für mich“ bleibt: nichts im Projekt, nichts beim Kollegen" : "Gegenprobe geteilt"}, mit zweitem Gerät`, async () => {
        const { a, b } = await team();
        const von = a.store.getState().mailboxes.find((m) => (kind === "shared" ? m.kind === "shared" : m.id === box(a.store.getState()).id))!.id;
        let id = "";
        await a.change((d) => void (id = saveDraft(d, { ...eingabe(d), mailboxId: von })));
        const mail = () => a.store.getState().mails.find((m) => m.id === id)!;
        const alt = mail().conversationId;
        // in der App gewählt, noch vor dem Senden
        a.store.mutate("Teilen", (d) => {
          setOwnAssigned(d, alt, true);
          if (nur) setConversationSharing(d, alt, false);
        });
        await a.change((d) => void sendMail(d, { ...eingabe(d), mailboxId: von, id, conversationId: alt }));
        await flush(a);
        await a.pull();
        await flush(a);
        const zweites = await harness({ mock: a.mock, user: adresse("u-alex") });
        for (let i = 0; i < 3; i += 1)
          for (const h of [zweites, a, b]) {
            await h.pull();
            await flush(h);
          }
        const s = a.store.getState();
        expect(mail().conversationId).not.toBe(alt);
        expect(s.conversations[mail().conversationId]).toBe(P);
        expect(s.conversations[alt]).toBeUndefined();
        if (!nur) return expect(insProjekt(a, mail().internetMessageId!).length).toBeGreaterThan(0);
        expect(beimKollegen(b)).toBe(0);
        nichtsGeteilt(a, mail().internetMessageId!, kind);
        expect(s.personalSetup![s.me]!.privateMail).toEqual([mail().conversationId]);
        // steht im Konto: das zweite Gerät kennt die Wahl
        expect(isPrivateConversation(zweites.store.getState(), mail().conversationId)).toBe(true);
      }, 60_000);

  for (const kind of ["personal", "shared"] as const)
    it(`${kind === "shared" ? "Firmenpostfach" : "eigenes Postfach"}, „nur für mich“: das erste Gerät geht nach dem Senden aus, das zweite sieht den Wechsel nie`, async () => {
      const { a, b } = await team();
      const zweites = await harness({ mock: a.mock, user: adresse("u-alex") });
      const von = a.store.getState().mailboxes.find((m) => (kind === "shared" ? m.kind === "shared" : m.id === box(a.store.getState()).id))!.id;
      let id = "";
      await a.change((d) => void (id = saveDraft(d, { ...eingabe(d), mailboxId: von })));
      const mail = () => a.store.getState().mails.find((m) => m.id === id)!;
      a.store.mutate("Teilen", (d) => setConversationSharing(d, mail().conversationId, false));
      await a.change((d) => void sendMail(d, { ...eingabe(d), mailboxId: von, id, conversationId: mail().conversationId }));
      await flush(a);
      a.sync.stop();
      a.mock.clearRequests();
      for (let i = 0; i < 4; i += 1)
        for (const h of [zweites, b]) {
          await h.pull();
          await flush(h);
        }
      const da = zweites.store.getState().mails.filter((m) => m.subject === BETREFF && !m.shared);
      expect(da).toHaveLength(1);
      expect(beimKollegen(b)).toBe(0);
      expect(insProjekt(a, da[0]!.internetMessageId!)).toEqual([]);
    }, 60_000);

  for (const nur of [false, true])
    it(`zweites Gerät findet die Mail im Projektordner von Outlook, das erste ist aus: ${nur ? "„nur für mich“ hält es im Zweifel zurück" : "Gegenprobe, es trägt sie ein"}`, async () => {
      const { a } = await team();
      const zweites = await harness({ mock: a.mock, user: adresse("u-alex") });
      let id = "";
      await a.change((d) => void (id = saveDraft(d, eingabe(d))));
      const mail = () => a.store.getState().mails.find((m) => m.id === id)!;
      if (nur) a.store.mutate("Teilen", (d) => setConversationSharing(d, mail().conversationId, false));
      await a.change((d) => void sendMail(d, { ...eingabe(d), id, conversationId: mail().conversationId }));
      await flush(a);
      a.sync.stop();
      const z = () => zweites.store.getState();
      const ordner = z().mailFolders.find((f) => f.mailboxId === box(z()).id && f.projectId === P && f.graph)!;
      const g = [...a.mock.mailbox(box(z()).address).messages.values()].find((m) => m.subject === BETREFF && !m.isDraft)!;
      const mb = a.mock.mailbox(box(z()).address);
      mb.log.push({ seq: a.mock.tenant.seq++, folder: g.parentFolderId as string, id: g.id as string, type: "remove" }, { seq: a.mock.tenant.seq++, folder: ordner.graph!.id, id: g.id as string, type: "upsert" });
      g.parentFolderId = ordner.graph!.id;
      for (let i = 0; i < 4; i += 1) {
        await zweites.pull();
        await flush(zweites);
      }
      expect(z().conversations[g.conversationId as string]).toBe(P);
      if (nur) nichtsGeteilt(a, g.internetMessageId as string);
      else expect(insProjekt(a, g.internetMessageId as string).length).toBeGreaterThan(0);
    }, 60_000);

  for (const nur of [false, true])
    it(`Kollege in Cc ordnet seine Kopie dem Projekt zu, das erste Gerät ist aus: spätere Antwort des Kunden ${nur ? "bleibt bei „nur für mich“ beim Absender" : "kommt beim Kollegen an (Gegenprobe)"}`, async () => {
      const { a, b } = await team();
      const zweites = await harness({ mock: a.mock, user: adresse("u-alex") });
      let id = "";
      await a.change((d) => void (id = saveDraft(d, { ...eingabe(d), projectId: undefined, cc: [{ name: "", email: adresse("u-tobias") }] })));
      const mail = () => a.store.getState().mails.find((m) => m.id === id)!;
      if (nur) a.store.mutate("Teilen", (d) => setConversationSharing(d, mail().conversationId, false));
      await a.change((d) => void sendMail(d, { ...eingabe(d), projectId: undefined, cc: mail().cc, id, conversationId: mail().conversationId }));
      await flush(a);
      a.sync.stop();
      const adr = box(a.store.getState()).address;
      const g = [...a.mock.mailbox(adr).messages.values()].find((m) => m.subject === BETREFF && !m.isDraft)!;
      a.mock.receive(adresse("u-tobias"), { subject: BETREFF, from: adr, internetMessageId: g.internetMessageId as string, conversationId: "AAQkAD-beim-kollegen-421" });
      await b.pull();
      await b.change((d) => assignConversation(d, "AAQkAD-beim-kollegen-421", P));
      const runde = async () => {
        for (let i = 0; i < 3; i += 1)
          for (const h of [zweites, b]) {
            await h.pull();
            await flush(h);
          }
      };
      await runde();
      expect(zweites.store.getState().conversations[g.conversationId as string]).toBe(P);
      a.mock.receive(adr, { subject: "Nur an den Absender 421", from: "kunde@extern.example", internetMessageId: "<spaet-421@extern.example>", conversationId: g.conversationId as string });
      await runde();
      expect(b.store.getState().mails.filter((m) => m.subject === "Nur an den Absender 421")).toHaveLength(nur ? 0 : 1);
    }, 60_000);

  for (const wechselt of [false, true])
    it(`empfangene Mail „nur für mich“, Antwort darauf${wechselt ? ", Exchange legt die Antwort in eine neue Unterhaltung" : ""}: nichts beim Kollegen`, async () => {
      const { a, b } = await team();
      const adr = box(a.store.getState()).address;
      a.mock.receive(adr, { subject: BETREFF, from: "kunde@extern.example", internetMessageId: "<ein-421@extern.example>" });
      await a.pull();
      const ein = () => a.store.getState().mails.find((m) => m.internetMessageId === "<ein-421@extern.example>" && !m.shared)!;
      a.store.mutate("Zuordnen", (d) => {
        assignConversation(d, ein().conversationId, P);
        setConversationSharing(d, ein().conversationId, false);
      });
      await flush(a);
      let id = "";
      await a.change((d) => void (id = sendMail(d, { ...replyInput(d, ein(), "reply"), subject: BETREFF, body: "Antwort" })));
      await flush(a);
      const aus = () => a.store.getState().mails.find((m) => m.id === id)!;
      const gesendet = [...a.mock.mailbox(adr).messages.values()].filter((m) => m.subject === BETREFF && !m.isDraft && m.internetMessageId !== "<ein-421@extern.example>");
      expect(gesendet).toHaveLength(1);
      if (wechselt) gesendet[0]!.conversationId = "AAQkAD-andere-421";
      for (let i = 0; i < 3; i += 1)
        for (const h of [a, b]) {
          await h.pull();
          await flush(h);
        }
      expect(aus().conversationId === ein().conversationId).toBe(!wechselt);
      expect(beimKollegen(b)).toBe(0);
      nichtsGeteilt(a, "<ein-421@extern.example>");
      nichtsGeteilt(a, aus().internetMessageId!);
    }, 60_000);

  it("offenes Schreibfenster mit der alten Kennung: speichern hebt weder Kennung noch Projekt auf; angefangene Antwort zieht mit", async () => {
    const h = await harness();
    let id = "";
    let antwort = "";
    await h.change((d) => void (id = sendMail(d, eingabe(d))));
    const mail = (x = id) => h.store.getState().mails.find((m) => m.id === x)!;
    const alt = mail().conversationId;
    const offen = replyInput(h.store.getState(), mail(), "reply");
    // noch nicht übertragen, als die Kennung wechselt
    h.store.applyExternal((d) => void (antwort = saveDraft(d, { ...offen, body: "Nachtrag" })));
    expect(mail(antwort).conversationId).toBe(alt);
    await flush(h);
    await h.pull();
    const neu = mail().conversationId;
    expect(neu).not.toBe(alt);
    expect(mail(antwort).conversationId).toBe(neu);
    h.store.applyExternal((d) => void saveDraft(d, { ...offen, id: antwort, body: "Nachtrag, weiter getippt" }));
    expect(mail(antwort)).toMatchObject({ conversationId: neu, body: "Nachtrag, weiter getippt" });
    // erst jetzt zum ersten Mal gespeichert
    let zweite = "";
    h.store.applyExternal((d) => void (zweite = saveDraft(d, { ...offen, body: "Zweite" })));
    expect(mail(zweite).conversationId).toBe(neu);
    expect(h.store.getState().conversations[neu]).toBe(P);
  });
});
