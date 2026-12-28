// Schnittstelle › Einstellungen (Ausbau 21.11.2026): Unternehmenseinstellungen (Nummern, Benennung, Programme,
// Verhalten, Firmenpostfach, Team, Projekttiefe, Regeln …), Rechte und Freigabe, Sichtbarkeit von Firmenpostfächern,
// Standardablauf, Unternehmensvorlage einspielen, Objekte nach Benennungsmuster umbenennen, Überordner der
// Hauptablage, Ordner übernehmen/ausnehmen – und die persönlichen Einstellungen. Unternehmensweites nur mit dem Recht
// „Vorlagen bearbeiten“ (wie in der Oberfläche). Schritte des Einrichtungsassistenten sind keine Einstellungen und
// stehen begründet in coverage.ts.

import type { AttachmentRule, CompanySetup, MailboxAccess, ModuleId, PersonalSetup, ProjectLinkOptions, RegionCode, StatusDef, TabId } from "../../../domain/types";
import { updateSetup, setRightPolicy, toggleRightPerson, toggleMailbox } from "../../../domain/onboarding-setup";
import { hasRight, setTimeTracking, updatePersonalSetup, type BergworkRight } from "../../../domain/onboarding";
import { setRegion } from "../../../domain/regional";
import { setModule, setTabHidden } from "../../../domain/modules";
import { setApprovalWho, toggleApprover } from "../../../domain/approval";
import { setMailboxAccess } from "../../../domain/mailbox-access";
import { adoptFolders, excludeFolderProject, setCompanyMailbox, setTeam } from "../../../domain/einrichtung";
import { setCompanyBehavior, setOldMailMonths, setPersonalBehavior } from "../../../domain/behavior";
import { setProjectDepth } from "../../../domain/project-depth";
import { setDownloadsCountMode } from "../../../domain/downloads-edit";
import { setNoReplyDays } from "../../../domain/no-reply";
import { setBergworkStart } from "../../../domain/mail";
import type { DownloadsCount } from "../../../domain/downloads";
import { setDocTemplatesFolder } from "../../../domain/doc-templates";
import { applyPreset, parsePreset, planPreset } from "../../../domain/company-presets";
import { applyRenames, renamePlan } from "../../../domain/naming";
import { deleteWorkflowStatus, editWorkflow, moveInList, patchStatusList, type StatusPatch } from "../../../domain/status";
import { addProjectFolder, detachBaseProjects, moveProjectFolder, removeProjectFolder, updateProjectFolder } from "../../../domain/project-bases";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, P, change, defineOp, needProject, people, type OpContext } from "../core";
import { t as tr } from "../../../i18n";
import "../../../i18n/ansichten";

const tag = () => tr("ops.tag.settings");
const free = (key: string) => ({ ...obj({}, [], P(key)), additionalProperties: true }) as never;

function needCompanyRight(ctx: OpContext) {
  if (!hasRight(ctx.state(), "editTemplates")) throw new ApiError(403, tr("ops.p.companyRight"));
}

/** Einfache Unternehmenseinstellungen, die 1:1 gesetzt werden */
const SIMPLE_KEYS = ["numberScheme", "currency", "holidays", "absenceCategories", "shareProjectMails", "unassignedTasksFor", "contactSuggestions", "attachmentRule", "links", "kindLabels"] as const;
type Simple = Pick<CompanySetup, (typeof SIMPLE_KEYS)[number]>;

