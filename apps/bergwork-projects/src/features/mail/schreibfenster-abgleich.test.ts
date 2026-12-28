// @vitest-environment happy-dom
// Offenes Schreibfenster, der Abgleich übernimmt dazwischen etwas aus Outlook: Das nächste Speichern bzw. Senden des Fensters darf es
// nicht mit seinem älteren Inhalt überschreiben. Hier Zustand und Speicherweg der beiden Schreibfenster (features/mail/draftJournal.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { kenntnisVon } from "../../domain/entwurf-kennt";
import { type DraftInput, sendMail } from "../../domain/mail-actions";
import type { MailMessage } from "../../domain/types";
import { seed } from "../../domain/seed";
import { adoptLeaderState, applyExternal, getState, mutate } from "../../store/store";
import { kenntEntwurf, mitKenntnis, newJournalKey, saveDraftNow } from "./draftJournal";

const KUNDE = { name: "Kunde", email: "kunde@extern.example" };
const ZWEITE = { name: "Zweite", email: "zweite@extern.example" };
const datei = (id: string) => ({ id, name: `${id}.txt`, mime: "text/plain", size: 3, content: { type: "text" as const, text: id } });

/** Fenster mit gespeichertem Entwurf; `tippen` ändert seinen Inhalt und speichert, `abgleich` ändert die gespeicherte Mail */
function fenster(mehr: Partial<DraftInput> = {}) {
  const key = newJournalKey();
  const box = getState().mailboxes.find((m) => m.kind === "personal")!;
  let inhalt: DraftInput = { mailboxId: box.id, to: [KUNDE], cc: [], bcc: [], subject: "Angebot", body: "Eins", html: "<p>Eins</p>", attachments: [datei("a1")], ...mehr };
  const speichern = () => void (inhalt = { ...inhalt, id: saveDraftNow(key, inhalt) });
  speichern();
  const erste = inhalt.id!;
  applyExternal((d) => {
    const m = d.mails.find((x) => x.id === erste)!;
    m.graph = { id: "g-1" };
    m.attachments.forEach((a) => (a.graph = { id: `p-${a.id}` }));
  });
  const mail = (id = erste) => getState().mails.find((m) => m.id === id)!;
  return {
    mail,
    erste,
    inhalt: () => inhalt,
    tippen: (patch: Partial<DraftInput>) => ((inhalt = { ...inhalt, ...patch }), speichern()),
    abgleich: (fn: (m: MailMessage) => void) => applyExternal((d) => fn(d.mails.find((m) => m.id === erste)!)),
    senden: () => {
      let id = "";
      mutate("Senden", (d) => void (id = sendMail(d, mitKenntnis(key, inhalt))));
      return mail(id);
    },
  };
}
const zweite = (erste: string) => getState().mails.filter((m) => m.isDraft && m.id !== erste && m.subject === "Angebot");

beforeEach(() => {
  const s = seed("standard", "de");
  s.graph = { pending: 0 };
  adoptLeaderState(s);
});

