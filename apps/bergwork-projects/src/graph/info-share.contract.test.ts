// Zwei Geräte, nur der Veröffentlicher hat info@. Echte Store/Queue/Graph-/MIME-Pfade.
import { describe, it, expect } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { contextMailboxes, listConversations, replyInput, sendMail, setConversationDone } from "../domain/mail-actions";
import { syncSharedMails, hiddenCopies, setPrivate, setConversationSharing, shareCatchUpPlan, copyOf } from "../domain/mail-share";
import { asLinkDoc as asLinkDoc0164, mergeLinkDoc0164, planMailLinks as planMailLinks0164, type MailLinkDoc } from "../domain/mail-links-0164.fixture";
import { setCompanyMailbox } from "../domain/einrichtung";
import { harness, type Harness } from "./testing";
import { onAppLog } from "../platform/applog";
import { drivePath } from "./mock/store";
import { knownLocks } from "../domain/link-claim";
import { mimeAttachments, parseMime } from "./mime";
import type { MailIndexDoc } from "./mailshare";
const P = "p-uferbogen";
const people = seed().people;
const M = people.find(p => p.id === "u-tobias")!.email;
const F = people.find(p => p.id === "u-alex")!.email;
const flush = async (h: Harness) => { for(let i=0;i<8 && h.sync.queue.size;i++) await h.sync.flush(); };
const indexes = (h: Harness) => h.mock.allRequests().filter(r => r.method === "PUT" && /\.bergwork\/mails\/index\.json/.test(r.path)).map(r => (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as MailIndexDoc);
async function team() {
 const m = await harness({user:M, oneDriveAlle:true});
 const info=m.store.getState().mailboxes.find(b=>b.kind==="shared")!.address;
 await m.change(d=>{setCompanyMailbox(d,{kind:"mailbox",address:info});}); await flush(m);
 const f = await harness({mock:m.mock,user:F, wrapFetch: fetch => async (input, init) => {
   const u = decodeURIComponent(String(input instanceof Request ? input.url : input));
   if (/\/users\/.+\/(messages|mailFolders)(\/|\?)/.test(u)) return new Response(JSON.stringify({error:{code:"ErrorAccessDenied",message:"Access denied"}}),{status:403,headers:{"content-type":"application/json"}});
   return fetch(input,init);
 }});
 await m.change(d => { d.setup!.shareProjectMails=true; const p=d.projects.find(p=>p.id===P)!; p.memberIds=[...new Set([...p.memberIds,d.me,f.store.getState().me])]; });
 await flush(m); await f.pull();
 return {m,f, info:m.store.getState().mailboxes.find(b=>b.kind==="shared")!.address};
}
function incoming(h: Harness, info:string) {
 const msg=h.mock.receive(info,{subject:"Projektunterlagen",from:"sender@example.org",body:"Originalinhalt",internetMessageId:"<info-hotfix@example.org>"});
 msg.hasAttachments=true;
 msg._attachments.push({id:"att-info",name:"plan.txt",contentType:"text/plain",size:4,isInline:false,_content:btoa("PLAN")});
 msg._mime=btoa(["From: sender@example.org",`To: ${info}`,"Subject: Projektunterlagen","Message-ID: <info-hotfix@example.org>","X-Original-Header: erhalten","MIME-Version: 1.0",'Content-Type: multipart/mixed; boundary="b"',"","--b","Content-Type: text/plain","","Originalinhalt","--b",'Content-Type: text/plain; name="plan.txt"','Content-Disposition: attachment; filename="plan.txt"',"Content-Transfer-Encoding: base64","",btoa("PLAN"),"--b--", ""].join("\r\n"));
 return msg;
}
describe("info@ für das Projektteam",()=>{
 it("persönlicher Parallelempfänger mit anderer Conversation-ID sieht dieselbe Mail nur einmal", async () => {
  const {m,f,info}=await team(); const msg=incoming(m,info);
  f.mock.receive(F,{subject:"Projektunterlagen",from:"sender@example.org",body:"Originalinhalt",internetMessageId:msg.internetMessageId,conversationId:"personal-parallel-thread"});
  await m.pull(); await f.pull();
  const original=m.store.getState().mails.find(x=>!x.shared && x.internetMessageId===msg.internetMessageId)!;
  await m.change(d=>assignConversation(d,original.conversationId,P)); await flush(m); await f.pull(); await flush(f);
  const s=f.store.getState(); const boxes=contextMailboxes(s,{scope:"personal",projectId:P});
  const visible=listConversations(s,boxes,"project:all",P).flatMap(c=>c.mails).filter(x=>x.internetMessageId===msg.internetMessageId);
  expect(visible).toHaveLength(1);
  expect(visible[0]!.shared).toBeUndefined();
  await f.change(d=>setConversationDone(d,visible[0]!.conversationId,contextMailboxes(d,{scope:"personal",projectId:P}),true)); await flush(f);
  expect(f.store.getState().mails.filter(x=>x.shared && x.internetMessageId===msg.internetMessageId).every(x=>x.done)).toBe(true);
 });
 it("zwei berechtigte Geräte veröffentlichen dasselbe Original nur einmal", async () => {
  const {m,info}=await team();
  const msg=incoming(m,info);
  const second=await harness({mock:m.mock,user:M});
  await m.pull(); await second.pull();
  const original=m.store.getState().mails.find(x=>!x.shared && x.internetMessageId===msg.internetMessageId)!;
  const other=second.store.getState().mails.find(x=>!x.shared && x.internetMessageId===msg.internetMessageId)!;
  expect(original).toBeTruthy(); expect(other).toBeTruthy();
  m.store.mutate("Zuordnung",d=>assignConversation(d,original.conversationId,P));
  second.store.mutate("Zuordnung",d=>assignConversation(d,other.conversationId,P));
  await Promise.all([flush(m),flush(second)]);
  await m.pull(); await second.pull();
  expect(indexes(m).at(-1)?.mails.filter(e=>e.messageId===original.internetMessageId)).toHaveLength(1);
  expect(m.store.getState().mails.filter(x=>x.shared && x.internetMessageId===original.internetMessageId)).toHaveLength(1);
  expect(second.store.getState().mails.filter(x=>x.shared && x.internetMessageId===original.internetMessageId)).toHaveLength(1);
  expect([...m.sync.queue.recent,...second.sync.queue.recent].filter(r=>r.result==="failed").map(r=>r.op.kind)).toEqual([]);
 });
 it("mehrdeutiges Wiederfinden veröffentlicht kein anderes Exemplar derselben Message-ID", async () => {
  let ambiguous=false;
  let m!: Harness;
  m=await harness({user:M,wrapFetch:fetch=>async(input,init)=>{
   const url=String(input instanceof Request?input.url:input);
   if(ambiguous && /\/messages\/[^/]+\/\$value/.test(url)) {
    ambiguous=false;
    for(const box of m.mock.tenant.mailboxes.values()) for(const mail of box.messages.values()) mail.singleValueExtendedProperties=[];
    return new Response(JSON.stringify({error:{code:"ErrorItemNotFound",message:"gone"}}),{status:404,headers:{"content-type":"application/json"}});
   }
   return fetch(input,init);
  }});
  const info=m.store.getState().mailboxes.find(b=>b.kind==="shared")!.address;
  const msg=incoming(m,info);
  m.mock.receive(info,{subject:"Projektunterlagen",from:"sender@example.org",body:"anderes Exemplar",internetMessageId:msg.internetMessageId});
  await m.pull();
  const original=m.store.getState().mails.find(x=>x.graph?.id===msg.id)!;
  ambiguous=true;
  await m.change(d=>{d.setup!.shareProjectMails=true;assignConversation(d,original.conversationId,P);}); await flush(m);
  expect(indexes(m).flatMap(d=>d.mails).some(e=>e.messageId===original.internetMessageId)).toBe(false);
  expect(m.sync.queue.recent.some(r=>r.op.kind==="mailShare.put" && r.result==="failed")).toBe(true);
 });
 it("fehlende MIME-Quelle ergibt weder synthetische EML noch ein Erfolgssignal", async () => {
  let deny=false;
  const m=await harness({user:M,wrapFetch:fetch=>async(input,init)=>{
   const url=String(input instanceof Request?input.url:input);
   if(deny && /\/messages\/[^/]+\/\$value/.test(url)) return new Response(JSON.stringify({error:{code:"ErrorItemNotFound",message:"gone"}}),{status:404,headers:{"content-type":"application/json"}});
   return fetch(input,init);
  }});
  const info=m.store.getState().mailboxes.find(b=>b.kind==="shared")!.address;
  const msg=incoming(m,info); await m.pull();
  const original=m.store.getState().mails.find(x=>x.graph?.id===msg.id)!;
  deny=true;
  await m.change(d=>{d.setup!.shareProjectMails=true;assignConversation(d,original.conversationId,P);}); await flush(m);
  const copy=m.store.getState().mails.find(x=>x.shared && x.internetMessageId===original.internetMessageId)!;
  expect(copy).toBeTruthy(); expect(copy.graph).toBeUndefined();
  expect(indexes(m).flatMap(d=>d.mails).some(e=>e.messageId===original.internetMessageId)).toBe(false);
  expect(m.sync.queue.recent.some(r=>r.op.ref===copy.id && r.result==="failed")).toBe(true);
 });
 it("Original-MIME teilen, persönliches Empfängergerät ohne Firmenzugriff liest/antwortet, Nichtmitglied sieht nichts",async()=>{
  const {m,f,info}=await team(); const msg=incoming(m,info); await m.pull();
  const original=m.store.getState().mails.find(x=>x.graph?.id===msg.id)!;
  await m.change(d=>assignConversation(d,original.conversationId,P)); await flush(m);
  expect(indexes(m).at(-1)?.mails.filter(e=>e.messageId===original.internetMessageId),"info@ muss im Projektindex liegen").toHaveLength(1);
  const eml=m.mock.allRequests().find(r=>r.method==="PUT" && /\/mails\/[^/]+\.eml:\/content/.test(r.path) && String(r.body).includes("X-Original-Header: erhalten"))!;
  expect(String(eml.body)).toContain("X-Original-Header: erhalten");
  expect(new TextDecoder().decode(mimeAttachments(new TextEncoder().encode(String(eml.body)))[0]!.bytes)).toBe("PLAN");
  await f.pull(); const s=f.store.getState(); const copy=s.mails.find(x=>x.shared && x.internetMessageId===original.internetMessageId)!;
  expect(copy?.body).toContain("Originalinhalt"); expect(copy.attachments[0]?.name).toBe("plan.txt");
  expect(listConversations(s,contextMailboxes(s,{scope:"personal",projectId:P}),"project:all",P).some(c=>c.mails.includes(copy))).toBe(true);
  await f.change(d=>void sendMail(d,{...replyInput(d,copy,"replyAll"),body:"Antwort aus eigenem Postfach"})); await flush(f);
  const sent=f.mock.requests.find(r=>r.method==="POST" && r.path==="/me/messages" && /text\/plain/.test(r.headers["content-type"]??""))!;
  const mime=parseMime(new TextDecoder().decode(Uint8Array.from(atob(String(sent.body).trim()),c=>c.charCodeAt(0))));
  expect(mime.inReplyTo).toBe(original.internetMessageId); expect(mime.from?.email.toLowerCase()).toBe(F.toLowerCase());
  f.store.applyExternal(d=>{const p=d.projects.find(p=>p.id===P)!; p.ownerId="other";p.memberIds=[];});
  expect(hiddenCopies(f.store.getState()).has(copy.id)).toBe(true);
  expect(m.mock.violations).toEqual([]);
 });
});

/** Schreibzugriffe eines Geräts auf geteilte Projektmails (`.bergwork/mails/…`) */
function schreibt() {
 const puts: { url: string; body: string }[] = [];
 const text = (b: unknown) => (typeof b === "string" ? b : b instanceof Uint8Array || b instanceof ArrayBuffer ? new TextDecoder().decode(b) : "");
 const r = { puts, sperreMailsJson: false, wrapFetch: (f: typeof fetch): typeof fetch => async (input, init) => {
  const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method === "PUT" && /\.bergwork\/mails\//.test(url)) puts.push({ url, body: text(init?.body) });
  // Gerät vor 0.1.65: schreibt kein „nur für mich“ in mails.json
  if (r.sperreMailsJson && method === "PUT" && /\.bergwork\/mails\.json/.test(url)) return new Response(JSON.stringify({ error: { code: "accessDenied", message: "Access denied" } }), { status: 403, headers: { "content-type": "application/json" } });
  return f(input, init);
 },
 /** .eml dieses Geräts mit dieser Message-ID */
 eml: (msgId: string) => puts.filter(p => /\.eml/.test(p.url) && p.body.includes(msgId)) };
 return r;
}
/** A und B lesen beide info@, beide im Projektteam */
async function beideMitInfo() {
 const ra = schreibt(), rb = schreibt();
 const a = await harness({ user: M, wrapFetch: ra.wrapFetch, oneDriveAlle: true });
 const info = a.store.getState().mailboxes.find(b => b.kind === "shared")!.address;
 await a.change(d => { setCompanyMailbox(d, { kind: "mailbox", address: info }); }); await flush(a);
 const b = await harness({ mock: a.mock, user: F, wrapFetch: rb.wrapFetch });
 await a.change(d => { d.setup!.shareProjectMails = true; const p = d.projects.find(p => p.id === P)!; p.memberIds = [...new Set([...p.memberIds, d.me, b.store.getState().me])]; });
 await flush(a); await b.pull();
 expect(b.store.getState().mailboxes.some(x => x.kind === "shared" && x.address === info)).toBe(true);
 return { a, b, ra, rb, info };
}
const original = (h: Harness, msgId: string) => h.store.getState().mails.find(x => !x.shared && x.internetMessageId === msgId && h.store.getState().mailboxes.find(b => b.id === x.mailboxId)?.kind === "shared")!;
/** Message-ID steht in einem Index genau einmal und in keinem doppelt */
const einmalImIndex = (h: Harness, msgId: string) => { const n = indexes(h).map(d => d.mails.filter(e => e.messageId === msgId).length); return n.includes(1) && n.every(x => x <= 1); };
const failed = (...hs: Harness[]) => hs.flatMap(h => h.sync.queue.recent).filter(r => r.result === "failed").map(r => `${r.op.kind}: ${r.text}`);
/** Abgleich wie im Betrieb: Abruf (Outlook-Ordner, mails.json, Nachträge, angekündigter Nachzug), Warteschlange */
async function abgleich(h: Harness) { await h.pull(); await flush(h); }
/** Mail sichtbar im Projekt (Projektteam ohne info@: als Kopie mit Inhalt) */
const imProjekt = (h: Harness, msgId: string) => { const s = h.store.getState(); return listConversations(s, contextMailboxes(s, { scope: "personal", projectId: P }), "project:all", P).flatMap(c => c.mails).find(x => x.internetMessageId === msgId); };
/** zweite Nachricht in derselben info@-Unterhaltung (Antwort des Absenders) */
function antwort(h: Harness, info: string, first: { id?: unknown }, msgId: string) {
 const conv = h.mock.mailbox(info).messages.get(String(first.id))!.conversationId;
 const msg = h.mock.receive(info, { subject: "AW: Projektunterlagen", from: "sender@example.org", body: "Nachtrag zum Plan", internetMessageId: msgId, conversationId: conv });
 msg._mime = btoa(["From: sender@example.org", `To: ${info}`, "Subject: AW: Projektunterlagen", `Message-ID: ${msgId}`, "MIME-Version: 1.0", "Content-Type: text/plain", "", "Nachtrag zum Plan", ""].join("\r\n"));
 return msg;
}
/** Zuordnung wie vor 0.1.65: mails.json mit Stempel `by`, nichts aus info@ geteilt, keine eigene Wahl gemerkt */
async function zugeordnetVorUpdate(h: Harness, c: string, privat = false) {
 await h.change(d => { d.setup!.shareProjectMails = false; assignConversation(d, c, P); delete d.personalSetup?.[d.me]?.assignedMail; }); await flush(h);
 await h.change(d => { d.setup!.shareProjectMails = true; if (privat) setPrivate(d, c, true, d.me); }); await flush(h);
 expect(h.store.getState().personalSetup?.[h.store.getState().me]?.assignedMail ?? []).not.toContain(c);
 expect(h.store.getState().mails.some(x => x.shared && x.conversationId === c)).toBe(false);
 const keys = h.store.getState().mails.filter(x => x.conversationId === c && !x.shared).map(x => x.internetMessageId!);
 const entries = h.store.getState().mailLinks?.[P]?.entries ?? {};
 expect(keys.some(k => entries[k] && entries[k]!.by === h.store.getState().me )).toBe(true);
}

describe("info@-Altbestand nachziehen (FUND 90)", () => {
 it("vor dem Update von A zugeordnet (mails.json by = A): A's Gerät teilt alle Nachrichten, das Projektteam ohne info@ sieht sie", async () => {
  const { m, f, info } = await team();
  const first = incoming(m, info); const second = antwort(m, info, first, "<info-hotfix-alt-2@example.org>");
  await m.pull();
  const c = original(m, first.internetMessageId!).conversationId;
  expect(original(m, second.internetMessageId!).conversationId).toBe(c);
  await zugeordnetVorUpdate(m, c);
  const plan = shareCatchUpPlan(m.store.getState());
  expect(plan.conversations).toContain(c);
  expect(plan.messages).toBeGreaterThanOrEqual(2);
  await abgleich(m); await abgleich(m);
  const index = indexes(m).at(-1)!.mails;
  expect(index.filter(e => e.messageId === first.internetMessageId)).toHaveLength(1);
  expect(index.filter(e => e.messageId === second.internetMessageId)).toHaveLength(1);
  await abgleich(m);
  expect(indexes(m).at(-1)!.mails.filter(e => e.messageId === second.internetMessageId)).toHaveLength(1);
  await f.pull();
  expect(imProjekt(f, first.internetMessageId!)?.body).toContain("Originalinhalt");
  expect(imProjekt(f, second.internetMessageId!)?.body).toContain("Nachtrag zum Plan");
  expect(failed(m)).toEqual([]);
 });
 it("dasselbe mit „nur für mich“ bei A: keine .eml", async () => {
  const { m, info } = await team();
  const first = incoming(m, info); await m.pull();
  const c = original(m, first.internetMessageId!).conversationId;
  await zugeordnetVorUpdate(m, c, true);
  m.mock.clearRequests();
  const plan = shareCatchUpPlan(m.store.getState());
  expect(plan.conversations).not.toContain(c);
  expect(plan.skipped.privat).toBeGreaterThanOrEqual(1);
  await abgleich(m); await abgleich(m); await abgleich(m);
  expect(m.mock.allRequests().filter(r => r.method === "PUT" && /\.bergwork\/mails\/.*\.eml/.test(r.path) && String(r.body).includes(first.internetMessageId!))).toEqual([]);
  expect(m.store.getState().mails.some(x => x.shared && x.internetMessageId === first.internetMessageId)).toBe(false);
 });
 it("Altbestand nur im info@-Projektordner, Nachtrag durch das lesende Gerät (by = es selbst): Planzeile einen Abgleich vor dem Schreiben, dann alle Nachrichten geteilt, Florian sieht sie", async () => {
  const { m, f, info } = await team();
  const first = incoming(m, info); const second = antwort(m, info, first, "<info-hotfix-alt-3@example.org>");
  await m.pull();
  const c = original(m, first.internetMessageId!).conversationId;
  // wie der Abgleich, der den Projektordner erkennt (graph/map.ts): ohne Auftrag, ohne eigene Wahl
  m.store.applyExternal(d => assignConversation(d, c, P, "outlook"));
  const zeilen: string[] = [];
  const weg = onAppLog((_l, text) => void (text.startsWith("[teilen] Nachzug geplant") && zeilen.push(text)));
  const runden: { zeilen: number; eml: number }[] = [];
  const emlPuts = () => m.mock.allRequests().filter(r => r.method === "PUT" && /\.bergwork\/mails\/.*\.eml/.test(r.path) && String(r.body).includes(first.internetMessageId!)).length;
  for (let i = 0; i < 4; i++) { await abgleich(m); runden.push({ zeilen: zeilen.length, eml: emlPuts() }); }
  weg();
  expect(m.store.getState().mailLinks?.[P]?.entries[first.internetMessageId!]?.by).toBe(m.store.getState().me);
  const erste = runden.findIndex(r => r.eml > 0);
  expect(erste, JSON.stringify(runden)).toBeGreaterThan(0);
  expect(runden[erste - 1]!.zeilen).toBeGreaterThan(0);
  expect(runden[erste - 1]!.eml).toBe(0);
  expect(zeilen.some(z => /Nachzug geplant: \d+ Unterhaltungen, \d+ Nachrichten \(ausgeschlossen: privat \d+, fremd zugeordnet \d+, nur Outlook-Ordner \d+\)/.test(z)), zeilen.join("\n")).toBe(true);
  const index = indexes(m).at(-1)!.mails;
  expect(index.filter(e => e.messageId === first.internetMessageId)).toHaveLength(1);
  expect(index.filter(e => e.messageId === second.internetMessageId)).toHaveLength(1);
  await f.pull();
  expect(imProjekt(f, first.internetMessageId!)?.body).toContain("Originalinhalt");
  expect(imProjekt(f, second.internetMessageId!)?.body).toContain("Nachtrag zum Plan");
 });
 it("A hatte „nur für mich“, Eintrag von B nachgetragen (by = B); A startet 0.1.65 zuerst, dann B: keine .eml", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const msg = incoming(a, info); await a.pull(); await b.pull();
  // vor dem Update: Teilen aus, A ordnet „nur für mich“ zu, sein Gerät schreibt nichts in mails.json
  await a.change(d => { d.setup!.shareProjectMails = false; }); await flush(a); await b.pull();
  ra.sperreMailsJson = true;
  const ca = original(a, msg.internetMessageId!).conversationId;
  await a.change(d => assignConversation(d, ca, P, "bergwork", false)); await flush(a);
  // B's Gerät trägt die Unterhaltung aus dem info@-Projektordner nach
  await abgleich(b);
  const cb = original(b, msg.internetMessageId!).conversationId;
  if (!b.store.getState().conversations[cb]) b.store.applyExternal(d => assignConversation(d, cb, P, "outlook"));
  await abgleich(b); await abgleich(b);
  expect(b.store.getState().mailLinks?.[P]?.entries[msg.internetMessageId!]).toMatchObject({ by: b.store.getState().me });
  expect(b.store.getState().mailLinks?.[P]?.private?.[msg.internetMessageId!]).toBeUndefined();
  // Update: A zuerst – trägt seine frühere Wahl nach
  ra.sperreMailsJson = false;
  await abgleich(a); await abgleich(a);
  // Sperre im eigenen Bereich; B's Eintrag bleibt, wie er ist
  expect(a.store.getState().mailLinks?.[P]?.private?.[msg.internetMessageId!]?.by).toBe(a.store.getState().me);
  expect(a.store.getState().mailLinks?.[P]?.entries[msg.internetMessageId!]).toMatchObject({ by: b.store.getState().me });
  await a.change(d => { d.setup!.shareProjectMails = true; }); await flush(a);
  for (let i = 0; i < 4; i++) { await abgleich(b); await abgleich(a); }
  expect(shareCatchUpPlan(b.store.getState()).skipped.privat).toBeGreaterThan(0);
  expect(ra.eml(msg.internetMessageId!)).toEqual([]);
  expect(rb.eml(msg.internetMessageId!)).toEqual([]);
  expect([a, b].flatMap(h => h.store.getState().mails).filter(x => x.shared && x.internetMessageId === msg.internetMessageId)).toEqual([]);
 });
 it("B mit info@ teilt eine von A (vor dem Update) zugeordnete Unterhaltung nicht; A's Gerät teilt", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const first = incoming(a, info); await a.pull(); await b.pull();
  await zugeordnetVorUpdate(a, original(a, first.internetMessageId!).conversationId);
  await abgleich(b); await abgleich(b);
  expect(shareCatchUpPlan(b.store.getState()).skipped["fremd zugeordnet"]).toBeGreaterThan(0);
  expect(rb.eml(first.internetMessageId!)).toEqual([]);
  await abgleich(a); await abgleich(a); await abgleich(b);
  expect(ra.eml(first.internetMessageId!)).toHaveLength(1);
  expect(rb.eml(first.internetMessageId!)).toEqual([]);
  expect(failed(a)).toEqual([]);
 });
});

