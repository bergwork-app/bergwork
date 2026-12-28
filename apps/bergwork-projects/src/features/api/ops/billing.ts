// Schnittstelle › Auswertung und Abrechnung (Ausbau 21.11.2026): Leistungsarten, Stundensätze, Budget und
// Positionen eines Projekts, Zeiten als abgerechnet/offen markieren, Leistungsart/abrechenbar/Titel einzelner
// Zeiten, Hinweise aus dem Zeitkalender, Auswertungsrichtlinie. Unternehmensweite Einstellungen nur mit dem Recht
// „Vorlagen bearbeiten“ (wie in der Oberfläche).

import type { BudgetPosition, InsightsPolicy, ProjectBudget, Rate, ServiceType, State } from "../../../domain/types";
import { addBudgetPosition, addRate, addServiceType, ensureBilling, markBilled, markOpen, removeBudgetPosition, removeRate, removeServiceType, setBudget, setSegmentBillable, setSegmentService, setSegmentTitle, updateBudgetPosition, updateRate, updateServiceType } from "../../../domain/billing";
import { setInsightsPolicy } from "../../../domain/insights";
import { dismissNotice, restoreNotice } from "../../../graph/timecal";
import { hasRight } from "../../../domain/onboarding";
import { arr, bool, int, num as numS, obj, str } from "../schema";
const num = (k: string, nullable = false) => numS(P(k), nullable ? { nullable: true } : {});
import { ApiError, P, change, defineOp, needProject, people, projectRef, type OpContext } from "../core";
import { t as tr } from "../../../i18n";

const tag = () => tr("ops.tag.billing");

function needCompanyRight(ctx: OpContext) {
  if (!hasRight(ctx.state(), "editTemplates")) throw new ApiError(403, tr("ops.p.companyRight"));
}

const billing = (s: State) => s.setup?.billing ?? { serviceTypes: [], rates: [] };

