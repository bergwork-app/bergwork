// Der ruhige Text-Knopf „Für Firmen“ allein (Titelleiste, Statuszeile): klein für den Startpfad der Apps; das Fenster
// (Enterprise.tsx) lädt die App erst beim Klick nach.
import { ENTERPRISE_TEXT, type EnterpriseLocale } from "./enterpriseText";
import "./enterprise-button.css";

/** Ruhiger Text-Knopf „Für Firmen“ (Titelleiste, Statuszeile): kein Rahmen, gedämpfte Schrift */
export function EnterpriseButton(props: { locale: EnterpriseLocale; onClick: () => void; className?: string | undefined }) {
  const t = ENTERPRISE_TEXT[props.locale];
  return (
    <button
      type="button"
      className={`bw-enterprise-button${props.className ? ` ${props.className}` : ""}`}
      data-tip={t.buttonTip}
      aria-haspopup="dialog"
      onClick={props.onClick}
    >
      {t.button}
    </button>
  );
}

