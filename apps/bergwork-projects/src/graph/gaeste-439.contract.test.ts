import { afterEach, expect, it, vi } from "vitest";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { deleteEvent, deleteSeries, respondEvent, moveEvent, updateEventScoped } from "../domain/calendar";
import { harness, type Harness } from "./testing";
import { localStorageKv } from "./auth";
import { resetHinweise } from "../platform/hinweise";

// Freigaben an Gäste: Offline-Arbeit, Beenden, gleichzeitige Änderungen (Durchsicht vor 0.1.107, #439).
const probe = vi.hoisted(() => ({
  block: false,
  fragen: [] as any[], vorAntwort: (_info: any) => {}, antwort: "send" as "send" | "skip" | "later",
}));
vi.mock("./sync", async (orig) => {
  const real = await orig<typeof import("./sync")>();
  return { ...real, startGraphSync: (store: any, options: any) => real.startGraphSync(store, {
    ...options, decideAussen: async (info: any) => {
      probe.fragen.push(structuredClone(info));
      probe.vorAntwort(info);
      if (probe.block) return new Promise(() => {});
      return probe.antwort;
    },
  }) };
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetHinweise();
  vergissAussenFreigaben();
  probe.fragen.length = 0;
  probe.block = false;
  probe.vorAntwort = () => {};
  probe.antwort = "send";
});

const id = "pruef-0107", occ = id + "@2026-12-28";
const gast = {name:"Gast",email:"gast@extern.example"};
const uhr = {start:"2026-12-28T10:00:00.000Z",end:"2026-12-28T11:00:00.000Z"};
const offline = () => vi.stubGlobal("navigator", {onLine:false});
const online = () => vi.unstubAllGlobals();
async function termin(serie = false, projektionsTest = false) {
  const kv = localStorageKv("pruef-" + Math.random());
  const h = await harness({kv, wrapFetch: f => async (input, init) => {
    const result = await f(input,init);
    const u = new URL(input instanceof Request ? input.url : String(input));
    const sel = u.searchParams.get("$select");
    if (!projektionsTest || init?.method!=="GET" || !u.pathname.includes("/events/") || !sel || !result.ok) return result;
    const obj = await result.json();
    return new Response(JSON.stringify(Object.fromEntries(["id",...sel.split(",")].map(k=>[k,obj[k]]))),{status:result.status,headers:result.headers});
  }});
  h.mock.clearPost();
  await h.change(d => {
    d.events.push({id, ownerId:d.me,title:"Runde",start:"2026-12-07T08:00:00.000Z",end:"2026-12-07T09:00:00.000Z",attendeeIds:[],external:[gast],draft:true,
      recurrence: serie ? {freq:"weekly",interval:1} : undefined});
  });
  aussenFreigeben(id);
  await h.change(d => { delete d.events.find(e => e.id===id)!.draft; });
  const master = () => h.store.getState().events.find(e => e.id===id)!;
  const gid = master().graph!.id, email = h.sync.status().account!.email;
  const remote = () => h.mock.mailbox(email).events.get(gid)!;
  expect(h.mock.post().map(p=>p.art)).toEqual(["invite"]);
  expect(probe.fragen.length).toBe(0);
  h.mock.clearPost();
  h.mock.clearRequests();
  async function restart() {
    h.sync.stop();
    online();
    return harness({kv,initial:JSON.parse(JSON.stringify(h.store.getState())),mock:h.mock});
  }
  return {h,master,gid,email,remote,restart};
}
async function invite(h: Harness, id: string) {
  const mb = h.mock.mailbox(h.sync.status().account!.email);
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(9, 0, 0, 0);
  const g = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
  mb.events.set(id, {
    id,
    subject: "Abstimmung",
    start: g(start),
    end: g(new Date(start.getTime() + 3_600_000)),
    isAllDay: false,
    attendees: [],
    location: { displayName: "" },
    type: "singleInstance",
    changeKey: "Dw1",
    webLink: "https://outlook.office365.com/calendar/item/x",
    responseStatus: { response: "notResponded" },
    isOrganizer: false,
    isCancelled: false,
    responseRequested: true,
    organizer: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } },
    _cancelled: [],
  });
  await h.pull();
  const local = h.store.getState().events.find((e) => e.graph?.id === id)!;
  expect(local.organizer?.email).toBe("kunde@extern.example");
  h.mock.clearRequests();
  h.mock.clearPost();
  return local;
}

