// Eine Quelle für Original-MIME (Projektkopie oder lesbares Outlook-Original). Nie aus der Vorschau synthetisieren.
import type { MailMessage, State } from "../domain/types";
import { readableShareSource, seesShares } from "../domain/mail-share";
import { MAIL_DIR } from "./mailshare";
import type { GraphTransport } from "./types";
import { base64ToBytes } from "./http";

export function originalMailPath(s: State, m: MailMessage): string | null {
  if (m.shared) {
    if (!m.shared.file || !seesShares(s, m.shared.projectId)) return null;
    const p = s.projects.find(p => p.id === m.shared!.projectId);
    const { driveId, folderId } = p?.graph?.extra ?? {};
    return driveId && folderId ? `/drives/${driveId}/items/${folderId}:/${MAIL_DIR}/${encodeURIComponent(m.shared.file)}:/content` : null;
  }
  if (!m.graph || !readableShareSource(s, m)) return null;
  const box = s.mailboxes.find(b => b.id === m.mailboxId)!;
  const base = box.kind === "personal" ? "/me" : `/users/${encodeURIComponent(box.address)}`;
  return `${base}/messages/${encodeURIComponent(m.graph.id)}/$value`;
}

export async function originalMailBytes(s: State, m: MailMessage, t: GraphTransport, onProgress?: (loaded:number,total?:number)=>void): Promise<Uint8Array> {
  const path = originalMailPath(s,m);
  if (!path) throw new Error("mail-source-unavailable");
  // Vorrang an der Outlook-Ampel (#323): beim Hinausziehen wartet die Maus, nicht der Abgleich
  const res = await t.request<string>({method:"GET",path,responseType:"base64",onProgress,maxWaitMs:2000,vorrang:true});
  if (res.status !== 200 || !res.body) throw new Error(`mail-source-http-${res.status}`);
  const bytes = base64ToBytes(res.body);
  if (!bytes.length) throw new Error("mail-source-empty");
  return bytes;
}
