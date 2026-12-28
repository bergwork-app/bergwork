// Arbeitsweise (Pakete 5 + 6, VERALLGEMEINERUNG.md M3–M5, Z1–Z4): Mail-Arbeitsweise, Kontaktvorschläge,
// Landesprofil (Pausen), Währung, Abwesenheit – im Unternehmen als Standard, persönlich als Abweichung –, dazu die
// eigene Arbeitszeit (Outlook bzw. persönliche Einrichtung) und Zeitkalender in „Meine Einstellungen“.

import { useEffect, useState, type ReactNode } from "react";
import { CalendarClock, Plus, Trash2 } from "../../ui/icons";
import type { BreakRule, HolidayRegion, RegionCode, State } from "../../domain/types";
import { mutate } from "../../store/store";
import { toast } from "../../store/ui";
import { ensureSetup, personalSetupOf, updatePersonalSetup } from "../../domain/onboarding";
import { behaviorHint, behaviorLabel, behaviorOn, companyBehavior, companyOldMailMonths, MAIL_BEHAVIORS, OLD_MAILS_PRESETS, OLD_MAILS_SETTLED, oldMailMonths, personalBehavior, PRE_START_MAILS_SETTLED, setCompanyBehavior, setOldMailMonths, setPersonalBehavior } from "../../domain/behavior";
import { contactSuggestionsOf, parseDomains, setBergworkStart } from "../../domain/mail";
import { bergworkStartOf } from "../../domain/selectors";
import { startOrigin } from "../../domain/mail-why";
import { DateField } from "../tasks/datefields";
import { absenceCategories, absenceSuggestions, breakRules, breaksText, CURRENCIES, currencyLabel, currencyOf, outlookHours, REGION_CODES, regionLabel, regionOf, scheduleOf, setRegion } from "../../domain/regional";
import { mailCategories, presetColor } from "../../domain/mail-tools";
import { addressShort, HOLIDAY_REGIONS, holidayRegionLabel, holidaySetting } from "../../domain/holidays";
import { outlookSettings } from "../../domain/m365";
import { dayKey, fmtDate, weekdayLabels } from "../../domain/dates";
import { fmtNumber, fmtList } from "../../i18n/format";
import { Btn, IconBtn, Segments } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { ExtLink, Section, SetRow, Toggle } from "./fields";
import { t as tr } from "../../i18n";
import "./work.css";
import { CompanyMailSharing, CompanyUnassigned, PersonalAreaCount, PersonalEventCount } from "./IntakeSettings";
import { NO_REPLY_DAYS, noReplyDays, setNoReplyDays } from "../../domain/no-reply";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

/** Frist „älter als … Monate“: übliche Werte zur Wahl, „Andere …“ für eine freie Zahl (1–120) */
function MonthsPick({ value, onChange, disabled }: { value: number; onChange: (months: number) => void; disabled?: boolean }) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const presets = OLD_MAILS_PRESETS.includes(value) ? OLD_MAILS_PRESETS : [...OLD_MAILS_PRESETS, value].sort((a, b) => a - b);
  if (custom)
    return (
      <span className="wk-months">
        <input
          className="app-input wk-months-input"
          type="number"
          min={1}
          max={120}
          autoFocus
          aria-label={tr("work.olderThanMonths")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const n = Number(draft);
            if (Number.isFinite(n) && n >= 1) onChange(n);
            setCustom(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setCustom(false);
          }}
        />
        <span className="wk-hint">{tr("work.monthsUnit")}</span>
      </span>
    );
  return (
    <SelectMenu
      className="ob-select"
      label={tr("work.olderThanMonths")}
      value={String(value)}
      disabled={disabled}
      options={[...presets.map((m) => ({ value: String(m), label: tr("work.olderThan", { count: m }) })), { value: "custom", label: tr("work.otherPeriod") }]}
      onChange={(v) => (v === "custom" ? (setDraft(String(value)), setCustom(true)) : onChange(Number(v)))}
    />
  );
}

/** Hinweissatz unter der Bezeichnung (darf umbrechen) */
const Hint = ({ children }: { children: ReactNode }) => <span className="wk-hint">{children}</span>;

// ---------------------------------------------------------------- Unternehmen

