// ⚡ oben rechts wie die Übertragungsliste (Rückmeldung 21.11.2026: oben rechts zeigen, wenn gerade eine Automation
// läuft, wie bei den Downloads): Ring, solange eine Automation läuft (beim Nachholen mit
// Fortschritt), Punkt bei Hinweisen; Klick öffnet ein kompaktes Menü – läuft gerade (Abbrechen), wartet auf dich
// (Rückfrage, angehalten), zuletzt (Ergebnis, Rückgängig), unten „Alle Automationen …“ (großes Popup).
// Nachgeladen (nicht im Startpfad); bis dahin zeigt die Titelleiste dasselbe Symbol ohne Ring.

import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Pause, Play, Undo2, Zap } from "../ui/icons";
import { usePopover } from "../ui/popover";
import { useStateOf } from "../store/store";
import { openDialog } from "../store/ui";
import { useActivity, type LiveRun } from "../store/automation-activity";
import { fmtRelative } from "../domain/dates";
import { allAutomations, approvalOf, type AutomationEntry, type AutomationRun } from "../domain/automations";
import type { State } from "../domain/types";
import { heldGroups, type MailCursor } from "../domain/automation-backlog";
import { abortRun, approveMine, decide, decideFiles, heldText, pauseCatchUp, resumeCatchUp, undoRun, waitingOf } from "../features/automations/engine";
import { PopupHead } from "../ui/primitives";
import { DiscloseName, TransferBar, rowToggle, useDetailsModule } from "./Transfers";
import { t } from "../i18n";
import "../i18n/automations";
import "./transfers.css";
import "./automations-menu.css";

const show = (id?: string) => openDialog({ type: "automations", ...(id ? { select: id } : {}) });

function LiveRow({ x }: { x: LiveRun }) {
  const value = x.progress && x.progress.total ? Math.min(1, x.progress.done / x.progress.total) : null;
  // aufklappbar wie die Aktivitäten (shell/ActivityDetails.tsx): worum, zuletzt getan, seit wann; aufgeklappt je Sekunde
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open]);
  const mod = useDetailsModule(open);
  const toggle = () => setOpen((o) => !o);
  return (
    <li className={`tr-row is-running${open ? " is-open" : ""}`}>
      <Zap size={16} className="tr-icon" aria-hidden />
      <div className="tr-main" onClick={rowToggle(toggle)}>
        <DiscloseName name={x.name} open={open} onToggle={toggle} />
        <TransferBar value={value} />
        <span className="tr-status">
          {x.progress ? t("automations.catchingUp", { done: x.progress.done, total: x.progress.total, more: "" }) : [x.subject, t("automations.runningSince", { when: fmtRelative(new Date(x.startedAt).toISOString()) })].filter(Boolean).join(" · ")}
        </span>
        {open && mod && <mod.LiveRunDetails x={x} now={now} />}
      </div>
      <button
        type="button"
        className="app-btn is-ghost"
        onClick={() => {
          if (x.kind === "run") abortRun(x.id);
          else {
            const [automationId, mailboxId] = x.id.slice(8).split("|") as [string, string];
            pauseCatchUp(automationId, mailboxId);
          }
        }}
      >
        {x.kind === "run" ? t("automations.abort") : t("automations.pause")}
      </button>
    </li>
  );
}

