// Erster Start nach der Anmeldung (Vollbild): Pfad erkennen, dann Chef- bzw. Mitarbeiter-Pfad. Jeder Schritt ist
// überspringbar, nichts ist Pflicht, „Später einrichten“ beendet sofort. Der Stand liegt im Zustand
// (`personalSetup[me].firstRun`) – nach einem Neustart geht es beim selben Schritt weiter.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTabTrap } from "../../../ui/focusTrap";
import { ArrowRight, Bell, Briefcase, Building2, Check, ChevronLeft, Cloud, FolderTree, KeyRound, LayoutGrid, Mail, SlidersHorizontal, UserPlus, Users } from "../../../ui/icons";
import type { State } from "../../../domain/types";
import { getState, mutate, useAppState } from "../../../store/store";
import { toast } from "../../../store/ui";
import {
  FIRST_RUN_STEPS,
  companyExists,
  companyFacts,
  finishFirstRun,
  firstRunOf,
  goToStep,
  nextStep,
  prevStep,
  setFirstRunPath,
  setPresetChoice,
  skipFirstRun,
  skipTour,
  stepIndex,
  tourChapters,
  type FirstRunPath,
} from "../../../domain/firstrun";
import { applyPreset, planPreset, type CompanyPreset } from "../../../domain/company-presets";
import { PRESETS } from "../../../domain/presets";
import { canManageCompany, personalSetupOf } from "../../../domain/onboarding";
import { includedMailboxIds } from "../../../domain/onboarding-setup";
import { companySetup } from "../../../domain/workspace";
import { companyMailboxOf, startWaiting, stopWaiting, takeoverOffer, teamOf } from "../../../domain/einrichtung";
import { MODULES, moduleOn } from "../../../domain/modules";
import { defaultNumberScheme, nextNumber } from "../../../domain/numbering";
import { defaultWorkflow } from "../../../domain/status";
import { areaCountMode } from "../../../domain/intake";
import { fullAccess, waitingForAdmin } from "../../../domain/access";
import { onlyNewMissing } from "../../../graph/scopes";
import { fmtDate } from "../../../domain/dates";
import { me } from "../../../domain/selectors";
import { Btn, NamedIcon, useMobile } from "../../../ui/primitives";
import { kindIconEl } from "../../../ui/statusIcons";
import { BrandMark } from "../../../shell/Brand";
import { CompanyModules, moduleLabel } from "../naming";
import { AblagePicker, Crumbs, crumbs } from "../Ablage";
import { CompanyMailboxSetup, DeviceSetup, ImportFolders, PersonalScreen, TakeoverButton, TeamSetup } from "../Einrichtung";
import { accessContext, openFullAccess, openTour } from "./shared";
import { where } from "./where";
import { t } from "../../../i18n";
import "../../../i18n/einrichtung";
import "./firstrun.css";

const NAV = { undoable: false } as const;

