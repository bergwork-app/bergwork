// Offene und überfällige Aufgaben einer Person (Spaltenkopf „Nach Person“, Tabelle, Auswahl „Zugewiesen an“).

import type { State, Task } from "../../domain/types";
import { workloadOf, type Workload } from "../../domain/workload";
import { t as tr } from "../../i18n";
import "../../i18n/aufgaben-team";

/** Zahl offener Aufgaben, überfällige als rote Zahl daneben (Tooltip nennt beides) */
export function LoadCount({ load, className = "app-count" }: { load: Workload; className?: string }) {
  return (
    <>
      <span className={`${className} app-num`} data-tip={tr("team.openTasks", { count: load.open })}>
        {load.open}
      </span>
      {load.overdue > 0 && (
        <span className="tk-late app-num" data-tip={tr("team.overdueTasks", { count: load.overdue })}>
          {load.overdue}
        </span>
      )}
    </>
  );
}

/** Spalte bzw. Gruppe einer Person: offene statt aller Karten zählen */
export function ColumnLoad({ s, tasks, className }: { s: State; tasks: readonly Task[]; className?: string }) {
  return <LoadCount load={workloadOf(s, tasks)} className={className} />;
}