describe("info@: nur wer zuordnet, teilt (FUND 89)", () => {
 /** B sieht die Mail im info@-Projektordner (Abgleich), beide gleichen mehrfach ab */
 async function abgleichen(a: Harness, b: Harness, msgId: string) {
  await abgleich(b);
  const c = original(b, msgId).conversationId;
  // erkennt B's Abgleich den info@-Projektordner nicht selbst, wie er es täte (graph/map.ts)
  if (!b.store.getState().conversations[c]) b.store.applyExternal(d => assignConversation(d, c, P, "outlook"));
  await abgleich(b); await abgleich(a); await abgleich(b); await abgleich(a);
 }
 it("A ordnet „nur für mich“ zu: nach den Abgleichen beider Geräte weder .eml noch Index-Eintrag im Projekt", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const msg = incoming(a, info); await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msg.internetMessageId!).conversationId, P, "bergwork", false)); await flush(a);
  await abgleichen(a, b, msg.internetMessageId!);
  expect(ra.eml(msg.internetMessageId!)).toEqual([]);
  expect(rb.eml(msg.internetMessageId!)).toEqual([]);
  expect(indexes(a).flatMap(d => d.mails).some(e => e.messageId === msg.internetMessageId)).toBe(false);
  expect([a, b].flatMap(h => h.store.getState().mails).filter(x => x.shared && x.internetMessageId === msg.internetMessageId)).toEqual([]);
 });
 it("Gegenprobe: A teilt, nur A's Gerät schreibt; B schreibt nichts doppelt, auch keine neue Mail der Unterhaltung", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const msg = incoming(a, info); await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msg.internetMessageId!).conversationId, P)); await flush(a);
  await abgleichen(a, b, msg.internetMessageId!);
  expect(ra.eml(msg.internetMessageId!)).toHaveLength(1);
  expect(rb.eml(msg.internetMessageId!)).toEqual([]);
  expect(einmalImIndex(a, msg.internetMessageId!)).toBe(true);
  antwort(a, info, msg, "<info-hotfix-2@example.org>");
  await abgleichen(a, b, "<info-hotfix-2@example.org>");
  expect(original(a, "<info-hotfix-2@example.org>").conversationId).toBe(original(a, msg.internetMessageId!).conversationId);
  expect(ra.eml("<info-hotfix-2@example.org>")).toHaveLength(1);
  expect(rb.eml("<info-hotfix-2@example.org>")).toEqual([]);
  expect(ra.eml(msg.internetMessageId!)).toHaveLength(1);
  expect(failed(a)).toEqual([]);
 });
 it("eigene Zuordnung folgt dem Konto: zweites Gerät von A (Neuinstallation) teilt neue info@-Mails der Unterhaltung", async () => {
  const { a, b, ra, info } = await beideMitInfo();
  const msg = incoming(a, info); await a.pull();
  const c = original(a, msg.internetMessageId!).conversationId;
  await a.change(d => assignConversation(d, c, P)); await flush(a);
  expect(failed(a)).toEqual([]);
  // gespeichert in den persönlichen Einstellungen (OneDrive-App-Ordner)
  const einstellungen = a.mock.allRequests().filter(r => r.method === "PUT" && /einstellungen\.json/.test(r.path)).map(r => String(typeof r.body === "string" ? r.body : JSON.stringify(r.body)));
  expect(einstellungen.some(x => x.includes("assignedMail") && x.includes(c))).toBe(true);
  const rz = schreibt();
  const zweites = await harness({ mock: a.mock, user: M, wrapFetch: rz.wrapFetch });
  await abgleich(zweites);
  const sz = zweites.store.getState();
  expect(sz.personalSetup?.[sz.me]?.assignedMail).toContain(c);
  // neue Mail, nur das zweite Gerät läuft
  antwort(a, info, msg, "<info-hotfix-zweit@example.org>");
  await abgleich(zweites); await abgleich(zweites);
  expect(rz.eml("<info-hotfix-zweit@example.org>")).toHaveLength(1);
  expect(einmalImIndex(a, "<info-hotfix-zweit@example.org>")).toBe(true);
  expect(failed(a, zweites)).toEqual([]);
  void b; void ra;
 });
});