export const SETTINGS_OPS = [
  defineOp<Partial<Simple> & { region?: RegionCode; modules?: Partial<Record<ModuleId, boolean | null>>; behavior?: Record<string, boolean | null>; oldMailMonths?: number | null; projectDepth?: number; team?: { id: string; name: string } | null; companyMailbox?: { kind: "mailbox" | "list" | "none"; address?: string }; docTemplatesFolder?: string | null }>({
    name: "company_settings",
    permission: "settings.write",
    scope: "write",
    method: "PATCH",
    path: "/settings/company",
    get tag() { return tag(); },
    input: obj({
      numberScheme: str(P("numberScheme")),
      currency: str(P("currency")),
      holidays: free("holidays"),
      absenceCategories: arr(P("categories"), str(P("category"))),
      shareProjectMails: bool(P("shareProjectMails")),
      unassignedTasksFor: str(P("unassignedFor")),
      contactSuggestions: free("contactSuggestions"),
      attachmentRule: free("rule"),
      links: free("projectLinks"),
      kindLabels: free("kindLabels"),
      region: str(P("region"), { enum: ["DE", "AT", "CH", "none", "custom"] }),
      modules: free("modules"),
      behavior: free("behavior"),
      oldMailMonths: int(P("oldMailMonths"), { minimum: 0 }),
      projectDepth: int(P("projectDepth"), { minimum: 0, maximum: 5 }),
      team: free("team"),
      companyMailbox: free("companyMailbox"),
      docTemplatesFolder: str(P("docTemplatesFolder"), { nullable: true }),
    }),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const patch: Partial<CompanySetup> = {};
      for (const k of SIMPLE_KEYS) if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k];
      change(ctx, tr("ops.company_settings.t"), (d) => {
        if (Object.keys(patch).length) updateSetup(d, patch as Partial<CompanySetup> & { attachmentRule?: AttachmentRule; links?: ProjectLinkOptions });
        if (a.region) setRegion(d, a.region);
        for (const [m, on] of Object.entries(a.modules ?? {})) setModule(d, m as ModuleId, on ?? null);
        for (const [id, on] of Object.entries(a.behavior ?? {})) setCompanyBehavior(d, id, on);
        if (a.oldMailMonths !== undefined) setOldMailMonths(d, a.oldMailMonths, "company");
        if (a.projectDepth !== undefined) setProjectDepth(d, a.projectDepth);
        if (a.team !== undefined) setTeam(d, a.team, a.team ? "chosen" : "none");
        if (a.companyMailbox) setCompanyMailbox(d, a.companyMailbox, ctx.now());
        if (a.docTemplatesFolder !== undefined) setDocTemplatesFolder(d, a.docTemplatesFolder ?? undefined);
      });
      return ctx.state().setup ?? {};
    },
  }),
  defineOp<{ right?: BergworkRight; policy?: "members" | "owners" | "selected"; person?: string; on?: boolean; approval?: { who?: "members" | "lead" | "owners" | "selected"; person?: string; on?: boolean } }>({
    name: "rights_update",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/rights",
    get tag() { return tag(); },
    input: obj({
      right: str(P("right"), { enum: ["createProjects", "editTemplates"] }),
      policy: str(P("rightPolicy"), { enum: ["members", "owners", "selected"] }),
      person: str(P("person")),
      on: bool(P("on")),
      approval: obj({ who: str(P("approvalWho"), { enum: ["members", "lead", "owners", "selected"] }), person: str(P("person")), on: bool(P("on")) }, [], P("approval")),
    }),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const s = ctx.state();
      const pid = a.person ? people(s, [a.person])[0]! : undefined;
      const apid = a.approval?.person ? people(s, [a.approval.person])[0]! : undefined;
      change(ctx, tr("ops.rights_update.t"), (d) => {
        if (a.right && a.policy) setRightPolicy(d, a.right, a.policy);
        if (a.right && pid) toggleRightPerson(d, a.right, pid, a.on !== false);
        if (a.approval?.who) setApprovalWho(d, a.approval.who);
        if (apid) toggleApprover(d, apid, a.approval?.on !== false);
      });
      const setup = ctx.state().setup;
      return { createProjects: setup?.createProjects, createProjectsIds: setup?.createProjectsIds, editTemplates: setup?.editTemplates, editTemplatesIds: setup?.editTemplatesIds, approval: setup?.approval };
    },
  }),
  defineOp<{ mailboxId: string; policy: MailboxAccess["policy"]; people?: string[] }>({
    name: "mailbox_access",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/mailbox-access",
    get tag() { return tag(); },
    input: obj({ mailboxId: str(P("mailboxId"), { minLength: 1 }), policy: str(P("mailboxPolicy"), { enum: ["all", "selected"] }), people: arr(P("people"), str(P("person"))) }, ["mailboxId", "policy"]),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      if (!ctx.state().mailboxes.some((m) => m.id === a.mailboxId)) throw new ApiError(404, a.mailboxId);
      const ids = a.people ? people(ctx.state(), a.people) : [];
      change(ctx, tr("ops.mailbox_access.t"), (d) => setMailboxAccess(d, a.mailboxId, { policy: a.policy, personIds: ids }));
      return { ok: true };
    },
  }),
  defineOp<{ action: "add" | "update" | "move" | "delete"; index?: number; to?: number; name?: string; patch?: StatusPatch }>({
    name: "company_workflow",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/workflow",
    get tag() { return tag(); },
    input: obj({ action: str(P("workflowAction"), { enum: ["add", "update", "move", "delete"] }), index: int(P("index"), { minimum: 0 }), to: int(P("index"), { minimum: 0 }), name: str(P("statusName")), patch: free("statusPatch") }, ["action"]),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      change(ctx, tr("ops.company_workflow.t"), (d) => {
        const r = editWorkflow(d, (list: StatusDef[]) => {
          if (a.action === "add") return void list.splice(Math.max(0, list.findIndex((b) => b.kind === "done" || b.kind === "canceled")), 0, { name: a.name || tr("status.newStatus"), kind: "open" });
          if (a.index === undefined) throw new ApiError(400, tr("ops.p.index"));
          if (a.action === "update") return patchStatusList(list, a.index, { ...(a.patch ?? {}), ...(a.name ? { name: a.name } : {}) });
          if (a.action === "move") return void moveInList(list, a.index, a.to ?? a.index);
          return deleteWorkflowStatus(list, a.index);
        });
        if (r && !r.ok) throw new ApiError(409, r.reason);
      });
      return { workflow: ctx.state().setup?.workflow ?? [] };
    },
  }),
  defineOp<{ preset: string; keys?: string[] }>({
    name: "company_preset_apply",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/preset",
    get tag() { return tag(); },
    input: obj({ preset: str(P("presetJson"), { minLength: 2 }), keys: arr(P("presetKeys"), str(P("presetKey"))) }, ["preset"]),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const preset = parsePreset(a.preset);
      if (!preset) throw new ApiError(400, tr("ops.p.presetJson"));
      const keys = a.keys ?? planPreset(ctx.state(), preset).map((c) => c.key);
      let n = 0;
      change(ctx, tr("ops.company_preset_apply.t"), (d) => void (n = applyPreset(d, preset, keys, ctx.now())));
      return { applied: n, keys };
    },
  }),
  defineOp<{ projectIds?: string[]; keys?: string[]; dryRun?: boolean }>({
    name: "naming_apply",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/naming/apply",
    get tag() { return tag(); },
    input: obj({ projectIds: arr(P("projects"), str(P("project"))), keys: arr(P("renameKeys"), str(P("renameKey"))), dryRun: bool(P("dryRun")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      const ids = a.projectIds?.map((ref) => needProject(s, ref).id);
      const plan = renamePlan(s, ids);
      if (a.dryRun) return { plan };
      needCompanyRight(ctx);
      const keys = a.keys ?? plan.map((x) => x.key);
      let n = 0;
      change(ctx, tr("ops.naming_apply.t"), (d) => void (n = applyRenames(d, keys)));
      return { renamed: n };
    },
  }),
  defineOp<{ action: "add" | "update" | "move" | "remove" | "detach"; id?: string; name?: string; path?: string; depth?: number; dir?: number }>({
    name: "project_bases",
    permission: "settings.write",
    scope: "write",
    method: "POST",
    path: "/settings/project-bases",
    get tag() { return tag(); },
    input: obj({ action: str(P("basesAction"), { enum: ["add", "update", "move", "remove", "detach"] }), id: str(P("baseId")), name: str(P("name")), path: str(P("location")), depth: int(P("projectDepth"), { minimum: 0, maximum: 5 }), dir: int(P("moveDir"), { minimum: -1, maximum: 1 }) }, ["action"]),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      let out: unknown = { ok: true };
      change(ctx, tr("ops.project_bases.t"), (d) => {
        if (a.action === "add") {
          if (!a.path) throw new ApiError(400, tr("ops.p.location"));
          const r = addProjectFolder(d, { name: a.name, depth: a.depth, storage: { kind: "network", site: a.path, library: "", path: "", url: a.path } });
          if ("problem" in r) throw new ApiError(409, r.problem);
          out = r;
          return;
        }
        if (!a.id) throw new ApiError(400, tr("ops.p.baseId"));
        if (a.action === "update") {
          const problem = updateProjectFolder(d, a.id, { name: a.name, depth: a.depth });
          if (problem) throw new ApiError(409, problem);
        } else if (a.action === "move") moveProjectFolder(d, a.id, (a.dir ?? 1) < 0 ? -1 : 1);
        else if (a.action === "remove") removeProjectFolder(d, a.id);
        else out = { detached: detachBaseProjects(d, a.id) };
      });
      return out;
    },
  }),
  defineOp<{ adopt?: { candidateId: string; templateId?: string | null }[]; exclude?: string[] }>({
    name: "folders_adopt",
    permission: "projects.create",
    scope: "write",
    method: "POST",
    path: "/settings/folders",
    get tag() { return tag(); },
    input: obj({ adopt: arr(P("adopt"), obj({ candidateId: str(P("candidateId"), { minLength: 1 }), templateId: str(P("templateId"), { nullable: true }) }, ["candidateId"])), exclude: arr(P("excludeProjects"), str(P("project"))) }),
    run: (ctx, a) => {
      if (!hasRight(ctx.state(), "createProjects")) throw new ApiError(403, tr("ops.p.createRight"));
      let created: string[] = [];
      change(ctx, tr("ops.folders_adopt.t"), (d) => {
        if (a.adopt?.length) created = adoptFolders(d, a.adopt, ctx.now());
        for (const ref of a.exclude ?? []) excludeFolderProject(d, needProject(d, ref).id, ctx.now());
      });
      return { created };
    },
  }),
  defineOp<Partial<Pick<PersonalSetup, "timeTracking" | "weekHours" | "workDays" | "timeCalendar" | "timeCalendarWork" | "areaCount" | "eventCount" | "notify">> & { behavior?: Record<string, boolean | null>; oldMailMonths?: number | null; hiddenTabs?: Partial<Record<TabId, boolean>>; mailboxes?: Record<string, boolean>; downloadsCount?: DownloadsCount; noReplyDays?: number; startOverride?: string | null }>({
    name: "personal_settings",
    permission: "settings.personal",
    scope: "write",
    method: "PATCH",
    path: "/settings/personal",
    get tag() { return tag(); },
    input: obj({
      timeTracking: bool(P("timeTracking")),
      weekHours: int(P("weekHours"), { minimum: 0, maximum: 80 }),
      workDays: arr(P("weekdays"), int(P("weekday"), { minimum: 0, maximum: 6 })),
      timeCalendar: bool(P("timeCalendar")),
      timeCalendarWork: bool(P("timeCalendarWork")),
      areaCount: str(P("areaCount"), { enum: ["intake", "all"] }),
      eventCount: str(P("eventCount"), { enum: ["day", "eve", "now"] }),
      notify: free("notify"),
      behavior: free("behavior"),
      oldMailMonths: int(P("oldMailMonths"), { minimum: 0 }),
      hiddenTabs: free("hiddenTabs"),
      mailboxes: free("includeMailboxes"),
      downloadsCount: str(P("downloadsCount"), { enum: ["since", "all", "off"] }),
      noReplyDays: int(P("noReplyDays"), { minimum: 1, maximum: 60 }),
      startOverride: str(P("startOverride"), { nullable: true }),
    }),
    run: (ctx, a) => {
      const patch: Partial<PersonalSetup> = {};
      for (const k of ["weekHours", "workDays", "timeCalendar", "timeCalendarWork", "areaCount", "eventCount", "notify"] as const) if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k];
      change(ctx, tr("ops.personal_settings.t"), (d) => {
        if (Object.keys(patch).length) updatePersonalSetup(d, patch);
        if (a.timeTracking !== undefined) setTimeTracking(d, a.timeTracking, ctx.now());
        for (const [id, on] of Object.entries(a.behavior ?? {})) setPersonalBehavior(d, id, on);
        if (a.oldMailMonths !== undefined) setOldMailMonths(d, a.oldMailMonths, "personal");
        for (const [tab, hidden] of Object.entries(a.hiddenTabs ?? {})) setTabHidden(d, tab as TabId, !!hidden);
        for (const [id, on] of Object.entries(a.mailboxes ?? {})) toggleMailbox(d, id, on);
        if (a.downloadsCount) setDownloadsCountMode(d, a.downloadsCount, ctx.now());
        if (a.noReplyDays !== undefined) setNoReplyDays(d, a.noReplyDays);
        if (a.startOverride !== undefined) setBergworkStart(d, a.startOverride);
      });
      return ctx.state().personalSetup?.[ctx.state().me] ?? {};
    },
  }),
];
