// Benennung & Module: „Bestehende angleichen“ (Outlook-Ordner, Kanal, OneNote heißen wie die Bezeichnung,
// `domain/naming.ts`), genutzte Programme des Unternehmens und eigene Reiter einer Person.

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Clock } from "../../ui/icons";
import type { ID, ModuleId, NamingTarget, Project, State, TabId } from "../../domain/types";
import { getState, mutate, useAppState } from "../../store/store";
import { openDialog, toast } from "../../store/ui";
import { applyRenames, bezeichnungProblem, renamePlan, renameProject, siblingNames, type RenameItem } from "../../domain/naming";
import { MODULES, canHideTab, hiddenTabs, moduleAvailable, moduleOn, setModule, setTabHidden, tabEnabled } from "../../domain/modules";
import { ensureSetup } from "../../domain/onboarding";
import { suggestNumber } from "../../domain/numbering";
import { oneNoteLink, teamsChannelSettings } from "../../domain/m365";
import { storageUrl } from "../../domain/workspace";
import { COMPANY_TABS, PERSONAL_TABS, PROJECT_TABS, TAB_LABEL } from "../../store/nav";
import { TAB_META } from "../../shell/PageHeader";
import { Btn, Checkbox, Dialog, Empty } from "../../ui/primitives";
import { AppMark } from "../m365/OpenIn";
import { ExtLink, Section, SetRow, Toggle } from "./fields";
import { t as tr } from "../../i18n";
import "./naming.css";

// ---------------------------------------------------------------- Benennung

export function targetLabel(t: NamingTarget): string {
  switch (t) {
    case "folder":
      return tr("naming.folder");
    case "title":
      return tr("naming.title");
    case "outlook":
      return tr("naming.outlook");
    case "channel":
      return tr("naming.channel");
    case "notebook":
      return tr("naming.notebook");
    case "section":
      return tr("naming.section");
  }
}

/** Name oder Nummer wurde während der Eingabe bereits von einem anderen Gerät übernommen. */
export function projectInputConflict(draft: string) {
  toast(tr("sync.changedAtTheSameTime", { join: draft.trim() || tr("common.empty") }));
}

/** Externe Änderungen stehen schon vor dem nächsten Bild im Store. */
export function projectInputCurrent(shown: Project, field: "number" | "name", draft: string) {
  const current = getState().projects.find((x) => x.id === shown.id);
  if (!current) return false;
  if (current[field] === shown[field]) return true;
  if (draft !== shown[field] && draft.trim() !== current[field]) projectInputConflict(draft);
  return false;
}

/**
 * Bezeichnung aus einer Inline-Eingabe ändern (Projektleiste, Projekt-Vorschau): erst prüfen (sie ist der
 * Ordnername), Grund als Hinweis zeigen; Outlook-Ordner ziehen mit, Rest bietet „angleichen“ an.
 */
export function renameProjectInline(shown: Project, value: string) {
  if (!projectInputCurrent(shown, "name", value)) return;
  const projectId = shown.id;
  const s = getState();
  const p = s.projects.find((x) => x.id === projectId);
  const v = value.trim();
  if (!p || !v || v === p.name) return;
  const problem = bezeichnungProblem(v, siblingNames(s, projectId));
  if (problem) {
    toast(problem);
    return;
  }
  mutate(tr("common.projectRenamed"), (d) => void renameProject(d, projectId, v));
  offerAlign(getState(), projectId);
}

/** Nach dem Umbenennen eines Projekts: anbieten, die Outlook-Ordner usw. anzugleichen (nur auf Wunsch) */
export function offerAlign(s: State, projectId: ID) {
  const count = renamePlan(s, [projectId]).filter((x) => x.renamable).length;
  if (count) toast(tr("naming.renameOffer", { count }), { label: tr("naming.align"), run: () => openDialog({ type: "rename-objects", projectIds: [projectId] }) });
}

/** Knopf „Bestehende angleichen“ – nur, wenn etwas anders heißt als nach den Mustern */
export function AlignButton({ s, projectIds }: { s: State; projectIds?: ID[] }) {
  const [open, setOpen] = useState(false);
  const count = groupPlan(renamePlan(s, projectIds)).length;
  if (!count && !open) return null;
  return (
    <>
      <Btn variant="ghost" onClick={() => setOpen(true)}>
        {tr("naming.align")}
        <span className="app-count">{count}</span>
      </Btn>
      {open && <RenameDialog projectIds={projectIds} onClose={() => setOpen(false)} />}
    </>
  );
}