it("A • Zusage offline bestätigen, Strg+Z, online",async()=>{
  const {h} = await termin();
  const ev = await invite(h,"AAMkAD-evt-antwort");
  offline();
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  expect(probe.fragen).toHaveLength(1);
  expect(h.sync.queue.ops.find(o=>o.kind==="event.respond")?.started).toBeFalsy();
  h.store.undo();
  await h.sync.flush();
  expect(h.store.getState().events.find(e=>e.id===ev.id)!.response).toBe(ev.response);
  online();
  await h.sync.flush();
  expect(h.mock.post()).toEqual([]);
});

it("B • Nur diesen Serientag verschieben, Titel wird zeitgleich in Outlook geändert",async()=>{
  const {h,email,gid} = await termin(true);
  probe.vorAntwort = () => {
    if(probe.fragen.length===1) h.mock.outlook(email).edit(gid,{subject:"Andere Fassung"});
  };
  await h.change(d=>void updateEventScoped(d,occ,uhr,"occurrence"));
  await h.sync.flush();
  expect.soft(probe.fragen.map(i=>i.termin?.title)).toContain("Andere Fassung");
  expect(h.mock.post().map(p=>p.betreff)).toEqual(["Andere Fassung"]);
});

it("C • Termin offline absagen, beim Neustart Nicht senden",async()=>{
  const {h,restart,gid} = await termin();
  offline();
  await h.change(d=>deleteEvent(d,id));
  expect(h.sync.queue.ops.some(o=>o.kind==="event.delete")).toBe(true);
  probe.antwort="skip";
  const neu=await restart();
  await neu.sync.flush();
  expect.soft(h.mock.post()).toEqual([]);
  expect.soft(neu.store.getState().events.find(e=>e.graph?.id===gid)?.title).toBe("Runde");
  await neu.pull();
  expect.soft(neu.store.getState().events.find(e=>e.graph?.id===gid)?.title).toBe("Runde");
});

it("D • Titel im Kalender bearbeiten, während der ersten Frage schließen, danach neu öffnen",async()=>{
  const {h,restart,gid} = await termin();
  probe.block=true;
  void h.change(d=>void updateEventScoped(d,id,{title:"Morgen"},"series"));
  await vi.waitFor(()=>expect(probe.fragen.length).toBe(1));
  probe.block=false;
  const neu=await restart();
  await neu.sync.flush();
  expect({titel:neu.store.getState().events.find(e=>e.graph?.id===gid)?.title,fragen:probe.fragen.length,post:h.mock.post().length}).toMatchObject({titel:"Morgen",fragen:2});
});

it.each(["verschieben","Serie ändern","Serientag ändern","absagen","Serie absagen","Serientag absagen","zusagen"])("Zählung • %s", async (art)=>{
  const {h}=await termin(art.startsWith("Serie"));
  const ev=art==="zusagen" ? await invite(h,"AAMkAD-evt-zaehlen") : null;
  await h.change(d=>{
    switch(art) {
      case "verschieben": moveEvent(d,id,new Date(uhr.start),new Date(uhr.end)); break;
      case "Serie ändern": updateEventScoped(d,occ,uhr,"series"); break;
      case "Serientag ändern": updateEventScoped(d,occ,uhr,"occurrence"); break;
      case "absagen": deleteEvent(d,id); break;
      case "Serie absagen": deleteSeries(d,occ); break;
      case "Serientag absagen": deleteEvent(d,occ); break;
      case "zusagen": respondEvent(d,ev!.id,"accepted"); break;
    }
  });
  for (let i=0;i<3;i++) await h.sync.flush();
  expect({fragen:probe.fragen.length,post:h.mock.post().length}).toEqual({fragen:1,post:1});
});

it("H • Neuer Gast nur am Serientag, inzwischen anderer Titel", async()=>{
  const {h,gid,email}=await termin(true);
  const neu={name:"Zusatzgast",email:"besuch@extern.example"};
  probe.vorAntwort=()=>{
    if(probe.fragen.length===1) h.mock.outlook(email).edit(gid,{subject:"Personalgespräch"});
    else probe.antwort="skip";
  };
  await h.change(d=>void updateEventScoped(d,occ,{external:[gast,neu]},"occurrence"));
  await h.sync.flush();
  expect(h.mock.post().map(p=>[p.art,p.an,p.betreff,probe.fragen[0].termin?.title])).toEqual([]);
});

