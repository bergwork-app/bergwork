// Zielwähler (Handy-Etappe 2) – „Projekt zuordnen…“ / „Verschieben nach…“ als Blatt, das Touch-Gegenstück zum Ziehen
// zwischen Reitern (Outlook „Verschieben“, Dateien-App „Bewegen“). Aufbau: Objektkopf, Suche, höchstens ein Vorschlag
// mit sichtbarem „Warum“ (nie automatisch: erst der Tipp auf „Zuordnen“ führt aus), „Zuletzt verwendet“, alle Ziele,
// am Ende eine Zeile für „Neu …“. Die Ansicht liefert Ziele, Vorschlag und Texte (Sprache der App); die Suche findet
// Name und Nummer. Nachgeladen mit dem Blatt.

import { useMemo, useState, type ReactNode } from "react";
import { Check, Plus, Search } from "lucide-react";
import { Sheet } from "./Sheet";

export interface Target {
  id: string;
  label: string;
  /** Nummer o. Ä. rechts (wird mit durchsucht) */
  code?: string;
  icon?: ReactNode;
}

export function TargetPicker(props: {
  title: string;
  /** Unterzeile unter dem Titel (welches Objekt: Betreff · Absender) */
  subtitle?: string;
  targets: Target[];
  /** jetziges Ziel (Haken) */
  current?: string | null;
  /** IDs in der Reihenfolge „zuletzt verwendet“ */
  recent?: string[];
  /** Vorschlag aus festen Daten; `why` steht sichtbar darunter */
  suggestion?: { id: string; why: string } | null;
  onPick: (id: string) => void;
  onClose: () => void;
  /** „Neues Projekt aus dieser Mail …“ */
  create?: { label: string; run: () => void };
  /** Zusatzzeile oben (z. B. „Zuordnung lösen“) */
  clear?: { label: string; run: () => void };
  labels: { search: string; suggestion: string; assign: string; recent: string; all: string; none: string };
  /** eigene Suchregel der App (z. B. Umlaute, Trennzeichen); ohne Angabe Name/Nummer klein geschrieben */
  match?: (target: Target, query: string) => boolean;
  /** Zeile unter der Suche (z. B. Zuständige und Bucket beim Anlegen einer Aufgabe) */
  extra?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const byId = useMemo(() => new Map(props.targets.map((t) => [t.id, t])), [props.targets]);
  const match = props.match;
  const hits = useMemo(() => (q ? props.targets.filter((t) => (match ? match(t, query) : t.label.toLowerCase().includes(q) || (t.code ?? "").toLowerCase().includes(q))) : props.targets), [props.targets, q, query, match]);
  const suggestion = props.suggestion && props.suggestion.id !== props.current ? byId.get(props.suggestion.id) : undefined;
  const recent = (props.recent ?? []).map((id) => byId.get(id)).filter((t): t is Target => !!t && t.id !== suggestion?.id).slice(0, 4);
  const pick = (id: string) => {
    props.onClose();
    props.onPick(id);
  };
  const row = (t: Target) => (
    <button key={t.id} type="button" role="option" aria-selected={t.id === props.current} className="bw-asheet-row bw-pick-row" onClick={() => pick(t.id)}>
      <span className="bw-asheet-icon" aria-hidden>
        {t.icon}
      </span>
      <span className="bw-asheet-text">
        <span className="bw-asheet-label bw-ellipsis">{t.label}</span>
      </span>
      {t.code && <span className="bw-pick-code">{t.code}</span>}
      {t.id === props.current && <Check size={20} className="bw-asheet-check" aria-hidden />}
    </button>
  );

  const head = (
    <div className="bw-asheet-head bw-pick-head">
      <div className="bw-pick-titles">
        <h2 className="bw-asheet-title bw-ellipsis">{props.title}</h2>
        {props.subtitle && <span className="bw-pick-sub bw-ellipsis">{props.subtitle}</span>}
      </div>
    </div>
  );

  return (
    <Sheet label={props.title} onClose={props.onClose} head={head} className="bw-asheet bw-pick" full>
      <label className="bw-pick-search">
        <Search size={18} aria-hidden />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={props.labels.search} aria-label={props.labels.search} enterKeyHint="search" />
      </label>
      {props.extra}
      {!q && suggestion && (
        <section className="bw-pick-section" aria-label={props.labels.suggestion}>
          <h3 className="bw-pick-section-title">{props.labels.suggestion}</h3>
          <div className="bw-pick-suggest">
            <div className="bw-pick-suggest-line">
              <span className="bw-asheet-icon" aria-hidden>
                {suggestion.icon}
              </span>
              <strong className="bw-ellipsis">{suggestion.label}</strong>
              <button type="button" className="bw-pick-assign" onClick={() => pick(suggestion.id)}>
                {props.labels.assign}
              </button>
            </div>
            <p className="bw-pick-why">{props.suggestion!.why}</p>
          </div>
        </section>
      )}
      {!q && props.clear && (
        <div className="bw-asheet-group">
          <button type="button" className="bw-asheet-row" onClick={() => (props.onClose(), props.clear!.run())}>
            <span className="bw-asheet-icon" aria-hidden />
            <span className="bw-asheet-text">
              <span className="bw-asheet-label">{props.clear.label}</span>
            </span>
          </button>
        </div>
      )}
      {!q && recent.length > 0 && (
        <section className="bw-pick-section" aria-label={props.labels.recent}>
          <h3 className="bw-pick-section-title">{props.labels.recent}</h3>
          <div role="listbox" aria-label={props.labels.recent}>
            {recent.map(row)}
          </div>
        </section>
      )}
      <section className="bw-pick-section" aria-label={props.labels.all}>
        {!q && <h3 className="bw-pick-section-title">{props.labels.all}</h3>}
        <div role="listbox" aria-label={props.labels.all}>
          {hits.map(row)}
        </div>
        {!hits.length && <p className="bw-pick-none">{props.labels.none}</p>}
      </section>
      {props.create && (
        <div className="bw-asheet-group bw-pick-create">
          <button type="button" className="bw-asheet-row" onClick={() => (props.onClose(), props.create!.run())}>
            <span className="bw-asheet-icon" aria-hidden>
              <Plus size={22} />
            </span>
            <span className="bw-asheet-text">
              <span className="bw-asheet-label">{props.create.label}</span>
            </span>
          </button>
        </div>
      )}
    </Sheet>
  );
}
