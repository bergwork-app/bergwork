import { expect, it } from "vitest";
import { pasteEvents } from "../domain/clipboard";
import { toggleCalendar } from "../domain/onboarding-setup";
import { seed } from "../domain/seed";
import { serienZeitMoeglich, updateEventScoped } from "../domain/calendar";
import { eventById } from "../domain/calendar-series";
import { dayKey, hhmm } from "../domain/dates";
import { getUI, closeConfirm } from "../store/ui";
import { serieAendern } from "../features/calendar/commands";
import { askAussen } from "../features/calendar/aussen-frage";
import { harness } from "./testing";
import { aussenFreigeben } from "../domain/aussen";

const id = "series-review";
const occ = id+"@2026-12-28";
const zeit = {start:"2026-12-28T10:00:00.000Z",end:"2026-12-28T11:00:00.000Z"};
function beispiel() {
  const s = seed();
  s.events.push({id,ownerId:s.me,title:"Montags",start:"2026-11-02T08:00:00.000Z",end:"2026-11-02T09:00:00.000Z",attendeeIds:[],external:[{name:"Gast",email:"gast@extern.example"}],recurrence:{freq:"weekly",interval:1,exceptions:["2026-11-16"]}});
  return s;
}
it("J – Gästefrage nach Titeländerung verschluckt offene Serienwarnung nicht", () => {
  const s = beispiel();
  updateEventScoped(s,occ,{title:"Neuer Titel"},"series"); // Titel speichert beim Verlassen
  serieAendern(s,occ,{allDay:true},()=>updateEventScoped(s,occ,{allDay:true},"series"));
  const erste = getUI().dialog;
  expect(erste?.type).toBe("confirm");
  askAussen({an:[{name:"Gast",email:"gast@extern.example",art:"update"}],neu:false},()=>{}); // verzögerter Abgleich des Titels
  const sichtbar = getUI().dialog;
  closeConfirm();
  const danach = getUI().dialog;
  closeConfirm();
  expect([sichtbar,danach]).toContain(erste);
});
it("K – Vorkommen wird während Rückfrage anderweitig gelöscht: Serienbeginn bleibt", () => {
  const s = beispiel();
  const master = s.events.find(e=>e.id===id)!;
  serieAendern(s,occ,zeit,()=>updateEventScoped(s,occ,zeit,"series"));
  const frage = getUI().dialog!;
  master.recurrence!.exceptions!.push("2026-12-28");
  closeConfirm();
  ((frage as { onConfirm: () => void }).onConfirm)();
  expect(dayKey(master.start)).toBe("2026-11-02");
});
it("L – Berliner Serie startet am Tag der Zeitumstellung: späteres Vorkommen 02:30 bleibt 02:30", () => {
  const s = seed();
  const at = (m:number,d:number,h:number,min=0)=>new Date(2026,m-1,d,h,min).toISOString();
  s.events.push({id,ownerId:s.me,title:"Sonntags",start:at(3,29,9),end:at(3,29,10),attendeeIds:[],recurrence:{freq:"weekly",interval:1}});
  expect(new Date(2026,2,29,2,30).getHours()).toBe(3); // TZ=Europe/Berlin
  const sp = id+"@2026-04-05";
  // #427: 2:30 gibt es am ersten Tag der Serie nicht. Statt alle Vorkommen auf 3:30 zu legen, ändert „Ganze Serie“ nichts
  // (das Termindetail sagt es, calendar.seriesTimeNotPossible).
  expect(serienZeitMoeglich(s,sp,{start:at(4,5,2,30),end:at(4,5,3,30)})).toBe(false);
  updateEventScoped(s,sp,{start:at(4,5,2,30),end:at(4,5,3,30)},"series");
  expect(hhmm(eventById(s,sp)!.start)).toBe("09:00");
  expect(hhmm(eventById(s,id+"@2026-04-12")!.start)).not.toBe("03:30");
});
it("M – nach Abbruch der Gästefrage geht keine Aktualisierung hinaus", async () => {
  const asked: {an:{email:string;art:string}[]}[]=[];
  const h=await harness({aussen:"skip",asked});
  await h.change(d=>{
    aussenFreigeben(id);
    d.events.push({...beispiel().events.find(e=>e.id===id)!, ownerId:d.me,recurrence:{freq:"weekly",interval:1}});
  });
  const master=()=>h.store.getState().events.find(e=>e.id===id)!;
  expect(master().graph?.id).toBeTruthy();
  asked.length=0;
  h.mock.clearPost();
  await h.change(d=>void updateEventScoped(d,occ,zeit,"series"));
  await h.sync.flush();
  expect(asked).toHaveLength(1);
  expect(h.mock.post()).toEqual([]);
  expect(master().start).toBe("2026-11-02T08:00:00.000Z");
});

it("Lesefreigabe – Ausschneiden lässt Original und Exchange in Ruhe, Kopieren legt eigenen Termin an", async () => {
  const h = await harness();
  const s = h.store.getState();
  const person = s.people.find((p) => p.id !== s.me && p.email)!;
  const mb = h.mock.mailbox(person.email);
  mb.calendarAccess = "read";
  const tag = new Date();
  tag.setDate(tag.getDate() + 1);
  tag.setHours(8, 0, 0, 0);
  const zeitpunkt = (plus: number) => new Date(tag.getTime() + plus * 3600000);
  const utc = (plus: number) => ({ dateTime: zeitpunkt(plus).toISOString().slice(0, -1), timeZone: "UTC" });
  const gid = "AAMkAD-evt-lesend";
  mb.events.set(gid, { id: gid, subject: "Runde", start: utc(0), end: utc(1), isAllDay: false, type: "singleInstance", isOrganizer: true, changeKey: "x", isCancelled: false, attendees: [] });
  await h.change((d) => toggleCalendar(d, person.id, true));
  await h.pull();
  const ev = () => h.store.getState().events.find((e) => e.graph?.id === gid)!;
  expect(ev().readOnly).toBe(true);
  h.mock.clearRequests();
  let ids: string[] = [];
  await h.change((d) => void (ids = pasteEvents(d, [ev().id], zeitpunkt(2), "cut", { ownerId: s.me })));
  expect(ids).toEqual([]);
  expect(ev().start).toBe(tag.toISOString());
  await h.change((d) => void (ids = pasteEvents(d, [ev().id], zeitpunkt(2), "copy", { ownerId: s.me })));
  const kopie = h.store.getState().events.find((e) => e.id === ids[0])!;
  expect(kopie.ownerId).toBe(s.me);
  expect(kopie.graph?.id).toBeTruthy();
  expect(kopie.graph?.id).not.toBe(gid);
  expect(h.mock.allRequests().filter((r) => r.path.includes(gid) && r.method !== "GET")).toEqual([]);
});
