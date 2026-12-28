// Herkunft eines eingesetzten Werts bzw. einer Lücke im Entwurf (Rückmeldung 20.11.: mit einem Klick sehen, dass der
// Wert aus f{} gelesen wurde): Wert, Platzhalter, Feld und der Weg dorthin; Lücken lassen sich gleich hier nachtragen.

import { useState } from "react";
import { Braces } from "../../ui/icons";
import type { ID } from "../../domain/types";
import type { TokenInfo as Info } from "../../domain/templates";
import { openDialog } from "../../store/ui";
import { Btn } from "../../ui/primitives";
import { t as tr } from "../../i18n";

/** Wo das Feld zu ändern ist (Projekt-Einstellungen), sonst null */
function sectionOf(info: Info): "general" | "variables" | "roles" | null {
  if (info.origin.kind === "project") return "general";
  if (info.origin.kind === "variable") return "variables";
  if (info.origin.kind === "role") return "roles";
  return null;
}

/** Woher, wenn nicht aus dem Projekt */
function sourceText(info: Info): string {
  switch (info.origin.kind) {
    case "me":
      return tr("fill.fromAccount");
    case "company":
      return tr("fill.fromCompany");
    case "today":
      return tr("fill.fromToday");
    default:
      return "";
  }
}

export function TokenInfoBar({ info, value, projectId, onFill }: { info: Info; value?: string; projectId: ID | null; onFill?: (value: string) => void }) {
  const [text, setText] = useState("");
  const section = projectId ? sectionOf(info) : null;
  const gap = !value;
  // gleich hier nachtragen: Projektnummer/-name und Variablen (Rollen brauchen einen Kontakt → Einstellungen)
  const inline = gap && onFill && projectId && (info.origin.kind === "variable" || (info.origin.kind === "project" && info.origin.field !== "title"));
  const open = () => section && projectId && openDialog({ type: "project-settings", projectId, section });
  return (
    <div className={`ml-token-info${gap ? " is-gap" : ""}`} role="status">
      <Braces size={14} />
      {gap ? (
        <span>
          <code>{info.display}</code> · {info.status === "unknown" ? tr("fill.unknown") : !projectId && info.origin.kind !== "me" && info.origin.kind !== "company" ? tr("fill.noProject", { label: info.label }) : tr("fill.missing", { label: info.label })}
        </span>
      ) : (
        <span>
          {tr("fill.from", { value: value!.split("\n").join(", ") })} <code>{info.display}</code> · {info.label}
          {sourceText(info) && ` · ${sourceText(info)}`}
        </span>
      )}
      {inline && (
        <form
          className="ml-token-fill"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onFill!(text.trim());
            setText("");
          }}
        >
          <input className="app-input" aria-label={tr("fill.fillIn", { label: info.label })} placeholder={info.label} value={text} onChange={(e) => setText(e.target.value)} />
          <Btn variant="ghost" disabled={!text.trim()} onClick={() => text.trim() && (onFill!(text.trim()), setText(""))}>
            {tr("fill.fillInShort")}
          </Btn>
        </form>
      )}
      {section && (
        <Btn variant="ghost" onClick={open}>
          {gap && info.origin.kind === "role" ? tr("fill.assignRole") : tr("fill.openField")}
        </Btn>
      )}
    </div>
  );
}
