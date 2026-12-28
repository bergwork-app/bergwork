// Auswertung: ein Reiter in allen drei Bereichen (wie die anderen Programme) – persönlich = meine Arbeitszeit
// und wofür, Projekt = Zeit, Budget und Abrechnung des Projekts, Unternehmen = Projekte im Vergleich und
// Auslastung (nur mit ausdrücklicher Freigabe, sonst eigene Zeiten). Klick auf Balken/Zeile → Segmente rechts.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { BudgetPosition, ID, State } from "../../domain/types";
import type { ViewProps } from "../registry";
import { CalendarClock, CalendarDays, ChevronLeft, ChevronRight, Download, Filter, Inbox, Layers, Plus, RotateCcw, Settings2, Timer, Trash2, User, Users, X } from "../../ui/icons";
import { mutate, useStateOf } from "../../store/store";
import { selectItem, usePaneNav } from "../../store/nav";
import { openDialog, toast } from "../../store/ui";
import {
  GROUP_LABEL,
  RANGE_LABEL,
  allRange,
  canShowProjectHours,
  fmtMoney,
  grainFor,
  groupSegments,
  insightsPolicy,
  positionUsage,
  projectFigures,
  projectReach,
  rangeFor,
  reachOf,
  segments,
  series,
  stepRange,
  totals,
  unassignedOf,
  utilization,
  workDays,
  workSummary,
  type Bin,
  type Group,
  type GroupBy,
  type InsightsFilter,
  type RangeKind,
  type Reach,
  type Seg,
} from "../../domain/insights";
import { addBudgetPosition, billingSetup, budgetOf, budgetTotals, removeBudgetPosition, serviceType, setBudget, updateBudgetPosition } from "../../domain/billing";
import { setActivityTarget } from "../../domain/calendar";
import { doubleCounted, openActivity } from "../../domain/time";
import { canManageCompany, setTimeTracking, timeTrackingEnabled } from "../../domain/onboarding";
import { fmtDate, fmtDuration, fmtSignedDuration, fmtTime, fromDayKey, isoWeek } from "../../domain/dates";
import { projectTitle } from "../../domain/selectors";
import { dismissNotice, restoreNotice } from "../../graph/timecal";
import { Btn, Checkbox, Empty, IconBtn, ProjectIcon, Segments, useMobile, useNow } from "../../ui/primitives";
import { LeerText } from "../../ui/Loading";
import { MenuButton, SelectMenu, useMenu, type MenuEntry } from "../../ui/menu";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { BarList, Columns, Legend, Meter, Stat, type Series } from "./charts";
import { useViewPref } from "../../ui/ansicht";
import { SegmentList } from "./SegmentList";
import { BillingSettings, type BillingTab } from "./Settings";
import { exportSegments, type ExportFormat } from "./export";
import "./insights.css";
import { t as tr } from "../../i18n";
import { breakRules, breaksText, currencyOf, currencySymbol } from "../../domain/regional";
import { holidayName } from "../../domain/holidays";
import { fmtPercent } from "../../i18n/format";
import { Windowed } from "../../ui/windowed";
import "../../i18n/einstellungen";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import "../../i18n/ansichten";

type Ctx = "personal" | "project" | "company";
type Range = RangeKind | "all";

interface Pick {
  key: string;
  title: string;
  ids: ID[];
  hidden: number;
}

interface Filters {
  projectId?: ID;
  userId?: ID;
  serviceId?: ID;
  billable?: "yes" | "no";
  status?: "open" | "billed";
}

/** Budgetverbrauch: kleiner, aber vorhandener Verbrauch heißt „< 1 %“, nicht „0 %“ (#289) */
const fmtUsed = (used: number) => (used > 0 && used < 0.005 ? "< 1 %" : fmtPercent(used));

/** Zeitraum/Gruppierung gemerkt (folgt dem Konto, je PC/Handy) */
const usePersist = <T extends string>(key: string, init: T) => useViewPref<T>(`bergwork:${key}`, init);

const GROUPS: Record<Ctx, GroupBy[]> = {
  personal: ["project", "task", "origin", "service", "billable", "status"],
  project: ["task", "bucket", "person", "origin", "service", "billable", "status"],
  company: ["project", "person", "origin", "service", "billable", "status"],
};

/** Höchstens 6 Reihen im Verlauf, der Rest als „Weitere“ (feste Farben je Eintrag, nie umgefärbt) */
function chartSeries(groups: Group[], bins: Bin[]): { series: Series[]; bins: Bin[] } {
  const top = groups.slice(0, 6);
  const keep = new Set(top.map((g) => g.key));
  const series: Series[] = top.map((g) => ({ key: g.key, label: g.label, color: g.color, event: g.event }));
  const folded = bins.map((b) => {
    const parts = new Map<string, number>();
    for (const p of b.parts) {
      const k = keep.has(p.key) || p.key === "__gap" ? p.key : "__other";
      parts.set(k, (parts.get(k) ?? 0) + p.ms);
    }
    return { ...b, parts: [...parts].map(([key, ms]) => ({ key, ms })) };
  });
  if (groups.length > 6) series.push({ key: "__other", label: tr("insights.more"), color: "grey" });
  return { series, bins: folded };
}

/**
 * Woraus die Auswertung rechnet, samt Segmentliste und Menüs: Abgleich, Dateien, Mails und Chat wecken sie nicht (#392).
 * Neuer Lesezugriff → hier ergänzen (und in den Abhängigkeiten der `useMemo`), InsightsView.abos.test.ts meldet fehlende.
 */
const BEREICHE = (s: State) => [s.activities, s.work, s.events, s.projects, s.tasks, s.buckets, s.templates, s.people, s.setup, s.personalSetup, s.company, s.mailboxes, s.timeNotices];

