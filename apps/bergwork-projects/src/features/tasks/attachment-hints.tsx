// Hinweise zu Anhängen einer Aufgabe (gemeinsamer Hinweis-Typ, ui/Hinweis.tsx): was nicht ankam, warum, Auswege.
// Der Grund steht am Anhang (`error`, übersteht einen Neustart): fehlt der Hinweis (neu gestartet), wird er hier wieder
// gemeldet – außer der Nutzer hat ihn in dieser Sitzung ausgeblendet.

import { useEffect } from "react";
import type { Task } from "../../domain/types";
import { useHinweiseFuer } from "../../platform/hinweise";
import { HinweisZeile } from "../../ui/Hinweis";
import { anhangKey, meldeAnhang } from "../../graph/anhang-hinweis";

const shown = new Set<string>();

export function AttachmentHints({ task }: { task: Task }) {
  const prefix = `anhang:${task.id}:`;
  const hints = useHinweiseFuer((h) => h.key.startsWith(prefix));
  const failing = (task.attachments ?? []).filter((a) => a.error);
  const sig = failing.map((a) => `${a.id}:${a.error!.text}`).join("|");
  useEffect(() => {
    for (const a of failing) {
      const key = anhangKey(task.id, a.id);
      if (shown.has(key)) continue;
      shown.add(key);
      if (!hints.some((h) => h.key === key)) meldeAnhang(task, a);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, sig]);
  const live = hints.filter((h) => failing.some((a) => anhangKey(task.id, a.id) === h.key));
  if (!live.length) return null;
  return (
    <div className="tk-att-hints">
      {live.map((h) => (
        <HinweisZeile key={h.id} h={h} />
      ))}
    </div>
  );
}
