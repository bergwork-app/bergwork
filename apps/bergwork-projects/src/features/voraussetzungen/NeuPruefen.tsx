// Knopf „Neu prüfen“ an jeder Stelle, an der „nicht freigegeben“ o. ä. steht: prüft sofort live (pruefen.ts), zeigt
// „wird geprüft …“ und danach „jetzt freigegeben ✓“ oder den Grund (Tooltip: was Microsoft meldet, mit Code). Ohne
// Ergebnis nur der Knopf; das Ergebnis bleibt einige Sekunden stehen, danach zeigt die Stelle wieder ihren Stand.

import { useEffect, useState } from "react";
import { Btn } from "../../ui/primitives";
import { RefreshCw } from "../../ui/icons";
import { grundKurz, msMeldung, neuPruefen, useLauf } from "./pruefen";
import { t } from "../../i18n";
import "../../i18n/voraussetzungen";
import "./voraussetzungen.css";

const SHOW_MS = 8_000;

export function NeuPruefen({ id, link, nurErgebnis }: { id: string; /** schlicht als Textlink (Kalenderleiste) */ link?: boolean; /** erfüllt: kein Knopf, nur das Ergebnis eines eben gelaufenen „Neu prüfen“ („jetzt freigegeben ✓“) */ nurErgebnis?: boolean }) {
  const lauf = useLauf(id);
  const [, tick] = useState(0);
  const fresh = lauf?.state === "done" && Date.now() - lauf.at < SHOW_MS;
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => tick((x) => x + 1), SHOW_MS);
    return () => clearTimeout(timer);
  }, [fresh, lauf]);
  if (lauf?.state === "busy") return <span className="vor-pruefen is-busy" role="status">{t("ms.checking")}</span>;
  if (fresh && lauf.state === "done") {
    const bad = !lauf.r.ok;
    const text = bad ? (grundKurz(id, lauf.r) ?? t("ms.grund.unbekannt")) : t("ms.nowOk");
    return (
      <span className={`vor-pruefen ${bad ? "is-bad" : "is-ok"}`} role="status" data-tip={bad ? (msMeldung(id, lauf.r) ?? undefined) : undefined}>
        {text}
      </span>
    );
  }
  if (nurErgebnis) return null;
  const run = () => neuPruefen([id]);
  return link ? (
    <button type="button" className="cal-side-link" onClick={() => void run()}>
      {t("ms.recheck")}
    </button>
  ) : (
    <Btn variant="ghost" icon={<RefreshCw size={13} />} onClick={run}>
      {t("ms.recheck")}
    </Btn>
  );
}
