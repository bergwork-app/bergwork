// Absender eines gespeicherten Entwurfs gewechselt: Outlook verschiebt nicht zwischen Postfächern. Der Entwurf entsteht im neuen,
// danach geht der alte weg. Vorher scheiterte das Speichern, der Abgleich holte die Mail samt altem Absender zurück und machte
// eine schon gesendete wieder zum Entwurf.
import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { type DraftInput, discardDraft, saveDraft, sendMail } from "../domain/mail-actions";
import { kenntnisVon } from "../domain/entwurf-kennt";
import { harness, type Harness } from "./testing";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Art = "personal" | "shared";
const BETREFF = "Absender 423";
const box = (s: State, art: Art) => s.mailboxes.find((m) => (art === "shared" ? m.kind === "shared" : m.kind === "personal" && m.ownerId === s.me))!;
const anhang = (name: string, text: string) => ({ id: `att-${name}`, name, mime: "text/plain", size: text.length, content: { type: "text" as const, text } });

async function start(von: Art, extra: Partial<DraftInput> = {}, wrapFetch?: NonNullable<Parameters<typeof harness>[0]>["wrapFetch"]) {
  const h = await harness({ ...(wrapFetch ? { wrapFetch } : {}) });
  const s = () => h.store.getState();
  const nach: Art = von === "shared" ? "personal" : "shared";
  const los = async () => {
    for (let i = 0; i < 14; i += 1) {
      await h.sync.flush();
      if (!h.sync.queue.size) break;
      for (const o of h.sync.queue.ops) o.nextAt = 0;
    }
  };
  const ruhe = async () => {
    for (let i = 0; i < 2; i += 1) {
      await los();
      await h.pull();
    }
    await los();
  };
  const e: DraftInput = { mailboxId: box(s(), von).id, to: [{ name: "Kunde", email: "kunde@extern.example" }], cc: [], bcc: [], subject: BETREFF, body: "Hallo", html: "<p>Hallo</p>", attachments: [], ...extra };
  let id = "";
  await h.change((d) => void (id = saveDraft(d, e)));
  const mail = () => s().mails.find((m) => m.id === id)!;
  /** Eingabe wie aus dem offenen Schreibfenster */
  const mit = (art: Art): DraftInput => ({ ...e, id, mailboxId: box(s(), art).id, conversationId: mail().conversationId, attachments: mail().attachments });
  const dort = (art: Art) => imPostfach(h, box(s(), art).address, BETREFF);
  const lage = (art: Art) => dort(art).map((m) => [m.isDraft ? "Entwurf" : "gesendet", (m._attachments as Json[]).map((a) => `${a.name}:${atob(a._content)}`).join()]);
  return { h, s, id, nach, los, ruhe, mail, mit, dort, lage };
}
/** ohne „Gelöschte Elemente“: dorthin legt Outlook gelöschte Entwürfe */
function imPostfach(h: Harness, adresse: string, betreff: string): Json[] {
  const mb = h.mock.mailbox(adresse);
  const weg = [...mb.folders.values()].find((f) => (f as Json)._wellKnown === "deleteditems")?.id;
  return ([...mb.messages.values()] as Json[]).filter((m) => m.subject === betreff && m.parentFolderId !== weg);
}
const gescheitert = (h: Harness) => h.sync.queue.recent.filter((r) => r.result === "failed").map((r) => `${r.op.kind}: ${r.text}`);

