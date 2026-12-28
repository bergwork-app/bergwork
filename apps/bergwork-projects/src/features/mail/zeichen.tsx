// Zeichen einer Unterhaltung (#412): eine Stelle für die klassische Liste, den Lesebereich und den Verlauf (Zeile und
// Thread) – SyncMark (wird übertragen bzw. wartet, store/outbox.ts) an einer der Nachrichten und das Warnzeichen, wenn
// Microsoft 365 eine Änderung abgelehnt hat (`graph.conflict`, graph/queue.ts `mark`) bzw. ein Hinweis eine der Nachrichten nennt.
// Beide fragen außen nur billig (`useObjectSync`, `useHinweisZu`), Knopf und Menü erst, wenn es etwas zu zeigen gibt.

import { memo, useMemo } from "react";
import type { ID, MailMessage } from "../../domain/types";
import { SyncMark } from "../../shell/SyncMark";
import { EintragHinweis } from "../../ui/Hinweis";

/** Erste Nachricht der Unterhaltung mit Marke „von Microsoft 365 abgelehnt“ */
export const abgelehnteMail = (mails: readonly MailMessage[]) => mails.find((m) => m.graph?.conflict);

export const MailZeichen = memo(function MailZeichen(props: { id: ID; mails: readonly MailMessage[] }) {
  const c = abgelehnteMail(props.mails);
  // alle Nachrichten der Unterhaltung (eine ältere gekennzeichnet, ein Hinweis zu ihr, #412) – je Zeichen ein Abo
  const ids = useMemo(() => props.mails.map((m) => m.id), [props.mails]);
  return (
    <>
      <SyncMark collection="mails" id={ids.length ? ids : props.id} />
      <EintragHinweis id={c?.id ?? props.id} ids={ids.length ? ids : undefined} graph={c?.graph} />
    </>
  );
});
