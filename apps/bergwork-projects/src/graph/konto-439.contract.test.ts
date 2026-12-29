import { afterEach, expect, it, vi } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { b64, drivePath, unb64 } from "./mock/store";
import type { MailIndexDoc } from "./mailshare";
import { harness } from "./testing";
import {createPrefStore} from "../domain/account-prefs";
import {createMockGraph} from "./mock/server";
import {aussenFreigeben} from "../domain/aussen";
import {localStorageKv,mockAuth} from "./auth";
import {testStore} from "./testing";
import {startGraphSync} from "./sync";
import {ALL_WORK} from "./capabilities";
import type {State} from "../domain/types";
import {emptyState} from "./map";
import {parkedIndex} from "./account";

const P = "p-uferbogen";
const people = seed().people;
const TOBIAS = people.find((p) => p.id === "u-tobias")!.email;
const flushAll = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
};
it("P • Die Datei ist gesperrt, währenddessen wird eine andere Mail geteilt",async()=>{
  let time = Date.now();
  const now = () => time;
  const first = await harness({ user: TOBIAS, now });
  async function teilen(subject: string) {
    const mail = first.mock.receive(TOBIAS, { subject, from: "nils@example.org", body: subject });
    await first.pull();
    const original = first.store.getState().mails.find((m) => m.graph?.id === mail.id)!;
    await first.change((d) => assignConversation(d, original.conversationId, P));
    await flushAll(first);
    return original;
  }
  const original = await teilen("Erste");
  const h = await harness({ mock: first.mock, user: TOBIAS, now });
  const s = h.store.getState();
  const copy = s.mails.find((m) => m.shared && m.internetMessageId === original.internetMessageId)!;
  const { driveId, folderId } = s.projects.find((p) => p.id === P)!.graph!.extra!;
  const drive = h.mock.tenant.drives.get(driveId!)!;
  const index = drivePath(drive, folderId!, ".bergwork/mails/index.json")!;
  const read = () => (JSON.parse(unb64(index.content!)) as MailIndexDoc).mails;
  const item = read()[0]!.item!;
  h.mock.clearRequests();
  h.mock.inject({method:"DELETE",path:new RegExp(item),status:423,times:1});
  await h.change(d=>assignConversation(d,copy.conversationId,null));
  expect(h.sync.queue.ops.map(o=>o.kind)).toContain("mailShare.delete");
  expect(drive.items.has(item)).toBe(true);
  time+=5000;
  await teilen("Zweite");
  time+=61000;
  await h.sync.flush();
  expect(read().map(m=>m.subject)).toEqual(["Zweite"]);
  expect({rest:h.sync.queue.ops.filter(o=>o.kind==="mailShare.delete").length,nochLesbar:drive.items.has(item)}).toEqual({rest:0,nochLesbar:false});
});

const alex=people.find(p=>p.id==="u-alex")!.email, jana=people.find(p=>p.id==="u-jana")!.email;
afterEach(()=>{vi.unstubAllGlobals()});

it("Q • Wechsel: die native Anmeldung hat bereits das neue Konto, ihre Rückmeldung ist noch unterwegs", async()=>{
  const mock=createMockGraph({});
  vi.stubGlobal("fetch",mock.fetch);
  const a=mockAuth("https://graph.microsoft.com",alex);
  const b=mockAuth("https://graph.microsoft.com",jana);
  let current=a, wechsel=false;
  let bereit!:()=>void, zustellen!:()=>void;
  const angemeldet=new Promise<void>(r=>bereit=r), rueckmeldung=new Promise<void>(r=>zustellen=r);
  const auth={...a,login:async()=>{
    if(!wechsel) return a.login();
    const account=await b.login();
    current=b;
    bereit();
    await rueckmeldung;
    return account;
  },token:(force?:boolean)=>current.token(force),account:()=>current.account()};
  const store=testStore();
  const sync=startGraphSync(store,{auth,kv:localStorageKv("zeitfenster"),fetch:mock.fetch,manual:true,capabilities:ALL_WORK,decideSwitch:async()=>"switch"});
  await sync.login(); await sync.syncNow();
  expect(sync.status().account!.email).toBe(alex);
  mock.clearPost();
  vi.stubGlobal("navigator",{onLine:false});
  store.mutate("Einladung",d=>{
    aussenFreigeben("anfrage");
    d.events.push({id:"anfrage",title:"Verhandlung",start:"2026-12-29T08:00:00Z",end:"2026-12-29T09:00:00Z",ownerId:d.me,attendeeIds:[],external:[{name:"Gast",email:"gast@extern.example"}]});
  });
  await sync.flush();
  expect(sync.queue.ops.some(o=>o.kind==="event.create")).toBe(true);
  wechsel=true;
  const login=sync.login();
  await angemeldet;
  vi.stubGlobal("navigator",{onLine:true});
  await sync.flush();
  const post=mock.post().map(p=>[p.von,p.betreff]);
  zustellen(); await login; await sync.syncNow();
  expect(post).toEqual([]);
});

