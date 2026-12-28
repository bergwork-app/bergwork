// Fachblatt „Microsoft 365“ im Überblick (#343; vorher eigener Dialog, #329, Rückmeldung 17.12.2026: eine grafische
// Übersicht: welche Ordner wie synchronisiert sind und welche die App woher liest). Fährt von rechts über den Überblick, Reiter „Anfragen“ (Kacheln, Verlauf je Bereich, letzte Anfragen,
// filterbar) und „Struktur“ (Baum der Anbindung mit Zustand je Knoten; Klick auf einen Knoten filtert die Anfragen).

import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { PopupHead, Segments, useMobile } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { useStateOf, getState } from "../../store/store";
import { fmtRelative, fmtTime } from "../../domain/dates";
import { fmtNumber } from "../../i18n/format";
import { t } from "../../i18n";
import "../../i18n/m365";
import "../../i18n/ueberblick";
import { useHinweise } from "../../platform/hinweise";
import { BEREICHE, anfragenStand, klasseOf, letzteAnfragen, onAnfragen, zaehler, type Anfrage, type Bereich, type StatusKlasse, type Zaehler } from "../../graph/anfragen";
import { strukturInput } from "./sammeln";
import { alleKnoten, istProblem, passt, struktur, type Filter, type Knoten, type KnotenArt, type Zustand } from "./struktur";
import {
  Ban,
  Building2,
  Calendar,
  ChevronRight,
  CircleCheck,
  Cloud,
  Folder,
  FolderOpen,
  FolderTree,
  Hash,
  HardDrive,
  Hourglass,
  Library,
  Mail,
  MessagesSquare,
  MonitorCheck,
  NotebookPen,
  PenLine,
  SquareKanban,
  TriangleAlert,
  UserRound,
  Users,
  X,
  Circle,
  Layers,
} from "../../ui/icons";
import "./uebersicht.css";

const HOUR = 3_600_000;

// ---------------------------------------------------------------- Daten

/** Anfrage-Stand, höchstens einmal je Sekunde neu (der Abgleich feuert hunderte Anfragen) */
function useAnfragenTakt(): number {
  const [n, setN] = useState(anfragenStand());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onAnfragen(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setN(anfragenStand());
      }, 1000);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  return n;
}

/** Uhr in Minuten (Pausen laufen ab, „letzte Stunde“ wandert) */
function useMinute(): number {
  return useSyncExternalStore(
    (cb) => {
      const id = setInterval(cb, 30_000);
      return () => clearInterval(id);
    },
    () => Math.floor(Date.now() / 30_000),
  );
}

// ---------------------------------------------------------------- Darstellung

const ZUSTAND_ICON: Record<Zustand, typeof Circle> = {
  synced: MonitorCheck,
  online: Cloud,
  missing: TriangleAlert,
  blocked: Ban,
  throttled: Hourglass,
  ok: CircleCheck,
  off: Circle,
};

const ART_ICON: Record<KnotenArt, typeof Circle> = {
  account: UserRound,
  mailboxes: Mail,
  mailbox: Mail,
  companyMailbox: Building2,
  sharedMailbox: Users,
  calendars: Calendar,
  ownCalendar: Calendar,
  colleagueCalendar: UserRound,
  teams: Users,
  team: Users,
  channel: Hash,
  chats: MessagesSquare,
  planner: SquareKanban,
  plan: SquareKanban,
  onenote: NotebookPen,
  notebook: NotebookPen,
  storages: FolderTree,
  mainStorage: Library,
  companyStorage: Building2,
  onedrive: HardDrive,
  otherStorage: FolderOpen,
  group: FolderOpen,
  project: Folder,
  bundle: Layers,
};

const zName = (z: Zustand) => t(`m365.z.${z}`);
const artName = (a: KnotenArt) => t(`m365.art.${a}`);
const areaName = (a: Bereich) => t(`m365.area.${a}`);
const knotenName = (k: Knoten) => (k.art === "bundle" ? `${fmtNumber(k.anzahl ?? 0)} ${zName(k.zustand)}` : (k.name ?? artName(k.art)));
const wann = (ms: number) => fmtRelative(new Date(ms).toISOString());
const pad = (n: number) => String(n).padStart(2, "0");
const uhr = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

