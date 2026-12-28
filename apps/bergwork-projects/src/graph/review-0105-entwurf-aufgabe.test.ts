// Prüffälle vor 0.1.105 (projects/review-0105-tests, 5f7c2810f), Entwurf und Aufgaben: F1, F2, G. Die Dateifälle A–E und H–R
// bleiben in review-0105.test.ts beim #389-Agenten.
import { expect, it } from "vitest";
import { harness } from "./testing";
import { b64, putFile } from "./mock/store";
import { saveDraft } from "../domain/mail-actions";
it.each([
  ["F1", "Angebot", '<a href="https://intern.example/alt">Angebot</a>', '<a href="https://intern.example/neu">Angebot</a>', "/neu"],
  ["F2", "Saldo +100", "Saldo +100", "Saldo -100", "-100"],
])("%s – Formatieren überschreibt keine fremde Änderung an Link oder Vorzeichen", async (_fall, body, alt, neu, erhalten) => {
  const h = await harness();
  const box = h.store.getState().mailboxes.find(m => m.kind === "personal" && m.ownerId === h.store.getState().me)!;
  const input = { mailboxId:box.id, to:[{name:"Gast",email:"gast@extern.example"}],cc:[],bcc:[],subject:"Test 423",body,attachments:[] };
  let id = "";
  await h.change(d => void (id = saveDraft(d,{...input,html:"<p>"+alt+"</p>"})));
  for (let i=0; i<5 && h.sync.queue.size; i++) await h.sync.flush();
  const mail = () => h.store.getState().mails.find(m=>m.id===id)!;
  const g = () => h.mock.mailbox(box.address).messages.get(mail().graph!.id)!;
  expect(g().isDraft).toBe(true);
  g().body = {contentType:"html",content:"<p>"+neu+"</p>"};
  g().changeKey = "fremde-aenderung";
  await h.change(d => void saveDraft(d,{...input,id,html:"<p><b>"+alt+"</b></p>"}));
  for (let i=0; i<5 && h.sync.queue.size; i++) await h.sync.flush();
  expect(g().body.content).toContain(erhalten);
});

import { addTask, completeTask } from "../domain/tasks";
import { attachFilesToTask } from "../domain/dnd";
import { newDrive } from "./mock/store";
import { seed } from "../domain/seed";
it("G – Abhaken einer wiederkehrenden Aufgabe setzt entzogene Rechte nicht zurück", async () => {
  const email = (id: string) => seed().people.find(p=>p.id === id)!.email;
  const asked: {an: {email:string;art:string}[]}[] = [];
  const h = await harness({user:email("u-tobias"),asked});
  const projectId = "p-uferbogen";
  let t = "";
  await h.change(d=>void (t = addTask(d,{projectId,title:"Wöchentlich",assigneeIds:[d.me]})));
  for (let i=0; i<5 && h.sync.queue.size; i++) await h.sync.flush();
  const me = h.sync.status().account!.userId!;
  const tenant = h.mock.tenant;
  if (!tenant.userDrives.has(me)) tenant.userDrives.set(me,newDrive(tenant,"OneDrive","https://contoso-my.sharepoint.com/personal/user/Documents",me).id);
  const drive = tenant.drives.get(tenant.userDrives.get(me)!)!;
  const file = putFile(drive,drive.rootId,"Privat.pdf",b64("Privat"),"application/pdf",me);
  h.store.applyExternal(d=>{
    const p = d.projects.find(p=>p.id===projectId)!;
    p.ownerId = d.people.find(p=>p.email.toLowerCase()===email("u-alex").toLowerCase())!.id;
    p.memberIds = [p.ownerId,d.me];
    const root = d.fileRoots.find(r=>r.kind==="personal" && r.ownerId===d.me)!;
    root.storage = {kind:"onedrive",site:"",library:"",path:"",url:""};
    d.files.push({id:"f-privat",name:file.name,kind:"file",rootId:root.id,parentId:null,createdAt:"",modifiedAt:"",modifiedBy:d.me});
  });
  await h.change(d=>{ d.tasks.find(x=>x.id===t)!.repeat="weekly"; attachFilesToTask(d,t,["f-privat"]); });
  for (let i=0; i<5 && h.sync.queue.size; i++) await h.sync.flush();
  expect(file.grants?.length).toBeGreaterThan(0);
  expect(h.store.getState().tasks.find(x=>x.id===t)!.attachments?.[0]?.inM365).toBe(true);
  file.grants = []; // Zugriff in OneDrive entzogen
  h.mock.clearRequests();
  asked.length=0;
  await h.change(d=>void completeTask(d,t));
  for (let i=0; i<5 && h.sync.queue.size; i++) await h.sync.flush();
  expect(asked).toEqual([]);
  expect(file.grants).toEqual([]);
});

