// Aktionsblatt (Handy-Etappe 1): die Touch-Form eines Menüs. Gleicher Inhalt wie das Kontextmenü am Desktop, aber
// als Blatt von unten mit Zeilen für den Finger (48 px), ohne Tastenkürzel; Untermenüs öffnen als eigene Seite mit
// „‹ Zurück“ (Outlook-/Dateien-App-Muster, Material „Bottom Sheet“). Gefährliches in Rot, Haken rechts.

import { useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { Sheet } from "./Sheet";

export type ActionItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect?: () => void;
      disabled?: boolean;
      /** steht unter der Zeile, wenn sie gesperrt ist */
      disabledReason?: string;
      danger?: boolean;
      checked?: boolean;
      /** Blatt bleibt offen (Mehrfachauswahl), der Haken zieht nach */
      keepOpen?: boolean;
      /** zweite Zeile (Erklärung, Herkunft) */
      hint?: string;
      /** kurzer Text rechts in der Zeile (Grundart eines Status, Nummer) */
      aside?: string;
      /** kleines Zeichen rechts in der Zeile, ohne Text (Mail-Symbol: die Wahl schickt eine Mail) */
      mark?: ReactNode;
      /** Ankündigung für Screenreader (aria-description), z. B. was das Zeichen sagt */
      description?: string;
      /** Unterseite */
      items?: ActionItem[];
      /** öffnet ein Fenster („…“ am Ende) */
      opens?: boolean;
    }
  /** Überschrift eines Abschnitts („Verschieben nach“) */
  | { heading: string }
  | "divider";

type Row = Exclude<ActionItem, "divider" | { heading: string }>;
const isRow = (it: ActionItem): it is Row => it !== "divider" && !("heading" in it);

/** Gruppen aus den Trennern: keine leeren, keine doppelten */
function groups(items: ActionItem[]): Exclude<ActionItem, "divider">[][] {
  const out: Exclude<ActionItem, "divider">[][] = [[]];
  for (const it of items) {
    if (it === "divider") {
      if (out[out.length - 1]!.length) out.push([]);
    } else out[out.length - 1]!.push(it);
  }
  return out.filter((g) => g.length);
}

export function ActionSheet(props: {
  title: string;
  /** Einträge; als Funktion bei jedem Zeichnen neu gelesen (Haken bleiben aktuell) */
  items: ActionItem[] | (() => ActionItem[]);
  onClose: () => void;
  /** Beschriftung des Zurück-Knopfs einer Unterseite (Sprache der App) */
  backLabel: string;
  /**
   * optionaler Objektkopf statt des Titels (z. B. Symbol + Name + Unterzeile); als Funktion bekommt er `go`, um eine
   * Unterseite zu öffnen (Schnellaktion „Fällig“ → Seite „Fälligkeit“ unter „Alle Aktionen“)
   */
  head?: ReactNode | ((go: (path: string[]) => void) => ReactNode);
}) {
  const [path, setPath] = useState<string[]>([]);
  let items = typeof props.items === "function" ? props.items() : props.items;
  let title = props.title;
  for (const step of path) {
    const sub = items.find((e): e is Row => isRow(e) && !!e.items && e.label === step);
    if (!sub?.items) break;
    items = sub.items;
    title = step;
  }
  const parent = path.length > 1 ? path[path.length - 2]! : props.title;
  const head = path.length ? (
    <div className="bw-asheet-head is-sub">
      <button type="button" className="bw-asheet-back" onClick={() => setPath((p) => p.slice(0, -1))} aria-label={`${props.backLabel}: ${parent}`}>
        <ChevronLeft size={22} aria-hidden />
        <span className="bw-ellipsis">{parent}</span>
      </button>
      <h2 className="bw-asheet-title bw-ellipsis">{title}</h2>
    </div>
  ) : (
    (typeof props.head === "function" ? props.head(setPath) : props.head) ?? (
      <div className="bw-asheet-head">
        <h2 className="bw-asheet-title bw-ellipsis">{title}</h2>
      </div>
    )
  );

  return (
    <Sheet label={title} onClose={props.onClose} head={head} className="bw-asheet">
      {groups(items).map((g, gi) => (
        <div key={`${path.join("\u0000")}:${gi}`} className="bw-asheet-group" role="menu" aria-label={title}>
          {g.map((it, i) => {
            if (!isRow(it))
              return (
                <h3 key={`h${i}`} className="bw-asheet-section" role="presentation">
                  {it.heading}
                </h3>
              );
            const sub = !!it.items;
            const reason = it.disabled ? it.disabledReason : it.hint;
            // kurze Hinweise sind Zeichen (↗ = öffnet außerhalb): rechts in der Zeile statt als zweite Zeile
            const textMark = reason && reason.length <= 2 ? reason : null;
            const mark = textMark ?? it.mark ?? null;
            return (
              <button
                key={`${it.label}${i}`}
                type="button"
                role={it.checked !== undefined ? "menuitemcheckbox" : "menuitem"}
                aria-checked={it.checked !== undefined ? it.checked : undefined}
                aria-haspopup={sub ? "menu" : undefined}
                aria-description={it.description}
                className={`bw-asheet-row${it.danger ? " is-danger" : ""}`}
                disabled={it.disabled}
                onClick={() => {
                  if (sub) return setPath((p) => [...p, it.label]);
                  if (!it.keepOpen) props.onClose();
                  it.onSelect?.();
                }}
              >
                <span className="bw-asheet-icon" aria-hidden>
                  {it.icon}
                </span>
                <span className="bw-asheet-text">
                  <span className="bw-asheet-label">
                    {it.label}
                    {it.opens ? "…" : ""}
                  </span>
                  {reason && !textMark && <span className="bw-asheet-hint">{reason}</span>}
                </span>
                {mark && <span className="bw-asheet-mark" aria-hidden>{mark}</span>}
                {it.aside && <span className="bw-asheet-aside">{it.aside}</span>}
                {it.checked && <Check size={20} className="bw-asheet-check" aria-hidden />}
                {sub && <ChevronRight size={20} className="bw-asheet-more" aria-hidden />}
              </button>
            );
          })}
        </div>
      ))}
    </Sheet>
  );
}
