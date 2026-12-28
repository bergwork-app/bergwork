// „Vorlage anwenden …“ (Unternehmenseinstellungen): Unternehmensvorlage wählen, Vorschau aller Änderungen, nur Neues
// übernehmen – Bestehendes bleibt (ergänzend, auch nachträglich). Das spätere Onboarding nutzt dieselbe Funktion.

import { useEffect, useMemo, useState } from "react";
import { Building2, ChevronLeft } from "../../ui/icons";
import type { DialogProps } from "../registry";
import { mutate, useAppState } from "../../store/store";
import { toast } from "../../store/ui";
import { applyPreset, planPreset, type CompanyPreset, type PresetArea, type PresetChange } from "../../domain/company-presets";
import { PRESETS } from "../../domain/presets";
import { canManageCompany } from "../../domain/onboarding";
import { me } from "../../domain/selectors";
import { Btn, Checkbox, Dialog, NamedIcon } from "../../ui/primitives";
import { ExtLink } from "./fields";
import { t as tr } from "../../i18n";
import "./preset.css";
import "../../i18n/einstellungen";

const AREA_ORDER: PresetArea[] = ["workflow", "kindLabels", "template", "setup", "modules", "behavior", "category"];

function areaLabel(a: PresetArea): string {
  switch (a) {
    case "workflow":
    case "kindLabels":
      return tr("status.workflow");
    case "template":
      return tr("common.templates");
    case "setup":
      return tr("presets.areaSetup");
    case "modules":
    case "behavior":
      return tr("presets.areaModules");
    case "category":
      return tr("presets.areaCategories");
  }
}

export default function PresetDialog({ onClose }: DialogProps<{ type: "company-preset" }>) {
  const s = useAppState();
  const readOnly = !canManageCompany(me(s), s);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [preset, setPreset] = useState<CompanyPreset | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());

  useEffect(() => {
    setPreset(null);
    setOff(new Set());
    const entry = PRESETS.find((p) => p.id === pickedId);
    if (!entry) return;
    let live = true;
    void entry.load().then((p) => live && setPreset(p));
    return () => {
      live = false;
    };
  }, [pickedId]);

  const plan = useMemo(() => (preset ? planPreset(s, preset) : []), [s, preset]);
  const fresh = plan.filter((c) => c.status === "new" && !off.has(c.key));
  const groups = useMemo(() => {
    const out = new Map<string, PresetChange[]>();
    for (const a of AREA_ORDER) for (const c of plan.filter((x) => x.area === a)) out.set(areaLabel(a), [...(out.get(areaLabel(a)) ?? []), c]);
    return [...out];
  }, [plan]);

  const apply = () => {
    if (!preset) return;
    let n = 0;
    mutate(tr("presets.applied", { name: preset.name }), (d) => void (n = applyPreset(d, preset, fresh.map((c) => c.key))));
    onClose();
    toast(tr("presets.appliedToast", { count: n, name: preset.name }));
  };

  return (
    <Dialog
      title={preset ? preset.name : tr("presets.title")}
      icon={preset ? <NamedIcon name={preset.icon} size={18} /> : <Building2 size={18} />}
      onClose={onClose}
      width={720}
      className="pr-dialog"
      footer={
        preset ? (
          <>
            <Btn variant="ghost" icon={<ChevronLeft size={14} />} onClick={() => setPickedId(null)}>
              {tr("common.back")}
            </Btn>
            <span className="app-spacer" />
            <Btn variant="primary" disabled={readOnly || !fresh.length} onClick={apply}>
              {tr("presets.applyCount", { count: fresh.length })}
            </Btn>
          </>
        ) : undefined
      }
    >
      {!pickedId ? (
        <div className="pr-picks" role="list">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" role="listitem" className="pr-pick" onClick={() => setPickedId(p.id)}>
              <span className="pr-pick-icon">
                <NamedIcon name={p.icon} size={18} />
              </span>
              <span className="pr-pick-text">
                <span className="pr-pick-name">{p.name}</span>
                <span className="pr-pick-sub">{p.description}</span>
              </span>
              {s.setup?.presets?.some((x) => x.id === p.id) && <span className="app-tag is-grey">{tr("presets.alreadyApplied")}</span>}
            </button>
          ))}
        </div>
      ) : !preset ? (
        <div className="pr-loading app-muted">…</div>
      ) : (
        <div className="pr-plan">
          {groups.map(([label, items]) => (
            <section key={label} className="pr-group">
              <h4>{label}</h4>
              {items.map((c) => (
                <div key={c.key} className={`pr-row is-${c.status}`}>
                  {c.status === "new" ? (
                    <Checkbox checked={!off.has(c.key)} label={c.label} onChange={(v) => setOff((x) => { const n = new Set(x); if (v) n.delete(c.key); else n.add(c.key); return n; })} />
                  ) : (
                    <span className="pr-check-gap" />
                  )}
                  <span className="pr-row-main">
                    <span className="pr-row-label">{c.label}</span>
                    <span className="pr-row-detail app-ellipsis" data-tip={c.detail}>
                      {c.detail}
                    </span>
                  </span>
                  <span className="pr-row-state">{c.status === "kept" ? tr("presets.kept") : c.status === "external" ? tr("presets.inOutlook") : ""}</span>
                </div>
              ))}
            </section>
          ))}
          {plan.some((c) => c.status === "external") && (
            <ExtLink app="outlook" href="https://outlook.office.com/mail/options/general/categories" quiet>
              {tr("presets.openCategories")}
            </ExtLink>
          )}
        </div>
      )}
    </Dialog>
  );
}
