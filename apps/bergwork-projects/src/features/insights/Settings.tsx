// Einstellungen der Auswertung: Abrechnungsgrundlage des Unternehmens (Leistungen, Stundensätze, Kostenstellen),
// Freigabe „wer sieht Zeiten anderer“ (BetrVG/DSGVO) und die eigene Arbeitszeit (Soll, Arbeitstage, Zeitkalender).

import { useEffect, useState } from "react";
import type { Rate, State } from "../../domain/types";
import { Plus, Trash2 } from "../../ui/icons";
import { applyExternal, mutate, undoThis, useAppState } from "../../store/store";
import { addRate, addServiceType, billingSetup, ensureBilling, removeRate, removeServiceType, updateRate, updateServiceType } from "../../domain/billing";
import { insightsPolicy, retryProjectHoursOff, setInsightsPolicy } from "../../domain/insights";
import { hoursLeft } from "../../graph/hours-share";
import { canManageCompany, personalSetupOf, POLICY_LABEL, updatePersonalSetup } from "../../domain/onboarding";
import { fmtDate, weekdayLabels } from "../../domain/dates";
import { projectTitle } from "../../domain/selectors";
import { Btn, Checkbox, Dialog, FormRow, IconBtn, Segments } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { toast } from "../../store/ui";
import { DateField } from "../tasks/datefields";
import { t } from "../../i18n";
import { currencyOf, currencySymbol } from "../../domain/regional";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

/** Eingabe, die erst beim Verlassen/Enter speichert (ein Undo-Schritt je Änderung) */
function Field(props: { value: string; onCommit: (v: string) => void; type?: "text" | "number" | "date"; placeholder?: string; disabled?: boolean; label: string; className?: string }) {
  const [v, setV] = useState(props.value);
  useEffect(() => setV(props.value), [props.value]);
  const commit = () => v !== props.value && props.onCommit(v);
  if (props.type === "date")
    return <DateField className={props.className} label={props.label} placeholder={props.placeholder} disabled={props.disabled} value={props.value || undefined} onChange={(k) => k && k !== props.value && props.onCommit(k)} />;
  return (
    <input
      className={`app-input${props.className ? ` ${props.className}` : ""}`}
      aria-label={props.label}
      type={props.type ?? "text"}
      value={v}
      placeholder={props.placeholder}
      disabled={props.disabled}
      step={props.type === "number" ? "0.5" : undefined}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

export type BillingTab = "services" | "rates" | "centers" | "access";

export function BillingSettings({ onClose, tab: initial = "services" }: { onClose: () => void; tab?: BillingTab }) {
  const s = useAppState();
  const [tab, setTab] = useState<BillingTab>(initial);
  const edit = canManageCompany(s.people.find((p) => p.id === s.me), s);
  return (
    <Dialog title={t("insights.billingAndAnalytics")} width={880} onClose={onClose} className="ins-settings" footer={<Btn variant="primary" onClick={onClose}>{t("common.done")}</Btn>}>
      <Segments
        label={t("common.scope")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "services", label: t("insights.services") },
          { value: "rates", label: t("insights.hourlyRates") },
          { value: "centers", label: t("insights.costCenters") },
          { value: "access", label: t("insights.sharing2") },
        ]}
      />
      {!edit && <p className="app-muted ins-settings-note">{t("insights.teamOwnersAndGlobalAdministrators")}</p>}
      {tab === "services" && <Services s={s} edit={edit} />}
      {tab === "rates" && <Rates s={s} edit={edit} />}
      {tab === "centers" && <Centers s={s} edit={edit} />}
      {tab === "access" && <Access s={s} edit={edit} />}
    </Dialog>
  );
}