export default function FirstRun() {
  const s = useAppState();
  const fr = firstRunOf(s)!;
  const mobile = useMobile();
  const steps = FIRST_RUN_STEPS[fr.path];
  const index = stepIndex(fr);
  const last = index === steps.length - 1;
  const [preset, setPreset] = useState<CompanyPreset | null>(null);

  // Vorlage der Auswahl laden (Vorschau und Übernehmen)
  useEffect(() => {
    let live = true;
    const entry = PRESETS.find((p) => p.id === fr.presetId);
    if (!entry) return setPreset(null);
    void entry.load().then((p) => live && setPreset(p));
    return () => {
      live = false;
    };
  }, [fr.presetId]);

  const next = (skip = false) => {
    // Vorlage beim Weitergehen übernehmen (nur Neues, ergänzend)
    if (fr.step === "preset" && !skip && preset && !s.setup?.presets?.some((x) => x.id === preset.id)) {
      const keys = planPreset(s, preset).filter((c) => c.status === "new").map((c) => c.key);
      mutate(t("firstRun.presetApplied", { name: preset.name }), (d) => void applyPreset(d, preset, keys));
      toast(t("firstRun.presetApplied", { name: preset.name }));
    }
    mutate(t("firstRun.title"), (d) => nextStep(d, skip), NAV);
  };
  const later = () => {
    mutate(t("firstRun.later"), (d) => skipFirstRun(d), NAV);
    toast(t("firstRun.skippedToast"));
  };
  const finish = (tour: boolean) => {
    mutate(t("firstRun.done"), (d) => {
      finishFirstRun(d);
      if (!tour) skipTour(d);
    });
    if (tour) openTour(tourChapters(getState())[0]?.id);
  };

  // Liegt über der Hülle: Tab bleibt in der Einrichtung
  const rootRef = useRef<HTMLDivElement>(null);
  useTabTrap(rootRef);
  const stepLabel = (k: string) => (k === "import" || k === "mailbox" || k === "device" ? t(`einr.step.${k}`) : t(`firstRun.step.${k}` as "firstRun.step.role"));
  return (
    <div ref={rootRef} className={`fr-root${mobile ? " is-mobile" : ""}`} role="dialog" aria-modal="true" aria-label={t("firstRun.title")}>
      {!mobile && (
        <aside className="fr-rail">
          <div className="fr-brand" data-tauri-drag-region>
            <BrandMark size={24} />
          </div>
          <ol className="fr-steps">
            {steps.map((k, i) => {
              const skipped = fr.skipped?.includes(k);
              const state = i === index ? "is-on" : i < index ? (skipped ? "is-skipped" : "is-done") : "";
              return (
                <li key={k}>
                  <button type="button" className={`fr-step ${state}`} aria-current={i === index ? "step" : undefined} onClick={() => mutate(t("firstRun.title"), (d) => goToStep(d, k), NAV)}>
                    <span className="fr-step-dot">{i < index ? skipped ? <span className="fr-dash" aria-hidden>–</span> : <Check size={12} strokeWidth={2.5} /> : i + 1}</span>
                    <span>{stepLabel(k)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          <Btn variant="ghost" className="fr-later" onClick={later}>
            {t("firstRun.later")}
          </Btn>
        </aside>
      )}
      <main className="fr-main">
        {mobile && (
          <header className="fr-mhead">
            <span className="fr-mprogress" aria-hidden>
              {steps.map((k, i) => (
                <span key={k} className={i <= index ? "is-on" : ""} />
              ))}
            </span>
            <span className="fr-mstep">{t("tour.of", { n: index + 1, count: steps.length })}</span>
            <Btn variant="ghost" onClick={later}>
              {t("firstRun.later")}
            </Btn>
          </header>
        )}
        <div className="fr-scroll">
          <div className="fr-page" key={`${fr.path}:${fr.step}`}>
            <Step s={s} step={fr.step} path={fr.path} preset={preset} />
          </div>
        </div>
        <footer className={`fr-foot${last ? " is-last" : ""}`}>
          {!mobile && <span className="fr-foot-count">{t("firstRun.stepOf", { n: index + 1, count: steps.length })}</span>}
          {index > 0 && (
            <Btn variant="ghost" icon={<ChevronLeft size={15} />} onClick={() => mutate(t("firstRun.title"), (d) => prevStep(d), NAV)}>
              {t("common.back")}
            </Btn>
          )}
          <span className="fr-spacer" />
          {last ? (
            <>
              <Btn onClick={() => finish(false)}>{t("firstRun.go")}</Btn>
              <Btn variant="primary" onClick={() => finish(true)}>
                {t("firstRun.startTour")}
              </Btn>
            </>
          ) : (
            <>
              {fr.step !== "role" && (
                <Btn variant="ghost" onClick={() => next(true)}>
                  {t("firstRun.skip")}
                </Btn>
              )}
              <Btn variant="primary" className="fr-next" onClick={() => next()}>
                {t("common.next")}
                <ArrowRight size={15} />
              </Btn>
            </>
          )}
        </footer>
      </main>
    </div>
  );
}

function Step({ s, step, path, preset }: { s: State; step: string; path: FirstRunPath; preset: CompanyPreset | null }) {
  switch (step) {
    case "role":
      return <RoleStep s={s} path={path} />;
    case "preset":
      return <PresetStep s={s} preset={preset} />;
    case "storage":
      return (
        <Page title={t("einr.pick.title")} lead={t("einr.pick.lead")} wide>
          <CurrentStorage s={s} />
          <AblagePicker s={s} onDone={() => mutate(t("firstRun.title"), (d) => nextStep(d), NAV)} />
        </Page>
      );
    case "import":
      return (
        <Page title={t("einr.import.title")} lead={t("einr.import.lead")} wide>
          <ImportFolders s={s} />
        </Page>
      );
    case "mailbox":
      return (
        <Page title={t("einr.mailbox.title")} lead={t("einr.mailbox.lead")}>
          <CompanyMailboxSetup s={s} />
        </Page>
      );
    case "team":
      return <TeamStep s={s} />;
    case "modules":
      return (
        <Page title={t("firstRun.modulesTitle")} lead={t("firstRun.modulesLead")}>
          <CompanyModules s={s} readOnly={false} />
        </Page>
      );
    case "personal":
      return (
        <Page title={t("einr.personal.title")} lead={t("einr.personal.lead")} wide>
          <PersonalScreen s={s} />
        </Page>
      );
    case "device":
      return (
        <Page title={t("einr.device.title")} lead={t("einr.device.lead")}>
          <DeviceSetup s={s} />
        </Page>
      );
    default:
      return <Summary s={s} path={path} />;
  }
}

/** Gewählte Hauptablage über dem Baustein (Brotkrumen) */
function CurrentStorage({ s }: { s: State }) {
  if (!s.setup?.origin && !s.graph?.docs?.setup) return null;
  return (
    <div className="ab-current" style={{ marginBottom: 16 }}>
      <span className="app-tag is-blue">{t("einr.pick.current")}</span>
      <Crumbs loc={companySetup(s).projectsStorage} />
    </div>
  );
}

function Page({ title, lead, children, wide }: { title: ReactNode; lead?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <section className={`fr-section${wide ? " is-wide" : ""}`}>
      <h1 className="fr-title">{title}</h1>
      {lead && <p className="fr-lead">{lead}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- Rolle

function RoleStep({ s, path }: { s: State; path: FirstRunPath }) {
  const user = me(s);
  const exists = companyExists(s);
  const manage = canManageCompany(user, s);
  const [picking, setPicking] = useState(false);
  const waiting = !!personalSetupOf(s).waitingSince;
  // Einrichtung erst nach der Anmeldung gefunden (erster Abgleich): wer sie nicht verwaltet, tritt bei
  useEffect(() => {
    if (exists && path === "owner" && !manage) mutate(t("firstRun.title"), (d) => setFirstRunPath(d, "member"), NAV);
  }, [exists, path, manage]);
  const hello = t("firstRun.hello", { name: user.name.split(" ")[0] ?? user.name });
  if (path === "local") return <Page title={hello} lead={t("firstRun.roleLocal")} />;
  // Gastkonto: klar ablehnen (keine Firma im fremden Mandanten anlegen, nichts beitreten)
  if (s.graph?.guest)
    return (
      <Page title={t("einr.guest.title")} lead={t("einr.guest.lead", { company: s.company.name })}>
        <div className="fr-callout">
          <KeyRound size={16} />
          <span>{t("einr.guest.hint")}</span>
        </div>
      </Page>
    );
  const origin = s.setup?.origin;
  const company = s.company.name;
  // Einrichtung vorhanden: beitreten (Chef-Rolle: übernehmen anbieten)
  if (exists) {
    const takeover = takeoverOffer(s);
    return (
      <Page title={manage ? t("einr.role.existsTitle", { company }) : t("einr.role.joinTitle", { company })} lead={manage ? t("einr.role.existsLead") : t("einr.role.joinLead")}>
        {origin && <p className="fr-done">{t("einr.role.joinBy", { name: origin.name, date: fmtDate(origin.at, { year: true }) })}</p>}
        {takeover && (
          <div className="fr-callout">
            <KeyRound size={16} />
            <span>
              <strong>{t("einr.role.takeoverTitle", { name: takeover.by })}</strong>
              <br />
              {t("einr.role.takeoverLead")}
            </span>
            <TakeoverButton primary />
          </div>
        )}
        {manage && (
          <div className="fr-choices" role="radiogroup" data-roving="focus" aria-label={t("firstRun.step.role")} style={{ marginTop: 16 }}>
            {option(path, "owner", <Building2 size={18} />, t("firstRun.optionOwner"), t("firstRun.optionOwnerHint"))}
            {option(path, "member", <UserPlus size={18} />, t("firstRun.optionMember"), t("firstRun.optionMemberHint"))}
          </div>
        )}
      </Page>
    );
  }
  // Keine Einrichtung gefunden: selbst einrichten | Firmenordner wählen / Link | Persönliches schon einrichten
  const choose = (value: "owner" | "pick" | "wait") => {
    setPicking(value === "pick");
    mutate(
      t("firstRun.title"),
      (d) => {
        setFirstRunPath(d, value === "owner" ? "owner" : "member");
        if (value === "wait") startWaiting(d);
        else stopWaiting(d);
      },
      NAV,
    );
  };
  const current = picking ? "pick" : path === "owner" ? "owner" : waiting ? "wait" : "pick";
  const card = (value: "owner" | "pick" | "wait", icon: ReactNode, title: string, hint: string) => (
    <button type="button" role="radio" aria-checked={current === value} className={`fr-choice${current === value ? " is-on" : ""}`} onClick={() => choose(value)}>
      <span className="fr-choice-icon">{icon}</span>
      <span className="fr-choice-text">
        <span className="fr-choice-title">
          {title}
          {value === "owner" && path === "owner" && !picking && <span className="app-tag is-blue">{t("firstRun.detected")}</span>}
        </span>
        <span className="fr-choice-hint">{hint}</span>
      </span>
      <span className="fr-radio" aria-hidden />
    </button>
  );
  return (
    <Page title={t("einr.role.notFoundTitle")} lead={t("einr.role.notFoundLead")} wide={current === "pick"}>
      <div className="fr-choices" role="radiogroup" data-roving="focus" aria-label={t("firstRun.step.role")}>
        {card("owner", <Building2 size={18} />, t("einr.role.setUp"), t("einr.role.setUpHint"))}
        {card("pick", <FolderTree size={18} />, t("einr.role.pick"), t("einr.role.pickHint"))}
        {card("wait", <UserPlus size={18} />, t("einr.role.wait"), t("einr.role.waitHint"))}
      </div>
      {current === "pick" && (
        <div style={{ marginTop: 16 }}>
          <AblagePicker s={s} mode="join" onDone={() => setPicking(false)} />
        </div>
      )}
    </Page>
  );
}

function option(path: FirstRunPath, value: FirstRunPath, icon: ReactNode, title: string, hint: string) {
  return (
    <button type="button" role="radio" aria-checked={path === value} className={`fr-choice${path === value ? " is-on" : ""}`} onClick={() => mutate(t("firstRun.title"), (d) => setFirstRunPath(d, value), NAV)}>
      <span className="fr-choice-icon">{icon}</span>
      <span className="fr-choice-text">
        <span className="fr-choice-title">{title}</span>
        <span className="fr-choice-hint">{hint}</span>
      </span>
      <span className="fr-radio" aria-hidden />
    </button>
  );
}

// ---------------------------------------------------------------- Unternehmensvorlage

function PresetStep({ s, preset }: { s: State; preset: CompanyPreset | null }) {
  const fr = firstRunOf(s)!;
  const pick = (id: string | undefined) => mutate(t("firstRun.title"), (d) => setPresetChoice(d, id), NAV);
  return (
    <Page title={t("firstRun.presetTitle")} lead={t("firstRun.presetLead")} wide>
      <div className="fr-preset">
        <div className="fr-preset-list" role="radiogroup" data-roving="focus" aria-label={t("firstRun.presetTitle")}>
          {PRESETS.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={fr.presetId === p.id} className={`fr-choice is-compact${fr.presetId === p.id ? " is-on" : ""}`} onClick={() => pick(p.id)}>
              <span className="fr-choice-icon">
                <NamedIcon name={p.icon} size={18} />
              </span>
              <span className="fr-choice-text">
                <span className="fr-choice-title">{p.name}</span>
                <span className="fr-choice-hint">{p.description}</span>
              </span>
            </button>
          ))}
          <button type="button" role="radio" aria-checked={!fr.presetId} className={`fr-choice is-compact${!fr.presetId ? " is-on" : ""}`} onClick={() => pick(undefined)}>
            <span className="fr-choice-icon">
              <SlidersHorizontal size={18} />
            </span>
            <span className="fr-choice-text">
              <span className="fr-choice-title">{t("firstRun.presetNone")}</span>
              <span className="fr-choice-hint">{t("firstRun.presetNoneHint")}</span>
            </span>
          </button>
        </div>
        <PresetPreview s={s} preset={fr.presetId ? preset : null} />
      </div>
    </Page>
  );
}

function PresetPreview({ s, preset }: { s: State; preset: CompanyPreset | null }) {
  const workflow = (preset?.workflow?.length ? preset.workflow : defaultWorkflow()).filter((x) => x.kind !== "canceled");
  const templates = preset?.templates ?? [];
  const folders = (templates[0]?.folders ?? preset?.folders ?? []).map((f) => f.name);
  const props = Array.from(new Set(templates.flatMap((x) => x.variables.map((v) => v.label)))).slice(0, 8);
  const scheme = preset?.numberScheme ?? defaultNumberScheme();
  return (
    <div className="fr-preview" aria-live="polite">
      <PreviewRow label={t("firstRun.presetStatuses")}>
        <span className="fr-flow">
          {workflow.map((st, i) => (
            <span key={`${st.name}-${i}`} className="fr-flow-item">
              {i > 0 && <ArrowRight size={12} className="app-muted" />}
              <span className="fr-chip">
                {kindIconEl(st.kind, 13)}
                {st.name}
              </span>
            </span>
          ))}
        </span>
      </PreviewRow>
      {!!templates.length && (
        <PreviewRow label={t("firstRun.presetTemplates")}>
          <span className="fr-tags">
            {templates.map((x) => (
              <span key={x.name} className="fr-chip">
                <NamedIcon name={x.icon || "folder"} size={13} />
                {x.name}
              </span>
            ))}
          </span>
        </PreviewRow>
      )}
      {!!props.length && (
        <PreviewRow label={t("firstRun.presetProps")}>
          <span className="fr-tags">
            {props.map((x) => (
              <span key={x} className="app-tag is-grey">
                {x}
              </span>
            ))}
          </span>
        </PreviewRow>
      )}
      {!!folders.length && (
        <PreviewRow label={t("firstRun.presetFolders")}>
          <span className="fr-tags">
            {folders.slice(0, 8).map((x) => (
              <span key={x} className="fr-chip is-folder">
                <FolderTree size={13} />
                {x}
              </span>
            ))}
          </span>
        </PreviewRow>
      )}
      <PreviewRow label={t("firstRun.presetNumbers")}>
        <code className="fr-code">{nextNumber(s, scheme) || "—"}</code>
      </PreviewRow>
      <PreviewRow label={t("firstRun.presetModules")}>
        <span className="fr-tags">
          {MODULES.map((m) => {
            const on = preset?.modules?.[m] ?? moduleOn(s, m);
            return (
              <span key={m} className={`fr-chip${on ? "" : " is-off"}`}>
                {on ? <Check size={12} strokeWidth={2.5} /> : <span className="fr-dash" aria-hidden>–</span>}
                {moduleLabel(m)}
              </span>
            );
          })}
        </span>
      </PreviewRow>
      <p className="fr-note">{t("firstRun.presetAdds")}</p>
    </div>
  );
}

function PreviewRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fr-prow">
      <span className="fr-prow-label">{label}</span>
      <span className="fr-prow-value">{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------- Team

function TeamStep({ s }: { s: State }) {
  const access = accessContext(s);
  // Rollen aus Teams lesbar mit TeamMember.ReadWrite.All (Liste) oder TeamMember.Read.All (ältere Freigabe)
  const readable = access.scopes.some((x) => /^teammember\.read(write)?\.all$/i.test(x));
  const roles = access.kind === "work" && !readable ? { state: "admin" as const } : null;
  return (
    <Page title={t("einr.team.title")} lead={t("einr.team.lead")}>
      {roles?.state === "admin" && (
        <div className="fr-callout">
          <KeyRound size={16} />
          <span>{t("firstRun.teamRolesMissing")}</span>
          <Btn onClick={openFullAccess}>{t("firstRun.unlock")}</Btn>
        </div>
      )}
      <TeamSetup s={s} />
    </Page>
  );
}

const NOTIFY_KEYS = ["mail", "tasks", "shared"] as const;

// ---------------------------------------------------------------- Zusammenfassung

function Summary({ s, path }: { s: State; path: FirstRunPath }) {
  const fr = firstRunOf(s)!;
  const facts = companyFacts(s);
  const access = accessContext(s);
  const waiting = waitingForAdmin(access.report).length;
  const missing = waitingForAdmin(access.report).flatMap((r) => r.missing);
  const open = (step: string) => fr.skipped?.includes(step);
  const presetName = s.setup?.presets?.at(-1)?.name;
  const owner = path === "owner" || path === "local";
  const rows: { icon: ReactNode; label: string; value: ReactNode; where: string; open?: boolean }[] = owner
    ? [
        { icon: <Briefcase size={16} />, label: t("firstRun.sumPreset"), value: presetName ?? t("firstRun.presetNone"), where: where("newProjects"), open: open("preset") },
        { icon: kindIconEl("active", 16), label: t("firstRun.sumStatuses"), value: facts.statuses.join(" → "), where: where("newProjects") },
        { icon: <NamedIcon name="folder-kanban" size={16} />, label: t("firstRun.sumTemplates"), value: facts.templates.map((x) => x.name).join(", ") || "—", where: where("templates") },
        { icon: <span className="fr-hash">#</span>, label: t("firstRun.sumNumber"), value: <code className="fr-code">{facts.nextNumber || "—"}</code>, where: where("storage") },
        ...(path === "owner"
          ? [
              { icon: <FolderTree size={16} />, label: t("einr.sum.storage"), value: crumbs(companySetup(s).projectsStorage), where: where("storage"), open: open("storage") },
              { icon: <Briefcase size={16} />, label: t("firstRun.sumProjects"), value: String(s.projects.filter((p) => !p.archived).length), where: where("sidebar"), open: open("import") },
              { icon: <Mail size={16} />, label: t("einr.sum.mailbox"), value: mailboxText(s), where: where("team"), open: open("mailbox") },
              { icon: <Users size={16} />, label: t("einr.sum.team"), value: teamOf(s).source === "none" ? t("einr.team.noTeam") : teamOf(s).name || "—", where: where("team"), open: open("team") },
            ]
          : []),
        { icon: <LayoutGrid size={16} />, label: t("firstRun.sumModules"), value: facts.modules.map(moduleLabel).join(", "), where: where("modules"), open: open("modules") },
      ]
    : [
        {
          icon: <Building2 size={16} />,
          label: personalSetupOf(s).waitingSince && !companyExists(s) ? t("einr.sum.waiting") : t("einr.sum.joined"),
          value: personalSetupOf(s).waitingSince && !companyExists(s) ? "—" : s.setup?.origin ? `${s.company.name} · ${t("einr.role.joinBy", { name: s.setup.origin.name, date: fmtDate(s.setup.origin.at, { year: true }) })}` : s.company.name,
          where: where("team"),
        },
        { icon: <Mail size={16} />, label: t("firstRun.sumMail"), value: includedMailboxIds(s).map((id) => s.mailboxes.find((m) => m.id === id)?.address).filter(Boolean).join(", "), where: where("mine"), open: open("personal") },
        { icon: <Cloud size={16} />, label: t("firstRun.sumOneDrive"), value: personalSetupOf(s).oneDriveConfirmed ? t("firstRun.on") : t("firstRun.off"), where: where("mine") },
        { icon: <Bell size={16} />, label: t("firstRun.sumNotify"), value: NOTIFY_KEYS.filter((k) => personalSetupOf(s).notify?.[k]).map((k) => ({ mail: t("firstRun.notifyMail"), tasks: t("firstRun.notifyTasks"), shared: t("firstRun.notifyShared") })[k]).join(", ") || t("firstRun.notifyOff"), where: where("mine") },
      ];
  rows.push({ icon: <span className="fr-hash">1</span>, label: t("firstRun.sumCount"), value: areaCountMode(s) === "intake" ? t("firstRun.countIntake") : t("firstRun.countAll"), where: where("mine") });
  rows.push({
    icon: <KeyRound size={16} />,
    label: t("firstRun.sumAccess"),
    value: access.mode === "local" ? t("firstRun.accessLocal") : fullAccess(access.report) ? t("firstRun.accessFull") : onlyNewMissing(missing) ? t("access.newWaiting", { count: missing.length }) : t("firstRun.accessWaiting", { count: waiting || 1 }),
    where: where("access"),
  });
  const chapters = tourChapters(s).length;
  return (
    <Page title={t("firstRun.summaryTitle")} lead={t("firstRun.summaryLead")}>
      <div className="fr-summary">
        {rows.map((r) => (
          <div key={r.label} className="fr-sum-row">
            <span className="fr-sum-icon">{r.icon}</span>
            <span className="fr-sum-main">
              <span className="fr-sum-label">{r.label}</span>
              <span className="fr-sum-value">{r.open ? <span className="app-tag is-orange">{t("firstRun.summaryOpen")}</span> : r.value}</span>
            </span>
            <span className="fr-sum-where">{r.label === t("firstRun.sumAccess") && access.mode !== "local" && !fullAccess(access.report) ? <button type="button" className="fr-link" onClick={openFullAccess}>{r.where}</button> : r.where}</span>
          </div>
        ))}
      </div>
      <p className="fr-note">{t("tour.offerText", { count: chapters, minutes: Math.max(1, Math.round(chapters * 0.4)) })}</p>
    </Page>
  );
}

/** Firmenpostfach für den Überblick */
function mailboxText(s: State): string {
  const box = companyMailboxOf(s);
  if (box?.kind === "none") return t("einr.mailbox.kindNone");
  if (box?.kind === "list") return `${box.address} · ${t("einr.mailbox.kindList")}`;
  return box?.address ?? s.mailboxes.find((m) => m.id === s.company.sharedMailboxId && m.kind === "shared")?.address ?? "—";
}
