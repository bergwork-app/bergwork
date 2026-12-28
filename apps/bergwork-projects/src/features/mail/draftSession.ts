// Offener Mail-Entwurf über Reiterwechsel hinweg: „Mail anfangen → in Dateien wechseln → Datei auf den Mail-Reiter
// ziehen → er öffnet sich → in den Entwurf ablegen“. Der Composer meldet sich als lebendig an (Ziel für Anhänge,
// Empfänger, Verweise) und parkt seinen Entwurf beim Verlassen des Reiters; die Mailansicht öffnet ihn wieder.

import type { Address, Attachment } from "../../domain/types";
import type { DraftInput } from "../../domain/mail-actions";
import { saveDraft } from "../../domain/mail-actions";
import { getNav } from "../../store/nav";
import { mutate, undo } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";

export interface LiveComposer {
  /** Kontext (Bereich/Projekt), in dem der Entwurf offen ist */
  ctx: string;
  addAttachments(atts: Attachment[]): void;
  addRecipients(list: Address[]): void;
  insertText(text: string): void;
  /** Letzte Hinzufügung zurücknehmen (Rückgängig im Toast) */
  revert(): void;
}

export const ctxKey = (scope: string, projectId: string | null) => (projectId ? `project:${projectId}` : scope);
export const currentCtx = () => {
  const n = getNav();
  return ctxKey(n.scope, n.projectId);
};

let live: LiveComposer | null = null;
const parked = new Map<string, DraftInput>();

export function registerComposer(c: LiveComposer): () => void {
  live = c;
  return () => {
    if (live === c) live = null;
  };
}

/** Composer, der gerade sichtbar ist (im aktuellen Kontext) */
export function liveComposer(): LiveComposer | null {
  return live && live.ctx === currentCtx() ? live : null;
}

/** Entwurf beim Verlassen des Reiters parken (vorher als Outlook-Entwurf gespeichert) */
export function parkDraft(ctx: string, input: DraftInput) {
  parked.set(ctx, input);
}

export function peekParked(ctx = currentCtx()): DraftInput | undefined {
  return parked.get(ctx);
}

export function takeParked(ctx: string): DraftInput | undefined {
  const d = parked.get(ctx);
  parked.delete(ctx);
  return d;
}

export function dropParked(ctx: string) {
  parked.delete(ctx);
}

/** Etwas in den offenen (oder geparkten) Entwurf legen; false = kein Entwurf offen */
export function addToOpenDraft(patch: { attachments?: Attachment[]; to?: Address[]; text?: string }, label = t("mail.attachmentAdded")): boolean {
  const c = liveComposer();
  if (c) {
    if (patch.attachments?.length) c.addAttachments(patch.attachments);
    if (patch.to?.length) c.addRecipients(patch.to);
    if (patch.text) c.insertText(patch.text);
    toast(label, { label: t("common.undo"), run: () => c.revert() });
    return true;
  }
  const ctx = currentCtx();
  const d = parked.get(ctx);
  if (!d) return false;
  const next: DraftInput = {
    ...d,
    attachments: [...d.attachments, ...(patch.attachments ?? [])],
    to: [...d.to, ...(patch.to ?? []).filter((a) => !d.to.some((x) => x.email === a.email))],
    body: patch.text ? `${patch.text}\n${d.body}` : d.body,
  };
  let id = d.id;
  mutate(label, (s) => {
    id = saveDraft(s, next);
  });
  parked.set(ctx, { ...next, id });
  toast(label, { label: t("common.undo"), run: () => (undo(), parked.has(ctx) && parked.set(ctx, d)) });
  return true;
}
