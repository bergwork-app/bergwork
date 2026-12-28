// Wo liegt eine Mail in Outlook? (Rückmeldung 24.11.2026: Martin ordnete eine Mail aus dem freigegebenen Postfach info@ einem
// Projekt zu, berg:work verschob sie nach info@ › Projekte › <Projekt> – in Outlook fand er sie „nirgends mehr“.)
// Florian: Eine Mail, die berg:work verschiebt, muss für alle, die das Postfach sehen, an einer nachvollziehbaren Stelle
// liegen; im Mail-Reiter steht sichtbar, wo (Postfach › Ordner), mit „In Outlook öffnen“. Liegt sie an einer schwer
// auffindbaren Stelle (Projektordner im geteilten Postfach), bietet die App „Zurück in den Posteingang“ an – die
// Zuordnung zum Projekt bleibt.

import type { ID, MailFolder, MailMessage, State } from "./types";
import { isShareBox } from "./mail-share";
import { ensureProjectFolder, folderId, mailFolderName } from "./mail";

export interface MailOrt {
  /** Postfach, wie Outlook es links zeigt (Adresse bzw. Name) */
  postfach: string;
  /** Ordnerpfad im Postfach („Projekte“, „26192-…“) */
  pfad: string[];
  geteilt: boolean;
  /** von berg:work in einen Projektordner eines geteilten Postfachs verschoben: Kollegen suchen dort nicht */
  versteckt: boolean;
  /** Ordner gibt es in Outlook noch nicht (wird angelegt) */
  unterwegs: boolean;
}

function pathOf(s: State, f: MailFolder | undefined, id: ID): string[] {
  if (!f) return [mailFolderName({ kind: (id.split(":").pop() ?? "custom") as MailFolder["kind"], name: "" })];
  const out: string[] = [];
  const seen = new Set<ID>();
  for (let x: MailFolder | undefined = f; x && !seen.has(x.id); x = x.parentId ? s.mailFolders.find((y) => y.id === x!.parentId) : undefined) {
    seen.add(x.id);
    out.unshift(mailFolderName(x));
  }
  return out;
}

/** Ort in Outlook; geteilte Kopien (`share:<Projekt>`) liegen nicht in Outlook → null */
export function mailOrt(s: State, m: MailMessage): MailOrt | null {
  if (m.shared || isShareBox(m.mailboxId)) return null;
  const box = s.mailboxes.find((b) => b.id === m.mailboxId);
  if (!box) return null;
  const f = s.mailFolders.find((x) => x.id === m.folderId);
  const geteilt = box.kind === "shared";
  return {
    postfach: box.address || box.name,
    pfad: pathOf(s, f, m.folderId),
    geteilt,
    versteckt: geteilt && m.direction === "in" && !m.isDraft && f?.kind === "project",
    unterwegs: !!f && !f.graph && f.kind !== "inbox",
  };
}

/** Nachrichten derselben Konversation im selben Postfach (keine Kopien, keine Entwürfe) */
const siblings = (s: State, m: MailMessage) => s.mails.filter((x) => x.conversationId === m.conversationId && x.mailboxId === m.mailboxId && !x.shared && !x.isDraft && x.direction === "in");

/**
 * „Zurück in den Posteingang“: eingehende Nachrichten der Konversation in diesem Postfach aus dem Projektordner zurück
 * in den Posteingang; die Projektzuordnung bleibt (Mail-Reiter des Projekts zeigt sie weiter). Anzahl verschobener.
 */
export function backToInbox(s: State, mailId: ID): number {
  const m = s.mails.find((x) => x.id === mailId);
  if (!m) return 0;
  const inbox = folderId(m.mailboxId, "inbox");
  let n = 0;
  for (const x of siblings(s, m)) {
    const f = s.mailFolders.find((y) => y.id === x.folderId);
    if (f?.kind !== "project") continue;
    x.folderId = inbox;
    n += 1;
  }
  return n;
}

/** „Erneut versuchen“ an einer nicht verschobenen Mail (`moveBlocked`): Projektordner neu anlegen und verschieben */
export function retryProjectMove(s: State, mailId: ID): boolean {
  const m = s.mails.find((x) => x.id === mailId);
  const projectId = m && s.conversations[m.conversationId];
  if (!m || !projectId) return false;
  const target = ensureProjectFolder(s, m.mailboxId, projectId);
  for (const x of siblings(s, m)) {
    if (!x.moveBlocked) continue;
    delete x.moveBlocked;
    if (x.folderId === folderId(x.mailboxId, "inbox")) x.folderId = target;
  }
  return true;
}

/** Hinweis an der Mail verwerfen (bleibt im Posteingang, Zuordnung bleibt) */
export function keepInInbox(s: State, mailId: ID) {
  const m = s.mails.find((x) => x.id === mailId);
  if (m) for (const x of siblings(s, m)) delete x.moveBlocked;
}
