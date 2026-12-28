// Ordner einer Ablage nicht gelöscht, sondern gerade nicht erreichbar (#398): Laufwerk bzw. Freigabe nicht da, kein Zugriff
import { t } from "../../i18n";
import "../../i18n/hinweise";
import "../../i18n/laufwerke";
import type { AblageZustand } from "./schnittstelle";

export type Grund = NonNullable<NonNullable<AblageZustand["lokal"]>["grund"]>;

export function grundLabel(g: Grund): string {
  const text = t(g === "laufwerk" ? "drives.notConnected" : "hw.warum.denied");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