for (const von of ["personal", "shared"] as const)
  describe(von === "personal" ? "vom eigenen ins Firmenpostfach" : "vom Firmen- ins eigene Postfach", () => {
    it("gespeichert, abgeglichen, dann gesendet: genau eine Mail, vom neuen Absender", async () => {
      const l = await start(von, { attachments: [anhang("Plan.txt", "Plan")] });
      await l.h.change((d) => void saveDraft(d, l.mit(l.nach)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[], [["Entwurf", "Plan.txt:Plan"]]]);
      expect(l.mail()).toMatchObject({ mailboxId: box(l.s(), l.nach).id, isDraft: true });
      expect(l.mail().alteEntwuerfe?.every((a) => !a.graph.entwurf)).toBe(true);
      await l.h.change((d) => void sendMail(d, l.mit(l.nach)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[], [["gesendet", "Plan.txt:Plan"]]]);
      expect(l.mail().isDraft).toBeFalsy();
      expect(l.mail().from.email).toBe(box(l.s(), l.nach).address);
      expect(gescheitert(l.h)).toEqual([]);
      expect(l.s().mails.filter((m) => m.subject === BETREFF && !m.shared && !m.folderId.endsWith(":trash"))).toHaveLength(1);
    });

    it("gewechselt und sofort gesendet: genau eine Mail, steht danach nicht wieder als Entwurf da", async () => {
      const l = await start(von);
      await l.h.change((d) => void sendMail(d, l.mit(l.nach)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[], [["gesendet", ""]]]);
      expect(l.mail()).toMatchObject({ mailboxId: box(l.s(), l.nach).id });
      expect(l.mail().isDraft).toBeFalsy();
      expect(l.s().mails.filter((m) => m.subject === BETREFF && !m.shared && !m.folderId.endsWith(":trash"))).toHaveLength(1);
    });

    it("hin und zurück: ein Entwurf im ersten Postfach", async () => {
      const l = await start(von);
      l.h.store.mutate("hin", (d) => void saveDraft(d, l.mit(l.nach)));
      l.h.store.mutate("zurück", (d) => void saveDraft(d, l.mit(von)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[["Entwurf", ""]], []]);
      await l.h.change((d) => void saveDraft(d, l.mit(l.nach)));
      await l.ruhe();
      await l.h.change((d) => void saveDraft(d, l.mit(von)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[["Entwurf", ""]], []]);
    });

    it("Anhang, der nur am alten Entwurf in Outlook liegt, kommt mit", async () => {
      const l = await start(von);
      l.dort(von)[0]!._attachments.push({ id: "att-dort", name: "Dort.txt", contentType: "text/plain", size: 4, isInline: false, _content: btoa("Dort") });
      l.dort(von)[0]!.hasAttachments = true;
      l.dort(von)[0]!.changeKey = "dort-1";
      await l.h.change((d) => void saveDraft(d, { ...l.mit(von), subject: BETREFF, body: "Hallo!", html: "<p>Hallo!</p>" }));
      await l.ruhe();
      expect(l.mail().attachments.map((a) => a.name)).toEqual(["Dort.txt"]);
      await l.h.change((d) => void sendMail(d, { ...l.mit(l.nach), body: "Hallo!", html: "<p>Hallo!</p>" }));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[], [["gesendet", "Dort.txt:Dort"]]]);
    });

    it("jemand hat den alten Entwurf in Outlook ergänzt: er bleibt stehen, die Mail geht einmal vom neuen Absender", async () => {
      const l = await start(von);
      l.dort(von)[0]!._attachments.push({ id: "att-fremd", name: "Fremd.txt", contentType: "text/plain", size: 5, isInline: false, _content: btoa("Fremd") });
      l.dort(von)[0]!.changeKey = "fremd-1";
      await l.h.change((d) => void sendMail(d, l.mit(l.nach)));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[["Entwurf", "Fremd.txt:Fremd"]], [["gesendet", ""]]]);
      expect(l.mail().isDraft).toBeFalsy();
      // sichtbar als eigener Entwurf, nicht als dieselbe Mail
      expect(new Set(l.s().mails.map((m) => m.id)).size).toBe(l.s().mails.length);
    });

    it("alter Entwurf inzwischen in Outlook gesendet: nicht von selbst ein zweites Mal", async () => {
      const l = await start(von);
      const alt = l.dort(von)[0]!;
      alt.isDraft = false;
      await l.h.change((d) => void sendMail(d, l.mit(l.nach)));
      await l.los();
      expect(l.dort(l.nach).filter((m) => !m.isDraft)).toEqual([]);
      expect(l.mail().sendError?.unsicher).toBe(true);
    });

    it("gewechselt und verworfen: kein Entwurf bleibt liegen", async () => {
      const l = await start(von);
      l.h.store.mutate("wechseln", (d) => void saveDraft(d, l.mit(l.nach)));
      l.h.store.mutate("verwerfen", (d) => discardDraft(d, l.id));
      await l.ruhe();
      expect([l.lage(von), l.lage(l.nach)]).toEqual([[], []]);
    });
  });