it("R • Altstand mit Entwurf, Anhang und Bildfreigabe. Erst B anmelden, später wieder A",async()=>{
  const a=await harness({user:alex});
  const initial=JSON.parse(JSON.stringify(a.store.getState()));
  a.sync.stop();
  const speicher=new Map<string,string>();
  const storage={getItem:(k:string)=>speicher.get(k)??null,setItem:(k:string,v:string)=>{speicher.set(k,v)},removeItem:(k:string)=>{speicher.delete(k)}};
  const at=new Date().toISOString();
  storage.setItem("bergwork-projects:prefs",JSON.stringify({e:{all:{"chat.draft.team":{v:{text:"Nur Alex"},at},"mail.images.test@example.org":{v:true,at}}},dirty:["chat","ansichten"]}));
  storage.setItem("bergwork-projects:chat-draft-files",JSON.stringify({team:[{id:"datei",name:"Vertrag.txt",mime:"text/plain",size:5}]}));
  const prefs=createPrefStore(storage,"desktop");
  a.mock.clearRequests();
  const b=await harness({mock:a.mock,initial,user:jana,prefs});
  await b.sync.flush();
  expect.soft(prefs.get("chat.draft.team")).toBeUndefined();
  expect.soft(prefs.get("mail.images.test@example.org")).toBeUndefined();
  expect.soft(JSON.stringify(a.mock.requests.filter(r=>r.method==="PUT"))).not.toContain("Nur Alex");
  const standB=structuredClone(b.store.getState()); b.sync.stop();
  const p2=createPrefStore(storage,"desktop");
  await harness({mock:a.mock,initial:standB,user:alex,prefs:p2});
  expect(p2.get("chat.draft.team")).toEqual({text:"Nur Alex"});
  expect(p2.get("mail.images.test@example.org")).toBe(true);
  expect((p2 as any).draftFiles?.()?.team?.[0]?.name ?? JSON.parse(storage.getItem("bergwork-projects:chat-draft-files")??"{}").team?.[0]?.name).toBe("Vertrag.txt");
});

/** Teststore mit Sicherungen je Konto (wie src-tauri statefile keep/kept_for/restore) */
function storeWithBackups() {
  const store = testStore(emptyState());
  const kept = new Map<string, { state: State; at: string }>();
  const forgot: string[] = [];
  const api = Object.assign(store, {
    keepBeforeReset: vi.fn(async (_reason: string, account?: string) => void (account && kept.set(account, { state: structuredClone(store.getState()), at: new Date().toISOString() }))),
    keptFor: async (account: string) => (kept.has(account) ? { at: kept.get(account)!.at } : null),
    restoreKept: async (account: string) => {
      const k = kept.get(account);
      if (!k) return false as const;
      store.startReal!(k.state);
      return "restored" as const;
    },
    forgetAccount: vi.fn(async (account: string) => void (forgot.push(account), kept.delete(account))),
  });
  return { store: api, kept, forgot };
}

it.each(["Entwurf","Schließen"])("S • Abmelden mit Behalten, neu anmelden und %s",async art=>{
  const mock=createMockGraph({});
  vi.stubGlobal("fetch",mock.fetch);
  const auth=mockAuth("https://graph.microsoft.com",alex);
  const {store,kept}=storeWithBackups();
  const kv=localStorageKv("abmelden-"+art);
  const dialog=vi.fn(async()=>art==="Entwurf" ? "restore" as const : "later" as const);
  const sync=startGraphSync(store,{auth,kv,fetch:mock.fetch,manual:true,capabilities:ALL_WORK,decideRestore:dialog});
  await sync.login(); await sync.syncNow(); await sync.flush();
  vi.stubGlobal("navigator",{onLine:false});
  store.mutate("Kalender",d=>{
    d.events.push({id:"lokal",title:"Ortsbesichtigung",start:"2026-12-29T08:00:00Z",end:"2026-12-29T09:00:00Z",ownerId:d.me,attendeeIds:[],...(art==="Entwurf"?{draft:true,external:[{name:"Gast",email:"gast@extern.example"}]}:{})});
  });
  await sync.flush();
  expect(sync.queue.size).toBe(art==="Entwurf"?0:1);
  await sync.logout();
  expect([...kept.values()].some(e=>e.state.events.some(x=>x.id==="lokal"))).toBe(true);
  if(art==="Schließen") expect(await parkedIndex(kv)).toHaveLength(1);
  store.startReal!(emptyState()); store.setMode("demo");
  vi.stubGlobal("navigator",{onLine:true});
  await sync.login(); await sync.syncNow(); await sync.flush();
  const da=store.getState().events.some(e=>e.id==="lokal");
  const geparkt=(await parkedIndex(kv)).length;
  expect({rueckfragen:dialog.mock.calls.length,da,geparkt}).toEqual({rueckfragen:1,da:art==="Entwurf",geparkt:art==="Entwurf"?0:1});
  sync.stop();
});

