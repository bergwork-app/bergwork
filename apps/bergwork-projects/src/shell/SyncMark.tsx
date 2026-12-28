// Dezentes Zeichen am Objekt (Kontakt, Aufgabe, Termin, Mail-Zuordnung, Datei, Kanal): für dieses Objekt steht noch
// eine Übertragung aus bzw. sie wartet worauf (Rückmeldung 24.11.2026). Quelle ist die Warteschlange (store/outbox.ts);
// Klick führt zum Ausweg (Firmenteam wählen, Aufnahme anfragen).

import { CloudOff, CloudUpload, Hourglass, UserX } from "../ui/icons";
import type { MouseEvent } from "react";
import type { ID, State } from "../domain/types";
import { useObjectSync } from "../store/outbox";
import { openDialog } from "../store/ui";
import { getState } from "../store/store";
import type { ObjectSyncState } from "../graph/object-sync";
import { t } from "../i18n";
import "../i18n/voraussetzungen";
import "./sync-mark.css";

const ICON: Record<ObjectSyncState, typeof CloudUpload> = {
  sending: CloudUpload,
  retrying: CloudUpload,
  offline: CloudOff,
  auth: CloudOff,
  team: UserX,
  member: UserX,
  denied: Hourglass,
};

async function resolve(state: ObjectSyncState) {
  if (state === "team") return openDialog({ type: "company-setup", section: "team" });
  if (state !== "member") return;
  // Voraussetzungen erst beim Klick (#264: das Zeichen steht in der Mail-Startansicht, die Prüfung zieht die Einrichtung mit)
  const { activePrereqs } = await import("../domain/voraussetzungen"); // i18n-ignore (Modulpfad)
  const p = activePrereqs(getState()).find((x) => x.kind === "notInTeam");
  if (!p) return;
  const { runPrereq } = await import("../features/voraussetzungen/actions"); // i18n-ignore (Modulpfad)
  await runPrereq(p);
}

/** Zeichen „wird übertragen“ bzw. „wartet: …“ am Objekt; nichts, wenn nichts aussteht */
export function SyncMark({ collection, id, state: s }: { collection: keyof State; id: ID | readonly ID[] | undefined; state?: Pick<State, "tasks" | "buckets"> }) {
  const sync = useObjectSync(collection, id, s);
  if (!sync) return null;
  const Icon = ICON[sync.state];
  const text = t(`vor.mark.${sync.state}` as "vor.mark.sending"); // i18n-ignore (Schlüssel)
  const actionable = sync.state === "team" || sync.state === "member";
  const onClick = (e: MouseEvent) => {
    if (!actionable) return;
    e.stopPropagation();
    void resolve(sync.state);
  };
  return (
    <span className={`app-sync-mark is-${sync.state}`} role={actionable ? "button" : "img"} tabIndex={actionable ? 0 : undefined} aria-label={text} data-tip={text} data-sync-mark={sync.state} onClick={onClick} onKeyDown={(e) => actionable && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), void resolve(sync.state))}>
      <Icon size={12} aria-hidden />
    </span>
  );
}
