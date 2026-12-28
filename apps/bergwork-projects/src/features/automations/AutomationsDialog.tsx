// Popup „Automationen“ (Rückmeldung 20.11.: ein Fenster mit allen eigenen Automationen, ihren Auslösern und Zeiten): oben die geplanten Läufe von heute als Zeitleiste, links alle Automationen mit
// Auslöser, Herkunft, letztem Lauf und Schalter, rechts die Einzelheiten – Einstellungen, was sie darf und aufruft,
// fehlende Microsoft-Berechtigungen, Probelauf, Protokoll mit „Lauf rückgängig“, Code.

import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Bot, Building2, Check, ChevronLeft, Clock, Code2, Copy, FlaskConical, Play, Plus, RotateCw, Trash2, Undo2, User, Zap } from "../../ui/icons";
import { Btn, Checkbox, Dialog, Empty, IconBtn, Segments, Tag, useMobile, ProgressBar } from "../../ui/primitives";
import { useMenu } from "../../ui/menu";
import { SelectMenu } from "../../ui/menu";
import { Toggle } from "../onboarding/fields";
import { useAppState, mutate } from "../../store/store";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { copyText } from "../../ui/clipboard";
import { fmtDate, fmtRelative, hhmm } from "../../domain/dates";
import { hasRight } from "../../domain/onboarding";
import { projectTitle } from "../../domain/selectors";
import { allAutomations, haltsOf, approvalOf, approvedBySelf, backgroundWanted, mayEditAutomations, projectsOf, deleteAutomation, describeTrigger, isActive, needsApproval, nextRun, runsBetween, runsOf, setAutomationEnabled, setAutomationTrigger, setAutomationValues, setBackgroundPref, settingValues, triggerOf, type AutomationEntry, type AutomationRun, type AutomationScope } from "../../domain/automations";
import type { State } from "../../domain/types";
import type { DialogProps } from "../registry";
import { blankCode, builtins, readmeOf } from "./builtins";
import { ReadmeSection } from "./Readme";
import { aiGuide } from "./prompt";
import { SettingInput, TriggerEditor, ValueWaiting, contextText } from "./fields";
import { approveMine, approveValuesMine, mayApproveValues, valuesWaiting, decide, decideFiles, heldText, isPaused, resumeAutomation, missingFor, needsMyApproval, pumpAll, rerunFailed, runManually, runWithConsent, saveFromCode, schedulesHere, undoRun, usedOps, waitingOf } from "./engine";
import { heldGroups, laneOf, type MailCursor } from "../../domain/automation-backlog";
import { t } from "../../i18n";
import { platform } from "../../platform";
import "./automations.css";

type Filter = "all" | "personal" | "company" | "template" | "project" | "problems";

type Editing = { id?: string; code: string; readme: string; scope: AutomationScope; ownerId?: string; builtin?: string };

/** Herkunft in Worten: Unternehmen, Vorlage „X“, Projekt „Y“, persönlich */
export function scopeText(s: State, e: Pick<AutomationEntry, "scope" | "ownerId">): string {
  if (e.scope === "company") return t("common.company");
  if (e.scope === "template") return t("automations.fromTemplate", { name: s.templates.find((x) => x.id === e.ownerId)?.name ?? "" });
  if (e.scope === "project") {
    const p = s.projects.find((x) => x.id === e.ownerId);
    return `${t("automations.project")} ${p ? projectTitle(p, s) : ""}`.trim();
  }
  return t("automations.personal");
}

const cursorsOf = (s: State, id: string): MailCursor[] => Object.values(s.automationCursors ?? {}).filter((c) => c.automationId === id);
const problemOf = (s: State, e: AutomationEntry) => needsApproval(e) || missingFor(e.def).length > 0 || isPaused(e.def.id) || runsOf(s, e.def.id)[0]?.status === "error" || cursorsOf(s, e.def.id).some((c) => c.preview || c.status === "error");