it("I • Ganze Serie absagen, Nachbau gibt genau die per $select geforderten Felder zurück",async()=>{
  const {h}=await termin(true,true);
  await h.change(d=>deleteSeries(d,occ));
  for(let n=0;n<3;n++) await h.sync.flush();
  expect([probe.fragen.length,h.mock.post().length]).toEqual([1,1]);
});

it("J • Zuerst ohne Mail vorläufig zusagen, offline endgültig mit Mail zusagen",async()=>{
  const {h}=await termin();
  const ev=await invite(h,"AAMkAD-evt-antwort2");
  offline();
  probe.antwort="skip";
  await h.change(d=>respondEvent(d,ev.id,"tentative"));
  probe.antwort="send";
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  online();
  await h.sync.flush();
  expect({wahl:probe.fragen.length,post:h.mock.post().map(p=>p.via),aufruf:h.mock.requests.filter(r=>r.path.endsWith("/accept")).map(r=>r.body)}).toEqual({wahl:2,post:["POST accept"],aufruf:[{sendResponse:true}]});
});

it("K • Altes JSON, Termin mit genehmigter Titeländerung, nach Update nicht erneut bestätigt",async()=>{
  const {h,restart,remote} = await termin();
  offline();
  await h.change(d=>void updateEventScoped(d,id,{title:"Nachtrag"},"series"));
  const queue = await h.kv.get<any[]>("queue");
  const op = queue!.find(o=>o.kind==="event.patch");
  delete op.konto;
  op.data={aussen:{ok:true,an:[{...gast,art:"update"}]}};
  await h.kv.set("queue",queue);
  probe.antwort="skip";
  const neu=await restart();
  await neu.sync.flush();
  expect([probe.fragen.length,h.mock.post().length,remote().subject]).toEqual([2,0,"Runde"]);
});

it("L • Während der Neuanlage korrigiert, POST erfolgreich, Antwort bricht ab, Neustart",async()=>{
  let weiter!:()=>void, erst!:()=>void;
  const warten=new Promise<void>(r=>weiter=r);
  const erstellt=new Promise<void>(r=>erst=r);
  const kv=localStorageKv("lauf-"+Math.random());
  let time=Date.now();
  const now=()=>time;
  const h=await harness({kv,now,wrapFetch:f=>async(input,init)=>{
    const res=await f(input,init);
    if(init?.method==="POST" && String(input).endsWith("/me/events")){
      erst();
      await warten;
      throw new TypeError("Failed to fetch");
    }
    return res;
  }});
  h.mock.clearPost();
  aussenFreigeben(id);
  const anlage=h.change(d=>void d.events.push({id,title:"Ursprung",ownerId:d.me,...uhr,attendeeIds:[],external:[gast]}));
  await erstellt;
  h.store.mutate("Berichtigen",d=>void updateEventScoped(d,id,{title:"Berichtigung"},"series"));
  weiter();
  await anlage;
  h.sync.stop();
  time+=3600000;
  const neu=await harness({now,kv,initial:JSON.parse(JSON.stringify(h.store.getState())),mock:h.mock});
  await neu.sync.flush();
  await neu.pull();
  const e=neu.store.getState().events.find(e=>e.id===id);
  expect({titel:e?.title,frage:probe.fragen.map(q=>q.termin?.title),post:h.mock.post().map(p=>p.betreff)}).toMatchObject({titel:"Berichtigung",frage:["Berichtigung"]});
});

it("M • Offline neuer Termin, beim Neustart Rückfrage schließen, bearbeiten und manuell neu prüfen",async()=>{
  const {h,restart}=await termin();
  offline();
  aussenFreigeben("neu");
  await h.change(d=>void d.events.push({id:"neu",title:"Entwurf",ownerId:d.me,...uhr,attendeeIds:[],external:[gast]}));
  probe.antwort="later";
  const neu=await restart();
  await neu.sync.flush();
  probe.antwort="send";
  await neu.change(d=>void updateEventScoped(d,"neu",{title:"Korrektur"},"series"));
  await neu.sync.recheckDocs();
  await neu.sync.flush();
  expect({titel:neu.store.getState().events.find(e=>e.id==="neu")?.title,fragen:probe.fragen.length,offen:neu.sync.queue.ops.filter(o=>o.ref==="neu").map(o=>o.kind),post:h.mock.post().map(p=>p.betreff)}).toMatchObject({titel:"Korrektur",fragen:2,post:["Korrektur"]});
});