function Services({ s, edit }: { s: State; edit: boolean }) {
  const b = billingSetup(s);
  const centers = [{ value: "", label: t("common.none") }, ...b.costCenters.map((c) => ({ value: c, label: c }))];
  return (
    <div className="ins-settings-body">
      <table className="app-table ins-settings-table">
        <thead>
          <tr>
            <th>{t("insights.service")}</th>
            <th style={{ width: 90 }}>Code</th>
            <th style={{ width: 96 }}>{t("insights.billable")}</th>
            <th style={{ width: 150 }}>{t("insights.costCenter")}</th>
            <th style={{ width: 40 }} />
          </tr>
        </thead>
        <tbody>
          {b.serviceTypes.map((x) => (
            <tr key={x.id} className={x.archived ? "is-archived" : undefined}>
              <td>
                <Field label={t("common.name")} value={x.name} disabled={!edit} onCommit={(v) => v.trim() && mutate(t("insights.serviceRenamed"), (d) => updateServiceType(d, x.id, { name: v.trim() }))} />
              </td>
              <td>
                <Field label="Code" value={x.code ?? ""} disabled={!edit} onCommit={(v) => mutate(t("insights.serviceCodeChanged"), (d) => updateServiceType(d, x.id, { code: v.trim() || undefined }))} />
              </td>
              <td>{edit ? <Checkbox checked={x.billable} label={t("insights.billable")} onChange={(v) => mutate(t("insights.serviceChanged"), (d) => updateServiceType(d, x.id, { billable: v }))} /> : x.billable ? "ja" : "nein"}</td>
              <td>
                <SelectMenu label={t("insights.costCenter")} bare disabled={!edit} value={x.costCenter ?? ""} options={centers} onChange={(v) => mutate(t("insights.costCenterSet"), (d) => updateServiceType(d, x.id, { costCenter: v || undefined }))} />
              </td>
              <td>
                {edit && (
                  <IconBtn
                    label={x.archived ? t("insights.reactivate") : t("common.remove")}
                    small
                    icon={<Trash2 size={15} />}
                    onClick={() => {
                      if (x.archived) return mutate(t("insights.serviceActivated"), (d) => updateServiceType(d, x.id, { archived: false }));
                      let r = "";
                      mutate(t("insights.serviceRemoved"), (d) => void (r = removeServiceType(d, x.id)));
                      toast(r === "archived" ? t("insights.archivedAlreadyBooked", { name: x.name }) : t("insights.removed", { name: x.name }), { label: t("common.undo"), run: undoThis() });
                    }}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Btn variant="ghost" icon={<Plus size={15} />} onClick={() => mutate(t("insights.serviceCreated"), (d) => void addServiceType(d, { name: t("insights.newService"), billable: true }))}>
          {t("insights.service")}
        </Btn>
      )}
    </div>
  );
}

function Rates({ s, edit }: { s: State; edit: boolean }) {
  const b = billingSetup(s);
  const any = { value: "", label: t("common.all") };
  const people = [any, ...s.people.map((p) => ({ value: p.id, label: p.name }))];
  const roles = [any, ...[...new Set(s.people.map((p) => p.title).filter(Boolean))].map((r) => ({ value: r, label: r }))];
  const projects = [any, ...s.projects.filter((p) => !p.archived).map((p) => ({ value: p.id, label: projectTitle(p, s) }))];
  const services = [any, ...b.serviceTypes.filter((x) => !x.archived).map((x) => ({ value: x.id, label: x.name }))];
  const set = (id: string, patch: Partial<Rate>) => mutate(t("insights.hourlyRateChanged"), (d) => updateRate(d, id, patch));
  const sorted = [...b.rates].sort((x, y) => x.kind.localeCompare(y.kind) || x.validFrom.localeCompare(y.validFrom));
  return (
    <div className="ins-settings-body">
      <table className="app-table ins-settings-table">
        <thead>
          <tr>
            <th style={{ width: 100 }}>{t("common.type")}</th>
            <th style={{ width: 84 }}>{currencySymbol(currencyOf(s))}/h</th>
            <th style={{ width: 148 }}>{t("insights.validFrom")}</th>
            <th>{t("common.person")}</th>
            <th>{t("common.role")}</th>
            <th>{t("common.project")}</th>
            <th>{t("insights.service")}</th>
            <th style={{ width: 40 }} />
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td>
                <SelectMenu label={t("common.type")} bare disabled={!edit} value={r.kind} options={[{ value: "sell", label: t("insights.sale") }, { value: "cost", label: t("insights.cost2") }]} onChange={(v) => set(r.id, { kind: v as Rate["kind"] })} />
              </td>
              <td>
                <Field label={t("insights.rate")} type="number" value={String(r.amount)} disabled={!edit} onCommit={(v) => Number.isFinite(Number(v)) && set(r.id, { amount: Number(v) })} />
              </td>
              <td>
                <Field label={t("insights.validFrom")} type="date" value={r.validFrom} disabled={!edit} onCommit={(v) => v && set(r.id, { validFrom: v })} />
              </td>
              <td>
                <SelectMenu label={t("common.person")} bare disabled={!edit} value={r.personId ?? ""} options={people} onChange={(v) => set(r.id, { personId: v || undefined })} />
              </td>
              <td>
                <SelectMenu label={t("common.role")} bare disabled={!edit} value={r.role ?? ""} options={roles} onChange={(v) => set(r.id, { role: v || undefined })} />
              </td>
              <td>
                <SelectMenu label={t("common.project")} bare disabled={!edit} value={r.projectId ?? ""} options={projects} onChange={(v) => set(r.id, { projectId: v || undefined })} />
              </td>
              <td>
                <SelectMenu label={t("insights.service")} bare disabled={!edit} value={r.serviceTypeId ?? ""} options={services} onChange={(v) => set(r.id, { serviceTypeId: v || undefined })} />
              </td>
              <td>{edit && <IconBtn label={t("common.remove")} small icon={<Trash2 size={15} />} onClick={() => {
                mutate(t("insights.hourlyRateRemoved"), (d) => removeRate(d, r.id));
                toast(t("insights.hourlyRateRemoved"), { label: t("common.undo"), run: undoThis() });
              }} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && (
        <Btn variant="ghost" icon={<Plus size={15} />} onClick={() => mutate(t("insights.hourlyRateCreated"), (d) => void addRate(d, { kind: "sell", amount: 90, validFrom: new Date().toISOString().slice(0, 10) }))}>
          {t("insights.hourlyRate")}
        </Btn>
      )}
    </div>
  );
}

function Centers({ s, edit }: { s: State; edit: boolean }) {
  const b = billingSetup(s);
  const [name, setName] = useState("");
  const add = () => {
    const v = name.trim();
    if (!v || b.costCenters.includes(v)) return;
    mutate(t("insights.costCenterCreated"), (d) => void ensureBilling(d).costCenters.push(v));
    setName("");
  };
  return (
    <div className="ins-settings-body">
      <div className="ins-chips">
        {b.costCenters.map((c) => (
          <span key={c} className="app-tag">
            {c}
            {edit && (
              <button type="button" className="ins-chip-x" aria-label={t("insights.remove", { c })} data-tip={t("insights.remove", { c })} onClick={() => mutate(t("insights.costCenterRemoved"), (d) => void (ensureBilling(d).costCenters = ensureBilling(d).costCenters.filter((x) => x !== c)))}>
                ×
              </button>
            )}
          </span>
        ))}
        {!b.costCenters.length && <span className="app-muted">{t("common.none")}</span>}
      </div>
      {edit && (
        <div className="ins-inline-form">
          <input className="app-input" aria-label={t("insights.newCostCenter")} placeholder={t("insights.newCostCenter")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <Btn onClick={add} disabled={!name.trim()}>
            {t("common.add")}
          </Btn>
        </div>
      )}
      <FormRow label={t("insights.billableWithoutService")}>
        <Checkbox checked={b.defaultBillable} label={t("insights.billableByDefault")} onChange={(v) => edit && mutate(t("insights.defaultChanged"), (d) => void (ensureBilling(d).defaultBillable = v))} />
      </FormRow>
    </div>
  );
}

const OTHERS: Record<"off" | "projects" | "people", string> = {
  get off() { return t("insights.everyoneOnlySeesTheirOwn"); },
  get projects() { return t("insights.authorizedPeopleSeeProjectTotals"); },
  get people() { return t("insights.authorizedPeopleAlsoSeeTime"); },
};

/**
 * Nach „Nicht teilen“ liegen gebliebene Stundendateien (#225): die Verwaltung sieht alle, die ihre Ablage zeigt, sonst
 * nur die eigenen. Erneut versuchen: Verwaltung stößt alle Geräte neu an, sonst nur dieses Gerät
 */
function HoursLeft({ s, edit }: { s: State; edit: boolean }) {
  const left = hoursLeft(s);
  const count = left ? (edit ? left.team : left.own) : 0;
  if (!left || !count) return null;
  const retry = () => {
    if (edit) mutate(t("insights.sharingChanged"), (d) => retryProjectHoursOff(d), { undoable: false });
    else
      applyExternal((d) => {
        if (!d.graph) return false;
        delete d.graph.hoursOffDone;
        delete d.graph.hoursOffTries;
      });
    return import("../../graph/boot").then((m) => m.graphSync()?.syncNow());
  };
  return (
    <div className="ins-hours-left" data-testid="hours-left">
      <span className="app-secondary">{t("insights.projectHoursLeft", { count })}</span>
      {left.stopped && <Btn variant="ghost" onClick={retry}>{t("insights.projectHoursRetry")}</Btn>}
    </div>
  );
}

function Access({ s, edit }: { s: State; edit: boolean }) {
  const policy = insightsPolicy(s);
  const by = s.people.find((p) => p.id === policy.allowedBy);
  // eben selbst von geteilt auf „Nicht teilen“ gestellt (#218): eine Zeile, was jetzt passiert
  const [switchedOff, setSwitchedOff] = useState(false);
  const shared = policy.projectHours === "leads" || policy.projectHours === "all";
  return (
    <div className="ins-settings-body">
      <Segments label={t("insights.otherPeopleSTime")} value={policy.others} onChange={(v) => edit && mutate(t("insights.sharingChanged"), (d) => setInsightsPolicy(d, { others: v }))} options={[{ value: "off", label: t("insights.ownOnly") }, { value: "projects", label: t("insights.projectTotals") }, { value: "people", label: t("insights.perPerson") }]} />
      <p className="app-secondary">{OTHERS[policy.others]} {t("insights.projectLeadsSeeWhatS")}</p>
      <FormRow label={t("insights.projectHours")}>
        <Segments label={t("insights.projectHours")} value={policy.projectHours ?? "off"} onChange={(v) => {
            if (!edit) return;
            setSwitchedOff(shared && v === "off");
            mutate(t("insights.sharingChanged"), (d) => setInsightsPolicy(d, { projectHours: v === "all" ? "all" : v === "leads" ? "leads" : undefined }));
          }} options={[{ value: "off", label: t("insights.projectHoursOff") }, { value: "leads", label: t("insights.projectHoursLeads") }, { value: "all", label: t("insights.projectHoursAll") }]} />
      </FormRow>
      {switchedOff && !shared && <p className="app-secondary">{t("insights.projectHoursRemoved")}</p>}
      <HoursLeft s={s} edit={edit} />
      {policy.others !== "off" && (
        <>
          <FormRow label={t("insights.authorized")}>
            <SelectMenu label={t("insights.authorized")} disabled={!edit} value={policy.viewers} options={(["owners", "selected", "members"] as const).map((v) => ({ value: v, label: POLICY_LABEL[v] }))} onChange={(v) => mutate(t("insights.sharingChanged"), (d) => setInsightsPolicy(d, { viewers: v }))} />
          </FormRow>
          {policy.viewers === "selected" && (
            <div className="ins-people">
              {s.people.map((p) => (
                <label key={p.id} className="ins-person">
                  <Checkbox checked={policy.viewerIds.includes(p.id)} label={p.name} onChange={(on) => edit && mutate(t("insights.sharingChanged"), (d) => setInsightsPolicy(d, { viewerIds: on ? [...policy.viewerIds, p.id] : policy.viewerIds.filter((x) => x !== p.id) }))} />
                  {p.name}
                </label>
              ))}
            </div>
          )}
          <FormRow label={t("insights.basis")}>
            <Field label={t("insights.basis")} value={policy.basis ?? ""} disabled={!edit} placeholder={t("insights.eGWorksAgreementOf")} onCommit={(v) => mutate(t("insights.sharingChanged"), (d) => setInsightsPolicy(d, { basis: v.trim() || undefined }))} />
          </FormRow>
          {policy.allowedAt && (
            <p className="app-muted">
              {t("insights.allowedByOn", { name: by?.name ?? t("insights.unknown"), date: fmtDate(policy.allowedAt, { year: true }) })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