export default function AutomationsDialog({ request, onClose }: DialogProps<{ type: "automations"; select?: string; create?: { scope: AutomationScope; ownerId?: string } }>) {
  const s = useAppState();
  const mobile = useMobile();
  const entries = allAutomations(s);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string | null>(request.select ?? (mobile ? null : entries[0]?.def.id ?? null));
  const [editing, setEditing] = useState<Editing | null>(request.create ? { code: blankCode(), readme: "", scope: request.create.scope, ownerId: request.create.ownerId } : null);
  const menu = useMenu();
  const canCompany = hasRight(s, "editTemplates");
  const shown = entries.filter((e) => (filter === "all" ? true : filter === "problems" ? problemOf(s, e) : e.scope === filter));
  const current = entries.find((e) => e.def.id === selected);

  const create = (anchor: HTMLElement) =>
    menu.openBelow(anchor, [
      ...builtins().map((b) => ({ label: b.name, icon: <Zap size={16} />, onSelect: () => setEditing({ code: b.code(), readme: b.readme(), scope: "personal", builtin: b.key }) })),
      "divider" as const,
      { label: t("automations.newBlank"), icon: <Code2 size={16} />, onSelect: () => setEditing({ code: blankCode(), readme: "", scope: "personal" }) },
      { label: t("automations.copyGuide"), icon: <Bot size={16} />, onSelect: () => copyText(aiGuide(), t("automations.guideCopied")) },
    ]);

  const list = (
    <div className="auto-list" role="list">
      {shown.length === 0 && <Empty icon={<Zap size={20} />}>{entries.length ? t("automations.nothingHere") : t("automations.empty")}</Empty>}
      {shown.map((e) => (
        <Row key={e.def.id} s={s} entry={e} on={e.def.id === selected && !editing} onSelect={() => (setSelected(e.def.id), setEditing(null))} />
      ))}
    </div>
  );

  const detail = editing ? (
    <Editor
      key={editing.id ?? "new"}
      initial={editing}
      canCompany={canCompany}
      onCancel={() => setEditing(null)}
      onSaved={(id) => {
        setEditing(null);
        setSelected(id);
      }}
    />
  ) : current ? (
    <Detail key={current.def.id} s={s} entry={current} onEdit={() => setEditing({ id: current.def.id, code: current.def.code, readme: readmeOf(current.def), scope: current.scope, ownerId: current.ownerId, builtin: current.def.builtin })} onDeleted={() => setSelected(null)} />
  ) : (
    !mobile && <Empty icon={<Zap size={20} />}>{t("automations.pick")}</Empty>
  );

  return (
    <Dialog
      title={t("automations.title")}
      icon={<Zap size={18} />}
      onClose={onClose}
      width={1040}
      className="auto-dialog"
      footer={
        <>
          {!mobile && (
            <Btn variant="ghost" icon={<Bot size={14} />} tip={t("automations.copyGuideHint")} onClick={() => copyText(aiGuide(), t("automations.guideCopied"))}>
              {t("automations.copyGuide")}
            </Btn>
          )}
          {!mobile && platform.background && <BackgroundSwitches s={s} />}
          <span className="auto-foot-space" />
          <Btn variant="primary" icon={<Plus size={14} />} onClick={(e) => create(e.currentTarget)}>
            {t("automations.new")}
          </Btn>
        </>
      }
    >
      {menu.element}
      <Timeline s={s} entries={entries} onSelect={(id) => (setSelected(id), setEditing(null))} />
      <div className="auto-filter">
        <Segments
          label={t("automations.filter")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: t("automations.filterAll", { count: entries.length }) },
            { value: "personal", label: t("automations.personal") },
            { value: "company", label: t("common.company") },
            ...(entries.some((e) => e.scope === "template") ? [{ value: "template" as const, label: t("automations.filterTemplates") }] : []),
            ...(entries.some((e) => e.scope === "project") ? [{ value: "project" as const, label: t("automations.filterProjects") }] : []),
            { value: "problems", label: t("automations.filterProblems") },
          ]}
        />
      </div>
      <div className={`auto-panes${mobile ? " is-mobile" : ""}`}>
        {(!mobile || (!current && !editing)) && list}
        {(!mobile || current || editing) && (
          <section className="auto-detail" key={editing ? "editor" : (current?.def.id ?? "none")}>
            {mobile && (current || editing) && (
              <Btn variant="ghost" icon={<ChevronLeft size={14} />} onClick={() => (setSelected(null), setEditing(null))}>
                {t("automations.title")}
              </Btn>
            )}
            {detail}
          </section>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Zeitleiste (heute)

const DAY_FROM = 6;
const DAY_TO = 20;

function Timeline({ s, entries, onSelect }: { s: State; entries: AutomationEntry[]; onSelect: (id: string) => void }) {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0);
  const to = new Date(from.getTime() + 86_400_000);
  const marks = useMemo(() => {
    const out: { id: string; name: string; at: Date; here: boolean }[] = [];
    for (const e of entries) {
      const tr = triggerOf(e.def);
      if (!("schedule" in tr) || !isActive(e)) continue;
      for (const at of runsBetween(tr.schedule, from, to, 48)) out.push({ id: e.def.id, name: e.def.manifest.name, at, here: schedulesHere(s, e) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, from.getTime()]);
  // sichtbarer Bereich: 6–20 Uhr, erweitert, wenn Läufe davor oder danach liegen
  const hours = marks.map((m) => m.at.getHours() + m.at.getMinutes() / 60);
  const lo = Math.min(DAY_FROM, ...hours.map(Math.floor));
  const hi = Math.max(DAY_TO, ...hours.map((h) => Math.ceil(h + 0.01)));
  const pos = (h: number) => `${((h - lo) / (hi - lo)) * 100}%`;
  const nowH = now.getHours() + now.getMinutes() / 60;
  const next = entries
    .filter((e) => isActive(e) && "schedule" in triggerOf(e.def))
    .map((e) => ({ e, at: nextRun((triggerOf(e.def) as { schedule: string }).schedule, now) }))
    .filter((x): x is { e: AutomationEntry; at: Date } => !!x.at)
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  return (
    <div className="auto-timeline" aria-label={t("automations.today")}>
      <div className="auto-timeline-head">
        <span className="auto-timeline-title">
          <Clock size={14} /> {t("automations.today")}
        </span>
        <span className="app-muted">{next ? t("automations.nextRun", { name: next.e.def.manifest.name, when: fmtRelative(next.at.toISOString(), now) }) : t("automations.noSchedules")}</span>
      </div>
      <div className="auto-track">
        {Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => (
          <span key={h} className="auto-hour" style={{ left: pos(h) }}>
            {(h - lo) % 2 === 0 && <span>{String(h).padStart(2, "0")}</span>}
          </span>
        ))}
        {nowH >= lo && nowH <= hi && <span className="auto-now" style={{ left: pos(nowH) }} data-tip={t("automations.now")} />}
        {marks.map((m, i) => (
          <button
            key={`${m.id}-${i}`}
            type="button"
            className={`auto-mark${m.at < now ? " is-past" : ""}${m.here ? "" : " is-elsewhere"}`}
            style={{ left: pos(m.at.getHours() + m.at.getMinutes() / 60) }}
            data-tip={`${hhmm(m.at)} · ${m.name}${m.here ? "" : ` · ${t("automations.otherDevice")}`}`}
            aria-label={`${hhmm(m.at)} ${m.name}`}
            onClick={() => onSelect(m.id)}
          />
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Liste

function statusOf(s: State, e: AutomationEntry): { tone: "ok" | "warn" | "error" | "off"; text: string } {
  if (!e.def.enabled) return { tone: "off", text: t("automations.off") };
  if (needsApproval(e)) return { tone: "warn", text: t("automations.needsApprovalShort") };
  const why = waitingOf(s, e);
  if (why === "changed") return { tone: "warn", text: t("automations.waitingChanged") };
  if (why === "gone") return { tone: "error", text: t("automations.waitingGone", { name: approvalOf(s, e.def, e)?.name ?? "—" }) };
  if (why === "mine") return { tone: "warn", text: t("automations.waitingMine") };
  if (why === "project") return { tone: "warn", text: t("automations.waitingProject") };
  const missing = missingFor(e.def);
  if (missing.length) return { tone: "warn", text: t("automations.missingShort", { scopes: missing.join(", ") }) };
  if (isPaused(e.def.id)) return { tone: "error", text: t("automations.pausedShort") };
  const cursors = cursorsOf(s, e.def.id);
  const waiting = cursors.find((c) => c.preview);
  if (waiting) return { tone: "warn", text: t("automations.waitingShort", { count: waiting.preview!.count }) };
  const running = cursors.find((c) => c.status === "running" && c.progress);
  if (running) return { tone: "ok", text: t("automations.catchingUpShort", { done: running.progress!.done, total: running.progress!.total }) };
  const last = runsOf(s, e.def.id).find((r) => r.status !== "preview");
  if (!last) return { tone: "ok", text: t("automations.neverRan") };
  return last.status === "error" ? { tone: "error", text: t("automations.lastFailed", { when: fmtRelative(last.at) }) } : { tone: "ok", text: t("automations.lastRan", { when: fmtRelative(last.at) }) };
}

function Row({ s, entry, on, onSelect }: { s: State; entry: AutomationEntry; on: boolean; onSelect: () => void }) {
  const st = statusOf(s, entry);
  const tr = triggerOf(entry.def);
  const next = "schedule" in tr && isActive(entry) ? nextRun(tr.schedule, new Date()) : null;
  const canToggle = mayEditAutomations(s, entry.scope, entry.ownerId);
  return (
    <div className={`auto-row${on ? " is-on" : ""}`} role="listitem">
      <button type="button" className="auto-row-main" onClick={onSelect} aria-current={on || undefined}>
        <span className={`auto-dot is-${st.tone}`} />
        <span className="auto-row-text">
          <span className="auto-row-name app-ellipsis">{entry.def.manifest.name}</span>
          <span className="auto-row-trigger app-ellipsis">
            {describeTrigger(tr)}
            {next ? ` · ${t("automations.nextShort", { when: fmtRelative(next.toISOString()) })}` : ""}
          </span>
          <span className="auto-row-meta app-ellipsis">
            {entry.scope === "personal" ? <User size={12} /> : <Building2 size={12} />} {scopeText(s, entry)} · {st.text}
          </span>
        </span>
      </button>
      <Toggle label={t("automations.enabled")} on={entry.def.enabled} disabled={!canToggle} tip={canToggle ? undefined : entry.scope === "project" ? t("automations.toggleProjectRightTip") : t("automations.toggleRightTip")} onChange={(v) => mutate(v ? t("automations.switchedOn", { name: entry.def.manifest.name }) : t("automations.switchedOff", { name: entry.def.manifest.name }), (d) => setAutomationEnabled(d, entry.def.id, v))} />
    </div>
  );
}

// ---------------------------------------------------------------- Einzelheiten

type Target = { kind: "project"; id: string } | undefined;

/** Wo und mit wessen Konto sie läuft (B1): persönlich hier; geteilt bei der freigebenden Person, Mails je Postfach */
function whereText(s: State, entry: AutomationEntry, approver: string): string {
  const tr = triggerOf(entry.def);
  if ("manual" in tr) return t("automations.whereManual");
  if (entry.scope === "personal") return "schedule" in tr ? t("automations.whereThisDevice") : t("automations.whereEvent");
  if ("event" in tr && tr.event.startsWith("mail.")) return t("automations.whereMailboxes");
  return schedulesHere(s, entry) || approvedBySelf(s, entry.def) ? t("automations.whereMyDevices") : t("automations.whereApprover", { name: approver });
}

function Detail({ s, entry, onEdit, onDeleted }: { s: State; entry: AutomationEntry; onEdit: () => void; onDeleted: () => void }) {
  const { def, scope } = entry;
  const tr = triggerOf(def);
  const approval = scope === "personal" ? null : approvalOf(s, def, entry);
  const [editTrigger, setEditTrigger] = useState(false);
  const needsProject = scope === "template" || scope === "project" || ("event" in tr && tr.event === "project.created") || ("manual" in tr && tr.manual === "project");
  const projects = scope === "personal" ? s.projects.filter((p) => !p.archived) : projectsOf(s, entry);
  const [projectId, setProjectId] = useState<string | undefined>(projects[0]?.id);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<AutomationRun | null>(null);
  const runs = runsOf(s, def.id).filter((r) => r.status !== "preview");
  const missing = missingFor(def);
  const used = usedOps(def.code);
  const values = settingValues(def);
  const waiting = valuesWaiting(s, entry, null);
  const readme = readmeOf(def);
  const canEdit = mayEditAutomations(s, scope, entry.ownerId);
  const next = "schedule" in tr ? nextRun(tr.schedule, new Date()) : null;
  const target: Target = needsProject && projectId ? { kind: "project", id: projectId } : undefined;

  const why = waitingOf(s, entry);
  const go = async (asPreview: boolean) => {
    setBusy(true);
    try {
      // von Hand mit meinem Konto: ohne eigene Freigabe erst die Rückfrage (Unternehmen/Vorlage) bzw. „Für mich freigeben“
      const run = asPreview ? await runManually(def.id, target, { preview: true }) : await new Promise<AutomationRun | null>((done) => runWithConsent(def.id, target, done));
      if (asPreview) setPreview(run);
      // Fehler und Änderungen meldet die Engine selbst (Hinweis mit „Ansehen“ bzw. „Lauf rückgängig“)
      else if (run?.status === "ok" && !run.undo?.length) toast(t("automations.ranNoChanges", { name: def.manifest.name }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auto-detail-body">
      <header className="auto-detail-head">
        <div>
          <h3>{def.manifest.name}</h3>
          {def.manifest.description && <p className="app-muted">{def.manifest.description}</p>}
        </div>
        <Tag color={scope === "personal" ? "default" : "blue"}>{scopeText(s, entry)}</Tag>
      </header>

      {(needsApproval(entry) || why === "changed" || why === "gone") && (
        <Notice tone={why === "gone" ? "error" : "warn"} icon={<AlertTriangle size={14} />} text={why === "changed" ? t("automations.changedNotice") : why === "gone" ? t("automations.goneNotice", { name: approval?.name ?? "—" }) : t("automations.needsApproval")}>
          {canEdit && (
            <Btn variant="ghost" icon={<Check size={14} />} onClick={() => void saveFromCode({ id: def.id, code: def.code, scope, ownerId: entry.ownerId, enabled: def.enabled })}>
              {t("automations.approve")}
            </Btn>
          )}
        </Notice>
      )}
      {!needsApproval(entry) && why !== "changed" && why !== "gone" && needsMyApproval(def.id) && (
        <Notice tone="warn" icon={<AlertTriangle size={14} />} text={t("automations.mineNotice")}>
          <Btn variant="ghost" icon={<Check size={14} />} onClick={() => approveMine(def.id)}>
            {t("automations.approveForMe")}
          </Btn>
        </Notice>
      )}
      {missing.length > 0 && (
        <Notice tone="warn" icon={<AlertTriangle size={14} />} text={t("automations.missingPermissions", { scopes: missing.join(", ") })}>
          <Btn variant="ghost" onClick={() => openDialog({ type: "full-access" })}>
            {t("automations.linkForIt")}
          </Btn>
        </Notice>
      )}
      {why === "project" && <Notice tone="warn" icon={<AlertTriangle size={14} />} text={t("automations.projectNotice")} />}
      {isPaused(def.id) && (
        <Notice tone="error" icon={<AlertTriangle size={14} />} text={[t("automations.pausedHint", { count: haltsOf(s, def)[0]?.count ?? 0 }), haltsOf(s, def)[0]?.error].filter(Boolean).join(" ")}>
          <Btn variant="ghost" onClick={() => resumeAutomation(def.id)}>
            {t("automations.resume")}
          </Btn>
        </Notice>
      )}
      {cursorsOf(s, def.id).map((c) => (
        <CatchUp key={c.mailboxId} s={s} cursor={c} />
      ))}
      {heldGroups(s)
        .filter((g) => g.automationId === def.id)
        .map((g) => (
          <HeldFiles key={g.group} s={s} group={g} />
        ))}

      {readme && <ReadmeSection text={readme} />}

      <dl className="auto-facts">
        <dt>{t("automations.trigger")}</dt>
        <dd>
          {describeTrigger(tr)}
          {next && <span className="app-muted"> · {t("automations.nextAt", { when: `${fmtRelative(next.toISOString())} (${hhmm(next)})` })}</span>}
          {def.trigger && <span className="app-muted"> · {t("automations.triggerChanged")}</span>}
          {canEdit && !editTrigger && (
            <Btn variant="ghost" onClick={() => setEditTrigger(true)}>
              {t("automations.triggerEdit")}
            </Btn>
          )}
        </dd>
        <dt>{t("automations.runsWhere")}</dt>
        <dd>{whereText(s, entry, approval?.name ?? "—")}</dd>
        {approval && (
          <>
            <dt>{t("automations.approvedLabel")}</dt>
            <dd>{t(approval.former ? "automations.approvedByFormer" : "automations.approvedBy", { name: approval.name, date: fmtDate(approval.at, { year: true }) })}</dd>
          </>
        )}
        {scope !== "personal" && (
          <>
            <dt>{t("automations.reach")}</dt>
            <dd>{t("automations.reachCount", { count: projectsOf(s, entry).length })}</dd>
          </>
        )}
        <dt>{t("automations.mayCall")}</dt>
        <dd>{def.manifest.permissions ? def.manifest.permissions.map((a) => <code key={a}>{a}</code>) : <span className="auto-warn-text">{t("automations.mayCallAll")}</span>}</dd>
        {(def.manifest.id || def.manifest.version || def.manifest.publisher) && (
          <>
            <dt>{t("automations.package")}</dt>
            <dd className="app-muted">{[def.manifest.id, def.manifest.version, def.manifest.publisher].filter(Boolean).join(" · ")}</dd>
          </>
        )}
        <dt>{t("automations.calls")}</dt>
        <dd>{used.length ? used.map((a) => <code key={a}>{a}</code>) : "—"}</dd>
      </dl>

      {editTrigger && (
        <TriggerEditor
          s={s}
          manifest={def.manifest}
          current={tr}
          overridden={!!def.trigger}
          onCancel={() => setEditTrigger(false)}
          onReset={() => {
            mutate(t("automations.triggerSaved", { name: def.manifest.name }), (d) => void setAutomationTrigger(d, def.id, null));
            setEditTrigger(false);
          }}
          onSave={(next) => {
            mutate(t("automations.triggerSaved", { name: def.manifest.name }), (d) => void setAutomationTrigger(d, def.id, next));
            setEditTrigger(false);
          }}
        />
      )}

      {Object.keys(def.manifest.settings ?? {}).length > 0 && (
        <div className="auto-settings">
          <h4>{t("automations.settings")}</h4>
          {Object.entries(def.manifest.settings!).map(([key, setting]) => (
            <label key={key} className="auto-setting">
              <span className="auto-setting-label">{setting.label ?? key}</span>
              {setting.type === "boolean" ? (
                <Toggle label={setting.label ?? key} on={!!values[key]} disabled={!canEdit} onChange={(v) => mutate(t("automations.settingChanged", { name: def.manifest.name }), (d) => setAutomationValues(d, def.id, { ...def.values, [key]: v }))} />
              ) : (
                <SettingInput s={s} name={key} setting={setting} value={values[key]} disabled={!canEdit} context={contextText(s, setting, { scope, projectId: scope === "project" ? entry.ownerId : null, trigger: tr })} onChange={(v) => v !== values[key] && mutate(t("automations.settingChanged", { name: def.manifest.name }), (d) => setAutomationValues(d, def.id, { ...def.values, [key]: v }))} />
              )}
              {waiting.keys.includes(key) && <ValueWaiting s={s} setting={setting} approved={waiting.approved[key]} onApprove={mayApproveValues(s, entry) ? () => approveValuesMine(def.id) : undefined} />}
              {setting.help && <span className="auto-setting-help">{setting.help}</span>}
            </label>
          ))}
        </div>
      )}

      <div className="auto-actions">
        {needsProject && (
          <SelectMenu label={t("common.project")} value={projectId} onChange={setProjectId} options={projects.map((p) => ({ value: p.id, label: projectTitle(p, s) }))} placeholder={t("common.project")} />
        )}
        <Btn icon={<FlaskConical size={14} />} disabled={busy} tip={t("automations.previewHint")} onClick={() => void go(true)}>
          {t("automations.preview")}
        </Btn>
        <Btn icon={<Play size={14} />} disabled={busy || needsApproval(entry)} tip={needsApproval(entry) ? t("automations.notApproved") : undefined} onClick={() => void go(false)}>
          {t("automations.runNow")}
        </Btn>
        <span className="auto-foot-space" />
        {canEdit && (
          <>
            <IconBtn label={t("automations.editCode")} icon={<Code2 size={16} />} onClick={onEdit} />
            <IconBtn
              label={t("common.delete")}
              icon={<Trash2 size={16} />}
              onClick={() =>
                confirmAction(t("automations.deleteTitle", { name: def.manifest.name }), t("common.delete"), () => {
                  mutate(t("automations.deleted", { name: def.manifest.name }), (d) => deleteAutomation(d, def.id));
                  onDeleted();
                }, { danger: true, body: scope !== "personal" ? t("automations.deleteCompanyBody") : undefined })
              }
            />
          </>
        )}
      </div>

      {preview && (
        <div className="auto-preview">
          <h4>
            {t("automations.previewResult")}
            <IconBtn small label={t("common.close")} icon={<Check size={14} />} onClick={() => setPreview(null)} />
          </h4>
          <RunBody run={preview} />
        </div>
      )}

      <div className="auto-runs">
        <h4>{t("automations.log")}</h4>
        {runs.length === 0 && <p className="app-muted">{t("automations.noRuns")}</p>}
        {runs.slice(0, 30).map((r) => (
          <RunRow key={r.id} run={r} />
        ))}
      </div>

      <details className="auto-code">
        <summary>{t("automations.code")}</summary>
        <pre>{def.code}</pre>
      </details>
    </div>
  );
}

function Notice({ tone, icon, text, children }: { tone: "warn" | "error"; icon: ReactNode; text: string; children?: ReactNode }) {
  return (
    <div className={`auto-notice is-${tone}`}>
      {icon}
      <span>{text}</span>
      {children}
    </div>
  );
}

const TRIGGER_LABEL = (r: AutomationRun) => (r.trigger === "schedule" ? t("automations.byScheduleShort") : r.trigger === "manual" ? t("automations.byHandShort") : r.trigger === "preview" ? t("automations.preview") : r.trigger === "skip" ? t("automations.skippedShort") : t(`automations.event.${r.trigger}` as "automations.event.project.created"));

// ---------------------------------------------------------------- Nachholen: Fortschritt und Lawinenschutz

const day = (iso: string) => fmtDate(iso);

/** Nach Neustart/Urlaub nachgeholte Dateien über der Lawinengrenze: welche, und alle nachholen oder überspringen */
function HeldFiles({ s, group }: { s: State; group: ReturnType<typeof heldGroups>[number] }) {
  const names = group.targets.slice(0, 30).map((id) => s.files.find((f) => f.id === id)?.name ?? s.projects.find((p) => p.id === id)?.name ?? s.tasks.find((x) => x.id === id)?.title ?? s.mails.find((m) => m.id === id)?.subject ?? id);
  return (
    <div className="auto-catchup is-waiting" role="group" aria-label={t("automations.waitingTitle")}>
      <div className="auto-catchup-head">
        <AlertTriangle size={14} />
        <strong>{heldText(group)}</strong>
      </div>
      <ul className="auto-catchup-list auto-held-list">
        {names.map((n, i) => (
          <li key={`${n}-${i}`} className="app-ellipsis">{n}</li>
        ))}
        {group.count > names.length && <li className="app-muted">…</li>}
      </ul>
      <div className="auto-actions">
        <Btn variant="primary" onClick={() => decideFiles(group.group, "all")}>{t("automations.runAllFiles", { count: group.count })}</Btn>
        <Btn variant="ghost" onClick={() => decideFiles(group.group, "skip")}>{t("automations.skip")}</Btn>
      </div>
    </div>
  );
}

function CatchUp({ s, cursor }: { s: State; cursor: MailCursor }) {
  const [from, setFrom] = useState(() => (cursor.preview?.newest ?? new Date().toISOString()).slice(0, 10));
  const lane = laneOf(cursor.mailboxId);
  const box = s.mailboxes.find((m) => m.id === lane.mailboxId);
  const where = [box ? (box.kind === "personal" ? t("automations.ownMailbox") : box.address) : "", lane.sent ? t("common.sent") : ""].filter(Boolean).join(" · ");
  if (cursor.preview) {
    const p = cursor.preview;
    return (
      <div className="auto-catchup is-waiting" role="group" aria-label={t("automations.waitingTitle")}>
        <div className="auto-catchup-head">
          <AlertTriangle size={14} />
          <strong>{t("automations.wouldRun", { count: p.count, more: p.more ? "+" : "" })}</strong>
        </div>
        <p className="app-muted">{t("automations.wouldRunHint", { from: day(p.oldest), to: day(p.newest), where })}</p>
        {p.subjects.length > 0 && (
          <ul className="auto-catchup-list">
            {p.subjects.map((x, i) => (
              <li key={i} className="app-ellipsis">{x || t("common.noSubject")}</li>
            ))}
          </ul>
        )}
        <div className="auto-actions">
          <Btn variant="primary" onClick={() => decide(cursor.automationId, cursor.mailboxId, "all")}>
            {t("automations.runAll", { count: p.count })}
          </Btn>
          <span className="auto-catchup-from">
            <input type="date" className="app-input" aria-label={t("automations.onlyFrom")} value={from} min={p.oldest.slice(0, 10)} max={p.newest.slice(0, 10)} onChange={(e) => setFrom(e.target.value)} />
            <Btn onClick={() => decide(cursor.automationId, cursor.mailboxId, "from", new Date(`${from}T00:00:00`).toISOString())}>{t("automations.onlyFrom")}</Btn>
          </span>
          <Btn variant="ghost" onClick={() => confirmAction(t("automations.skipTitle", { count: p.count }), t("automations.skip"), () => decide(cursor.automationId, cursor.mailboxId, "skip"), { body: t("automations.skipBody") })}>
            {t("automations.skip")}
          </Btn>
        </div>
      </div>
    );
  }
  if (cursor.status === "running" && cursor.progress) {
    const pr = cursor.progress;
    return (
      <div className="auto-catchup">
        <div className="auto-catchup-head">
          <span>{t("automations.catchingUp", { done: pr.done, total: pr.total, more: pr.more ? "+" : "" })}</span>
          <span className="app-muted">{where}</span>
        </div>
        <ProgressBar percent={pr.total ? Math.round((pr.done / pr.total) * 100) : null} />
      </div>
    );
  }
  if (cursor.status === "error") {
    return (
      <Notice tone="error" icon={<AlertTriangle size={14} />} text={t("automations.catchUpError", { error: cursor.error ?? "" })}>
        <Btn variant="ghost" onClick={() => pumpAll()}>{t("automations.retryNow")}</Btn>
      </Notice>
    );
  }
  return null;
}

function RunRow({ run }: { run: AutomationRun }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`auto-run is-${run.status}${run.undoneAt ? " is-undone" : ""}`}>
      <button type="button" className="auto-run-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`auto-dot is-${run.status === "error" ? "error" : "ok"}`} />
        <span className="auto-run-when">{fmtRelative(run.at)}</span>
        <span className="auto-run-what app-ellipsis">
          {TRIGGER_LABEL(run)}
          {run.subject ? ` · ${run.subject}` : ""}
        </span>
        <span className="auto-run-sum">{run.status === "error" ? t("automations.failed") : run.undoneAt ? t("automations.undone") : t("automations.changes", { count: run.undo?.length ?? 0 })}</span>
      </button>
      {open && (
        <>
          <RunBody run={run} />
          {run.undo?.length && !run.undoneAt ? (
            <Btn variant="ghost" icon={<Undo2 size={14} />} onClick={() => undoRun(run.id)}>
              {t("automations.undoRun")}
            </Btn>
          ) : null}
          {run.status === "error" && !run.undoneAt ? (
            <Btn variant="ghost" icon={<RotateCw size={14} />} disabled={!!run.retriedBy} onClick={() => void rerunFailed(run.id)}>
              {run.retriedBy ? t("automations.rerunDone") : t("automations.rerun")}
            </Btn>
          ) : null}
        </>
      )}
    </div>
  );
}

function RunBody({ run }: { run: AutomationRun }) {
  return (
    <div className="auto-run-body">
      {run.error && <p className="auto-run-error">{run.error}</p>}
      {run.calls.length > 0 && (
        <ol className="auto-calls">
          {run.calls.map((c, i) => (
            <li key={i} className={c.ok ? undefined : "is-error"}>
              <code>{c.op}</code> {c.ok ? (c.label ?? t("automations.readOnlyCall")) : c.error}
            </li>
          ))}
        </ol>
      )}
      {run.logs.length > 0 && <pre className="auto-logs">{run.logs.join("\n")}</pre>}
      {!run.error && !run.calls.length && !run.logs.length && <p className="app-muted">{t("automations.nothingDone")}</p>}
      <p className="app-muted auto-run-ms">{t("automations.duration", { ms: run.ms })}</p>
    </div>
  );
}

// ---------------------------------------------------------------- Code bearbeiten / neu

function Editor({ initial, canCompany, onCancel, onSaved }: { initial: Editing; canCompany: boolean; onCancel: () => void; onSaved: (id: string) => void }) {
  const s = useAppState();
  const [code, setCode] = useState(initial.code);
  const [readme, setReadme] = useState(initial.readme);
  const [tab, setTab] = useState<"code" | "readme">("code");
  const [scope, setScope] = useState<AutomationScope>(initial.scope);
  const [ownerId, setOwnerId] = useState<string | undefined>(initial.ownerId);
  const templates = s.templates.filter(() => canCompany);
  const projects = s.projects.filter((p) => !p.archived && mayEditAutomations(s, "project", p.id));
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = await saveFromCode({ id: initial.id, code, scope, ownerId: scope === "template" || scope === "project" ? ownerId : undefined, enabled: true, builtin: initial.builtin, readme });
    setBusy(false);
    if ("problems" in r) return setProblems(r.problems);
    toast(t("automations.saved", { name: r.def.manifest.name }));
    onSaved(r.def.id);
  };
  return (
    <div className="auto-detail-body auto-editor">
      <header className="auto-detail-head">
        <h3>{initial.id ? t("automations.editCode") : t("automations.new")}</h3>
        <IconBtn label={t("automations.copyCode")} icon={<Copy size={16} />} onClick={() => copyText(code, t("automations.codeCopied"))} />
      </header>
      {!initial.id && (
        <Segments
          label={t("automations.scope")}
          value={scope}
          onChange={(v) => (setScope(v), setOwnerId(v === initial.scope ? initial.ownerId : undefined))}
          options={[
            { value: "personal", label: t("automations.personal"), tip: t("automations.personalHint") },
            ...(canCompany ? [{ value: "company" as const, label: t("common.company"), tip: t("automations.companyHint") }] : []),
            ...(templates.length ? [{ value: "template" as const, label: t("automations.template"), tip: t("automations.templateHint") }] : []),
            ...(projects.length ? [{ value: "project" as const, label: t("automations.project"), tip: t("automations.projectHint") }] : []),
          ]}
        />
      )}
      {!initial.id && scope === "template" && <SelectMenu label={t("automations.template")} value={ownerId} onChange={setOwnerId} options={templates.map((x) => ({ value: x.id, label: x.name }))} placeholder={t("automations.template")} />}
      {!initial.id && scope === "project" && <SelectMenu label={t("automations.project")} value={ownerId} onChange={setOwnerId} options={projects.map((p) => ({ value: p.id, label: projectTitle(p, s) }))} placeholder={t("automations.project")} />}
      {/* Aufbau des Codes und der README nur als Tooltip (AI-Slop-Regel, docs/AI-SLOP.md); die Vorlagen und „Anleitung für KI“ zeigen ihn */}
      <Segments
        label={t("automations.code")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "code", label: t("automations.code"), tip: t("automations.editorHint") },
          { value: "readme", label: t("automations.readme"), tip: t("automations.readmeTip") },
        ]}
      />
      {tab === "readme" && (
        <textarea className="auto-textarea is-readme" value={readme} onChange={(e) => setReadme(e.target.value)} aria-label={t("automations.readme")} onKeyDown={(e) => {
          if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }} />
      )}
      {tab === "code" && <textarea className="auto-textarea" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} aria-label={t("automations.code")} onKeyDown={(e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const el = e.currentTarget;
          const { selectionStart: a, selectionEnd: b } = el;
          setCode(code.slice(0, a) + "  " + code.slice(b));
          requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
        }
        if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void save();
        }
      }} />}
      {problems.length > 0 && (
        <ul className="auto-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="auto-actions">
        <span className="auto-foot-space" />
        <Btn variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Btn>
        <Btn variant="primary" disabled={busy} onClick={() => save()}>
          {scope !== "personal" ? t("automations.saveApprove") : t("common.save")}
        </Btn>
      </div>
    </div>
  );
}

/** Hintergrundbetrieb auf diesem Gerät (src-tauri/src/background.rs): Infobereich und Autostart wie OneDrive */
function BackgroundSwitches({ s }: { s: State }) {
  const w = backgroundWanted(s);
  const pref = s.automationBackground ?? {};
  const set = (patch: { keep?: boolean; autostart?: boolean }, label: string) => mutate(label, (d) => setBackgroundPref(d, patch));
  return (
    <span className="auto-bg" data-tip={w.needed ? t("automations.bgHint") : t("automations.bgNotNeeded")}>
      <label className="auto-bg-item">
        <Checkbox label={t("automations.bgKeep")} checked={pref.keep !== false} disabled={!w.needed} onChange={(v) => set({ keep: v }, t("automations.bgKeep"))} />
        {t("automations.bgKeep")}
      </label>
      {/* „Mit Windows starten“ steht seit #249 in den persönlichen Einstellungen (Geräte), unabhängig von Automationen */}
    </span>
  );
}