it("A • Zurück auf die frühere Antwort sendet nichts und fragt nicht erneut",async()=>{
  const {h}=await termin();
  const ev=await invite(h,"AAMkAD-evt-frueher");
  await h.change(d=>respondEvent(d,ev.id,"tentative"));
  h.mock.clearPost();
  probe.fragen.length=0;
  offline();
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  h.store.undo();
  await h.sync.flush();
  online();
  await h.sync.flush();
  expect({antwort:h.store.getState().events.find(e=>e.id===ev.id)!.response,fragen:probe.fragen.length,post:h.mock.post(),offen:h.sync.queue.size}).toEqual({antwort:"tentative",fragen:1,post:[],offen:0});
});

it("A • Rückgängig bei offener Frage, danach Senden",async()=>{
  const {h}=await termin();
  const ev=await invite(h,"AAMkAD-evt-offen");
  probe.vorAntwort=()=>h.store.undo();
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  await h.sync.flush();
  expect([probe.fragen.length,h.mock.post(),h.sync.queue.size]).toEqual([1,[],0]);
});

it("H • In Outlook kommt während der Frage ein Gast zur Serie, die zweite Frage nennt ihn",async()=>{
  const {h,gid,email,remote}=await termin(true);
  const weiterer={emailAddress:{name:"Weiterer",address:"weiterer@extern.example"},type:"required"};
  probe.vorAntwort=()=>{
    if(probe.fragen.length===1) h.mock.outlook(email).edit(gid,{attendees:[...remote().attendees,weiterer]});
  };
  await h.change(d=>void updateEventScoped(d,occ,uhr,"occurrence"));
  await h.sync.flush();
  const letzte=probe.fragen.at(-1);
  expect(probe.fragen).toHaveLength(2);
  expect([...letzte.an,...(letzte.weitere??[])].map((a:any)=>a.email).sort()).toEqual([gast.email,"weiterer@extern.example"]);
  expect(h.mock.requests.filter(r=>r.method==="PATCH"&&r.path.includes("/events/"))).toHaveLength(1);
  expect(h.mock.post().map(p=>p.an).sort()).toEqual([gast.email,"weiterer@extern.example"]);
});

it("D • Absage, während der ersten Frage beendet, wird erneut gefragt",async()=>{
  const {h,restart,gid}=await termin();
  probe.block=true;
  void h.change(d=>deleteEvent(d,id));
  await vi.waitFor(()=>expect(probe.fragen.length).toBe(1));
  probe.block=false;
  probe.antwort="skip";
  const neu=await restart();
  await neu.sync.flush();
  expect({fragen:probe.fragen.length,post:h.mock.post().length}).toEqual({fragen:2,post:0});
  await neu.pull();
  expect(neu.store.getState().events.find(e=>e.graph?.id===gid)?.title).toBe("Runde");
});

it("D • Beantwortet bleibt nach dem Neustart nichts zu fragen",async()=>{
  const {h,restart}=await termin();
  await h.change(d=>void updateEventScoped(d,id,{title:"Morgen"},"series"));
  expect([probe.fragen.length,h.mock.post().length]).toEqual([1,1]);
  const neu=await restart();
  await neu.sync.flush();
  expect([probe.fragen.length,h.mock.post().length,neu.sync.queue.size]).toEqual([1,1,0]);
});

// ------------------------------------------------------------ Frage geschlossen (#440)
// Eine Handlung (Gast, Absage, Antwort) ist damit zurückgenommen, getippter Text bleibt als offene Eingabe stehen.

const lokal=(h:Harness,ref=id)=>h.store.getState().events.find(e=>e.id===ref);
const mails=(h:Harness,ref=id)=>(lokal(h,ref)?.external??[]).map(a=>a.email);
const neuer={name:"Zusatzgast",email:"besuch@extern.example"};

it.each(["entfernt","hinzugefügt"])("Schließen • Gast %s: wie vorher, nichts wartet",async(art)=>{
  const {h,remote}=await termin();
  probe.antwort="later";
  await h.change(d=>void updateEventScoped(d,id,{external:art==="entfernt"?[]:[gast,neuer]},"series"));
  await h.sync.flush();
  expect({frage:probe.fragen.length,gaeste:mails(h),offen:h.sync.queue.size,post:h.mock.post()}).toEqual({frage:1,gaeste:[gast.email],offen:0,post:[]});
  expect(remote().attendees).toHaveLength(1);
});