function WaitingRow({ c, name }: { c: MailCursor; name: string }) {
  return (
    <li className="tr-row">
      {c.paused ? <Pause size={16} className="tr-icon" aria-hidden /> : <AlertCircle size={16} className="tr-icon auto-warn-icon" aria-hidden />}
      <div className="tr-main">
        <span className="tr-name app-ellipsis">{name}</span>
        <span className="tr-status">{c.preview ? t("automations.wouldRun", { count: c.preview.count, more: c.preview.more ? "+" : "" }) : t("automations.pausedCatchUp")}</span>
        <span className="tr-actions">
          {c.preview ? (
            <>
              <button type="button" className="app-btn is-ghost" onClick={() => decide(c.automationId, c.mailboxId, "all")}>{t("automations.runAll", { count: c.preview.count })}</button>
              <button type="button" className="app-btn is-ghost" onClick={() => show(c.automationId)}>{t("automations.show")}</button>
            </>
          ) : (
            <button type="button" className="app-btn is-ghost" onClick={() => resumeCatchUp(c.automationId, c.mailboxId)}>
              <Play size={14} />
              {t("automations.resume")}
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

/** Nachgeholte Dateien (Neustart/Urlaub) über der Lawinengrenze: Rückfrage wie bei Mails */
function HeldRow({ g, name }: { g: { group: string; automationId: string; count: number }; name: string }) {
  return (
    <li className="tr-row">
      <AlertCircle size={16} className="tr-icon auto-warn-icon" aria-hidden />
      <div className="tr-main">
        <span className="tr-name app-ellipsis">{name}</span>
        <span className="tr-status">{heldText(g)}</span>
        <span className="tr-actions">
          <button type="button" className="app-btn is-ghost" onClick={() => decideFiles(g.group, "all")}>{t("automations.runAllFiles", { count: g.count })}</button>
          <button type="button" className="app-btn is-ghost" onClick={() => show(g.automationId)}>{t("automations.showFiles")}</button>
          <button type="button" className="app-btn is-ghost" onClick={() => decideFiles(g.group, "skip")}>{t("automations.skip")}</button>
        </span>
      </div>
    </li>
  );
}

/**
 * Geteilte Automation, die nicht läuft (B1): wartet auf Freigabe, nach meiner Freigabe geändert, Konto der freigebenden
 * Person fehlt, oder wartet auf meine eigene Freigabe (Mails meiner Postfächer)
 */
function ApprovalRow({ s, e, why }: { s: State; e: AutomationEntry; why: NonNullable<ReturnType<typeof waitingOf>> }) {
  const text = why === "approval" ? t("automations.needsApprovalShort") : why === "changed" ? t("automations.waitingChanged") : why === "gone" ? t("automations.waitingGone", { name: approvalOf(s, e.def, e)?.name ?? "—" }) : why === "project" ? t("automations.waitingProject") : t("automations.waitingMine");
  return (
    <li className="tr-row">
      <AlertCircle size={16} className="tr-icon auto-warn-icon" aria-hidden />
      <div className="tr-main">
        <span className="tr-name app-ellipsis">{e.def.manifest.name}</span>
        <span className="tr-status">{text}</span>
        <span className="tr-actions">
          {why === "mine" && e.scope !== "project" && (
            <button type="button" className="app-btn is-ghost" onClick={() => approveMine(e.def.id)}>{t("automations.approveForMe")}</button>
          )}
          <button type="button" className="app-btn is-ghost" onClick={() => show(e.def.id)}>{t("automations.show")}</button>
        </span>
      </div>
    </li>
  );
}

function RecentRow({ r }: { r: AutomationRun }) {
  const failed = r.status === "error";
  const Icon = failed ? AlertCircle : r.undoneAt ? Undo2 : CheckCircle2;
  const summary = failed ? r.error ?? t("automations.failed") : r.undoneAt ? t("automations.undone") : r.trigger === "skip" ? r.subject ?? "" : t("automations.changes", { count: r.undo?.length ?? 0 });
  return (
    <li className={`tr-row${failed ? " is-error" : " is-done"}`}>
      <Icon size={16} className="tr-icon" aria-hidden />
      <div className="tr-main">
        <button type="button" className="auto-menu-name app-ellipsis" title={r.name} onClick={() => show(r.automationId)}>{r.name}</button>
        <span className="tr-status app-ellipsis">{[fmtRelative(r.at), r.trigger !== "skip" ? r.subject : "", summary].filter(Boolean).join(" · ")}</span>
      </div>
      {r.undo?.length && !r.undoneAt ? (
        <button type="button" className="app-btn is-ghost" onClick={() => undoRun(r.id)} data-tip={t("automations.undoRun")}>
          <Undo2 size={14} />
          {t("automations.undoShort")}
        </button>
      ) : null}
    </li>
  );
}

function Panel({ close }: { close: () => void }) {
  const s = useStateOf((x) => [x.automationRuns, x.automationCursors, x.automationQueue, x.setup, x.personalSetup, x.templates, x.projects, x.people]);
  const live = useActivity();
  const names = new Map([...(s.setup?.automations ?? []), ...(s.personalSetup?.[s.me]?.automations ?? []), ...s.templates.flatMap((x) => x.automations ?? []), ...s.projects.flatMap((x) => x.automations ?? [])].map((d) => [d.id, d.manifest.name]));
  const held = heldGroups(s).filter((g) => names.has(g.automationId));
  const waiting = Object.values(s.automationCursors ?? {}).filter((c) => (c.preview || c.paused) && names.has(c.automationId));
  const recent = (s.automationRuns ?? []).filter((r) => r.status !== "preview").slice(0, 5);
  const approvals = allAutomations(s).flatMap((e) => {
    const why = e.def.enabled ? waitingOf(s, e) : null;
    return why ? [{ e, why }] : [];
  });
  return (
    <div className="tr-panel auto-menu">
      <PopupHead className="tr-head" title={<strong>{t("automations.title")}</strong>} close={{ small: true, onClick: close }} />
      {live.running.length > 0 && (
        <>
          <div className="auto-menu-section">{t("automations.runningNow")}</div>
          <ul className="tr-list">{live.running.map((x) => <LiveRow key={x.id} x={x} />)}</ul>
        </>
      )}
      {(waiting.length > 0 || held.length > 0 || approvals.length > 0) && (
        <>
          <div className="auto-menu-section">{t("automations.waitingForYou")}</div>
          <ul className="tr-list">
            {waiting.map((c) => <WaitingRow key={`${c.automationId}|${c.mailboxId}`} c={c} name={names.get(c.automationId)!} />)}
            {held.map((g) => <HeldRow key={g.group} g={g} name={names.get(g.automationId)!} />)}
            {approvals.map(({ e, why }) => <ApprovalRow key={e.def.id} s={s} e={e} why={why} />)}
          </ul>
        </>
      )}
      {live.problems > 0 && (
        <button type="button" className="auto-menu-hint" onClick={() => (close(), show())}>
          <AlertCircle size={14} />
          {t("automations.problemsHint", { count: live.problems })}
        </button>
      )}
      <div className="auto-menu-section">{t("automations.recent")}</div>
      {recent.length ? <ul className="tr-list">{recent.map((r) => <RecentRow key={r.id} r={r} />)}</ul> : <p className="app-muted tr-empty">{t("automations.noRunsYet")}</p>}
      <div className="auto-menu-foot">
        <button type="button" className="app-btn is-ghost" onClick={() => (close(), show())}>{t("automations.allAutomations")}</button>
      </div>
    </div>
  );
}

/** Symbol in der Titelleiste mit Ring (läuft) und Punkt (Hinweise) */
export function AutomationsButton() {
  const live = useActivity();
  const pop = usePopover();
  const running = live.running;
  const catching = running.filter((x) => x.progress?.total);
  const value = catching.length ? catching.reduce((n, x) => n + x.progress!.done, 0) / catching.reduce((n, x) => n + x.progress!.total, 0) : null;
  const r = 11;
  const c = 2 * Math.PI * r;
  const tip = running.length ? `${running[0]!.name}${running[0]!.progress ? ` · ${running[0]!.progress.done}/${running[0]!.progress.total}` : ""}` : t("shell.automations");
  return (
    <>
      <button
        type="button"
        className={`titlebar-auto${running.length ? " is-running" : ""}${live.problems ? " has-error" : ""}`}
        aria-label={t("shell.automations")}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        data-tip={tip}
        onClick={(e) => (pop.isOpen ? pop.close() : pop.open(e.currentTarget))}
      >
        {running.length > 0 && (
          <svg className="tr-ring" viewBox="0 0 28 28" aria-hidden>
            <circle cx="14" cy="14" r={r} className="tr-ring-track" />
            <circle cx="14" cy="14" r={r} className={`tr-ring-fill${value === null ? " is-indeterminate" : ""}`} strokeDasharray={c} strokeDashoffset={value === null ? c * 0.7 : c * (1 - value)} />
          </svg>
        )}
        <Zap size={15} />
        {live.problems > 0 && <span className="tr-dot" />}
      </button>
      {pop.render(() => <Panel close={pop.close} />, { label: t("shell.automations"), className: "tr-popover auto-popover", align: "end" })}
    </>
  );
}