it("gewechselt, während der erste Entwurf gerade entsteht: am Ende einer, im neuen Postfach", async () => {
  let wechsle: (() => void) | null = null;
  const l = await start("personal", {}, (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await f(input, init);
    if (wechsle && (init?.method ?? "GET") === "POST" && /\/messages$/.test(String(input))) {
      const w = wechsle;
      wechsle = null;
      w();
    }
    return res;
  }) as typeof fetch);
  let id = "";
  const s = l.s;
  const e = { ...l.mit("personal"), id: undefined, conversationId: undefined, subject: "Zweite 423" };
  wechsle = () => l.h.store.mutate("wechseln", (d) => void saveDraft(d, { ...e, id, mailboxId: box(s(), "shared").id }));
  l.h.store.mutate("neu", (d) => void (id = saveDraft(d, e)));
  await l.ruhe();
  const in_ = (art: Art) => imPostfach(l.h, box(s(), art).address, "Zweite 423").length;
  expect([in_("personal"), in_("shared")]).toEqual([0, 1]);
  expect(s().mails.find((m) => m.id === id)).toMatchObject({ mailboxId: box(s(), "shared").id, isDraft: true });
});

// ---- zweite Durchsicht (#428): der bisherige Entwurf geht höchstens einmal weg, nur in unserer letzten Fassung

for(const automatik of [false,true]) it("M1 – während das Schreibfenster offen ist in Outlook gesendet, Absender wechseln "+(automatik?"mit Zwischenspeichern":"direkt senden"),async()=>{
  const l=await start("personal");
  const eingabe={...l.mit("shared"),kennt:kenntnisVon(l.mail())};
  const item=l.mail().graph!.id;
  l.h.mock.clearPost();
  const antwort=await l.h.sync.transport.request({method:"POST",path:"/me/messages/"+item+"/send"});
  expect(antwort.status).toBe(202);
  expect(l.h.mock.post().filter(p=>p.art==="mail")).toHaveLength(1);
  if(automatik) {
    await l.h.change(d=>void saveDraft(d,eingabe));
    await l.los();
  }
  await l.h.change(d=>void sendMail(d,{...eingabe,kennt:kenntnisVon(eingabe)}));
  await l.los();
  expect(l.h.mock.post().filter(p=>p.art==="mail")).toHaveLength(1);
});

it("M3 – geänderten Outlook-Entwurf beim Absenderwechsel behalten, anderer Link",async()=>{
  const l=await start("personal",{html:'<p><a href="https://intern.example/planA">Hallo</a></p>'});
  const alt=l.dort("personal")[0]!;
  alt.body.content='<p><a href="https://intern.example/planB">Hallo</a></p>';
  alt.changeKey="AndererLink";
  await l.h.change(d=>void saveDraft(d,l.mit("shared")));
  await l.los();
  expect(l.dort("personal")[0]?.body?.content).toContain("planB");
});

it("M4 – während des Absenderwechsels stockt das Löschen, alter Entwurf geändert",async()=>{
  let sperre=false;
  const l=await start("shared",{},f=>(async(input,init)=>{
    if(sperre && init?.method==="DELETE" && String(input).includes("/messages/"))throw new TypeError("Failed to fetch");
    return f(input,init);
  }) as typeof fetch);
  sperre=true;
  await l.h.change(d=>void saveDraft(d,l.mit("personal")));
  const alt=l.dort("shared")[0]!;
  expect(alt).toBeTruthy();
  alt.body.content="Bitte Rechnung korrigieren";
  alt.changeKey="kollege";
  sperre=false;
  await l.los();
  expect(l.dort("shared")[0]?.body?.content).toContain("Bitte Rechnung korrigieren");
});

it("M5 – zwischenzeitlich Verbindungsfehler bei Löschen, Nutzer wechselt zurück und schreibt weiter",async()=>{
  let sperre=false;
  const l=await start("personal",{},f=>(async(input,init)=>{
    if(sperre && init?.method==="DELETE" && String(input).includes("/messages/"))throw new TypeError("Failed to fetch");
    return f(input,init);
  }) as typeof fetch);
  sperre=true;
  await l.h.change(d=>void saveDraft(d,l.mit("shared")));
  const input={...l.mit("personal"),body:"Neue Antwort",html:"<p>Neue Antwort</p>"};
  await l.h.change(d=>void saveDraft(d,input));
  sperre=false;
  await l.ruhe();
  // beide alten, deren Löschen je einmal scheiterte, bleiben für sich stehen
  expect(l.dort("personal").filter((m) => m.body.content.includes("Neue Antwort"))).toHaveLength(1);
  expect(l.mail()).toMatchObject({ isDraft: true, body: "Neue Antwort" });
  expect([l.lage("personal"), l.lage("shared")].map((x) => x.length)).toEqual([2, 1]);
});