/** Unternehmenseinstellungen › Arbeitsweise */
export function CompanyWork({ s, readOnly }: { s: State; readOnly: boolean }) {
  const contacts = contactSuggestionsOf(s);
  const setContacts = (patch: Partial<typeof contacts>) => mutate(tr("work.contactSuggestionsChanged"), (d) => void (ensureSetup(d).contactSuggestions = { ...contactSuggestionsOf(d), ...patch }));
  return (
    <>
      <Section title={tr("work.mail")}>
        {MAIL_BEHAVIORS.map((id) => (
          <SetRow key={id} label={behaviorLabel(id)} tip={behaviorHint(id)} stacked={id === OLD_MAILS_SETTLED && companyBehavior(s, id)}>
            {behaviorOn(s, id) !== companyBehavior(s, id) && <span className="app-tag is-grey wk-deviate">{tr("behavior.youDeviate")}</span>}
            {id === OLD_MAILS_SETTLED && companyBehavior(s, id) && <MonthsPick value={companyOldMailMonths(s)} disabled={readOnly} onChange={(m) => mutate(tr("behavior.changed"), (d) => setOldMailMonths(d, m, "company"))} />}
            <Toggle label={behaviorLabel(id)} on={companyBehavior(s, id)} disabled={readOnly} onChange={(v) => mutate(tr("behavior.changed"), (d) => setCompanyBehavior(d, id, v))} />
          </SetRow>
        ))}
        <SetRow label={tr("work.contactSuggestions")} tip={tr("work.contactSuggestionsHint")}>
          <Toggle label={tr("work.contactSuggestions")} on={contacts.enabled} disabled={readOnly} onChange={(enabled) => setContacts({ enabled })} />
        </SetRow>
        {contacts.enabled && (
          <SetRow label={tr("work.excludeDomains")} tip={tr("work.excludeDomainsHint")}>
            <DomainsInput value={contacts.excludeDomains} disabled={readOnly} onChange={(excludeDomains) => setContacts({ excludeDomains })} />
          </SetRow>
        )}
        <CompanyMailSharing s={s} readOnly={readOnly} />
      </Section>
      <CompanyUnassigned s={s} readOnly={readOnly} />
      <Section title={tr("work.regionAndTime")}>
        <SetRow label={tr("region.breakRule")} hint={<Hint>{breaksText(breakRules(s))}</Hint>}>
          <SelectMenu
            className="ob-select"
            label={tr("region.breakRule")}
            value={regionOf(s).country}
            disabled={readOnly}
            options={REGION_CODES.map((c) => ({ value: c, label: regionLabel(c) }))}
            onChange={(v) => mutate(tr("region.changed"), (d) => setRegion(d, v as RegionCode))}
          />
        </SetRow>
        {regionOf(s).country === "custom" && <BreakEditor rules={regionOf(s).breaks ?? []} readOnly={readOnly} />}
        <Holidays s={s} readOnly={readOnly} />
        <SetRow label={tr("region.currency")} tip={tr("region.currencyHint")}>
          <SelectMenu
            className="ob-select"
            label={tr("region.currency")}
            value={currencyOf(s)}
            disabled={readOnly}
            options={[...new Set([...CURRENCIES, currencyOf(s)])].map((c) => ({ value: c, label: currencyLabel(c) }))}
            onChange={(v) => mutate(tr("region.currencyChanged"), (d) => void (ensureSetup(d).currency = v))}
          />
        </SetRow>
        <AbsenceCategories s={s} readOnly={readOnly} />
      </Section>
    </>
  );
}

/**
 * Gesetzliche Feiertage: Bundesland mit Herkunft („erkannt aus der Firmenadresse (88212 Talheim)“ / „selbst gewählt“),
 * wählbar; dazu 24./31.12. als halbe Arbeitstage
 */
function Holidays({ s, readOnly }: { s: State; readOnly: boolean }) {
  const h = holidaySetting(s);
  const source = h.source === "address" ? tr("holiday.fromAddress", { address: addressShort(s.company.address) }) : h.source === "chosen" ? tr("holiday.chosen") : tr("holiday.notDetected");
  const write = (patch: { region?: HolidayRegion | "none"; halfDays?: boolean }, label: string) =>
    mutate(label, (d) => {
      const setup = ensureSetup(d);
      const next = { ...setup.holidays, ...patch };
      if (!next.region) delete next.region;
      if (!next.halfDays) delete next.halfDays;
      setup.holidays = Object.keys(next).length ? next : undefined;
    });
  return (
    <>
      <SetRow label={tr("holiday.row")} hint={<Hint>{source}</Hint>}>
        <span className="wk-actions">
          {h.source === "chosen" && h.detected && (
            <Btn variant="ghost" disabled={readOnly} onClick={() => write({ region: undefined }, tr("holiday.changed"))}>
              {tr("holiday.useAddress")}
            </Btn>
          )}
          <SelectMenu
            className="ob-select"
            label={tr("holiday.row")}
            value={h.region ?? "none"}
            disabled={readOnly}
            options={[...HOLIDAY_REGIONS.map((c) => ({ value: c, label: holidayRegionLabel(c) })), { value: "none", label: tr("holiday.none") }]}
            onChange={(v) => write({ region: v as HolidayRegion | "none" }, tr("holiday.changed"))}
          />
        </span>
      </SetRow>
      <SetRow label={tr("holiday.halfDays")}>
        <Toggle label={tr("holiday.halfDays")} on={h.halfDays} disabled={readOnly} onChange={(halfDays) => write({ halfDays }, tr("holiday.halfDaysChanged"))} />
      </SetRow>
    </>
  );
}