it.each(["Termin","Serie","Serientag"])("Schließen • %s löschen: steht wieder da",async(art)=>{
  const {h}=await termin(art!=="Termin");
  probe.antwort="later";
  await h.change(d=>void (art==="Termin"?deleteEvent(d,id):art==="Serie"?deleteSeries(d,occ):deleteEvent(d,occ)));
  await h.sync.flush();
  expect({frage:probe.fragen.length,titel:lokal(h)?.title,ausnahmen:lokal(h)?.recurrence?.exceptions??[],offen:h.sync.queue.size,post:h.mock.post()}).toEqual({frage:1,titel:"Runde",ausnahmen:[],offen:0,post:[]});
});

it("Schließen • Zusage: Antwort wie vorher, kein Aufruf",async()=>{
  const {h}=await termin();
  const ev=await invite(h,"AAMkAD-evt-zu");
  probe.antwort="later";
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  await h.sync.flush();
  expect({antwort:lokal(h,ev.id)?.response,offen:h.sync.queue.size,aufrufe:h.mock.requests.filter(r=>/\/(accept|decline)$/.test(r.path)).length}).toEqual({antwort:ev.response,offen:0,aufrufe:0});
});

it("Schließen • Absage nach bestätigter Zusage: die Zusage gilt weiter",async()=>{
  const {h}=await termin();
  const ev=await invite(h,"AAMkAD-evt-zuab");
  offline();
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  probe.antwort="later";
  await h.change(d=>respondEvent(d,ev.id,"declined"));
  expect(lokal(h,ev.id)?.response).toBe("accepted");
  online();
  await h.sync.flush();
  expect(h.mock.post().map(p=>p.via)).toEqual(["POST accept"]);
});

it("Schließen • Titel bleibt als offene Eingabe, geht nicht hinaus",async()=>{
  const {h,remote}=await termin();
  probe.antwort="later";
  await h.change(d=>void updateEventScoped(d,id,{title:"Morgen"},"series"));
  await h.sync.flush();
  expect({titel:lokal(h)?.title,dort:remote().subject,offen:h.sync.queue.size,post:h.mock.post()}).toEqual({titel:"Morgen",dort:"Runde",offen:1,post:[]});
});

it("Schließen • Gast und Titel in einem Schritt: Gast zurück, Titel bleibt offen, später nur die Aktualisierung",async()=>{
  const {h,remote}=await termin();
  probe.antwort="later";
  await h.change(d=>void updateEventScoped(d,id,{title:"Morgen",external:[]},"series"));
  await h.sync.flush();
  expect({titel:lokal(h)?.title,gaeste:mails(h),dort:remote().subject,post:h.mock.post()}).toEqual({titel:"Morgen",gaeste:[gast.email],dort:"Runde",post:[]});
  probe.antwort="send";
  await h.sync.recheckDocs();
  await h.sync.flush();
  expect(h.mock.post().map(p=>[p.art,p.an,p.betreff])).toEqual([["update",gast.email,"Morgen"]]);
});

it.each(["nur Gast","Gast und Titel"])("Schließen • Serientag, %s",async(art)=>{
  const {h}=await termin(true);
  probe.antwort="later";
  await h.change(d=>void updateEventScoped(d,occ,{external:[gast,neuer],...(art==="nur Gast"?{}:{title:"Anders"})},"occurrence"));
  await h.sync.flush();
  const tag=h.store.getState().events.find(e=>e.seriesId===id);
  expect({tag:tag&&[tag.title,(tag.external??[]).map(a=>a.email)],offen:h.sync.queue.size,post:h.mock.post()}).toEqual(art==="nur Gast"?{tag:undefined,offen:0,post:[]}:{tag:["Anders",[gast.email]],offen:1,post:[]});
});

it("Schließen • Absage beim Neustart erneut gefragt und geschlossen: Termin ist wieder da",async()=>{
  const {h,restart}=await termin();
  offline();
  await h.change(d=>deleteEvent(d,id));
  probe.antwort="later";
  const neu=await restart();
  await neu.sync.flush();
  await neu.pull();
  expect({titel:neu.store.getState().events.find(e=>e.title==="Runde")?.title,offen:neu.sync.queue.size,post:h.mock.post()}).toEqual({titel:"Runde",offen:0,post:[]});
});