it("M6 – Antwort nach Erstellen im zweiten Postfach weg, dann wieder zurück",async()=>{
  let weg=false;
  const l=await start("personal",{},f=>(async(input,init)=>{
    const res=await f(input,init);
    if(weg && init?.method==="POST" && String(input).endsWith("/messages")){
       weg=false; throw new TypeError("Failed to fetch");
    }
    return res;
  }) as typeof fetch);
  weg=true;
  await l.h.change(d=>void saveDraft(d,l.mit("shared")));
  await l.h.change(d=>void saveDraft(d,l.mit("personal")));
  await l.ruhe();
  // der Entwurf, dessen Antwort verloren ging, bleibt im anderen Postfach für sich stehen: doppelt ist besser als weg
  expect(l.lage("personal")).toEqual([["Entwurf", ""]]);
  expect(l.mail()).toMatchObject({ mailboxId: box(l.s(), "personal").id, isDraft: true });
});

for (const fall of ["Netzfehler", "Antwort verloren"] as const)
  it(`${fall} beim Löschen des alten Entwurfs: genau ein Versuch, auch nach weiterem Speichern und Senden`, async () => {
    let versuche = 0;
    const l = await start("personal", {}, (f) => (async (input, init) => {
      if (init?.method !== "DELETE" || !String(input).includes("/messages/")) return f(input, init);
      versuche += 1;
      if (fall === "Antwort verloren") await f(input, init);
      throw new TypeError("Failed to fetch");
    }) as typeof fetch);
    await l.h.change((d) => void saveDraft(d, l.mit("shared")));
    await l.ruhe();
    await l.h.change((d) => void saveDraft(d, { ...l.mit("shared"), body: "Mehr", html: "<p>Mehr</p>" }));
    await l.ruhe();
    await l.h.change((d) => void sendMail(d, { ...l.mit("shared"), body: "Mehr", html: "<p>Mehr</p>" }));
    await l.ruhe();
    expect(versuche).toBe(1);
    expect(l.lage("shared")).toEqual([["gesendet", ""]]);
    expect(l.lage("personal")).toHaveLength(fall === "Netzfehler" ? 1 : 0);
    expect(l.mail().isDraft).toBeFalsy();
    expect(new Set(l.s().mails.map((m) => m.id)).size).toBe(l.s().mails.length);
  });

for (const weg of ["gespeichert", "verworfen", "Lesen gescheitert"] as const)
  it(`Exchange beachtet If-Match beim Löschen nicht, ${weg}: der alte Entwurf mit der Änderung vom Kollegen bleibt`, async () => {
    let kaputt = false;
    let geloescht = 0;
    const l = await start("shared", {}, (f) => (async (input, init) => {
      const url = decodeURIComponent(String(input));
      if (kaputt && (init?.method ?? "GET") === "GET" && url.includes("$select=changeKey,isDraft")) throw new TypeError("Failed to fetch");
      if (init?.method !== "DELETE" || !url.includes("/messages/")) return f(input, init);
      geloescht += 1;
      const headers = new Headers(init.headers);
      headers.delete("if-match");
      return f(input, { ...init, headers });
    }) as typeof fetch);
    const alt = l.dort("shared")[0]!;
    if (weg === "verworfen") {
      // gewechselt, der neue Entwurf kommt nicht durch, dann verworfen: der alte ist noch vorgemerkt
      l.h.store.applyExternal((d) => void saveDraft(d, l.mit("personal")));
      await l.los();
      expect(l.mail().alteEntwuerfe?.[0]?.graph.entwurf?.fassung).toBe(alt.changeKey);
    }
    if (weg !== "Lesen gescheitert") {
      alt.body.content = "Korrektur vom Kollegen";
      alt.changeKey = "kollege";
    }
    kaputt = weg === "Lesen gescheitert";
    await l.h.change((d) => void (weg === "verworfen" ? discardDraft(d, l.id) : saveDraft(d, l.mit("personal"))));
    await l.los();
    expect(geloescht).toBe(0);
    expect(l.dort("shared")).toHaveLength(1);
    if (weg !== "Lesen gescheitert") expect(l.dort("shared")[0]!.body.content).toContain("Korrektur vom Kollegen");
    expect(l.lage("personal")).toHaveLength(weg === "verworfen" ? 0 : 1);
  });