function ZustandIcon({ z, size = 15 }: { z: Zustand; size?: number }) {
  const I = ZUSTAND_ICON[z];
  return <I size={size} className={`m365-z is-${z}`} aria-hidden />;
}

/** Kurztext am Knoten: nur bei Problemen (Zustand, Code, seit/bis) */
function problemText(k: Knoten): string | null {
  if (!istProblem(k.zustand)) return null;
  const parts = [zName(k.zustand)];
  if (k.code && /^\d/.test(k.code)) parts.push(k.code.split(" ")[0]!);
  if (k.bis && k.bis > Date.now()) parts.push(t("m365.until", { when: fmtTime(new Date(k.bis)) }));
  else if (k.seit) parts.push(t("m365.since", { when: wann(k.seit) }));
  return parts.join(" · ");
}

interface Auswahl {
  id: string;
  name: string;
  filter: Filter;
}

function Zeile({ k, tiefe, offen, toggle, gewaehlt, waehle }: { k: Knoten; tiefe: number; offen: Set<string>; toggle: (id: string) => void; gewaehlt: string | null; waehle: (k: Knoten) => void }) {
  const kinder = k.kinder ?? [];
  const auf = kinder.length > 0 && offen.has(k.id);
  const Art = ART_ICON[k.art];
  const problem = problemText(k);
  const subName = k.name && k.art !== "bundle" && k.art !== "project" && k.art !== "channel" && k.art !== "plan" && k.art !== "notebook" && k.art !== "group" && k.art !== "colleagueCalendar" ? artName(k.art) : null;
  const filterbar = !!(k.filter.area || k.filter.key);
  return (
    <li role="treeitem" aria-expanded={kinder.length ? auf : undefined} aria-selected={gewaehlt === k.id} className="m365-node" data-knoten={k.id} data-zustand={k.zustand}>
      <div className={`m365-row${gewaehlt === k.id ? " is-picked" : ""}${tiefe === 0 ? " is-root" : ""}${tiefe === 1 ? " is-section" : ""}`}>
        {kinder.length ? (
          <button type="button" className={`m365-twist${auf ? " is-open" : ""}`} aria-label={auf ? t("m365.collapse") : t("m365.expand")} onClick={() => toggle(k.id)}>
            <ChevronRight size={14} />
          </button>
        ) : (
          <span className="m365-twist is-leaf" />
        )}
        <button type="button" className="m365-pick" disabled={!filterbar} onClick={() => (kinder.length && !filterbar ? toggle(k.id) : waehle(k))}>
          <span className={`m365-art is-${k.zustand}`}>
            <Art size={tiefe <= 1 ? 16 : 14} aria-hidden />
          </span>
          <span className="m365-name app-ellipsis">{knotenName(k)}</span>
          {subName && <span className="m365-sub app-ellipsis">{subName}</span>}
        </button>
        <span className="m365-meta">
          {k.leseweg && <span className="m365-weg">{t(`m365.weg.${k.leseweg}`)}</span>}
          {k.zuletzt && tiefe > 0 && !problem && <span className="m365-when">{fmtTime(new Date(k.zuletzt))}</span>}
          {k.last && k.last.h > 0 && <span className="m365-rate">{t("m365.perHour", { count: fmtNumber(k.last.h) })}</span>}
          {!auf && (k.probleme ?? 0) > 0 && !istProblem(k.zustand) && (
            <span className="m365-probs">
              <TriangleAlert size={12} aria-hidden />
              {fmtNumber(k.probleme!)}
            </span>
          )}
          {problem ? (
            <span className={`m365-state is-${k.zustand}`}>
              <ZustandIcon z={k.zustand} size={13} />
              <span className="app-ellipsis">{problem}</span>
            </span>
          ) : (
            k.art !== "bundle" && (
              <span className="m365-dot" data-tip={zName(k.zustand)} aria-label={zName(k.zustand)}>
                <ZustandIcon z={k.zustand} size={14} />
              </span>
            )
          )}
        </span>
      </div>
      {auf && (
        <ul role="group" className="m365-kids">
          {kinder.map((c) => (
            <Zeile key={c.id} k={c} tiefe={tiefe + 1} offen={offen} toggle={toggle} gewaehlt={gewaehlt} waehle={waehle} />
          ))}
        </ul>
      )}
    </li>
  );
}