/** Domains als Freitext (Komma/Leerzeichen); gespeichert beim Verlassen */
function DomainsInput({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [text, setText] = useState(value.join(", "));
  // am Inhalt, nicht am Array hängen (die Vorgabe entsteht bei jedem Zeichnen neu; sonst ginge Getipptes verloren)
  const joined = value.join(", ");
  useEffect(() => setText(joined), [joined]);
  const commit = () => {
    const next = parseDomains(text);
    if (next.join() !== value.join()) onChange(next);
    else setText(value.join(", "));
  };
  return (
    <input
      className="app-input wk-domains"
      aria-label={tr("work.excludeDomains")}
      placeholder={tr("work.domainsPlaceholder")}
      value={text}
      disabled={disabled}
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** Eigene Pausenstufen (Landesprofil „Eigene Regel“) */
function BreakEditor({ rules, readOnly }: { rules: BreakRule[]; readOnly: boolean }) {
  const write = (next: BreakRule[]) =>
    mutate(tr("region.changed"), (d) => {
      ensureSetup(d).region = { country: "custom", breaks: next };
    });
  return (
    <div className="wk-breaks">
      {rules.map((b, i) => (
        <div key={i} className="wk-break">
          <span className="app-secondary">{tr("region.moreThan")}</span>
          <NumberInput label={tr("region.hoursOfWork")} value={b.afterHours} step={0.5} disabled={readOnly} onCommit={(v) => write(rules.map((x, j) => (j === i ? { ...x, afterHours: v } : x)))} />
          <span className="app-secondary">{tr("region.hoursAtLeast")}</span>
          <NumberInput label={tr("region.minutesOfBreak")} value={b.minutes} step={5} disabled={readOnly} onCommit={(v) => write(rules.map((x, j) => (j === i ? { ...x, minutes: v } : x)))} />
          <span className="app-secondary">{tr("region.minutesBreak")}</span>
          {!readOnly && <IconBtn small label={tr("common.remove")} icon={<Trash2 size={14} />} onClick={() => write(rules.filter((_, j) => j !== i))} />}
        </div>
      ))}
      {!readOnly && (
        <Btn variant="ghost" icon={<Plus size={14} />} onClick={() => write([...rules, rules.length ? { afterHours: (rules.at(-1)?.afterHours ?? 6) + 3, minutes: (rules.at(-1)?.minutes ?? 30) + 15 } : { afterHours: 6, minutes: 30 }])}>
          {tr("region.addStep")}
        </Btn>
      )}
    </div>
  );
}

function NumberInput({ value, onCommit, label, step, disabled }: { value: number; onCommit: (v: number) => void; label: string; step: number; disabled?: boolean }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const commit = () => {
    const n = Number(v.replace(",", "."));
    if (Number.isFinite(n) && n >= 0 && n !== value) onCommit(n);
    else setV(String(value));
  };
  return <input className="app-input wk-num" type="number" min={0} step={step} aria-label={label} value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

/** Outlook-Kategorien, die einen ganztägigen Termin zur Abwesenheit machen (Hauptlisten aller Postfächer) */
function AbsenceCategories({ s, readOnly }: { s: State; readOnly: boolean }) {
  const chosen = absenceCategories(s);
  const known = mailCategories(
    s,
    s.mailboxes.map((m) => m.id),
  );
  const names = [...known.map((c) => c.displayName), ...chosen.filter((c) => !known.some((k) => k.displayName.toLowerCase() === c.toLowerCase()))];
  const toggle = (name: string) =>
    mutate(tr("region.absenceChanged"), (d) => {
      const list = absenceCategories(d);
      const on = list.some((c) => c.toLowerCase() === name.toLowerCase());
      ensureSetup(d).absenceCategories = on ? list.filter((c) => c.toLowerCase() !== name.toLowerCase()) : [...list, name];
    });
  return (
    <SetRow label={tr("region.absence")} tip={tr("region.absenceHint")} stacked>
      <span className="wk-cats" role="group" aria-label={tr("region.absenceCategories")}>
        {names.map((name) => {
          const on = chosen.some((c) => c.toLowerCase() === name.toLowerCase());
          const color = presetColor(known.find((k) => k.displayName === name)?.color);
          return (
            <button key={name} type="button" className={`wk-cat${on ? " is-on" : ""}`} aria-pressed={on} disabled={readOnly} onClick={() => toggle(name)}>
              <span className="wk-cat-dot" style={{ background: `var(--tc-${color})` }} />
              {name}
            </button>
          );
        })}
        {!names.length && <span className="app-muted">{tr("region.noCategories")}</span>}
      </span>
    </SetRow>
  );
}

// ---------------------------------------------------------------- Person

/** Meine Einstellungen › Postfächer: Mail-Arbeitsweise (wie Unternehmen / an / aus) */
export function PersonalMailWork({ s }: { s: State }) {
  return (
    <Section title={tr("work.mail")}>
      <PersonalAreaCount s={s} />
      <PersonalEventCount s={s} />
      <SetRow label={tr("mail.noReply")} tip={tr("work.noReplyHint")}>
        <SelectMenu
          className="ob-select"
          label={tr("mail.noReply")}
          value={String(noReplyDays(s))}
          options={[...new Set([1, 2, NO_REPLY_DAYS, 5, 7, 14, noReplyDays(s)])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: tr("work.noReplyAfter", { count: n }) }))}
          onChange={(v) => mutate(tr("behavior.changed"), (d) => setNoReplyDays(d, Number(v)))}
        />
      </SetRow>
      {MAIL_BEHAVIORS.map((id) => {
        const own = personalBehavior(s, id);
        return (
          <SetRow key={id} label={behaviorLabel(id)} tip={behaviorHint(id)} stacked={id === OLD_MAILS_SETTLED && behaviorOn(s, id)}>
            <SelectMenu
              className="ob-select"
              label={behaviorLabel(id)}
              value={own === undefined ? "company" : own ? "on" : "off"}
              options={[
                { value: "company", label: tr("behavior.likeCompany", { value: companyBehavior(s, id) ? tr("behavior.on") : tr("behavior.off") }) },
                { value: "on", label: tr("behavior.on") },
                { value: "off", label: tr("behavior.off") },
              ]}
              onChange={(v) => mutate(tr("behavior.changed"), (d) => setPersonalBehavior(d, id, v === "company" ? null : v === "on"))}
            />
            {id === OLD_MAILS_SETTLED && behaviorOn(s, id) && <MonthsPick value={oldMailMonths(s)} onChange={(m) => mutate(tr("behavior.changed"), (d) => setOldMailMonths(d, m, "personal"))} />}
          </SetRow>
        );
      }).flatMap((row, i) => (MAIL_BEHAVIORS[i] === PRE_START_MAILS_SETTLED ? [row, <StartRow key="start" s={s} />] : [row]))}
    </Section>
  );
}

/**
 * Beginn mit berg:work: Datum mit Herkunft (automatisch aus dem ersten Abgleich bzw. der Einrichtung, oder von Hand),
 * „Automatisch“ nimmt die eigene Wahl zurück. Rückmeldung 24.11.2026: Ableitungen sichtbar und wählbar.
 */
function StartRow({ s }: { s: State }) {
  const start = bergworkStartOf(s);
  const set = (at: string | null) => mutate(tr("mailcount.startChanged"), (d) => setBergworkStart(d, at));
  return (
    <SetRow label={tr("mailcount.start")} tip={tr("mailcount.startTip")}>
      <span className="ob-start" data-tip={start.from === "manual" && start.auto ? tr("mailcount.startManualTip", { date: fmtDate(start.auto, { year: true }) }) : undefined}>
        <span className="app-muted">{startOrigin(s)}</span>
        {start.from === "manual" && (
          <Btn variant="ghost" onClick={() => set(null)}>
            {tr("mailcount.startAuto")}
          </Btn>
        )}
        <DateField label={tr("mailcount.start")} value={start.at ? dayKey(start.at) : undefined} onChange={(k) => k && set(new Date(`${k}T00:00:00`).toISOString())} />
      </span>
    </SetRow>
  );
}

/** [JS-Wochentag, Kürzel] ab Montag */
const weekdays = (): [number, string][] => weekdayLabels().map((label, i) => [(i + 1) % 7, label]);

/** „Mo–Fr“ bzw. „Mo, Di, Do“ */
function daysText(days: number[]): string {
  const list = weekdays().filter(([n]) => days.includes(n));
  const idx = list.map(([n]) => (n + 6) % 7);
  const run = list.length > 2 && idx.every((x, i) => i === 0 || x === idx[i - 1]! + 1);
  return run ? `${list[0]![1]}–${list.at(-1)![1]}` : fmtList(list.map(([, l]) => l));
}

/** Meine Einstellungen › Arbeitszeit: Sollzeit (Outlook oder eigene), Zeitkalender, Abwesenheit */
export function WorkingTime({ s }: { s: State }) {
  const ps = personalSetupOf(s);
  const wh = outlookHours(s);
  const plan = scheduleOf(s);
  const own = plan.source === "personal";
  const set = (patch: Parameters<typeof updatePersonalSetup>[1], label = tr("insights.workingTimeChanged")) => mutate(label, (d) => updatePersonalSetup(d, patch));
  const summary = tr("work.scheduleSummary", { days: daysText(plan.days), hours: fmtNumber(plan.weekHours, { maximumFractionDigits: 2 }) });
  const suggestions = absenceSuggestions(s);
  const cats = absenceCategories(s);
  return (
    <>
      <Section title={tr("work.targetTime")} actions={wh ? <ExtLink app="outlook" href={outlookSettings("calendar")} quiet>{tr("work.workingHoursInOutlook")}</ExtLink> : undefined}>
        <SetRow label={summary} hint={<Hint>{own ? tr("work.ownHint") : wh ? tr("work.fromOutlookHint", { start: wh.start, end: wh.end }) : tr("work.fallbackHint")}</Hint>}>
          <Segments
            label={tr("work.targetTime")}
            value={own ? "own" : "auto"}
            onChange={(v) => (v === "own" ? set({ weekHours: plan.weekHours, workDays: plan.days }) : set({ weekHours: undefined, workDays: undefined }))}
            options={[
              { value: "auto", label: wh ? tr("work.fromOutlook") : tr("work.standard") },
              { value: "own", label: tr("work.ownTime") },
            ]}
          />
        </SetRow>
        {own && (
          <>
            <SetRow label={tr("insights.hoursPerWeek")}>
              <span className="wk-inline">
                <NumberInput label={tr("insights.hoursPerWeek")} value={plan.weekHours} step={0.5} onCommit={(weekHours) => set({ weekHours })} />
                <span className="app-secondary">{tr("insights.hours")}</span>
              </span>
            </SetRow>
            <SetRow label={tr("insights.workingDays")}>
              <span className="wk-days" role="group" aria-label={tr("insights.workingDays")}>
                {weekdays().map(([n, l]) => (
                  <button key={n} type="button" aria-pressed={plan.days.includes(n)} className={`wk-day${plan.days.includes(n) ? " is-on" : ""}`} onClick={() => set({ workDays: plan.days.includes(n) ? plan.days.filter((x) => x !== n) : [...plan.days, n].sort() })}>
                    {l}
                  </button>
                ))}
              </span>
            </SetRow>
          </>
        )}
      </Section>
      <Section title={tr("insights.eventsInOutlook")}>
        <SetRow label={tr("insights.timeSegmentsAsOutlookEvents")} hint={<Hint>{tr("insights.calendarBergworkTimePrivate")}</Hint>}>
          <Toggle label={tr("insights.timeSegmentsAsOutlookEvents")} on={ps.timeCalendar !== false} onChange={(v) => set({ timeCalendar: v })} />
        </SetRow>
        <SetRow label={tr("insights.workingTimeAsOutlookEvents")}>
          <Toggle label={tr("insights.workingTimeAsOutlookEvents")} on={!!ps.timeCalendarWork} onChange={(v) => set({ timeCalendarWork: v })} />
        </SetRow>
      </Section>
      <Section title={tr("region.absence")}>
        <SetRow label={tr("work.absenceRule")} hint={<Hint>{cats.length ? tr("work.absenceRuleCategories", { categories: fmtList(cats.map((text) => tr("work.quoted", { text })), "disjunction") }) : tr("work.absenceRuleOof")}</Hint>} />
        {suggestions.map((e) => (
          <SetRow key={e.id} icon={<CalendarClock size={16} />} label={e.title} hint={<Hint>{tr("work.notCountedAsAbsence", { date: fmtDate(e.start, { weekday: true }) })}</Hint>}>
            <Btn
              onClick={() => {
                mutate(tr("work.markedAbsent"), (d) => {
                  const x = d.events.find((y) => y.id === e.id);
                  if (x) x.showAs = "oof";
                });
                toast(tr("work.markedAbsentToast", { title: e.title }));
              }}
            >
              {tr("work.countAsAbsent")}
            </Btn>
          </SetRow>
        ))}
      </Section>
    </>
  );
}