export default function InsightsView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { selectItem } = usePaneNav();
  const s = useStateOf(BEREICHE);
  // laufende Uhr zählt mit (#289): Minuten-Anzeige, daher alle 15 s, ohne laufende Uhr jede Minute (Termine)
  const now = useNow(openActivity(s) ? 15_000 : 60_000);
  const mobile = useMobile();
  const ctx: Ctx = projectId ? "project" : scope;
  // Projekt: Stunden aller einblenden (Verwaltung, Projektleitung bzw. alle laut Einrichtung; Standard aus)
  const [allHours, setAllHours] = useState(false);
  const canAll = ctx === "project" && reachOf(s, s.me, projectId) !== "people" && canShowProjectHours(s, s.me, projectId);
  const reach: Reach = ctx === "personal" ? "own" : ctx === "project" ? projectReach(s, projectId!, allHours) : reachOf(s, s.me, projectId);
  const [range, setRange] = usePersist<Range>(`insights-range-${ctx}`, ctx === "project" ? "all" : "month");
  const [cursor, setCursor] = useState(() => new Date());
  const [by, setBy] = usePersist<GroupBy>(`insights-by-${ctx}`, GROUPS[ctx][0]!);
  const [filters, setFilters] = useState<Filters>({});
  const [pick, setPick] = useState<Pick | null>(null);
  // Handy: Zeitliste ist eine Ebene über der Auswertung (Zurück schließt sie)
  useBackLayer(mobile && !!pick, () => setPick(null));
  const [settings, setSettings] = useState<BillingTab | null>(null);
  const [width, setWidth, resetWidth] = usePaneSize("insights-segments", 460, 340, 760);
  const groupBy = GROUPS[ctx].includes(by) && (by !== "person" || reach !== "own") ? by : GROUPS[ctx][0]!;

  useEffect(() => setPick(null), [ctx, projectId]);
  useEffect(() => setAllHours(false), [projectId]);
  // Deep-Link auf ein Segment (Suche, Kalender) öffnet die Segmentliste damit
  useEffect(() => {
    const a = item ? s.activities.find((x) => x.id === item) : undefined;
    if (a) {
      setCursor(new Date(a.start));
      setPick({ key: `item:${a.id}`, title: fmtDate(a.start, { weekday: true, year: true }), ids: [a.id], hidden: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  const r = range === "all" ? allRange(s, projectId, now) : rangeFor(range, cursor);
  const filter: InsightsFilter = {
    from: r.from,
    to: r.to,
    projectIds: projectId ? [projectId] : filters.projectId ? [filters.projectId] : undefined,
    userIds: ctx === "personal" ? [s.me] : filters.userId ? [filters.userId] : undefined,
    serviceIds: filters.serviceId ? [filters.serviceId] : undefined,
    billable: filters.billable,
    status: filters.status,
  };
  const segs = useMemo(() => segments(s, filter, { reach, now }), [s.activities, s.events, s.setup, s.projects, s.tasks, s.templates, reach, r.from.getTime(), r.to.getTime(), JSON.stringify(filters), projectId, ctx, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => groupSegments(s, segs, groupBy), [segs, groupBy, s.people, s.templates, s.buckets]); // eslint-disable-line react-hooks/exhaustive-deps
  const exportable = segs.filter((x) => !x.hidden).map((x) => x.a);
  const pickOf = (key: string, title: string, list: Seg[]) => setPick(pick?.key === key ? null : { key, title, ids: list.filter((x) => !x.hidden).map((x) => x.a.id), hidden: list.filter((x) => x.hidden).length });
  const pickIds = (key: string, title: string, ids: ID[]) => {
    const wanted = new Set(ids);
    pickOf(key, title, segs.filter((x) => wanted.has(x.a.id)));
  };

  const exportAs = (format: ExportFormat) => {
    const n = exportSegments(s, exportable, format, { from: r.from, to: r.to, name: ctx === "project" ? projectTitle(s.projects.find((p) => p.id === projectId) ?? { number: "", name: tr("common.project") }, s) : ctx === "company" ? s.company.name : (s.people.find((p) => p.id === s.me)?.name ?? "Ich") });
    toast(n ? tr("insights.segmentsExported", { count: n }) : tr("insights.noCompletedSegmentsInThis"));
  };

  const timerOff = ctx === "personal" && !timeTrackingEnabled(s);
  const toolbar = (
    <Toolbar
      s={s}
      ctx={ctx}
      reach={reach}
      range={range}
      setRange={(v) => {
        setRange(v);
        setCursor(new Date());
        setPick(null);
      }}
      label={r.label}
      short={range === "all" ? tr("insights.total") : range === "week" ? tr("common.w", { isoWeek: isoWeek(r.from) }) : r.label}
      step={(dir) => {
        setCursor(stepRange(range as RangeKind, cursor, dir));
        setPick(null);
      }}
      by={groupBy}
      setBy={setBy}
      filters={filters}
      setFilters={(f) => {
        setFilters(f);
        setPick(null);
      }}
      onExport={exportAs}
      allHours={
        canAll
          ? {
              on: allHours,
              set: (v) => {
                setAllHours(v);
                setPick(null);
              },
            }
          : undefined
      }
      onSettings={(t) => (t === "mine" ? openDialog({ type: "personal-setup", section: "time" }) : setSettings(t))}
      compact={mobile || !!pick}
    />
  );

  let body: ReactNode;
  if (timerOff)
    body = (
      <Empty icon={<Timer size={22} />} action={<Btn onClick={() => mutate(tr("common.timeClockOn"), (d) => setTimeTracking(d, true))}>{tr("insights.turnOnTimeClock")}</Btn>}>
        {tr("insights.timeClockIsOff")}
      </Empty>
    );
  else if (ctx === "personal") body = <Personal s={s} segs={segs} groups={groups} by={groupBy} from={r.from} to={r.to} now={now} pick={pick} pickOf={pickOf} pickIds={pickIds} />;
  else if (ctx === "project") body = <ProjectBody s={s} projectId={projectId!} segs={segs} groups={groups} by={groupBy} from={r.from} to={r.to} now={now} reach={reach} period={range === "all" ? null : range === "week" ? tr("common.w", { isoWeek: isoWeek(r.from) }) : r.label} pick={pick} pickOf={pickOf} pickIds={pickIds} />;
  else body = <Company s={s} segs={segs} groups={groups} by={groupBy} from={r.from} to={r.to} now={now} reach={reach} pick={pick} pickOf={pickOf} pickIds={pickIds} />;

  const list = pick && (
    <SegmentList
      s={s}
      title={pick.title}
      ids={pick.ids}
      meetings={segs.filter((x) => x.a.source === "event" && !x.hidden).map((x) => x.a)}
      hidden={pick.hidden}
      now={now}
      mobile={mobile}
      highlight={item}
      projectId={projectId}
      onClose={() => {
        setPick(null);
        if (item) selectItem(null);
      }}
    />
  );

  return (
    <div className="view ins-view">
      <Panes>
        {(!mobile || !pick) && (
          <Pane label={tr("common.analytics")} className="ins-main">
            {toolbar}
            <div className="app-pane-body ins-body">{body}</div>
          </Pane>
        )}
        {pick && !mobile && <Divider label={tr("insights.segmentListWidth")} value={width} min={340} max={760} onChange={setWidth} onReset={resetWidth} side="end" />}
        {pick && (
          <Pane width={mobile ? undefined : width} className="ins-side" label={tr("insights.segments")}>
            {list}
          </Pane>
        )}
      </Panes>
      {settings && <BillingSettings tab={settings} onClose={() => setSettings(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Werkzeugleiste

function Toolbar(props: {
  s: State;
  ctx: Ctx;
  reach: Reach;
  range: Range;
  setRange: (v: Range) => void;
  label: string;
  /** kurze Fassung für Mobil */
  short: string;
  step: (dir: -1 | 1) => void;
  by: GroupBy;
  setBy: (v: GroupBy) => void;
  filters: Filters;
  setFilters: (f: Filters) => void;
  onExport: (f: ExportFormat) => void;
  /** Projekt: Stunden aller einblenden (nur wer darf) */
  allHours?: { on: boolean; set: (v: boolean) => void };
  onSettings: (t: BillingTab | "mine") => void;
  /** wenig Platz (mobil oder Segmentliste offen) */
  compact: boolean;
}) {
  const { s, ctx, filters } = props;
  const mobile = props.compact;
  const menu = useMenu();
  const services = billingSetup(s).serviceTypes;
  const active = Object.values(filters).filter(Boolean).length;
  const set = (patch: Filters) => props.setFilters({ ...filters, ...patch });
  const filterEntries = (): MenuEntry[] => [
    ctx !== "project" && {
      label: tr("common.project"),
      hint: filters.projectId ? s.projects.find((p) => p.id === filters.projectId)?.name : undefined,
      items: [{ label: tr("common.all"), checked: !filters.projectId || undefined, onSelect: () => set({ projectId: undefined }) }, "divider" as const, ...s.projects.filter((p) => !p.archived).map((p) => ({ label: projectTitle(p, s), checked: filters.projectId === p.id || undefined, onSelect: () => set({ projectId: p.id }) }))],
    },
    ctx !== "personal" &&
      props.reach === "people" && {
        label: tr("common.person"),
        hint: filters.userId ? s.people.find((p) => p.id === filters.userId)?.name : undefined,
        items: [{ label: tr("common.all"), checked: !filters.userId || undefined, onSelect: () => set({ userId: undefined }) }, "divider" as const, ...s.people.map((p) => ({ label: p.name, checked: filters.userId === p.id || undefined, onSelect: () => set({ userId: p.id }) }))],
      },
    {
      label: tr("insights.service"),
      hint: filters.serviceId ? (filters.serviceId === "none" ? tr("insights.none") : serviceType(s, filters.serviceId)?.name) : undefined,
      items: [{ label: tr("common.all"), checked: !filters.serviceId || undefined, onSelect: () => set({ serviceId: undefined }) }, { label: tr("insights.noService"), checked: filters.serviceId === "none" || undefined, onSelect: () => set({ serviceId: "none" }) }, "divider" as const, ...services.map((x) => ({ label: x.name, checked: filters.serviceId === x.id || undefined, onSelect: () => set({ serviceId: x.id }) }))],
    },
    {
      label: tr("insights.billable"),
      hint: filters.billable ? (filters.billable === "yes" ? tr("insights.yes") : tr("insights.no")) : undefined,
      items: [
        { label: tr("common.all"), checked: !filters.billable || undefined, onSelect: () => set({ billable: undefined }) },
        { label: tr("insights.billable"), checked: filters.billable === "yes" || undefined, onSelect: () => set({ billable: "yes" }) },
        { label: tr("insights.notBillable"), checked: filters.billable === "no" || undefined, onSelect: () => set({ billable: "no" }) },
      ],
    },
    {
      label: tr("insights.billingStatus"),
      hint: filters.status ? (filters.status === "open" ? tr("common.open") : tr("insights.billed")) : undefined,
      items: [
        { label: tr("common.all"), checked: !filters.status || undefined, onSelect: () => set({ status: undefined }) },
        { label: tr("common.open"), checked: filters.status === "open" || undefined, onSelect: () => set({ status: "open" }) },
        { label: tr("insights.billed"), checked: filters.status === "billed" || undefined, onSelect: () => set({ status: "billed" }) },
      ],
    },
    active > 0 && "divider",
    active > 0 && { label: tr("common.resetFilters"), icon: <X size={16} />, onSelect: () => props.setFilters({}) },
  ];
  const ranges: Range[] = ["week", "month", "quarter", "year", "all"];
  const rangeLabel = (v: Range) => (v === "all" ? tr("insights.total") : RANGE_LABEL[v]);
  const canSettings = ctx !== "personal" && canManageCompany(s.people.find((p) => p.id === s.me), s);
  return (
    <div className="app-toolbar ins-toolbar">
      {mobile ? (
        <span className="ins-step">
          {props.range !== "all" && <IconBtn label={tr("common.back")} icon={<ChevronLeft size={16} />} onClick={() => props.step(-1)} />}
          <SelectMenu label={tr("common.period")} bare value={props.range} options={ranges.map((v) => ({ value: v, label: rangeLabel(v) }))} onChange={props.setRange} render={() => <span className="ins-range app-num">{props.short}</span>} />
          {props.range !== "all" && <IconBtn label={tr("common.next")} icon={<ChevronRight size={16} />} onClick={() => props.step(1)} />}
        </span>
      ) : (
        <Segments label={tr("common.period")} value={props.range} onChange={props.setRange} options={ranges.map((v) => ({ value: v, label: rangeLabel(v) }))} />
      )}
      {props.range !== "all" && !mobile && (
        <span className="ins-step">
          <IconBtn label={tr("common.back")} small icon={<ChevronLeft size={16} />} onClick={() => props.step(-1)} />
          <span className="ins-range app-num">{props.label}</span>
          <IconBtn label={tr("common.next")} small icon={<ChevronRight size={16} />} onClick={() => props.step(1)} />
        </span>
      )}
      <span className="app-spacer" />
      <ReachChip s={s} ctx={ctx} reach={props.reach} hasToggle={!!props.allHours} onAccess={() => props.onSettings("access")} />
      {props.allHours && (
        <button type="button" className={`app-btn is-ghost${props.allHours.on ? " is-on" : ""}`} aria-pressed={props.allHours.on} aria-label={tr("insights.allHours")} onClick={() => props.allHours!.set(!props.allHours!.on)}>
          <Users size={15} /> {!mobile && tr("insights.allHours")}
        </button>
      )}
      <button type="button" className={`app-btn is-ghost${active ? " is-on" : ""}`} aria-label={tr("common.filter")} onClick={(e) => menu.openBelow(e.currentTarget, filterEntries(), tr("common.filter"))}>
        <Filter size={15} /> {!mobile && tr("common.filter")}
        {active > 0 && <span className="app-count" data-tip={tr("badge.filters", { count: active })}>{active}</span>}
      </button>
      <button
        type="button"
        className="app-btn is-ghost"
        aria-label={tr("common.group")}
        onClick={(e) => menu.openBelow(e.currentTarget, GROUPS[ctx].filter((g) => g !== "person" || props.reach !== "own").map((g) => ({ label: GROUP_LABEL[g], checked: props.by === g || undefined, onSelect: () => props.setBy(g) })), tr("common.group"))}
      >
        <Layers size={15} /> {!mobile && tr("insights.by", { GROUP_LABEL: GROUP_LABEL[props.by] })}
      </button>
      <MenuButton label={tr("insights.export")} className="app-icon-btn" entries={() => [{ label: "CSV (Excel)", onSelect: () => props.onExport("csv") }, { label: tr("insights.excelWorkbookXlsx"), onSelect: () => props.onExport("xlsx") }, { label: tr("insights.jsonInvoicingSoftware"), onSelect: () => props.onExport("json") }]}>
        <Download size={16} />
      </MenuButton>
      {ctx === "personal" && <IconBtn label={tr("insights.myWorkingTime")} icon={<CalendarClock size={16} />} onClick={() => props.onSettings("mine")} />}
      {canSettings && <IconBtn label={tr("insights.billingAndSharing")} icon={<Settings2 size={16} />} onClick={() => props.onSettings("services")} />}
      {menu.element}
    </div>
  );
}

/**
 * Wessen Zeiten die Auswertung zeigt – knappe Kennzeichnung statt Erklärtext (#289): „Nur ich“, wenn die Zeiten anderer
 * nicht freigegeben sind (Verwaltung: Klick öffnet die Freigabe), „Projektsummen“ bei Freigabe ohne Personen.
 * Persönlich ist immer „ich“; im Projekt mit Schalter „Alle Stunden“ sagt der Schalter es selbst.
 */
function ReachChip({ s, ctx, reach, hasToggle, onAccess }: { s: State; ctx: Ctx; reach: Reach; hasToggle: boolean; onAccess: () => void }) {
  if (ctx === "personal" || hasToggle || reach === "people") return null;
  const policy = insightsPolicy(s);
  const by = s.people.find((x) => x.id === policy.allowedBy);
  if (reach === "projects")
    return (
      <span className="app-tag is-grey ins-reach" data-tip={by && policy.allowedAt ? tr("insights.allowedByOn", { name: by.name, date: fmtDate(policy.allowedAt, { year: true }) }) : undefined}>
        <Users size={12} /> {tr("insights.projectTotals")}
      </span>
    );
  const manage = ctx === "company" && canManageCompany(s.people.find((p) => p.id === s.me), s);
  const body = (
    <>
      <User size={12} /> {tr("calendar.onlyMe")}
    </>
  );
  return manage ? (
    <button type="button" className="app-tag is-grey ins-reach" data-tip={tr("insights.sharing")} onClick={onAccess}>
      {body}
    </button>
  ) : (
    <span className="app-tag is-grey ins-reach">{body}</span>
  );
}

// ---------------------------------------------------------------- Bausteine

interface BodyProps {
  s: State;
  segs: Seg[];
  groups: Group[];
  by: GroupBy;
  from: Date;
  to: Date;
  now: Date;
  pick: Pick | null;
  pickOf: (key: string, title: string, list: Seg[]) => void;
  pickIds: (key: string, title: string, ids: ID[]) => void;
}

function Section({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`ins-section${className ? ` ${className}` : ""}`}>
      <header className="ins-section-head">
        <h3>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Distribution(p: BodyProps & { money?: boolean }) {
  // Summe zählt jede Tätigkeit voll; gleichzeitig erfasste Zeit (#208) steht daneben
  const doubled = useMemo(() => doubleCounted(p.segs.map((x) => x.a), p.now), [p.segs]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section
      title={tr("insights.by", { GROUP_LABEL: GROUP_LABEL[p.by] })}
      aside={
        <span className="app-muted app-num">
          {fmtDuration(totals(p.s, p.segs).ms)}
          {doubled > 0 && <span className="ins-doubled"> · {tr("insights.doubleCounted", { hours: fmtDuration(doubled) })}</span>}
        </span>
      }
    >
      {p.groups.length ? (
        <BarList
          groups={p.groups}
          picked={p.pick?.key.startsWith("g:") ? p.pick.key.slice(2) : null}
          onPick={(g) => p.pickIds(`g:${g.key}`, g.label, g.ids)}
          value={(g) => fmtDuration(g.ms)}
          // ein Eintrag = 100 %: sagt nichts, nimmt keinen Platz
          sub={p.groups.length > 1 || p.groups.some((g) => g.amount !== null) ? (g) => (p.money && g.amount !== null ? fmtMoney(p.s, g.amount) : fmtPercent(g.ms / Math.max(1, totals(p.s, p.segs).ms))) : undefined}
        />
      ) : (
        <LeerText className="app-muted">{tr("insights.noTimeInThisPeriod")}</LeerText>
      )}
    </Section>
  );
}

function Trend(p: BodyProps & { gapByDay?: Map<string, number>; targetByDay?: Map<string, number>; title?: string }) {
  const grain = grainFor(p.from, p.to);
  const raw = series(p.s, p.segs, p.from, p.to, grain, p.by);
  // Arbeitszeit ohne Tätigkeit als eigener grauer Teil (persönlich): Säule = ganze Arbeitszeit
  if (p.gapByDay)
    for (const b of raw) {
      let gap = 0;
      for (const [day, ms] of p.gapByDay) {
        const d = fromDayKey(day).getTime();
        if (d >= b.from.getTime() && d < b.to.getTime()) gap += ms;
      }
      if (gap > 0) {
        b.parts.push({ key: "__gap", ms: gap });
        b.ms += gap;
      }
    }
  const target = p.targetByDay
    ? raw.map((b) => {
        let n = 0;
        for (const [day, ms] of p.targetByDay!) {
          const d = fromDayKey(day).getTime();
          if (d >= b.from.getTime() && d < b.to.getTime()) n += ms;
        }
        return n;
      })
    : undefined;
  const { series: ser, bins } = chartSeries(p.groups, raw);
  if (p.gapByDay) ser.push({ key: "__gap", label: tr("insights.noActivity"), color: "gap" });
  return (
    <Section title={p.title ?? tr("common.history")} aside={<Legend items={ser} extra={target && <span className="ins-legend-item"><i className="is-line" />{tr("insights.target")}</span>} />}>
      <Columns
        bins={bins}
        series={ser}
        target={target}
        picked={p.pick?.key.startsWith("b:") ? p.pick.key.slice(2) : null}
        onPick={(b) => p.pickIds(`b:${b.key}`, b.title, b.ids)}
        today={bins.find((b) => b.from.getTime() <= p.now.getTime() && p.now.getTime() < b.to.getTime())?.key ?? null}
        label={p.title ?? tr("common.history")}
        height={220}
      />
    </Section>
  );
}

// ---------------------------------------------------------------- Persönlich

function Personal(p: BodyProps) {
  const { s, now } = p;
  const days = useMemo(() => workDays(s, s.me, p.from, p.to, now), [s.work, s.activities, s.events, s.personalSetup, s.setup, s.company, s.mailboxes, p.from.getTime(), p.to.getTime(), now]); // eslint-disable-line react-hooks/exhaustive-deps
  const sum = workSummary(days);
  const tot = totals(s, p.segs);
  const assigned = tot.ms - tot.unassignedMs;
  const gapByDay = new Map<string, number>();
  const targetByDay = new Map<string, number>();
  const perDay = useMemo(() => segsByDay(p.segs), [p.segs]);
  for (const d of days) {
    const acts = (perDay.get(fromDayKey(d.day).toDateString()) ?? []).reduce((n, x) => n + x.ms, 0);
    if (d.work > acts) gapByDay.set(d.day, d.work - acts);
    if (d.target) targetByDay.set(d.day, d.target);
  }
  const balanceTone = sum.balance < -3_600_000 ? "warn" : undefined;
  return (
    <>
      <div className="ins-stats">
        <Stat label={tr("common.workingTime")} value={fmtDuration(sum.work)} sub={tr("insights.target2", { hours: fmtDuration(sum.target) })} />
        <Stat label={tr("insights.balance")} value={fmtSignedDuration(sum.balance)} sub={tr("insights.workingDays2", { count: sum.days })} tone={balanceTone} />
        <Stat label={tr("insights.assigned")} value={fmtPercent((sum.work ? Math.min(100, Math.round((assigned / sum.work) * 100)) : 0) / 100)} sub={tr("insights.withoutProject", { hours: fmtDuration(Math.max(0, sum.work - assigned)) })} />
        <Stat label={tr("insights.billable")} value={fmtDuration(tot.billableMs)} sub={tot.amount !== null ? fmtMoney(p.s, tot.amount) : undefined} />
        <Stat label={tr("insights.avgBreak")} value={fmtDuration(Math.round(sum.avgPause / 60_000) * 60_000)} sub={sum.shortBreaks ? tr("insights.daysTooShort", { shortBreaks: sum.shortBreaks }) : tr("insights.perWorkingDay")} tone={sum.shortBreaks ? "warn" : undefined} />
      </div>
      <Trend {...p} gapByDay={gapByDay} targetByDay={targetByDay} title={tr("common.workingTime")} />
      <div className="ins-grid">
        <Distribution {...p} money />
        <div className="ins-stack">
          <AssignInbox s={s} />
          <WorkDayTable days={days} pickIds={p.pickIds} segs={p.segs} breakTip={tr("insights.belowMinimumBreak", { rules: breaksText(breakRules(p.s)) })} />
        </div>
      </div>
    </>
  );
}

function AssignInbox({ s }: { s: State }) {
  const menu = useMenu();
  const open = unassignedOf(s);
  const notices = (s.timeNotices ?? []).slice().reverse();
  if (!open.length && !notices.length) return null;
  const assign = (e: React.MouseEvent<HTMLElement>, id: ID) =>
    menu.openBelow(
      e.currentTarget,
      s.projects
        .filter((p) => !p.archived)
        .map((p) => ({
          label: projectTitle(p, s),
          items: [
            { label: tr("common.noTask"), onSelect: () => mutate(tr("insights.segmentAssigned"), (d) => void setActivityTarget(d, id, p.id)) },
            "divider" as const,
            ...s.tasks.filter((t) => t.projectId === p.id && !t.deleted).slice(0, 30).map((t) => ({ label: t.title, onSelect: () => mutate(tr("insights.segmentAssigned"), (d) => void setActivityTarget(d, id, p.id, t.id)) })),
          ],
        })),
      tr("common.assign"),
    );
  return (
    <Section title={tr("common.assign")} aside={<span className="app-count">{open.length + notices.length}</span>} className="ins-inbox">
      {open.map((a) => (
        <div key={a.id} className="ins-inbox-row">
          <Inbox size={15} className="app-muted" />
          <span className="ins-inbox-text">
            <span className="app-ellipsis">{a.title || tr("common.untitled")}</span>
            <span className="app-muted app-num">
              {fmtDate(a.start, { weekday: true })} · {fmtTime(a.start)}–{a.end ? fmtTime(a.end) : tr("common.running")}
            </span>
          </span>
          <Btn variant="ghost" onClick={(e) => assign(e, a.id)}>
            {tr("common.assign")}
          </Btn>
        </div>
      ))}
      {notices.map((n) => (
        <div key={n.id} className={`ins-inbox-row is-${n.kind}`}>
          {n.kind === "deleted" ? <Trash2 size={15} className="app-muted" /> : <RotateCcw size={15} className="app-muted" />}
          <span className="ins-inbox-text">
            <span className="app-ellipsis">{n.text}</span>
            <span className="app-muted app-num">{fmtDate(n.at, { weekday: true })} · {fmtTime(n.at)}</span>
          </span>
          {(n.activity || n.work) && (
            <Btn
              variant="ghost"
              onClick={() => {
                mutate(tr("insights.segmentRestored"), (d) => void restoreNotice(d, n.id));
                toast(tr("common.restored"));
              }}
            >
              {tr("common.restore")}
            </Btn>
          )}
          <IconBtn label={tr("insights.hide")} small icon={<X size={15} />} onClick={() => mutate(tr("insights.noticeHidden"), (d) => dismissNotice(d, n.id))} />
        </div>
      ))}
      {menu.element}
    </Section>
  );
}

/** Segmente je Kalendertag (Beginn, Ortszeit) */
function segsByDay(segs: Seg[]): Map<string, Seg[]> {
  const out = new Map<string, Seg[]>();
  for (const x of segs) {
    const key = new Date(x.a.start).toDateString();
    const list = out.get(key);
    if (list) list.push(x);
    else out.set(key, [x]);
  }
  return out;
}

function WorkDayTable({ days, segs, pickIds, breakTip }: { days: ReturnType<typeof workDays>; segs: Seg[]; pickIds: BodyProps["pickIds"]; breakTip: string }) {
  const shown = days.filter((d) => d.work > 0 || d.absent || d.holiday).reverse();
  const perDay = useMemo(() => segsByDay(segs), [segs]);
  return (
    <Section title={tr("insights.workingDays")}>
      {shown.length ? (
        <table className="app-table ins-days-table">
          <thead>
            <tr>
              <th>{tr("common.day")}</th>
              <th>{tr("common.start")}</th>
              <th>{tr("common.end")}</th>
              <th className="is-num">{tr("common.break")}</th>
              <th className="is-num">{tr("insights.actual")}</th>
              <th className="is-num">{tr("insights.balance")}</th>
            </tr>
          </thead>
          <tbody>
            {/* „Gesamt“: Hunderte Tage – nur der sichtbare Ausschnitt */}
            <Windowed count={shown.length} estimate={33} tableColumns={6} render={(i) => {
              const d = shown[i]!;
              const ids = (perDay.get(fromDayKey(d.day).toDateString()) ?? []).map((x) => x.a.id);
              const bal = d.work - d.target;
              return (
                <tr key={d.day} className={ids.length ? "is-click" : undefined} onClick={() => ids.length && pickIds(`d:${d.day}`, fmtDate(fromDayKey(d.day), { weekday: true, year: true }), ids)}>
                  <td>{fmtDate(fromDayKey(d.day), { weekday: true })}</td>
                  <td className="app-num">{d.holiday && !d.work ? <span className="app-muted">{holidayName(d.holiday)}</span> : d.absent ? <span className="app-muted">{d.absent}</span> : d.first ? fmtTime(d.first) : "–"}</td>
                  <td className="app-num">{d.last ? fmtTime(d.last) : ""}</td>
                  <td className={`is-num app-num${d.shortBreak ? " is-warn" : ""}`} data-tip={d.shortBreak ? breakTip : undefined}>
                    {d.work ? fmtDuration(Math.round(d.pause / 60_000) * 60_000) : ""}
                  </td>
                  <td className="is-num app-num">{d.work ? fmtDuration(d.work) : ""}</td>
                  <td className={`is-num app-num${bal < 0 ? " is-neg" : ""}`}>{d.target || d.work ? fmtSignedDuration(bal) : ""}</td>
                </tr>
              );
            }} />
          </tbody>
        </table>
      ) : (
        <span className="app-muted">{tr("insights.noWorkingTimeInThis")}</span>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- Projekt

/**
 * Kennzahlen eines Projekts (#289): nur was etwas aussagt – Verbrauch nur mit Budget, „Offen abrechenbar“ nur mit
 * offener abrechenbarer Zeit (Betrag, sonst Dauer), Zeitraum nur, wenn er nicht „Gesamt“ ist (sonst doppelt).
 */
function ProjectBody(p: BodyProps & { projectId: ID; reach: Reach; period: string | null }) {
  const { s, projectId } = p;
  const all = useMemo(() => segments(s, { ...allRange(s, projectId, p.now), projectIds: [projectId] }, { reach: p.reach, now: p.now }), [s.activities, s.events, s.setup, s.projects, projectId, p.reach, p.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = projectFigures(s, projectId, all);
  const inRange = totals(s, p.segs);
  const tone = f.used === null ? undefined : f.used > 1 ? "over" : f.used >= 0.8 ? "warn" : undefined;
  const tasks = f.openTasks + f.doneTasks;
  return (
    <>
      <div className="ins-stats">
        <Stat label={tr("insights.totalTime")} value={fmtDuration(f.ms)} sub={f.budgetHours ? tr("insights.of", { hours: fmtDuration(f.budgetHours * 3_600_000) }) : undefined} />
        {p.period && <Stat label={p.period} value={fmtDuration(inRange.ms)} sub={inRange.amount !== null ? fmtMoney(p.s, inRange.amount) : undefined} />}
        {f.used !== null && (
          <Stat label={tr("insights.budgetUsed")} value={fmtUsed(f.used)} tone={tone} sub={f.budgetAmount ? tr("insights.of2", { money: fmtMoney(p.s, f.amount), money2: fmtMoney(p.s, f.budgetAmount) }) : undefined}>
            <Meter used={f.used} label={tr("insights.budgetUsed")} />
          </Stat>
        )}
        {f.openBillableMs > 0 && <Stat label={tr("insights.unbilled")} value={f.openAmount !== null ? fmtMoney(p.s, f.openAmount) : fmtDuration(f.openBillableMs)} sub={f.openAmount !== null ? fmtDuration(f.openBillableMs) : undefined} />}
        {tasks > 0 && <Stat label={tr("common.openTasks")} value={String(f.openTasks)} sub={tr("insights.ofTasks", { count: tasks })} />}
      </div>
      <Trend {...p} />
      <div className="ins-grid">
        <Distribution {...p} money />
        <BudgetPanel s={s} projectId={projectId} segs={all} />
      </div>
    </>
  );
}

function NumField({ value, onCommit, label, suffix }: { value: number | undefined; onCommit: (v: number | undefined) => void; label: string; suffix: string }) {
  const [v, setV] = useState(value === undefined ? "" : String(value));
  useEffect(() => setV(value === undefined ? "" : String(value)), [value]);
  const commit = () => {
    const n = v.trim() === "" ? undefined : Number(v.replace(",", "."));
    if (n !== undefined && !Number.isFinite(n)) return setV(value === undefined ? "" : String(value));
    if (n !== value) onCommit(n);
  };
  return (
    <span className="ins-num-field">
      <input className="app-input" aria-label={label} inputMode="decimal" value={v} placeholder="–" onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <span className="app-muted">{suffix}</span>
    </span>
  );
}

function BudgetPanel({ s, projectId, segs }: { s: State; projectId: ID; segs: Seg[] }) {
  const { budget, from } = budgetOf(s, projectId);
  const sums = budgetTotals(budget);
  const usage = positionUsage(s, projectId, segs);
  const services = billingSetup(s).serviceTypes.filter((x) => !x.archived);
  const centers = billingSetup(s).costCenters;
  const project = s.projects.find((x) => x.id === projectId);
  const set = (patch: Parameters<typeof setBudget>[2]) => mutate(tr("insights.budgetChanged"), (d) => setBudget(d, projectId, patch));
  const mobile = useMobile();
  const posFields = (pos: BudgetPosition) => {
    const u = usage.find((x) => x.id === pos.id);
    const used = pos.hours && u ? u.ms / 3_600_000 / pos.hours : null;
    const change = (patch: Parameters<typeof updateBudgetPosition>[3]) => mutate(tr("insights.lineItemChanged"), (d) => updateBudgetPosition(d, projectId, pos.id, patch));
    return {
      name: <PosName value={pos.name} onCommit={(v) => change({ name: v })} />,
      service: <SelectMenu label={tr("insights.service")} bare value={pos.serviceTypeId ?? ""} options={[{ value: "", label: tr("common.none") }, ...services.map((x) => ({ value: x.id, label: x.name }))]} onChange={(v) => change({ serviceTypeId: v || undefined })} />,
      plan: <NumField label={tr("insights.plannedHours")} suffix="h" value={pos.hours} onCommit={(v) => change({ hours: v })} />,
      ist: (
        <span className="ins-pos-ist" aria-label={mobile ? tr("insights.actual") : undefined}>
          <span className="app-num">{u && pos.serviceTypeId ? fmtDuration(u.ms) : "–"}</span>
          <Meter used={used} label={tr("insights.used", { name: pos.name })} />
        </span>
      ),
      remove: <IconBtn label={tr("insights.removeLineItem")} small={!mobile} icon={<Trash2 size={mobile ? 16 : 14} />} onClick={() => mutate(tr("insights.lineItemRemoved"), (d) => removeBudgetPosition(d, projectId, pos.id))} />,
    };
  };
  return (
    <Section title={tr("insights.budget")} aside={from === "template" ? <span className="app-tag is-quiet">{tr("common.fromTemplate")}</span> : undefined}>
      <div className="app-props ins-budget-props">
        <span className="app-prop-label">{tr("insights.hours")}</span>
        <span className="app-prop-value">
          <NumField label={tr("insights.hourBudget")} suffix="h" value={budget?.hours} onCommit={(v) => set({ hours: v })} />
          {budget?.hours === undefined && sums.hours !== undefined && <span className="app-muted"> Σ {sums.hours} h</span>}
        </span>
        <span className="app-prop-label">{tr("common.amount")}</span>
        <span className="app-prop-value">
          <NumField label={tr("insights.budgetAmount")} suffix={currencySymbol(currencyOf(s))} value={budget?.amount} onCommit={(v) => set({ amount: v })} />
          {budget?.amount === undefined && sums.amount !== undefined && <span className="app-muted"> Σ {fmtMoney(s, sums.amount)}</span>}
        </span>
        <span className="app-prop-label">{tr("insights.billable")}</span>
        <span className="app-prop-value">
          <Checkbox checked={budget?.billable !== false} label={tr("insights.projectBillable")} onChange={(v) => set({ billable: v ? undefined : false })} />
        </span>
        <span className="app-prop-label">{tr("insights.costCenter")}</span>
        <span className="app-prop-value">
          <SelectMenu label={tr("insights.costCenter")} bare value={project?.costCenter ?? ""} options={[{ value: "", label: tr("common.none") }, ...centers.map((c) => ({ value: c, label: c }))]} onChange={(v) => mutate(tr("insights.costCenterSet"), (d) => {
            const x = d.projects.find((y) => y.id === projectId);
            if (x) x.costCenter = v || undefined;
          })} />
        </span>
      </div>
      {mobile ? (
        // Mobil zweizeilig: oben die Position, darunter Leistung · Plan · Ist (fünf Spalten passen nicht auf 358 px)
        <div className="ins-pos-list">
          {(budget?.positions ?? []).map((pos) => {
            const f = posFields(pos);
            return (
              <div key={pos.id} className="ins-pos-row">
                <div className="ins-pos-row-top">
                  {f.name}
                  {f.remove}
                </div>
                <div className="ins-pos-row-meta">
                  <span className="ins-pos-service">{f.service}</span>
                  {f.plan}
                  {f.ist}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <table className="app-table ins-pos-table">
          <thead>
            <tr>
              <th>{tr("common.position")}</th>
              <th>{tr("insights.service")}</th>
              <th className="is-num">{tr("insights.plan")}</th>
              <th className="is-num">{tr("insights.actual")}</th>
              <th style={{ width: 32 }} />
            </tr>
          </thead>
          <tbody>
            {(budget?.positions ?? []).map((pos) => {
              const f = posFields(pos);
              return (
                <tr key={pos.id}>
                  <td>{f.name}</td>
                  <td>{f.service}</td>
                  <td className="is-num">{f.plan}</td>
                  <td className="is-num">{f.ist}</td>
                  <td>{f.remove}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Btn variant="ghost" icon={<Plus size={15} />} onClick={() => mutate(tr("insights.lineItemCreated"), (d) => void addBudgetPosition(d, projectId, { name: tr("insights.newLineItem") }))}>
        {tr("common.position")}
      </Btn>
    </Section>
  );
}

function PosName({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input className="app-input is-bare" aria-label={tr("common.position")} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== value && onCommit(v.trim())} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

// ---------------------------------------------------------------- Unternehmen

/** Segmente je Projekt */
function bySegProject<T extends { a: { projectId: ID } }>(segs: T[]): Map<ID, T[]> {
  const out = new Map<ID, T[]>();
  for (const seg of segs) {
    const list = out.get(seg.a.projectId);
    if (list) list.push(seg);
    else out.set(seg.a.projectId, [seg]);
  }
  return out;
}

function Company(p: BodyProps & { reach: Reach }) {
  const { s, now } = p;
  const tot = totals(s, p.segs);
  const allSegs = useMemo(() => segments(s, allRange(s, null, now), { reach: p.reach, now }), [s.activities, s.events, s.setup, s.projects, p.reach, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const projects = s.projects.filter((x) => !x.archived);
  // Segmente einmal je Projekt gruppieren (nicht je Projekt über alle Segmente filtern)
  const allByProject = useMemo(() => bySegProject(allSegs), [allSegs]);
  const rangeByProject = useMemo(() => bySegProject(p.segs), [p.segs]);
  const rows = projects
    .map((x) => ({ project: x, f: projectFigures(s, x.id, allByProject.get(x.id) ?? []), range: totals(s, rangeByProject.get(x.id) ?? []) }))
    .sort((a, b) => b.range.ms - a.range.ms || b.f.ms - a.f.ms);
  return (
    <>
      {/* wie im Projekt: Beträge nur mit hinterlegten Sätzen, offene Zeit nur, wenn es sie gibt (#289) */}
      <div className="ins-stats">
        <Stat label={tr("insights.totalTime")} value={fmtDuration(tot.ms)} sub={tr("insights.segments2", { count: tot.count })} />
        <Stat label={tr("insights.billable")} value={fmtPercent((tot.ms ? Math.round((tot.billableMs / tot.ms) * 100) : 0) / 100)} sub={fmtDuration(tot.billableMs)} />
        {tot.amount !== null && <Stat label={tr("common.amount")} value={fmtMoney(p.s, tot.amount)} sub={tot.cost !== null ? tr("insights.cost3", { money: fmtMoney(p.s, tot.cost) }) : undefined} />}
        {tot.openBillableMs > 0 && <Stat label={tr("insights.unbilled")} value={tot.openAmount !== null ? fmtMoney(p.s, tot.openAmount) : fmtDuration(tot.openBillableMs)} sub={tot.openAmount !== null ? fmtDuration(tot.openBillableMs) : undefined} />}
        <Stat label={tr("common.unassigned")} value={fmtDuration(tot.unassignedMs)} tone={tot.unassignedMs > 3_600_000 ? "warn" : undefined} />
      </div>
      <Trend {...p} />
      <Section title={tr("insights.projectsCompared")}>
        <div className="ins-table-wrap">
          <table className="app-table ins-projects">
            <thead>
              <tr>
                <th>{tr("common.project")}</th>
                <th className="is-num">{tr("common.period")}</th>
                <th className="is-num">{tr("insights.total")}</th>
                <th className="is-num">{tr("insights.budget")}</th>
                <th>{tr("insights.usage")}</th>
                <th className="is-num">{tr("insights.unbilled2")}</th>
                <th className="is-num">{tr("common.tasks")}</th>
              </tr>
            </thead>
            <tbody>
              {/* Hunderte Projekte: nur der sichtbare Ausschnitt (scrollt mit der Auswertung) */}
              <Windowed count={rows.length} estimate={37} tableColumns={7} scrollRoot=".ins-body" render={(i) => {
                const { project, f, range } = rows[i]!;
                return (
                  <tr key={project.id} className="is-click" onClick={() => p.pickOf(`p:${project.id}`, project.name, p.segs.filter((x) => x.a.projectId === project.id))}>
                    <td>
                      <span className="ins-cell-project">
                        <ProjectIcon project={project} size={14} />
                        <span className="app-ellipsis">{project.name}</span>
                      </span>
                    </td>
                    <td className="is-num app-num">{range.ms ? fmtDuration(range.ms) : "–"}</td>
                    <td className="is-num app-num">{f.ms ? fmtDuration(f.ms) : "–"}</td>
                    <td className="is-num app-num">{f.budgetHours ? fmtDuration(f.budgetHours * 3_600_000) : f.budgetAmount ? fmtMoney(p.s, f.budgetAmount) : "–"}</td>
                    <td>
                      <span className="ins-used">
                        <Meter used={f.used} label={tr("insights.used", { name: project.name })} />
                        <span className="app-num app-secondary">{f.used === null ? "" : fmtUsed(f.used)}</span>
                      </span>
                    </td>
                    <td className="is-num app-num">{fmtMoney(p.s, f.openAmount)}</td>
                    <td className="is-num app-num">{f.openTasks}</td>
                  </tr>
                );
              }} />
            </tbody>
          </table>
        </div>
      </Section>
      <div className="ins-grid">
        <Distribution {...p} money />
        {p.reach === "people" && <Utilization s={s} from={p.from} to={p.to} now={now} segs={p.segs} pickOf={p.pickOf} />}
      </div>
    </>
  );
}

function Utilization({ s, from, to, now, segs, pickOf }: { s: State; from: Date; to: Date; now: Date; segs: Seg[]; pickOf: BodyProps["pickOf"] }) {
  const rows = useMemo(() => utilization(s, from, to, now).filter((u) => u.work || u.target), [s.work, s.activities, s.events, s.personalSetup, s.setup, s.people, s.projects, s.templates, s.company, s.mailboxes, from.getTime(), to.getTime(), now]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title={tr("insights.utilization")} aside={<span className="app-muted">{tr("insights.actualVsTargetBillable")}</span>}>
      <div className="ins-util">
        {rows.map((u) => {
          const pct = u.target ? u.work / u.target : null;
          const bill = u.work ? u.billable / u.work : 0;
          return (
            <button key={u.person.id} type="button" className="ins-util-row" onClick={() => pickOf(`u:${u.person.id}`, u.person.name, segs.filter((x) => x.a.userId === u.person.id))}>
              <span className="app-ellipsis">{u.person.name}</span>
              <span className="ins-util-bar" aria-label={`${u.person.name}: ${pct === null ? tr("insights.noTarget") : tr("insights.ofTarget", { round: Math.round(pct * 100) })}`}>
                <span className="ins-util-work" style={{ width: `${Math.min(100, (pct ?? 0) * 100)}%` }}>
                  <span className="ins-util-bill" style={{ width: `${bill * 100}%` }} />
                </span>
              </span>
              <span className="app-num app-secondary">{pct === null ? fmtDuration(u.work) : fmtPercent(pct)}</span>
              <span className="app-num app-muted">{fmtPercent(bill)}</span>
            </button>
          );
        })}
        {!rows.length && <span className="app-muted">{tr("insights.noWorkingTimeInThis2")}</span>}
      </div>
      <Legend items={[{ key: "w", label: tr("insights.workingTimeActualTarget"), color: "grey" }, { key: "b", label: tr("insights.ofWhichBillable"), color: "blue" }]} />
    </Section>
  );
}