it("G5 • gelöster Serientag bleibt nach Beenden bei offener Frage zur Prüfung verfügbar",async()=>{
  const {h,restart}=await termin(true);
  probe.block=true;
  void h.change(d=>void updateEventScoped(d,occ,{title:"Weidenweg"},"occurrence"));
  await vi.waitFor(()=>expect(probe.fragen.length).toBe(1));
  probe.block=false;
  const neu=await restart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  expect(probe.fragen).toHaveLength(1);
  await neu.sync.recheckDocs();
  await neu.sync.flush();
  expect(probe.fragen.slice(1).map(q=>q.termin?.title)).toEqual(["Weidenweg"]);
  expect(h.mock.post().map(p=>p.betreff)).toEqual(["Weidenweg"]);
  neu.sync.stop();
});

it.each(["accepted","declined"] as const)("Zusagen und Absagen • %s ohne Mail, offline und Neustart",async antwort=>{
  const {h,restart}=await termin();
  const ev=await invite(h,"AAMkAD-evt-ohne");
  offline();
  probe.antwort="skip";
  await h.change(d=>respondEvent(d,ev.id,antwort));
  const neu=await restart();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  expect(h.mock.requests.filter(r=>r.method==="POST" && /\/(accept|decline)$/.test(r.path)).map(r=>r.body)).toEqual([{sendResponse:false}]);
  neu.sync.stop();
});

it("Antwort nach Änderung in Outlook vor dem Klick, die neue Frage schließen",async()=>{
  const {h,email}=await termin();
  const ev=await invite(h,"AAMkAD-evt-draussen");
  probe.vorAntwort=()=>{
    if(probe.fragen.length===1) h.mock.outlook(email).edit(ev.graph!.id,{subject:"Neue Tagesordnung"});
    else probe.antwort="later";
  };
  await h.change(d=>respondEvent(d,ev.id,"accepted"));
  await h.sync.flush();
  expect(h.mock.post()).toEqual([]);
  expect(probe.fragen.map(q=>q.termin?.title)).toEqual(["Abstimmung","Neue Tagesordnung"]);
  expect(h.sync.queue.ops.filter(o=>o.kind==="event.respond")).toHaveLength(0);
  h.sync.stop();
});

it("Serientag rückgängig während der ersten Frage, dann App beenden",async()=>{
  const {h,restart}=await termin(true);
  probe.block=true;
  void h.change(d=>void updateEventScoped(d,occ,{title:"Weidenweg"},"occurrence"));
  await vi.waitFor(()=>expect(probe.fragen.length).toBe(1));
  h.store.undo();
  probe.block=false;
  const neu=await restart();
  await neu.sync.recheckDocs();
  await neu.sync.flush();
  expect(h.mock.post()).toEqual([]);
  expect(probe.fragen).toHaveLength(1);
  neu.sync.stop();
});
// Aus 0.1.105 und .106. Nach Strg+Z war die Antwort im Kalender wieder „none“,
// der Auftrag enthielt weiter „accepted“ und die frühere Versandfreigabe.
it.each(["send","skip"] as const)("Update • alte, zurückgenommene Zusage bleibt zurückgenommen (%s)", async (antwort) => {
  const kv = localStorageKv("alt-" + Math.random());
  const h = await harness({ kv });
  const e = await invite(h, "AAMkAD-evt-antwort");
  expect(e.response).toBe("none");
  const zeit = Date.now() - 3000;
  await kv.set("queue", [{
    key: "event.respond:" + e.id, kind: "event.respond", ref: e.id, fields: { response: "accepted" }, base: { response: "none" },
    data: { aussen: { an: [{ name: "Kunde", email: "kunde@extern.example", art: "response" }], ok: true } },
    id: "op-alt", createdAt: zeit, attempts: 0, waits: 0, nextAt: zeit,
  }]);
  h.sync.stop();
  probe.antwort = antwort;
  const neu = await harness({ kv, initial: JSON.parse(JSON.stringify(h.store.getState())), mock: h.mock });
  await neu.sync.flush();
  expect(neu.sync.queue.recent.some((r) => r.op.kind === "event.respond" && r.result === "failed")).toBe(true);
  expect(h.mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/accept"))).toEqual([]);
  expect(h.mock.post()).toEqual([]);
  neu.sync.stop();
});