const Baum = memo(function Baum({ wurzel, gewaehlt, waehle }: { wurzel: Knoten; gewaehlt: string | null; waehle: (k: Knoten) => void }) {
  // aufgeklappt: Konto, die Bereiche, die Hauptablage und alles mit Problemen darunter (außer Sammelknoten)
  const [offen, setOffen] = useState<Set<string>>(() => new Set(alleKnoten(wurzel).filter((k) => k.art === "account" || k.art === "storages" || k.art === "mainStorage" || ((k.probleme ?? 0) > 0 && k.art !== "bundle")).map((k) => k.id)));
  const toggle = (id: string) =>
    setOffen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <ul role="tree" aria-label={t("m365.structure")} className="m365-tree">
      <Zeile k={wurzel} tiefe={0} offen={offen} toggle={toggle} gewaehlt={gewaehlt} waehle={waehle} />
    </ul>
  );
});

/** Zahlen je Zustand über alle Knoten (Kopf der Struktur) */
function Legende({ wurzel }: { wurzel: Knoten }) {
  const counts = new Map<Zustand, number>();
  for (const k of alleKnoten(wurzel)) {
    if (k.art === "bundle" || k.art === "account" || k.kinder?.length) continue;
    counts.set(k.zustand, (counts.get(k.zustand) ?? 0) + 1);
  }
  const order: Zustand[] = ["blocked", "throttled", "missing", "synced", "online", "ok"];
  return (
    <div className="m365-legend">
      {order
        .filter((z) => counts.get(z))
        .map((z) => (
          <span key={z} className={`m365-legend-item is-${z}`} data-zustand-zahl={z}>
            <ZustandIcon z={z} size={14} />
            <b>{fmtNumber(counts.get(z)!)}</b>
            <span>{zName(z)}</span>
          </span>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------- Anfragen

type StatusFilter = "all" | "problems" | "throttled";

function passtStatus(a: Anfrage, f: StatusFilter): boolean {
  if (f === "all") return true;
  const k = klasseOf(a);
  if (f === "throttled") return k === "429" || k === "skip";
  return k !== "ok" && k !== "fehlt";
}

interface Reihe {
  area: Bereich;
  bars: { ok: number; thr: number; err: number }[];
  d: number;
  thr: number;
}

function reihen(z: Zaehler[], now: number): Reihe[] {
  const top = Math.floor(now / HOUR);
  const map = new Map<Bereich, Reihe>();
  for (const x of z) {
    if (x.what.startsWith("k:") || x.klasse === "skip") continue;
    const area = x.what as Bereich;
    const r = map.get(area) ?? { area, bars: Array.from({ length: 24 }, () => ({ ok: 0, thr: 0, err: 0 })), d: 0, thr: 0 };
    const i = 23 - (top - Math.floor(x.hour / HOUR));
    if (i < 0 || i > 23) continue;
    const bar = r.bars[i]!;
    if (x.klasse === "ok" || x.klasse === "fehlt") bar.ok += x.n;
    else if (x.klasse === "429") bar.thr += x.n;
    else bar.err += x.n;
    r.d += x.n;
    if (x.klasse === "429") r.thr += x.n;
    map.set(area, r);
  }
  return [...map.values()].sort((a, b) => BEREICHE.indexOf(a.area) - BEREICHE.indexOf(b.area));
}

/** 24 Stundenbalken; gedrosselt oben auf dem Balken hervorgehoben, Fehler rot */
function Balken({ bars, max }: { bars: Reihe["bars"]; max: number }) {
  const W = 5;
  const GAP = 2;
  const H = 26;
  const scale = (n: number) => (n <= 0 ? 0 : Math.max(1.5, (n / max) * H));
  return (
    <svg className="m365-bars" width={24 * (W + GAP) - GAP} height={H} viewBox={`0 0 ${24 * (W + GAP) - GAP} ${H}`} aria-hidden>
      {bars.map((b, i) => {
        const x = i * (W + GAP);
        const hOk = scale(b.ok);
        const hErr = scale(b.err);
        const hThr = scale(b.thr);
        let y = H;
        return (
          <g key={i}>
            <rect className="m365-bar-bg" x={x} y={0} width={W} height={H} rx={1} />
            {hOk > 0 && <rect className="m365-bar-ok" x={x} y={(y -= hOk)} width={W} height={hOk} rx={1} />}
            {hErr > 0 && <rect className="m365-bar-err" x={x} y={(y -= hErr)} width={W} height={hErr} rx={1} />}
            {hThr > 0 && <rect className="m365-bar-thr" x={x} y={(y -= hThr)} width={W} height={hThr} rx={1} />}
          </g>
        );
      })}
    </svg>
  );
}

function Kachel({ label, value, tone }: { label: string; value: number; tone?: "thr" | "err" }) {
  return (
    <div className={`m365-tile${tone && value > 0 ? ` is-${tone}` : ""}`}>
      <span className="m365-tile-value">{fmtNumber(value)}</span>
      <span className="m365-tile-label">{label}</span>
    </div>
  );
}

function statusText(a: Anfrage): ReactNode {
  if (a.skip) return t("m365.skipped");
  return a.s === 0 ? "—" : String(a.s);
}

const Anfragen = memo(function Anfragen({ stand, auswahl, setAuswahl, now }: { stand: number; auswahl: Auswahl | null; setAuswahl: (a: Auswahl | null) => void; now: number }) {
  const mobile = useMobile();
  const [area, setArea] = useState<Bereich | "all">("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const z = useMemo(() => zaehler(now), [stand, now]);
  const list = useMemo(() => letzteAnfragen(), [stand]);
  const rows = useMemo(() => reihen(z, now), [z, now]);
  const max = Math.max(1, ...rows.flatMap((r) => r.bars.map((b) => b.ok + b.thr + b.err)));
  const totals = useMemo(() => {
    const hour = Math.floor(now / HOUR) * HOUR;
    let h = 0;
    let d = 0;
    let thr = 0;
    let err = 0;
    for (const x of z) {
      if (x.what.startsWith("k:") || x.klasse === "skip") continue;
      d += x.n;
      if (x.hour >= hour) h += x.n;
      if (x.klasse === "429") thr += x.n;
      else if (x.klasse !== "ok" && x.klasse !== "fehlt") err += x.n;
    }
    return { h, d, thr, err };
  }, [z, now]);
  const shown = useMemo(() => list.filter((a) => (area === "all" || a.area === area) && passtStatus(a, status) && (!auswahl || passt(a, auswahl.filter))).slice(0, 200), [list, area, status, auswahl]);
  const areas: Bereich[] = BEREICHE.filter((b) => rows.some((r) => r.area === b) || list.some((a) => a.area === b));

  return (
    <section className="m365-requests" aria-label={t("m365.requests")}>
      <div className="m365-tiles">
        <Kachel label={t("m365.hour")} value={totals.h} />
        <Kachel label={t("m365.day")} value={totals.d} />
        <Kachel label={t("m365.throttled")} value={totals.thr} tone="thr" />
        <Kachel label={t("m365.errors")} value={totals.err} tone="err" />
      </div>
      {rows.length > 0 && (
        <ul className="m365-areas">
          {rows.map((r) => (
            <li key={r.area}>
              <button type="button" className={`m365-area${area === r.area ? " is-on" : ""}`} data-area={r.area} aria-pressed={area === r.area} onClick={() => setArea(area === r.area ? "all" : r.area)}>
                <span className="m365-area-name app-ellipsis">{areaName(r.area)}</span>
                {!mobile && <Balken bars={r.bars} max={max} />}
                <span className="m365-area-n">{fmtNumber(r.d)}</span>
                <span className={`m365-area-thr${r.thr ? " is-on" : ""}`}>{r.thr ? fmtNumber(r.thr) : "—"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="m365-filters">
        <SelectMenu<Bereich | "all">
          label={t("m365.col.area")}
          value={area}
          onChange={setArea}
          options={[{ value: "all", label: t("m365.allAreas") }, ...areas.map((a) => ({ value: a, label: areaName(a) }))]}
        />
        <Segments<StatusFilter>
          label={t("m365.col.status")}
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: t("m365.status.all") },
            { value: "problems", label: t("m365.status.problems") },
            { value: "throttled", label: t("m365.status.throttled") },
          ]}
        />
        {auswahl && (
          <span className="m365-chip" data-filter-knoten={auswahl.id}>
            <span className="app-ellipsis">{auswahl.name}</span>
            <button type="button" aria-label={t("m365.clearFilter")} data-tip={t("m365.clearFilter")} onClick={() => setAuswahl(null)}>
              <X size={12} />
            </button>
          </span>
        )}
      </div>
      {shown.length ? (
        <div className="m365-table-wrap">
          <table className="m365-table">
            <thead>
              <tr>
                <th>{t("m365.col.time")}</th>
                <th>{t("m365.col.method")}</th>
                {!mobile && <th>{t("m365.col.area")}</th>}
                <th>{t("m365.col.path")}</th>
                <th className="is-num">{t("m365.col.status")}</th>
                {!mobile && <th className="is-num">{t("m365.col.ms")}</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((a, i) => {
                const k: StatusKlasse = klasseOf(a);
                return (
                  <tr key={`${a.at}-${i}`} className={`is-${k}`} data-klasse={k} data-area={a.area}>
                    <td className="m365-mono">{uhr(a.at)}</td>
                    <td>
                      <span className="m365-method">
                        {a.m}
                        {a.w && <PenLine size={11} aria-label={t("m365.write")} />}
                        {a.b && <Layers size={11} aria-label={t("m365.batch")} />}
                      </span>
                    </td>
                    {!mobile && <td className="app-ellipsis">{areaName(a.area)}</td>}
                    <td className="m365-mono m365-tpl" title={a.tpl}>
                      {a.tpl}
                    </td>
                    <td className="is-num">
                      <span className={`m365-status is-${k}`} data-tip={a.ra !== undefined ? t("m365.retryAfter", { s: a.ra }) : undefined}>
                        {statusText(a)}
                      </span>
                    </td>
                    {!mobile && <td className="is-num m365-mono">{a.skip ? "—" : `${fmtNumber(a.ms)} ms`}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m365-empty">—</p>
      )}
    </section>
  );
});

// ---------------------------------------------------------------- Blatt

export type Reiter = "anfragen" | "struktur";

/** Fachblatt mit Reitern; `bereich` filtert die Anfragen vorab (Klick auf einen Dienst) */
export default function Fachblatt({ reiter, setReiter, onClose }: { reiter: Reiter; setReiter: (r: Reiter) => void; onClose: () => void }) {
  const s = useStateOf((x) => [x.fileRoots, x.projects, x.mailboxes, x.graph, x.setup, x.channels, x.notebooks, x.projectGroups, x.people, x.devices, x.company]);
  const hinweise = useHinweise();
  const stand = useAnfragenTakt();
  const minute = useMinute();
  const now = useMemo(() => Date.now(), [stand, minute]);
  const wurzel = useMemo(() => struktur(strukturInput(s ?? getState(), hinweise, now)), [s, hinweise, now]);
  const [auswahl, setAuswahl] = useState<Auswahl | null>(null);
  const waehle = (k: Knoten) => {
    setAuswahl((cur) => (cur?.id === k.id ? null : { id: k.id, name: knotenName(k), filter: k.filter }));
    setReiter("anfragen");
  };

  return (
    <section className="m365-sheet" role="region" aria-label={t("ueb.m365")} data-fachblatt={reiter}>
      <PopupHead
        as="header"
        className="m365-sheet-head"
        title={<h3>{t("ueb.m365")}</h3>}
        actions={
          <Segments<Reiter>
            label={t("ueb.m365")}
            value={reiter}
            onChange={setReiter}
            options={[
              { value: "anfragen", label: t("m365.requests") },
              { value: "struktur", label: t("m365.structure") },
            ]}
          />
        }
        close={{ onClick: onClose }}
      />
      <div className="m365-sheet-body">
        {reiter === "struktur" ? (
          <section className="m365-structure" aria-label={t("m365.structure")}>
            <Legende wurzel={wurzel} />
            <Baum wurzel={wurzel} gewaehlt={auswahl?.id ?? null} waehle={waehle} />
          </section>
        ) : (
          <Anfragen stand={stand} auswahl={auswahl} setAuswahl={setAuswahl} now={now} />
        )}
      </div>
    </section>
  );
}
