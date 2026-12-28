// Rechtsklick-Eintrag für Automationen „von Hand“ – nachgeladen, damit menu.tsx nicht im Startpaket liegt
// (scripts/bundle-budget.mjs). Kurz nach dem Start geladen; davor fehlt der Eintrag (Menüs bauen sich bei jeder
// Änderung neu auf).
import type { MenuEntry } from "../../ui/menu";
import type { ID, State } from "../../domain/types";

type Mod = typeof import("./menu");
let mod: Mod | null = null;
let loading: Promise<void> | null = null;
const load = () => (loading ??= import("./menu").then((m) => void (mod = m)).catch(() => void (loading = null)));
if (typeof window !== "undefined") setTimeout(() => void load(), 2_000);

export function automationEntry(s: State, kind: "mail" | "file" | "project", target: ID | undefined): MenuEntry | null {
  if (!mod) {
    void load();
    return null;
  }
  return mod.automationEntry(s, kind, target);
}
