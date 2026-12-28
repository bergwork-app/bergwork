// Karte an einer Zahl bzw. einem ! (#275): was dahinter steht, jeder Eintrag klickbar (Ansicht offen, Eintrag
// ausgewählt – wie das ! seit #262). Nachgeladen beim ersten Öffnen (shell/Overlays.tsx `CountCardHost`), gerechnet
// beim Öffnen aus denselben Listen wie die Zahl (domain/count-card.ts). Höchstens fünf Zeilen, dann „+n weitere“.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Scope, TabId } from "../domain/types";
import { areaCard, bellCard, projectCard, tabCard, type CardGo, type CardRow, type CountCard } from "../domain/count-card";
import type { Circle } from "../domain/selectors";
import { fmtDayMonth, fmtRelative, fmtTime } from "../domain/dates";
import { getState } from "../store/store";
import { navigate } from "../store/nav";
import { revealProject } from "../store/reveal";
import { baseIdOf } from "../domain/project-bases";
import { currentFeed, openEntry } from "../features/notices/live";
import { appLog } from "../platform/applog";
import { CalendarDays, CheckSquare, Download, FileText, Mail, StickyNote } from "../ui/icons";
import { t } from "../i18n";
import "../i18n/zahlkarte";
import "./countCard.css";

const MAX = 5;

/** `data-count-card`: `project|<id>|<kreis>`, `area|<bereich>`, `tab|<reiter>|<bereich>|<projekt oder ->`, `bell` */
function compute(spec: string): CountCard {
  const s = getState();
  const [kind, a = "", b = "", c = ""] = spec.split("|");
  if (kind === "project") return projectCard(s, a, b as Circle, currentFeed());
  if (kind === "area") return areaCard(s, a as Scope);
  if (kind === "tab") return tabCard(s, a as TabId, b as Scope, c && c !== "-" ? c : null, new Date(), currentFeed());
  return bellCard(currentFeed());
}

function go(target: CardGo) {
  navigate({ scope: target.scope, projectId: target.projectId, tab: target.tab, item: target.item });
  if (target.projectId) {
    const p = getState().projects.find((x) => x.id === target.projectId);
    if (p) revealProject(p.id, { baseId: baseIdOf(p) });
  }
}

/** Hauptbereich der (neuen) Ansicht als Ziel, wenn es keinen Eintrag mit ID gibt – nie body */
function focusMain() {
  const main = document.querySelector<HTMLElement>("main");
  if (!main) return;
  if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
  main.focus({ preventScroll: true });
}

/**
 * Fokus auf den geöffneten Eintrag – nur das Element mit seiner ID (Aufgabe, Mail-Gespräch, Termin, Chat …), nie eine
 * andere Auswahl (die alte Ansicht steht evtl. noch). Öffnet die Ansicht ihn selbst in einer Detailkarte (Aufgabe wie
 * ! seit #262), bleibt der Fokus dort. Ohne ID oder nach ~2 s ohne Element: Hauptbereich der Ansicht (Wache 18:34).
 */
function focusOpened(item: string | undefined) {
  const esc = item ? CSS.escape(item) : "";
  const sel = item ? `[data-task-id="${esc}"], [data-conv="${esc}"], [data-clip-id="${esc}"]` : "";
  const find = (): HTMLElement | null => (sel ? document.querySelector("main")?.querySelector<HTMLElement>(sel) ?? null : null);
  const until = performance.now() + (item ? 2000 : 0);
  const step = () => {
    const active = document.activeElement;
    // body zählt nicht: body.querySelector träfe jede offene Detailkarte, auch ohne Fokus darin (Wache 19:04)
    if (active && active !== document.body && sel && (active.matches(sel) || active.querySelector(`[data-open-id="${esc}"]`) || active.closest(`[data-open-id="${esc}"]`))) return;
    const el = find();
    if (el) return void el.focus({ preventScroll: false });
    if (performance.now() < until) return void requestAnimationFrame(step);
    if (!active || active === document.body) focusMain();
  };
  requestAnimationFrame(() => requestAnimationFrame(step));
}

const ICON = { mail: Mail, task: CheckSquare, event: CalendarDays, files: FileText, downloads: Download, project: StickyNote } as const;

function when(r: CardRow): string {
  if (!r.at) return "";
  if (r.kind === "task") return fmtDayMonth(r.at);
  if (r.kind === "event") return r.at.length > 10 ? fmtTime(r.at) : fmtDayMonth(r.at);
  return fmtRelative(r.at);
}

function label(r: CardRow): string {
  if (r.kind === "files") return t("cc.files", { count: r.n });
  if (r.kind === "downloads") return t("cc.downloads", { count: r.n });
  return r.title || t("common.noSubject");
}

