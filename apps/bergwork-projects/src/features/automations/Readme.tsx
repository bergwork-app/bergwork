// README einer Automation (Rückmeldung 22.11.2026: jede Automation bekommt eine kurze Beschreibung, was sie tut). Wie bei GitHub Actions, VS-Code-Erweiterungen und Zapier: die Liste
// zeigt die Ein-Satz-Beschreibung, die ausführliche steht auf Abruf – im Automationen-Fenster als ausklappbarer
// Abschnitt, in Vorlage und Projekt hinter dem Info-Knopf. Markdown über ui/markdown.ts (bereinigt, erst beim Aufklappen
// nachgeladen).

import { useEffect, useState } from "react";
import { Info } from "../../ui/icons";
import { IconBtn } from "../../ui/primitives";
import { usePopover } from "../../ui/popover";
import { markdownHtml } from "../../ui/markdown";
import { t } from "../../i18n";

/** Gerendertes HTML, sobald `on` (vorher wird nichts nachgeladen) */
function useReadmeHtml(text: string, on: boolean): string | null {
  const [html, setHtml] = useState<{ text: string; html: string } | null>(null);
  useEffect(() => {
    if (!on || html?.text === text) return;
    let live = true;
    void markdownHtml(text).then((h) => live && setHtml({ text, html: h }));
    return () => {
      live = false;
    };
  }, [text, on, html?.text]);
  return html?.text === text ? html.html : null;
}

function ReadmeBody({ html }: { html: string | null }) {
  // DOMPurify-bereinigt (ui/markdown.ts)
  return html === null ? <p className="app-muted auto-readme-body">…</p> : <div className="auto-readme-body" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Ausklappbarer Abschnitt „Beschreibung“ in den Einzelheiten */
export function ReadmeSection({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const html = useReadmeHtml(text, open);
  return (
    <details className="auto-readme" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("automations.readme")}</summary>
      {open && <ReadmeBody html={html} />}
    </details>
  );
}

/** Info-Knopf mit der README im Popover (Vorlage, Projekt, Neues Projekt) */
export function ReadmeButton({ text, name }: { text: string; name: string }) {
  const pop = usePopover();
  const [want, setWant] = useState<HTMLElement | null>(null);
  const html = useReadmeHtml(text, want !== null || pop.isOpen);
  const { open } = pop;
  // Erst öffnen, wenn der Text gerendert ist: das Popover misst seine Größe beim Öffnen (Platz unten oder oben)
  useEffect(() => {
    if (!want || html === null) return;
    open(want);
    setWant(null);
  }, [want, html, open]);
  const label = t("automations.readmeShow", { name });
  return (
    <>
      <IconBtn small label={label} icon={<Info size={14} />} expanded={pop.isOpen} popup="dialog" onClick={(e) => (pop.isOpen ? pop.close() : setWant(e.currentTarget))} />
      {pop.render(() => <ReadmeBody html={html} />, { label, className: "auto-readme-pop", align: "end" })}
    </>
  );
}