/** zuletzt geschriebene mails.json des Projekts (Mock) */
function mailsJson(h: Harness): MailLinkDoc & { private?: Record<string, { by: string; at: string; origin?: string }>; unlocked?: Record<string, { by: string; at: string; origin?: string }> } {
 const folder = h.store.getState().projects.find(p => p.id === P)!.graph!.extra!.folderId!;
 const put = h.mock.allRequests().filter(r => r.method === "PUT" && r.path.includes(folder) && /\.bergwork\/mails\.json/.test(r.path)).at(-1)!;
 return (typeof put.body === "string" ? JSON.parse(put.body) : put.body) as MailLinkDoc;
}
/** dritte Person: dieselbe Mail persönlich in CC, eigene Antwort, liest auch info@ */
async function mitC(a: Harness, info: string, msgId: string) {
 const rc = schreibt(); const moves: string[] = [];
 const C = people.find(p => p.id === "u-mira")!.email;
 const c = await harness({ mock: a.mock, user: C, wrapFetch: f => { const w = rc.wrapFetch(f); return async (input, init) => {
  const url = String(input instanceof Request ? input.url : input).split("?")[0]!;
  if ((init?.method ?? "GET").toUpperCase() === "POST" && /\/move$/.test(url)) moves.push(url);
  return w(input, init);
 }; } });
 await a.change(d => { const p = d.projects.find(p => p.id === P)!; p.memberIds = [...new Set([...p.memberIds, c.store.getState().me])]; }); await flush(a);
 c.mock.receive(C, { subject: "Projektunterlagen", from: "sender@example.org", body: "Originalinhalt", internetMessageId: msgId, conversationId: "c-persoenlich" });
 await c.pull();
 const persoenlich = () => { const sc = c.store.getState(); return sc.mails.find(x => !x.shared && x.internetMessageId === msgId && sc.mailboxes.find(b => b.id === x.mailboxId)?.kind === "personal")!; };
 return { c, rc, moves, C, persoenlich };
}