export default function CountCardView(props: { anchor: HTMLElement; spec: string; keyboard: boolean; enter?: boolean; close: () => void }) {
  const { anchor, spec, close } = props;
  const data = useMemo(() => compute(spec), [spec]);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const shown = [...data.notices, ...data.rows].slice(0, MAX);
  const hidden = [...data.notices, ...data.rows].slice(MAX);
  const more = hidden.reduce((n, r) => n + Math.max(1, r.n), 0);
  const isBell = spec === "bell";

  // Protokoll ohne Namen: nur wenn die Karte nicht zur Zahl passt (Zeilen, Summe)
  useEffect(() => {
    const shownN = Number(anchor.dataset.countN);
    if (Number.isFinite(shownN) && shownN !== data.total) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "karte", `${spec.split("|")[0]}: Zeilen ${data.rows.length + data.notices.length}, Summe ${data.total}, Zahl ${shownN}, Summe passt nein`);
    }
  }, [anchor, spec, data]);

  // Platz: an Zeilen der Leiste rechts daneben, an Reitern und Glocke darunter – im Fenster gehalten
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const side = !!anchor.closest(".app-sidebar, .sidebar, aside");
    let left = side ? r.right + 10 : isBell ? r.right - w : r.left - 12;
    let top = side ? r.top - 10 : r.bottom + 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [anchor, isBell, data]);

  // mit der Einstiegstaste geöffnet: gleich hinein (erster Eintrag)
  useEffect(() => {
    if (props.enter && pos) ref.current?.querySelector<HTMLElement>(".cc-row, .cc-more")?.focus();
  }, [props.enter, pos === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tastatur (Wache 28.11. 18:08): die Karte nimmt keiner Taste ihre Bedeutung. Bei Fokus auf dem Auslöser fängt sie nur
  // ihre Einstiegstaste ab – in der Leiste → (↑/↓ bleiben bei der Liste, Alt ↑/↓ verschiebt Angeheftete), an Reitern ↓
  // (←/→ gehören der Reiterleiste, ↑/↓ lässt sie frei, ui/roving.ts), an der Glocke ↓ – und nie mit Alt/Strg/Meta/Umschalt.
  // Esc schließt sie und lässt die Taste weiterlaufen; nur mit Fokus in der Karte gehört Esc ihr (Fokus zurück).
  useEffect(() => {
    const items = () => [...(ref.current?.querySelectorAll<HTMLElement>(".cc-row, .cc-more") ?? [])];
    const trigger = () => anchor.closest<HTMLElement>("button, [tabindex], a, [role='link'], [role='tab']") ?? anchor;
    const enter = anchor.closest(".sidebar") ? "ArrowRight" : "ArrowDown";
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      const inside = !!ref.current?.contains(document.activeElement);
      if (e.key === "Escape") {
        close();
        if (inside) {
          e.preventDefault();
          e.stopPropagation();
          trigger().focus();
        }
        return;
      }
      if (!inside) {
        if (e.key !== enter || document.activeElement !== trigger()) return;
        const first = items()[0];
        if (!first) return;
        e.preventDefault();
        e.stopPropagation();
        first.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const list = items();
      e.preventDefault();
      e.stopPropagation();
      const at = list.indexOf(document.activeElement as HTMLElement);
      list[(at + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]!.focus();
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [anchor, close]);

  const openRow = (r: CardRow) => {
    close();
    if (r.notice) void openEntry(r.notice);
    else if (r.go) go(r.go);
    // Fokus auf den geöffneten Eintrag (nicht auf body, vgl. #270/#271): sobald die Ansicht ihn ausgewählt zeigt
    focusOpened(r.notice?.target?.id ?? r.go?.item);
  };
  const openMore = () => {
    close();
    if (isBell) anchor.closest<HTMLElement>("button")?.click();
    else if (data.more) go(data.more);
  };

  if (!shown.length) return null;
  const head = data.notices.length ? Math.min(data.notices.length, MAX) : 0;
  return createPortal(
    <div
      ref={ref}
      className="app-popover cc-card"
      role="dialog"
      aria-label={t("cc.label", { count: data.total })}
      data-total={data.total}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
    >
      <ul className="cc-list" role="list">
        {shown.map((r, i) => {
          const Icon = r.kind === "notice" ? null : ICON[r.kind];
          // ! eines Kollegen: sein Name (im Feed nur die ID); Mail: Absender
          const who = r.from || (r.notice?.from ? getState().people.find((p) => p.id === r.notice!.from)?.name : "");
          const sub = [who, when(r)].filter(Boolean).join(" · ");
          return (
            <li key={r.key} className={i === head - 1 && head < shown.length ? "has-sep" : undefined}>
              <button type="button" className={`cc-row is-${r.kind}${r.overdue ? " is-overdue" : ""}`} data-item={r.notice?.target?.id ?? r.go?.item} onClick={() => openRow(r)}>
                <span className="cc-icon" aria-hidden>
                  {Icon ? <Icon size={14} /> : "!"}
                </span>
                <span className="cc-text">
                  <span className="cc-title">{label(r)}</span>
                  {sub && <span className="cc-sub app-num">{sub}</span>}
                </span>
                {r.overdue && <span className="cc-flag">{t("cc.overdue")}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <button type="button" className="cc-more" onClick={openMore}>
          {t("cc.more", { count: more })}
        </button>
      )}
    </div>,
    document.body,
  );
}

/** nur für Tests über __bergworkMod */
export const __test = { compute };