describe("Speichern", () => {
  it("Empfänger und Anhang kamen aus Outlook dazu, hier der Betreff: alles bleibt, auch beim übernächsten Speichern", () => {
    const f = fenster();
    f.abgleich((m) => (m.cc.push(ZWEITE), m.attachments.push({ id: "fremd", name: "Fremd.txt", mime: "text/plain", size: 5, graph: { id: "p-fremd" } })));
    f.tippen({ subject: "Neu" });
    f.tippen({ subject: "Neuer" });
    expect(f.mail()).toMatchObject({ subject: "Neuer", cc: [ZWEITE] });
    expect(f.mail().attachments.map((a) => [a.id, a.graph?.id])).toEqual([["a1", "p-a1"], ["fremd", "p-fremd"]]);
  });

  it("Text kam aus Outlook, hier nur der Betreff: der Outlook-Text bleibt", () => {
    const f = fenster();
    f.abgleich((m) => Object.assign(m, { body: "Aus Outlook", html: undefined }));
    f.tippen({ subject: "Neu" });
    expect(f.mail()).toMatchObject({ subject: "Neu", body: "Aus Outlook" });
    expect(f.mail().html).toBeUndefined();
  });

  it("Text auf beiden Seiten: das Fenster schreibt in genau einem eigenen Entwurf weiter", () => {
    const f = fenster();
    f.abgleich((m) => Object.assign(m, { body: "Aus Outlook", html: undefined }));
    f.tippen({ body: "Zwei", html: "<p>Zwei</p>" });
    f.tippen({ body: "Drei", html: "<p>Drei</p>" });
    expect(f.mail().body).toBe("Aus Outlook");
    expect(zweite(f.erste).map((m) => m.body)).toEqual(["Drei"]);
    expect(f.inhalt().id).toBe(zweite(f.erste)[0]!.id);
    expect(zweite(f.erste)[0]!.conversationId).toBe(f.mail().conversationId);
    expect(getState().graph!.notices!.map((n) => n.kind)).toEqual(["draft"]);
  });

  it("die eigene Fassung hat der Auftrag schon abgetrennt: keine dritte", () => {
    const f = fenster();
    applyExternal((d) => {
      const m = d.mails.find((x) => x.id === f.erste)!;
      d.mails.push({ ...JSON.parse(JSON.stringify(m)), id: "m-eigene", graph: undefined });
      Object.assign(m, { body: "Aus Outlook", html: undefined, graph: { id: "g-1", entwurf: { eigeneFassung: "m-eigene" } } });
    });
    f.tippen({ body: "Zwei", html: "<p>Zwei</p>" });
    expect(zweite(f.erste).map((m) => [m.id, m.body])).toEqual([["m-eigene", "Zwei"]]);
  });

  it("nichts kam dazu: entfernte Empfänger und Anhänge sind weg", () => {
    const f = fenster({ to: [KUNDE, ZWEITE] });
    f.tippen({ to: [KUNDE], attachments: [] });
    expect(f.mail()).toMatchObject({ to: [KUNDE], attachments: [] });
  });
});

describe("Senden", () => {
  it("ohne etwas Ungezeigtes: geht hinaus", () => {
    const f = fenster();
    expect(f.senden().isDraft).toBe(false);
  });

  it.each([
    ["Empfänger", (m: MailMessage) => void m.cc.push(ZWEITE)],
    ["Anhänge", (m: MailMessage) => void m.attachments.push({ id: "fremd", name: "Fremd.txt", mime: "text/plain", size: 5, graph: { id: "p-fremd" } })],
    ["Betreff", (m: MailMessage) => void (m.subject = "Anders")],
    ["Text", (m: MailMessage) => void Object.assign(m, { body: "Aus Outlook", html: undefined })],
  ])("%s kam dazu und das Fenster zeigt es nicht: angehalten, in der Mail sichtbar", (was, fn) => {
    const f = fenster();
    f.abgleich(fn);
    const vorher = kenntnisVon(f.mail());
    const m = f.senden();
    expect(m.isDraft).toBe(true);
    expect(m.sendError).toMatchObject({ text: `In Outlook geändert: ${was}`, pruefen: true });
    expect(kenntnisVon(m)).toEqual(vorher);
  });
});

it("wieder geöffnet: das Fenster kennt den ganzen Stand und darf entfernen", () => {
  const f = fenster();
  f.abgleich((m) => void m.cc.push(ZWEITE));
  const key = newJournalKey();
  const m = f.mail();
  const input: DraftInput = { id: m.id, mailboxId: m.mailboxId, to: m.to, cc: m.cc, bcc: m.bcc ?? [], subject: m.subject, body: m.body, html: m.html, attachments: m.attachments };
  kenntEntwurf(key, input);
  saveDraftNow(key, { ...input, cc: [] });
  expect(f.mail().cc).toEqual([]);
});