describe("„nur für mich“ ist keine Zuordnung, für kein Gerät und keine Fassung (FUND 92)", () => {
 it("A stellt privat ohne fremden Eintrag: bei C keine Zuordnung, kein Verschieben, keine Zeile „zugeordnet von A“, nirgends .eml", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  const { c, rc, moves, C, persoenlich } = await mitC(a, info, msgId);
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  // C antwortet aus dem eigenen Postfach
  const reply = c.mock.sent(C, { subject: "AW: Projektunterlagen", from: C, to: ["sender@example.org"], body: "Danke", conversationId: "c-persoenlich" });
  Object.assign(c.mock.mailbox(C).messages.get(reply.id)!, { internetMessageId: "<c-antwort@mock.outlook>", _inReplyTo: msgId, _references: [msgId] });
  for (let i = 0; i < 3; i++) { await abgleich(a); await abgleich(b); await abgleich(c); }
  const sa = a.store.getState();
  expect(sa.mailLinks?.[P]?.private?.[msgId]?.by).toBe(sa.me);
  expect(sa.mailLinks?.[P]?.entries[msgId]).toBeUndefined();
  expect(mailsJson(a).mails[msgId]).toBeUndefined();
  const sc = c.store.getState();
  expect(sc.conversations[persoenlich().conversationId]).toBeUndefined();
  expect(moves).toEqual([]);
  const aName = sa.people.find(p => p.id === sa.me)!.name;
  expect(sc.sync.filter(e => e.text.includes(aName) && e.text.includes("Projektunterlagen"))).toEqual([]);
  for (const r of [ra, rb, rc]) expect(r.eml(msgId)).toEqual([]);
  expect(failed(a, b, c)).toEqual([]);
 });
 it("Planer und Leser von 0.1.64 machen aus der geschriebenen mails.json keine Zuordnung (Gegenprobe: Sperre wie in 471d3e932 im Eintrag → Zuordnung)", async () => {
  const { a, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  const { c, persoenlich } = await mitC(a, info, msgId);
  await a.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  const doc = mailsJson(a);
  expect(doc.private?.[msgId]).toBeTruthy();
  const als0164 = (d: MailLinkDoc) => { const s = structuredClone(c.store.getState()); s.mailLinks = { [P]: mergeLinkDoc0164(undefined, asLinkDoc0164(d), { id: "item", eTag: "e1" }) }; return planMailLinks0164(s); };
  const conv = persoenlich().conversationId;
  expect(als0164(doc).filter(x => x.conversationId === conv)).toEqual([]);
  const wie471 = { ...doc, mails: { ...doc.mails, [msgId]: { by: a.store.getState().me, at: doc.private![msgId]!.at, private: true } } } as MailLinkDoc;
  expect(als0164(wie471).find(x => x.conversationId === conv)?.projectId).toBe(P);
 });
 it("ein Schreibvorgang auf dem Weg von 0.1.64 (updateLinkFile ohne Sperren-Änderung) behält die Sperre", async () => {
  const { a, b, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  const andere = b.mock.receive(info, { subject: "Andere Sache", from: "x@example.org", body: "x", internetMessageId: "<andere@example.org>" });
  await b.pull();
  await b.change(d => assignConversation(d, b.store.getState().mails.find(x => x.graph?.id === andere.id)!.conversationId, P)); await flush(b);
  const doc = mailsJson(b);
  expect(doc.mails["<andere@example.org>"]?.by).toBe(b.store.getState().me);
  expect(doc.private?.[msgId]?.by).toBe(a.store.getState().me);
 });
});

describe("Nachzug: Ankündigung, Teilen aus (FUND 91 b/c)", () => {
 it("schon geteilte Unterhaltung: ohne Ankündigung nur, was nach der jüngsten Kopie kam; übriger Altbestand einen Abgleich später", async () => {
  const { m, info } = await team();
  const first = incoming(m, info); const second = antwort(m, info, first, "<info-alt-b2@example.org>");
  await m.pull();
  const c = original(m, first.internetMessageId!).conversationId;
  await zugeordnetVorUpdate(m, c);
  // eine Kopie gibt es schon (die jüngere Nachricht des Altbestands)
  m.store.applyExternal(d => void d.mails.push(copyOf(d, d.mails.find(x => !x.shared && x.internetMessageId === second.internetMessageId)!, P, d.me, new Date(), "m-kopie-vorhanden")));
  const neu = antwort(m, info, first, "<info-neu-b3@example.org>");
  const eml = (id: string) => m.mock.allRequests().filter(r => r.method === "PUT" && /\.bergwork\/mails\/.*\.eml/.test(r.path) && String(r.body).includes(id)).length;
  await abgleich(m);
  expect(original(m, neu.internetMessageId as string).date > original(m, second.internetMessageId as string).date).toBe(true);
  expect(eml(neu.internetMessageId as string)).toBe(1);
  expect(eml(first.internetMessageId!)).toBe(0);
  await abgleich(m);
  expect(eml(first.internetMessageId!)).toBe(1);
 });
 it("Teilen im Unternehmen aus: nichts geteilt, auch kein Altbestand; „nur für mich“ bleibt danach aus", async () => {
  const { m, info } = await team();
  const first = incoming(m, info); await m.pull();
  const c = original(m, first.internetMessageId!).conversationId;
  await zugeordnetVorUpdate(m, c);
  await m.change(d => { d.setup!.shareProjectMails = false; }); await flush(m);
  const eml = () => m.mock.allRequests().filter(r => r.method === "PUT" && /\.bergwork\/mails\/.*\.eml/.test(r.path) && String(r.body).includes(first.internetMessageId!)).length;
  for (let i = 0; i < 3; i++) await abgleich(m);
  expect(shareCatchUpPlan(m.store.getState())).toMatchObject({ off: true, conversations: [], messages: 0 });
  expect(eml()).toBe(0);
  await m.change(d => { setPrivate(d, c, true, d.me); d.setup!.shareProjectMails = true; }); await flush(m);
  for (let i = 0; i < 3; i++) await abgleich(m);
  expect(eml()).toBe(0);
  expect(m.store.getState().mails.some(x => x.shared && x.internetMessageId === first.internetMessageId)).toBe(false);
 });
});

/** zuletzt geschriebene mails.json eines bestimmten Projekts */
function mailsJson2(h: Harness, projectId: string): MailLinkDoc & { private?: Record<string, { by: string; at: string; origin?: string; originModified?: string }>; unlocked?: Record<string, { by: string; at: string; origin?: string }> } {
 const folder = h.store.getState().projects.find(p => p.id === projectId)!.graph!.extra!.folderId!;
 const put = h.mock.allRequests().filter(r => r.method === "PUT" && r.path.includes(folder) && /\.bergwork\/mails\.json/.test(r.path)).at(-1)!;
 return (typeof put.body === "string" ? JSON.parse(put.body) : put.body) as MailLinkDoc;
}
/** zuletzt geschriebener Index (`.bergwork/mails/index.json`) eines Projekts */
function indexIn(h: Harness, projectId: string): MailIndexDoc | undefined {
 const folder = h.store.getState().projects.find(p => p.id === projectId)!.graph!.extra!.folderId!;
 const put = h.mock.allRequests().filter(r => r.method === "PUT" && r.path.includes(folder) && /\.bergwork\/mails\/index\.json/.test(r.path)).at(-1);
 return put ? ((typeof put.body === "string" ? JSON.parse(put.body) : put.body) as MailIndexDoc) : undefined;
}

describe("Sperre: Wiederherstellen und über Projekte (FUND 93)", () => {
 it("mails.json verschwunden: ein anderes Gerät stellt sie mit der Sperre wieder her, Cache behält sie, C ordnet nicht zu", async () => {
  const { a, b, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  const { c, rc, persoenlich } = await mitC(a, info, msgId);
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  await abgleich(b); await abgleich(c);
  expect(b.store.getState().mailLinks?.[P]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  // Datei weg (z. B. .bergwork gelöscht); B kennt die Sperre nur aus dem Cache
  const p = a.store.getState().projects.find(x => x.id === P)!;
  const d = a.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  d.items.delete(drivePath(d, p.graph!.extra!.folderId!, ".bergwork/mails.json")!.id);
  await abgleich(b); await abgleich(b);
  expect(drivePath(d, p.graph!.extra!.folderId!, ".bergwork/mails.json")).toBeTruthy();
  expect(mailsJson(b).private?.[msgId]?.by).toBe(a.store.getState().me);
  expect(b.store.getState().mailLinks?.[P]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  for (let i = 0; i < 2; i++) { await abgleich(c); await abgleich(b); }
  expect(c.store.getState().conversations[persoenlich().conversationId]).toBeUndefined();
  expect(rc.eml(msgId)).toEqual([]);
  expect(failed(b, c)).toEqual([]);
 });
 it("A sperrt in P1, B ordnet in P2 zu (A ist Mitglied): A's Gerät sperrt auch in P2, danach dort keine Kopie", async () => {
  const P2 = "p-sonnenhain";
  const { a, b, ra, info } = await beideMitInfo();
  await a.change(d => { const p2 = d.projects.find(p => p.id === P2)!; p2.memberIds = [...new Set([...p2.memberIds, d.me, b.store.getState().me])]; }); await flush(a);
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  // B ordnet ausdrücklich P2 zu (teilt dabei sofort)
  await b.change(d => assignConversation(d, original(b, msgId).conversationId, P2)); await flush(b);
  for (let i = 0; i < 3; i++) { await abgleich(a); await abgleich(b); }
  expect(a.store.getState().mailLinks?.[P2]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  expect(a.store.getState().mailLinks?.[P]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  expect([a, b].flatMap(h => h.store.getState().mails).filter(x => x.shared && x.internetMessageId === msgId)).toEqual([]);
  expect(indexIn(b, P2)?.mails.some(e => e.messageId === msgId) ?? false).toBe(false);
  expect(ra.eml(msgId)).toEqual([]);
 });
});

describe("ein Gerät beachtet jede Sperre, die es kennt, in allen Projekten (FUND 94)", () => {
 it("A sperrt in P1, A's Gerät ist aus; B (Mitglied in P1 und P2) ordnet nach P2 zu: sofort und nach jedem Abgleich keine Kopie in P2, P2 enthält die Sperre", async () => {
  const P2 = "p-sonnenhain";
  const { a, b, rb, info } = await beideMitInfo();
  await a.change(d => { const p2 = d.projects.find(p => p.id === P2)!; p2.memberIds = [...new Set([...p2.memberIds, d.me, b.store.getState().me])]; }); await flush(a);
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  expect(b.store.getState().mailLinks?.[P]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  // ab hier ist A's Gerät aus
  const copies = () => b.store.getState().mails.filter(x => x.shared && x.internetMessageId === msgId);
  await b.change(d => assignConversation(d, original(b, msgId).conversationId, P2));
  expect(copies()).toEqual([]);
  await flush(b);
  expect(mailsJson2(b, P2).private?.[msgId]?.by).toBe(a.store.getState().me);
  expect(mailsJson2(b, P2).mails[msgId]).toBeUndefined();
  for (let i = 0; i < 3; i++) {
   await abgleich(b);
   expect(copies()).toEqual([]);
   expect(b.store.getState().mailLinks?.[P2]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  }
  expect(rb.eml(msgId)).toEqual([]);
  expect(indexIn(b, P2)?.mails.some(e => e.messageId === msgId) ?? false).toBe(false);
  expect(failed(b)).toEqual([]);
 });
});

describe("Sperre und das eigene persönliche Exemplar (FUND 95)", () => {
 it("A sperrt, C (persönlich in CC) ordnet sein Exemplar ausdrücklich zu: C's Kopie geteilt, keine info@-Kopie, Sperre bleibt, nichts gescheitert", async () => {
  const { a, b, ra, rb, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  const { c, rc, persoenlich } = await mitC(a, info, msgId);
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  await abgleich(c);
  expect(c.store.getState().mailLinks?.[P]?.private?.[msgId]?.by).toBe(a.store.getState().me);
  await c.change(d => assignConversation(d, persoenlich().conversationId, P)); await flush(c);
  for (let i = 0; i < 2; i++) { await abgleich(a); await abgleich(b); await abgleich(c); }
  const sc = c.store.getState();
  const kopien = [a, b, c].flatMap(h => h.store.getState().mails).filter(x => x.shared && x.internetMessageId === msgId);
  // eine Kopie, eine .eml (bei A und B importiert, dort mit Präfix in der ID), von C
  expect([...new Set(kopien.map(x => x.shared!.file))]).toHaveLength(1);
  expect([...new Set(kopien.map(x => x.shared!.by))]).toEqual([sc.me]);
  expect(c.store.getState().mails.find(x => x.shared && x.internetMessageId === msgId)!.shared!.sourceMailId).toBe(persoenlich().id);
  expect(rc.eml(msgId)).toHaveLength(1);
  expect([...ra.eml(msgId), ...rb.eml(msgId)]).toEqual([]);
  expect(einmalImIndex(c, msgId)).toBe(true);
  const doc = mailsJson(c);
  expect(doc.mails[msgId]).toMatchObject({ by: sc.me, personal: true });
  expect(doc.private?.[msgId]?.by).toBe(a.store.getState().me);
  expect(failed(a, b, c)).toEqual([]);
 });
 it("A nimmt „nur für mich“ im selben Projekt zurück: Sperre weg aus Datei, Cache und knownLocks", async () => {
  const { a, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull();
  const conv = original(a, msgId).conversationId;
  await a.change(d => assignConversation(d, conv, P, "bergwork", false)); await flush(a);
  expect(mailsJson(a).private?.[msgId]).toBeTruthy();
  await a.change(d => setConversationSharing(d, conv, true)); await flush(a);
  await abgleich(a);
  expect(mailsJson(a).private?.[msgId]).toBeUndefined();
  expect(a.store.getState().mailLinks?.[P]?.private?.[msgId]).toBeUndefined();
  expect(knownLocks(a.store.getState().mailLinks).has(msgId)).toBe(false);
 });
});

describe("Sperre: Herkunft und Rücknahme (#295)", () => {
 it("A nimmt „nur für mich“ in P1 zurück, A in P2 kein Mitglied: die übernommene Sperre in P2 verfällt, B teilt dort wieder", async () => {
  const P2 = "p-sonnenhain";
  const { a, b, rb, info } = await beideMitInfo();
  expect(a.store.getState().projects.find(p => p.id === P2)!.memberIds).not.toContain(a.store.getState().me);
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  const ca = original(a, msgId).conversationId;
  await a.change(d => assignConversation(d, ca, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  await b.change(d => assignConversation(d, original(b, msgId).conversationId, P2)); await flush(b);
  // Kopie in P2 mit Herkunft P1 und `by` = A
  expect(mailsJson2(b, P2).private?.[msgId]).toMatchObject({ by: a.store.getState().me, origin: P });
  expect(b.store.getState().mails.some(x => x.shared && x.internetMessageId === msgId)).toBe(false);
  // A nimmt zurück (nur die Wahl, ohne selbst zu teilen)
  await a.change(d => setPrivate(d, ca, false, d.me)); await flush(a);
  expect(mailsJson(a).private?.[msgId]).toBeUndefined();
  for (let i = 0; i < 4; i++) await abgleich(b);
  expect(mailsJson2(b, P2).private?.[msgId]).toBeUndefined();
  expect(mailsJson2(b, P2).unlocked?.[msgId]).toMatchObject({ origin: P });
  expect(knownLocks(b.store.getState().mailLinks).has(msgId)).toBe(false);
  expect(b.store.getState().mails.filter(x => x.shared && x.internetMessageId === msgId && x.shared.projectId === P2)).toHaveLength(1);
  expect(rb.eml(msgId)).toHaveLength(1);
  expect(failed(a, b)).toEqual([]);
 });
 it("ein Gerät, das die Sperre kannte, verwirft sie nach A's Rücknahme sofort, nicht erst nach einer Stunde", async () => {
  const { a, b, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  const ca = original(a, msgId).conversationId;
  await a.change(d => assignConversation(d, ca, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  expect(knownLocks(b.store.getState().mailLinks).has(msgId)).toBe(true);
  await a.change(d => setPrivate(d, ca, false, d.me)); await flush(a);
  expect(mailsJson(a).unlocked?.[msgId]?.by).toBe(a.store.getState().me);
  await abgleich(b);
  expect(b.store.getState().mailLinks?.[P]?.private?.[msgId]).toBeUndefined();
  expect(knownLocks(b.store.getState().mailLinks).has(msgId)).toBe(false);
 });
});

describe("Verfall nur mit nachweislich neuerem Stand der Herkunft (FUND 109)", () => {
 /** A sperrt in P1, B übernimmt die Sperre nach P2; C (zweites Gerät von B) kennt P1 nur von vor der Sperre */
 async function aufbau() {
  const P2 = "p-sonnenhain";
  const { a, b, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  const p1 = a.store.getState().projects.find(p => p.id === P)!;
  const drive = a.mock.tenant.drives.get(p1.graph!.extra!.driveId!)!;
  const p1Datei = () => drivePath(drive, p1.graph!.extra!.folderId!, ".bergwork/mails.json")!.id;
  const sperre = { an: false };
  const rc = schreibt();
  const c = await harness({ mock: a.mock, user: F, wrapFetch: f => { const w = rc.wrapFetch(f); return async (input, init) => {
   const url = String(input instanceof Request ? input.url : input).split("?")[0]!;
   if (sperre.an && url.endsWith(`/items/${p1Datei()}/content`)) return new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "throttled" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "0" } });
   return w(input, init);
  }; } });
  await abgleich(c);
  const vorher = c.store.getState().mailLinks?.[P]?.readModified;
  expect(vorher).toBeTruthy();
  const ca = original(a, msgId).conversationId;
  await a.change(d => assignConversation(d, ca, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  await b.change(d => assignConversation(d, original(b, msgId).conversationId, P2)); await flush(b);
  expect(mailsJson2(b, P2).private?.[msgId]).toMatchObject({ origin: P });
  expect(mailsJson2(b, P2).private?.[msgId]?.originModified).toBeTruthy();
  return { a, b, c, rc, sperre, msgId, ca, P2, vorher };
 }
 it("C's Lesen von P1 scheitert (429): Kopie in P2 gilt weiter, kein Teilen, kein `unlocked`", async () => {
  const { c, rc, sperre, msgId, P2, vorher } = await aufbau();
  sperre.an = true;
  for (let i = 0; i < 3; i++) await abgleich(c);
  expect(c.store.getState().mailLinks?.[P]?.readModified).toBe(vorher);
  expect(c.store.getState().mailLinks?.[P]?.private?.[msgId]).toBeUndefined();
  expect(knownLocks(c.store.getState().mailLinks).has(msgId)).toBe(true);
  expect(mailsJson2(c, P2).private?.[msgId]).toBeTruthy();
  expect(mailsJson2(c, P2).unlocked?.[msgId]).toBeUndefined();
  expect(c.store.getState().mails.some(x => x.shared && x.internetMessageId === msgId)).toBe(false);
  expect(rc.eml(msgId)).toEqual([]);
 });
 it("dasselbe, aber C liest P1 nach A's Rücknahme erfolgreich: die Kopie verfällt", async () => {
  const { a, c, sperre, msgId, ca, P2 } = await aufbau();
  sperre.an = true;
  await abgleich(c);
  await a.change(d => setPrivate(d, ca, false, d.me)); await flush(a);
  sperre.an = false;
  for (let i = 0; i < 3; i++) await abgleich(c);
  expect(knownLocks(c.store.getState().mailLinks).has(msgId)).toBe(false);
  expect(mailsJson2(c, P2).private?.[msgId]).toBeUndefined();
  expect(mailsJson2(c, P2).unlocked?.[msgId]).toMatchObject({ origin: P });
 });
});

describe("Stand der Herkunft aus Abruf und eigenem Schreiben (FUND 111)", () => {
 const P2 = "p-sonnenhain";
 it("Cache aus 0.1.66 (ohne Stand) und unveränderte mails.json: nach dem Abgleich ist der Stand gesetzt, eine übernommene Kopie bekommt ihn", async () => {
  const { a, b, info } = await beideMitInfo();
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  await a.pull(); await b.pull();
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  await abgleich(b);
  // B's Cache wie unter 0.1.66: ohne `readModified`; P1 ändert sich bis zum nächsten Abgleich nicht
  b.store.applyExternal(d => { for (const c of Object.values(d.mailLinks ?? {})) delete c.readModified; });
  const etag = b.store.getState().mailLinks?.[P]?.etag;
  await abgleich(b);
  expect(b.store.getState().mailLinks?.[P]?.etag).toBe(etag);
  const stand = b.store.getState().mailLinks?.[P]?.readModified;
  expect(stand).toBeTruthy();
  await b.change(d => assignConversation(d, original(b, msgId).conversationId, P2)); await flush(b);
  expect(mailsJson2(b, P2).private?.[msgId]).toMatchObject({ origin: P, originModified: stand });
 });
 it("A übernimmt die eigene Sperre vor dem nächsten Abgleich nach P2; C hat einen Zwischenstand und liest P1 mit 429: die Kopie gilt weiter", async () => {
  const { a, b, info } = await beideMitInfo();
  await a.change(d => { const p2 = d.projects.find(p => p.id === P2)!; p2.memberIds = [...new Set([...p2.memberIds, d.me])]; }); await flush(a);
  const msg = incoming(a, info); const msgId = msg.internetMessageId as string;
  // A hat dieselbe Mail auch persönlich (CC)
  a.mock.receive(M, { subject: "Projektunterlagen", from: "sender@example.org", body: "Originalinhalt", internetMessageId: msgId, conversationId: "a-persoenlich" });
  const p1 = a.store.getState().projects.find(p => p.id === P)!;
  const drive = a.mock.tenant.drives.get(p1.graph!.extra!.driveId!)!;
  const p1Datei = () => drivePath(drive, p1.graph!.extra!.folderId!, ".bergwork/mails.json")!;
  const p1Folder = p1.graph!.extra!.folderId!;
  const sperre = { an: false };
  const c = await harness({ mock: a.mock, user: F, wrapFetch: f => async (input, init) => {
   const url = String(input instanceof Request ? input.url : input).split("?")[0]!;
   // jeder Zugriff auf P1's mails.json (per Element-ID oder Pfad, lesen und schreiben)
   const p1 = decodeURIComponent(url);
   if (sperre.an && (p1.includes(`/items/${p1Datei().id}`) || p1.includes(`${p1Folder}:/.bergwork/mails.json`))) return new Response(JSON.stringify({ error: { code: "TooManyRequests", message: "throttled" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "0" } });
   return f(input, init);
  } });
  await a.pull(); await b.pull(); await abgleich(c);
  const t0 = p1Datei().lastModifiedDateTime;
  // Zwischenstand T0,5: B (Martin) ordnet in P1 etwas anderes zu; C liest ihn, A nicht
  const andere = b.mock.receive(info, { subject: "Andere Sache", from: "x@example.org", body: "x", internetMessageId: "<zwischen@example.org>" });
  await b.pull();
  await b.change(d => assignConversation(d, b.store.getState().mails.find(x => x.graph?.id === andere.id)!.conversationId, P)); await flush(b);
  const t05 = p1Datei().lastModifiedDateTime;
  expect(t05 > t0).toBe(true);
  await abgleich(c);
  expect(c.store.getState().mailLinks?.[P]?.readModified).toBe(t05);
  // A (ohne Abgleich) sperrt in P1 und übernimmt die Sperre über sein persönliches Exemplar nach P2
  await a.change(d => assignConversation(d, original(a, msgId).conversationId, P, "bergwork", false)); await flush(a);
  const t1 = p1Datei().lastModifiedDateTime;
  expect(t1 > t05).toBe(true);
  const persoenlich = a.store.getState().mails.find(x => !x.shared && x.internetMessageId === msgId && a.store.getState().mailboxes.find(bx => bx.id === x.mailboxId)?.kind === "personal")!;
  await a.change(d => assignConversation(d, persoenlich.conversationId, P2)); await flush(a);
  const kopie = mailsJson2(a, P2).private?.[msgId];
  expect(kopie).toMatchObject({ origin: P });
  // Stand der Fassung, in der die Sperre nachweislich steht (Antwort des eigenen Schreibens), nicht A's alter
  expect(kopie?.originModified === undefined || kopie.originModified >= t1).toBe(true);
  sperre.an = true;
  for (let i = 0; i < 3; i++) await abgleich(c);
  expect(c.store.getState().mailLinks?.[P]?.readModified).toBe(t05);
  expect(knownLocks(c.store.getState().mailLinks).has(msgId)).toBe(true);
  expect(mailsJson2(c, P2).private?.[msgId]).toBeTruthy();
  expect(mailsJson2(c, P2).unlocked?.[msgId]).toBeUndefined();
 });
});

describe("erster Start mit 0.1.65 auf den Beispieldaten (FUND 91, Oracle rebuild 27 statt 24)", () => {
 it("legt genau die Kopien des angekündigten Nachzugs an, keine doppelt sichtbar; dritter und vierter Abgleich legen keine weitere an", async () => {
  const h = await harness();
  const copies = () => h.store.getState().mails.filter(m => m.shared).map(m => `${m.shared!.projectId}|${m.internetMessageId}|${m.subject}`).sort();
  await h.pull(); await h.sync.flush();
  // erster Abgleich: Nachträge aus den Projektordnern, noch nichts geteilt
  expect(copies()).toEqual([]);
  await h.pull(); await h.sync.flush();
  const plan = shareCatchUpPlan(h.store.getState());
  const nach2 = copies();
  expect(nach2.map(x => x.split("|")[2]).sort()).toEqual(["Fortführungsmitteilung 2026/1182", "WG: Waldterrassen BA 2 – Schnurgerüst Haus 5 und 6", "Waldterrassen BA 2 – Schnurgerüst Haus 5 und 6"].sort());
  expect(plan.messages).toBe(0);
  for (let i = 0; i < 2; i++) { await h.pull(); await h.sync.flush(); }
  expect(copies()).toEqual(nach2);
  // nicht doppelt: wer das Original hat, sieht die Kopie nicht; je Message-ID höchstens einmal in Liste und Verlauf
  const s = h.store.getState();
  const hidden = hiddenCopies(s);
  for (const m of s.mails.filter(x => x.shared)) {
   expect(hidden.has(m.id), m.subject).toBe(true);
   for (const scope of ["personal", "company"] as const) {
    const boxes = contextMailboxes(s, { scope, projectId: m.shared!.projectId });
    const shown = listConversations(s, boxes, "project:all", m.shared!.projectId).flatMap(c => c.mails).filter(x => x.internetMessageId === m.internetMessageId);
    expect(shown.length, `${scope} ${m.subject}`).toBeLessThanOrEqual(1);
   }
  }
 });
});