export const BILLING_OPS = [
  defineOp<{ id?: string; name?: string; code?: string; billable?: boolean; costCenter?: string; archived?: boolean; remove?: boolean }>({
    name: "service_type_save",
    permission: "billing.write",
    module: "insights",
    scope: "write",
    method: "POST",
    path: "/billing/service-types",
    get tag() { return tag(); },
    input: obj({ id: str(P("serviceTypeId")), name: str(P("name")), code: str(P("code")), billable: bool(P("billable")), costCenter: str(P("costCenter")), archived: bool(P("archived")), remove: bool(P("remove")) }),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const patch: Partial<Omit<ServiceType, "id">> = {};
      for (const k of ["name", "code", "billable", "costCenter", "archived"] as const) if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k];
      let result: unknown;
      change(ctx, tr("ops.service_type_save.t"), (d) => {
        ensureBilling(d);
        if (a.id && a.remove) result = { [removeServiceType(d, a.id)]: a.id };
        else if (a.id) (updateServiceType(d, a.id, patch), (result = { id: a.id }));
        else {
          if (!a.name) throw new ApiError(400, tr("ops.p.name"));
          result = { id: addServiceType(d, { ...patch, name: a.name }) };
        }
      });
      return result;
    },
  }),
  defineOp<{ id?: string; kind?: Rate["kind"]; amount?: number; validFrom?: string; projectId?: string; person?: string; role?: string; serviceTypeId?: string; remove?: boolean }>({
    name: "rate_save",
    permission: "billing.write",
    module: "insights",
    scope: "write",
    method: "POST",
    path: "/billing/rates",
    get tag() { return tag(); },
    input: obj({ id: str(P("rateId")), kind: str(P("rateKind"), { enum: ["sell", "cost"] }), amount: num("amount"), validFrom: str(P("validFrom"), { format: "date" }), projectId: projectRef, person: str(P("person")), role: str(P("contactRole")), serviceTypeId: str(P("serviceTypeId")), remove: bool(P("remove")) }),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const s = ctx.state();
      const patch: Partial<Omit<Rate, "id">> = {};
      if (a.kind) patch.kind = a.kind;
      if (a.amount !== undefined) patch.amount = a.amount;
      if (a.validFrom) patch.validFrom = a.validFrom;
      if (a.projectId) patch.projectId = needProject(s, a.projectId).id;
      if (a.person) patch.personId = people(s, [a.person])[0];
      if (a.role) patch.role = a.role;
      if (a.serviceTypeId) patch.serviceTypeId = a.serviceTypeId;
      let id = a.id ?? "";
      change(ctx, tr("ops.rate_save.t"), (d) => {
        ensureBilling(d);
        if (a.id && a.remove) removeRate(d, a.id);
        else if (a.id) updateRate(d, a.id, patch);
        else {
          if (patch.amount === undefined || !patch.kind || !patch.validFrom) throw new ApiError(400, tr("ops.p.rateRequired"));
          id = addRate(d, patch as Omit<Rate, "id">);
        }
      });
      return { id, rates: billing(ctx.state()).rates };
    },
  }),
  defineOp<{ projectId: string; hours?: number | null; amount?: number | null; billable?: boolean; costCenter?: string; position?: { id?: string; name?: string; serviceTypeId?: string; hours?: number; amount?: number; remove?: boolean } }>({
    name: "project_budget",
    permission: "projects.write",
    module: "insights",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/budget",
    get tag() { return tag(); },
    input: obj({
      projectId: projectRef,
      hours: num("hours", true),
      amount: num("amount", true),
      billable: bool(P("billable")),
      costCenter: str(P("costCenter")),
      position: obj({ id: str(P("positionId")), name: str(P("name")), serviceTypeId: str(P("serviceTypeId")), hours: num("hours") as never, amount: num("amount"), remove: bool(P("remove")) }, [], P("position")),
    }, ["projectId"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      const patch: Partial<ProjectBudget> = {};
      if (a.hours !== undefined) patch.hours = a.hours ?? undefined;
      if (a.amount !== undefined) patch.amount = a.amount ?? undefined;
      if (a.billable !== undefined) patch.billable = a.billable;
      if (a.costCenter !== undefined) patch.costCenter = a.costCenter;
      change(ctx, tr("ops.project_budget.t"), (d) => {
        if (Object.keys(patch).length) setBudget(d, p.id, patch);
        const pos = a.position;
        if (pos?.id && pos.remove) removeBudgetPosition(d, p.id, pos.id);
        else if (pos?.id) {
          const { id, remove, ...rest } = pos;
          void remove;
          updateBudgetPosition(d, p.id, id, rest as Partial<Omit<BudgetPosition, "id">>);
        } else if (pos?.name) addBudgetPosition(d, p.id, { name: pos.name, serviceTypeId: pos.serviceTypeId, hours: pos.hours, amount: pos.amount });
      });
      return ctx.state().projects.find((x) => x.id === p.id)?.budget ?? {};
    },
  }),
  defineOp<{ ids: string[]; billed: boolean; invoice?: string; serviceTypeId?: string | null; billable?: boolean | null; title?: string }>({
    name: "time_segments_update",
    permission: "billing.write",
    module: "insights",
    scope: "write",
    method: "POST",
    path: "/time/segments/update",
    get tag() { return tag(); },
    input: obj({ ids: arr(P("segmentIds"), str(P("segmentId"))), billed: bool(P("billed")), invoice: str(P("invoice")), serviceTypeId: str(P("serviceTypeId"), { nullable: true }), billable: bool(P("billable")), title: str(P("segmentTitle")) }, ["ids"]),
    run: (ctx, a) => {
      let n = 0;
      change(ctx, tr("ops.time_segments_update.t"), (d) => {
        if (a.billed === true) {
          if (!a.invoice) throw new ApiError(400, tr("ops.p.invoice"));
          n = markBilled(d, a.ids, a.invoice, d.me, ctx.now());
        } else if (a.billed === false) markOpen(d, a.ids);
        if (a.serviceTypeId !== undefined) setSegmentService(d, a.ids, a.serviceTypeId ?? undefined);
        if (a.billable !== undefined) setSegmentBillable(d, a.ids, a.billable ?? undefined);
        if (a.title !== undefined && a.ids[0]) setSegmentTitle(d, a.ids[0], a.title);
      });
      return { ok: true, billed: n };
    },
  }),
  defineOp<{ noticeId: string; restore?: boolean }>({
    name: "time_notice",
    permission: "time.write",
    module: "time",
    scope: "write",
    method: "POST",
    path: "/time/notices/{noticeId}",
    get tag() { return tag(); },
    input: obj({ noticeId: str(P("noticeId"), { minLength: 1 }), restore: bool(P("restoreNotice")) }, ["noticeId"]),
    run: (ctx, a) => {
      if (!(ctx.state().timeNotices ?? []).some((n) => n.id === a.noticeId)) throw new ApiError(404, a.noticeId);
      change(ctx, tr("ops.time_notice.t"), (d) => void (a.restore ? restoreNotice(d, a.noticeId) : dismissNotice(d, a.noticeId)));
      return { ok: true };
    },
  }),
  defineOp<{ others?: InsightsPolicy["others"]; viewers?: InsightsPolicy["viewers"]; viewerIds?: string[]; basis?: string }>({
    name: "insights_policy",
    permission: "settings.write",
    module: "insights",
    scope: "write",
    method: "POST",
    path: "/insights/policy",
    get tag() { return tag(); },
    input: obj({ others: str(P("others"), { enum: ["off", "projects", "people"] }), viewers: str(P("viewers"), { enum: ["members", "owners", "selected"] }), viewerIds: arr(P("people"), str(P("person"))), basis: str(P("basis")) }),
    run: (ctx, a) => {
      needCompanyRight(ctx);
      const patch: Partial<InsightsPolicy> = {};
      if (a.others) patch.others = a.others;
      if (a.viewers) patch.viewers = a.viewers;
      if (a.viewerIds) patch.viewerIds = people(ctx.state(), a.viewerIds);
      if (a.basis !== undefined) patch.basis = a.basis;
      change(ctx, tr("ops.insights_policy.t"), (d) => setInsightsPolicy(d, patch, d.me, ctx.now()));
      return ctx.state().setup?.insights ?? {};
    },
  }),
];

export const __int = int;
