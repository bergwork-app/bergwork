// Hinweise an der Stelle, an der es klemmt (platform/hinweise.ts): Aufträge, die Microsoft 365 im Bereich dieses Reiters
// nicht übernommen hat, stehen oben im Reiter (Mail, Kalender, Aufgaben …) – gesammelt zusätzlich im Aktivitäten-Symbol.
// Im Startpfad nur das Abo; die Zeile (ui/Hinweis.tsx) lädt erst, wenn es etwas zu zeigen gibt.

import { useEffect, useState } from "react";
import { onLaut, useHinweise, type HinweisBereich } from "../platform/hinweise";

const TAB: Record<string, HinweisBereich> = { mail: "mail", calendar: "kalender", tasks: "aufgaben", chat: "chat", notes: "notizen", contacts: "kontakte", files: "dateien" };

let hintModule: typeof import("../ui/Hinweis") | null = null;

export function ViewHints({ tab }: { tab: string }) {
  const bereich = TAB[tab];
  const list = useHinweise().filter((h) => !!bereich && h.bereich === bereich && h.key.startsWith("auftrag:"));
  const [mod, setMod] = useState(hintModule);
  const wanted = list.length > 0;
  useEffect(() => {
    if (!wanted || mod) return;
    let live = true;
    void import("../ui/Hinweis").then((m) => {
      hintModule = m;
      if (live) setMod(m);
    });
    return () => {
      live = false;
    };
  }, [wanted, mod]);
  if (!wanted || !mod) return null;
  return (
    <div className="view-hints">
      {list.map((h) => (
        <mod.HinweisZeile key={h.id} h={h} />
      ))}
    </div>
  );
}

/** Hinweise, die Plattform und Abgleich kurz zeigen wollen (`laut`), als Toast mit Auswegen – nur die Hülle lädt dafür die Oberfläche */
export function HinweisToasts() {
  useEffect(() => onLaut((h) => void import("../ui/Hinweis").then((m) => m.hinweisToast(h))), []);
  return null;
}