const APP_OF: Record<RenameItem["app"], "outlook" | "teams" | "onenote" | "sharepoint"> = { outlook: "outlook", teams: "teams", onenote: "onenote", sharepoint: "sharepoint" };

/** Gleiche Umbenennung eines Projekts in mehreren Postfächern = eine Zeile */
interface RenameGroup {
  key: string;
  items: RenameItem[];
}

function groupPlan(plan: RenameItem[]): RenameGroup[] {
  const groups = new Map<string, RenameItem[]>();
  for (const x of plan) {
    const key = `${x.projectId}|${x.target}|${x.from}|${x.to}`;
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  return [...groups].map(([key, items]) => ({ key, items }));
}

/** Vorschau: alt → neu je Objekt; Outlook-Ordner benennt Bergwork um, Teams/OneNote öffnet man selbst */
export function RenameDialog({ projectIds, onClose }: { projectIds?: ID[]; onClose: () => void }) {
  const s = useAppState();
  const plan = useMemo(() => renamePlan(s, projectIds), [s, projectIds]);
  const groups = useMemo(() => groupPlan(plan), [plan]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(plan.filter((x) => x.renamable).map((x) => x.key)));
  const chosen = plan.filter((x) => x.renamable && picked.has(x.key));
  // gezählt wird je Zeile (gleicher Ordner in mehreren Postfächern = eins)
  const chosenRows = groups.filter((g) => g.items[0]!.renamable && g.items.every((x) => picked.has(x.key))).length;
  const toggle = (keys: string[], on: boolean) => setPicked((prev) => {
    const next = new Set(prev);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    return next;
  });
  const apply = () => {
    mutate(tr("naming.renamed", { count: chosenRows }), (d) => void applyRenames(d, chosen.map((x) => x.key)));
    toast(tr("naming.renamed", { count: chosenRows }));
    onClose();
  };
  const linkOf = (x: RenameItem): string | undefined => {
    if (x.app === "teams") {
      const ch = s.channels.find((c) => c.id === x.ref);
      return ch ? teamsChannelSettings(s, ch) : undefined;
    }
    if (x.app === "onenote") {
      const sec = s.sections.find((c) => c.id === x.ref);
      const nb = s.notebooks.find((n) => n.id === (sec?.notebookId ?? x.ref));
      return nb ? oneNoteLink(s, nb, sec) : undefined;
    }
    if (x.app === "sharepoint") {
      const root = s.fileRoots.find((r) => r.id === x.ref);
      return root?.storage ? storageUrl(root.storage) : undefined;
    }
    return undefined;
  };
  return (
    <Dialog
      title={tr("naming.alignTitle")}
      onClose={onClose}
      width={720}
      className="nm-dialog"
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!chosen.length} onClick={apply}>
            {tr("naming.renameCount", { count: chosenRows })}
          </Btn>
        </>
      }
    >
      {!plan.length ? (
        <Empty>{tr("naming.allAligned")}</Empty>
      ) : (
        <div className="nm-list" role="list">
          {groups.map(({ key, items }) => {
            const x = items[0]!;
            const keys = items.map((y) => y.key);
            const boxes = items.map((y) => s.mailboxes.find((m) => m.id === y.mailboxId)?.address).filter(Boolean);
            const link = linkOf(x);
            return (
              <div key={key} role="listitem" className={`nm-row${x.renamable ? "" : " is-external"}`}>
                {x.renamable ? <Checkbox checked={keys.every((k) => picked.has(k))} label={tr("naming.renameItem", { name: x.from })} onChange={(v) => toggle(keys, v)} /> : <span className="nm-check-gap" />}
                <AppMark app={APP_OF[x.app]} />
                <span className="nm-names">
                  <span className="nm-meta" data-tip={boxes.length ? boxes.join("\n") : undefined}>
                    {targetLabel(x.target)}
                    {boxes.length ? ` · ${tr("naming.mailboxes", { count: boxes.length })}` : ""}
                  </span>
                  <span className="nm-change">
                    <span className="nm-from">{x.from}</span>
                    <ArrowRight size={14} className="app-muted" aria-hidden />
                    <span className="nm-to">{x.to}</span>
                  </span>
                </span>
                {!x.renamable && link && (
                  <span data-tip={x.app === "teams" ? tr("naming.renameInTeams") : x.app === "sharepoint" ? tr("projectNumber.renameInSharepoint") : tr("naming.renameInOnenote")}>
                    <ExtLink app={APP_OF[x.app]} href={link} quiet>
                      {tr("naming.renameThere")}
                    </ExtLink>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- Programme (Module)

const MODULE_APP: Partial<Record<ModuleId, "planner" | "teams" | "onenote">> = { tasks: "planner", chat: "teams", notes: "onenote" };
const MODULE_TAB: Partial<Record<ModuleId, TabId>> = { tasks: "tasks", chat: "chat", notes: "notes", insights: "insights" };

export function moduleLabel(m: ModuleId): string {
  switch (m) {
    case "tasks":
      return tr("common.tasks");
    case "chat":
      return "Chat";
    case "notes":
      return tr("common.notes");
    case "time":
      return tr("common.timeClock");
    case "insights":
      return tr("common.analytics");
  }
}

function moduleHint(s: State, m: ModuleId): string {
  const app = m === "tasks" ? "Planner" : m === "chat" ? "Teams" : m === "notes" ? "OneNote" : "";
  const available = moduleAvailable(s, m);
  if (available === false) return [app, tr("modules.notInLicense")].filter(Boolean).join(" · ");
  if (available === true && s.setup?.modules?.[m] === undefined) return [app, tr("modules.fromLicense")].filter(Boolean).join(" · ");
  return app;
}

/** Schritt „Programme“ der Unternehmenseinstellungen */
export function CompanyModules({ s, readOnly }: { s: State; readOnly: boolean }) {
  return (
    <Section title={tr("modules.title")}>
      {MODULES.map((m) => {
        const tab = MODULE_TAB[m];
        const app = MODULE_APP[m];
        return (
          <SetRow key={m} icon={app ? <AppMark app={app} /> : tab ? TAB_META[tab].icon(16) : <Clock size={16} />} label={moduleLabel(m)} hint={moduleHint(s, m)}>
            <Toggle label={moduleLabel(m)} on={moduleOn(s, m)} disabled={readOnly} onChange={(v) => mutate(v ? tr("modules.on", { name: moduleLabel(m) }) : tr("modules.off", { name: moduleLabel(m) }), (d) => {
              ensureSetup(d);
              setModule(d, m, v);
            })} />
          </SetRow>
        );
      })}
    </Section>
  );
}

// ---------------------------------------------------------------- Eigene Reiter

const ALL_TABS: TabId[] = Array.from(new Set([...COMPANY_TABS, ...PERSONAL_TABS, ...PROJECT_TABS]));

/** Abschnitt „Reiter“ in Meine Einstellungen: Reiter für sich ausblenden (nicht genutzte Programme fehlen ganz) */
export function PersonalTabs({ s }: { s: State }) {
  const hidden = hiddenTabs(s);
  const tabs = ALL_TABS.filter((t) => tabEnabled(s, t));
  const shown = tabs.filter((t) => !hidden.includes(t));
  return (
    <Section title={tr("modules.tabs")}>
      {tabs.map((t) => {
        const on = !hidden.includes(t);
        return (
          <SetRow key={t} icon={<span className={`nm-tab-icon is-${TAB_META[t].color}`}>{TAB_META[t].icon(16)}</span>} label={TAB_LABEL[t]}>
            <Toggle
              label={TAB_LABEL[t]}
              on={on}
              disabled={!canHideTab(t) || (on && shown.length < 2)}
              tip={!canHideTab(t) ? tr("modules.tabFixedTip") : on && shown.length < 2 ? tr("modules.lastTabTip") : undefined}
              onChange={(v) => mutate(v ? tr("modules.tabShown", { tab: TAB_LABEL[t] }) : tr("modules.tabHidden", { tab: TAB_LABEL[t] }), (d) => setTabHidden(d, t, !v))}
            />
          </SetRow>
        );
      })}
    </Section>
  );
}
