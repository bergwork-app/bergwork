// Nur beim gezielten ZIP-Export berechnet, maximal 30 mailrelevante Projekte. Keine Inhalte/Adressen/Namen.
import type { State } from "../domain/types";
import { hiddenCopies, readableShareSource, sharesProjectMails, isPrivateConversation, seesShares } from "../domain/mail-share";
import { msId } from "../domain/ms-pruefung";
import { allAutomations, appliesTo, effectiveEntry, settingValues, isActive } from "../domain/automations";
import { ATTACHMENTS_AUTOMATION } from "../domain/workspace";
import { kurz } from "./applog";

export function mailDiagnostics(s: State) {
 const relevant=new Set(Object.values(s.conversations).filter(Boolean));
 for(const m of s.mails) if(m.shared) relevant.add(m.shared.projectId);
 const projects=s.projects.filter(p=>relevant.has(p.id));
 const hidden=hiddenCopies(s);
 const autos=allAutomations(s).filter(a=>a.def.id===ATTACHMENTS_AUTOMATION || a.def.builtin==="mail-attachments");
 return {limit:30,omitted:Math.max(0,projects.length-30),projects:projects.slice(0,30).map(p=>{
  const originals=s.mails.filter(m=>!m.shared && s.conversations[m.conversationId]===p.id);
  const copies=s.mails.filter(m=>m.shared?.projectId===p.id);
  const member=seesShares(s,p.id);
  const kinds: Record<string,{count:number;allowed:number;denied:number;unknown:number}>={};
  for(const m of originals) {
   const b=s.mailboxes.find(b=>b.id===m.mailboxId); const kind=b?.kind??"unknown";
   const v=kinds[kind]??={count:0,allowed:0,denied:0,unknown:0}; v.count++;
   const check=b && s.graph?.msChecks?.[msId("postfach",b.address)];
   if(!readableShareSource(s,m) || (check && !check.ok && !check.temp)) v.denied++;
   else if(b?.kind==="personal" || check?.ok) v.allowed++; else v.unknown++;
  }
  return {project:kurz(p.id),name:kurz(p.name.trim().toLowerCase()),number:kurz(p.number),folder:kurz(p.graph?.extra?.folderId),
   member,lead:p.ownerId===s.me,sharing:sharesProjectMails(s),
   privateConversations:new Set(originals.filter(m=>isPrivateConversation(s,m.conversationId)).map(m=>m.conversationId)).size,
   sources:kinds,copies:{createdPending:copies.filter(m=>!m.graph && m.shared?.by===s.me).length,
    published:copies.filter(m=>!!m.graph && m.shared?.sourceMailId).length,imported:copies.filter(m=>!!m.graph && !m.shared?.sourceMailId).length,
    visible:copies.filter(m=>!hidden.has(m.id)).length,hiddenNotMember:member?0:copies.length,
    hiddenOriginalVisible:member?copies.filter(m=>hidden.has(m.id)).length:0},
   emlAutomation:autos.filter(a=>appliesTo(s,a,p.id)).map(a=>{const effective=effectiveEntry(s,a,{kind:"project",id:p.id});const saveMail=settingValues(effective.def).saveMail===true;
    return {scope:a.scope,enabled:isActive(effective),saveMail,skippedStep:!saveMail?"mail_file_eml":null};}),
   // Ein Zustandsknoten ist kein Byte-Nachweis (nur die getrennten MIME-/Schreibprüfungen sind das).
   emlNodes:{withContentReference:s.files.filter(f=>s.fileRoots.some(r=>r.id===f.rootId && r.projectId===p.id) && f.mailCopy && !!f.content).length,awaitingContentReference:s.files.filter(f=>s.fileRoots.some(r=>r.id===f.rootId && r.projectId===p.id) && f.mailCopy && !f.content).length},
  };
 })};
}
