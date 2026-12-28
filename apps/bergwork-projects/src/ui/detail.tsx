// Zurück-Knopf eines Details (Handy-Etappe 1): am Handy meldet er das Detail an der Hülle an (NavBar „‹ Reiter“,
// ui/detailMode.ts), am Desktop und im gestapelten Fenster bleibt er der bisherige Knopf in der Ansicht.

import type { ReactNode } from "react";
import { IconBtn, useMobile } from "./primitives";
import { t } from "../i18n";
import { useCenterPeek } from "./centerPeek";
import { useDetailMode } from "./detailMode";

/** Zurück aus dem Detail: am Handy die Kopfleiste der Hülle, sonst der bisherige Knopf in der Ansicht */
export function DetailBack(props: { onBack: () => void; title?: string; icon: ReactNode; label?: string; shortcut?: string }) {
  const mobile = useMobile();
  useDetailMode(mobile, props.onBack, props.title, !!useCenterPeek());
  return mobile ? null : <IconBtn label={props.label ?? t("common.back")} shortcut={props.shortcut} icon={props.icon} onClick={props.onBack} />;
}