it("T • Erst beim letzten Tokenabruf wechselt das Konto, die Anmeldeantwort folgt noch vor der POST-Antwort",async()=>{
  const mock=createMockGraph({});
  vi.stubGlobal("fetch",mock.fetch);
  const a=mockAuth("https://graph.microsoft.com",alex), b=mockAuth("https://graph.microsoft.com",jana);
  let current=a, wechsel=false, gesucht=false, gesendet=false;
  let umstellen!:()=>void, bereit!:()=>void, zustellen!:()=>void;
  const wechselStart=new Promise<void>(r=>umstellen=r), angemeldet=new Promise<void>(r=>bereit=r), rueckmeldung=new Promise<void>(r=>zustellen=r);
  const auth={...a,login:async()=>{
    if(!wechsel) return a.login();
    const account=await b.login();
    await wechselStart;
    current=b;
    bereit();
    await rueckmeldung;
    return account;
  },token:(force?:boolean)=>current.token(force),account:()=>current.account()};
  const store=testStore();
  const sync=startGraphSync(store,{auth,kv:localStorageKv("zeitfenster2"),fetch:async(input,init)=>{
    if(wechsel && !gesucht && init?.method==="GET" && String(input).includes("/me/events?")){
      const antwort=await mock.fetch(input,init);
      gesucht=true;
      umstellen(); await angemeldet;
      return antwort;
    }
    if(gesucht && !gesendet && init?.method==="POST" && String(input).endsWith("/me/events")){
      gesendet=true;
      zustellen();
    }
    return mock.fetch(input,init);
  },manual:true,capabilities:ALL_WORK,decideSwitch:async()=>"switch"});
  await sync.login(); await sync.syncNow();
  expect(sync.status().account!.email).toBe(alex);
  mock.clearPost();
  vi.stubGlobal("navigator",{onLine:false});
  store.mutate("Einladung",d=>{
    aussenFreigeben("anfrage2");
    d.events.push({id:"anfrage2",title:"Verhandlung 2",start:"2026-12-29T08:00:00Z",end:"2026-12-29T09:00:00Z",ownerId:d.me,attendeeIds:[],external:[{name:"Gast",email:"gast@extern.example"}]});
  });
  await sync.flush();
  expect(sync.queue.ops.some(o=>o.kind==="event.create")).toBe(true);
  wechsel=true;
  const login=sync.login();
  vi.stubGlobal("navigator",{onLine:true});
  await sync.flush();
  umstellen(); zustellen(); await login; await sync.syncNow();
  expect(gesucht).toBe(true);
  expect(mock.post().map(p=>[p.von,p.betreff])).toEqual([]);
  sync.stop();
});
it.each(["Entwurf", "Auftrag"])("Behalten → Rückfrage schließen → noch einmal Behalten → wiederherstellen – %s", async (art) => {
  const mock = createMockGraph({});
  vi.stubGlobal("fetch", mock.fetch);
  const auth = mockAuth("https://graph.microsoft.com", alex);
  const { store } = storeWithBackups();
  const kv = localStorageKv("doppelt-" + art);
  let antwort: "later" | "restore" = "later";
  const dialog = vi.fn(async () => antwort);
  const sync = startGraphSync(store, { auth, kv, fetch: mock.fetch, manual: true, capabilities: ALL_WORK, decideRestore: dialog });
  async function anmelden() {
    await sync.login(); await sync.syncNow(); await sync.flush();
  }
  async function behalten() {
    await sync.logout();
    store.startReal!(emptyState());
    store.setMode("demo");
  }
  await anmelden();
  vi.stubGlobal("navigator", { onLine: false });
  store.mutate("Termin", (d) => {
    d.events.push({ id: "park", title: "Weidenweg", start: "2026-12-29T08:00:00Z", end: "2026-12-29T09:00:00Z",
      ownerId: d.me, attendeeIds: [], ...(art === "Entwurf" ? { draft: true, external: [{ name: "Gast", email: "gast@extern.example" }] } : {}) });
  });
  await sync.flush();
  await behalten();
  vi.stubGlobal("navigator", { onLine: true });
  await anmelden();
  expect(store.getState().events.some((e) => e.title === "Weidenweg")).toBe(false);
  await behalten();
  antwort = "restore";
  await anmelden();
  expect(store.getState().events.filter((e) => e.title === "Weidenweg")).toHaveLength(1);
  expect(await parkedIndex(kv)).toEqual([]);
  expect(mock.post()).toEqual([]);
  sync.stop();
});
