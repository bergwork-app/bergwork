// Erledigt-Haken einer Aufgabe – überall gleich (Karte, Tabelle, Detail, Externe). Wer im Projekt nicht freigeben
// darf (Unternehmenseinstellung „Prüfung abschließen“), sieht statt des Hakens „Zur Freigabe“ bzw. im Prüfstatus
// „Wartet auf Freigabe“ (domain/approval.ts).

import { Check, Eye, Send } from "../../ui/icons";
import type { State, Task } from "../../domain/types";
import { isCompleted } from "../../domain/selectors";
import { approvalReason, doneAction } from "../../domain/approval";
import { toggleDone } from "./actions";
import { t as tr } from "../../i18n";
import "./approval.css";

export function DoneCheck({ s, task }: { s: State; task: Task }) {
  const done = isCompleted(s, task);
  const action = done ? "done" : doneAction(s, task);
  if (action === "done")
    return (
      <button type="button" role="checkbox" aria-checked={done} aria-label={done ? tr("tasks.reopen") : tr("common.markAsDone")} data-tip={done ? tr("tasks.reopen") : tr("common.markAsDone")} className={`app-check is-round${done ? " is-on" : ""}`} onClick={(e) => (e.stopPropagation(), toggleDone(s, task))}>
        {done && <Check size={12} strokeWidth={3} />}
      </button>
    );
  const waiting = action === "waiting";
  const tip = waiting ? `${tr("approval.waiting")} · ${approvalReason(s, task.projectId)}` : tr("approval.submit");
  return (
    <button type="button" className={`app-check is-round ap-check${waiting ? " is-waiting" : ""}`} aria-label={tip} data-tip={tip} aria-disabled={waiting} onClick={(e) => (e.stopPropagation(), !waiting && toggleDone(s, task))}>
      {waiting ? <Eye size={10} strokeWidth={2.4} /> : <Send size={9} strokeWidth={2.4} />}
    </button>
  );
}
