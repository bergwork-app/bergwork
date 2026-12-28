// Gemeinsame Teile der neuen Einrichtung (ABLAUF.md 20.11.2026) – dieselben Bausteine in der Ersteinrichtung
// (firstrun/FirstRun.tsx) und in den Unternehmens-/persönlichen Einstellungen: Projekte übernehmen, Firmenpostfach mit
// Sofortprobe, Team & Rechte (Team aus der Ablage, Verwalter, Übernahme), Persönlich auf einem Bildschirm, Dieser PC,
// echte Anzeige der Admin-Zustimmung, Gesperrt-Hinweis. Wo die App etwas erkennt, steht die Herkunft daneben und man
// kann selbst wählen (Grundsatz 7).

import { useEffect, useState, useSyncExternalStore } from "react";
import { Bell, Building2, Check, Cloud, Copy, FolderTree, HardDrive, KeyRound, Mail, Pin, RefreshCw, Users } from "../../ui/icons";
import type { MailboxProbe, State, StorageLocation } from "../../domain/types";
import { addProjectFolder, detachBaseProjects, moveProjectFolder, projectBases, removeProjectFolder, sharedWithOf, updateProjectFolder } from "../../domain/project-bases";
import { applyExternal, getState, mutate, useAppState } from "../../store/store";
import { confirmAction, openDialog, toast, useUIValue } from "../../store/ui";
import { companyExists, reopenAsMember } from "../../domain/firstrun";
import { me } from "../../domain/selectors";
import { fmtDate, fmtRelative } from "../../domain/dates";
import { canManageCompany, confirmOneDrive, hasMsRole, isTeamMember, isTeamOwner, personalSetupOf, rolesUnknown, setTimeTracking, timeTrackingEnabled, updatePersonalSetup } from "../../domain/onboarding";
import { MS_ROLE_LABEL, includedMailboxIds, toggleCalendar, toggleMailbox, updateSetup } from "../../domain/onboarding-setup";
import { adoptFolders, canEditStewards, canTakeOver, handOver, setCoSteward, stewardLostRole, excludeFolderProject, companyMailboxOf, isMailAddress, joinReady, keepOwnSetup, rivalOffer, localPathOn, mailboxProbeOf, mailboxSuggestions, setCompanyMailbox, setMailboxProbe, setTeam, stewardName, stopWaiting, takeOver, takeoverOffer, teamOf } from "../../domain/einrichtung";
import { companySetup, currentDevice, detectFolders, ignoreFolder, oneDriveStorage, oneDriveSyncUrl, storageLabel, storageUrl } from "../../domain/workspace";
import { storageLocalPath } from "../../platform/localfs";
import { syncRootsHere } from "../../platform/filesync";
import { onQuickAccess, quickAccessStatus, refreshQuickAccess, setQuickAccess } from "../../platform/quick-access";
import { defaultNumberScheme, numberSchemeOf } from "../../domain/numbering";
import { moduleOn } from "../../domain/modules";
import { notifyOn } from "../../domain/notify";
import { areaCountMode } from "../../domain/intake";
import { accessReport, simulatedScopes, waitingForAdmin, type AccountKind } from "../../domain/access";
import { onlyNewMissing } from "../../graph/scopes";
import type { SyncedRoot } from "../../domain/storage-pick";
import { graphSync } from "../../graph/boot";
import { probeMailbox } from "../../graph/ablage";
import { faellig, msId, msPruefung, ohnePostfach } from "../../domain/ms-pruefung";
import { grundKurz, msMeldung, nachpruefen } from "../voraussetzungen/pruefen";
import { NeuPruefen } from "../voraussetzungen/NeuPruefen";
import { getMode } from "../../store/store";
import { isNative, platform } from "../../platform";
import { openAppLink } from "../../platform/external-link";
import { Avatar, Btn, Checkbox, Segments } from "../../ui/primitives";
import { useTheme } from "../../shell/theme";
import { Toggle } from "./fields";
import { AblagePicker, Crumbs } from "./Ablage";
import { t } from "../../i18n";
import "../../i18n/einrichtung";
import "../../i18n/anmeldung";
import type { NotifyPermission } from "../../platform/notify";
import "./ablage.css";
import "../../i18n/einstellungen";
import { userError } from "../../ui/errors";
import "../../i18n/ansichten";
import "../../i18n/einrichtung";
import { TeamOverview } from "../voraussetzungen/TeamOverview";
import { resolvePersonIds } from "../../domain/person-ref";
import "../../i18n/voraussetzungen";

const live = () => {
  const sync = graphSync();
  return sync?.status().account ? sync : null;
};

const mailto = (to: string, subject: string, body: string) => `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const openLink = (url: string) => void openAppLink(url);

// ---------------------------------------------------------------- Gesperrt / Übernahme

/** „Festgelegt von Jonas · ändern kann: Jonas“ + „Jonas fragen“; mit Chef-Rolle: „Einrichtung übernehmen“ */
export function LockedNote({ s }: { s: State }) {
  const user = me(s);
  if (canManageCompany(user, s)) return null;
  const steward = s.setup?.steward;
  const name = stewardName(s) ?? "";
  const takeover = canTakeOver(s);
  return (
    <div className="app-callout is-yellow ei-locked" style={{ marginBottom: 16 }}>
      <KeyRound size={16} />
      <span style={{ flex: 1 }}>
        {steward?.via === "takeover" || steward?.via === "handover" ? t("einr.lockedRole", { name }) : name ? t("einr.locked", { name }) : t("onboarding.teamOwnersAndGlobalAdministrators")}
        {!!s.setup?.coStewards?.length && ` · ${t("einr.lockedCo", { names: s.setup.coStewards.map((x) => x.name).join(", ") })}`}
      </span>
      {steward?.email && <Btn onClick={() => openLink(mailto(steward.email, t("einr.lockedAskSubject"), ""))}>{t("einr.lockedAsk", { name: name.split(" ")[0] ?? name })}</Btn>}
      {takeover && <TakeoverButton />}
    </div>
  );
}

/** Woran die Chef-Rolle erkannt wurde (Grundsatz 7: Ableitung sichtbar) */
function detectedRole(s: State): string {
  const user = me(s);
  if (hasMsRole(user, "global-admin")) return t("einr.role.detectedAdmin");
  const team = teamOf(s);
  return team.name ? t("einr.role.detectedOwner", { team: team.name }) : t("einr.role.detectedOwnerAblage");
}

export function TakeoverButton({ primary }: { primary?: boolean }) {
  return (
    <Btn
      variant={primary ? "primary" : "default"}
      onClick={() => {
        const s = getState();
        // Rückfrage mit erkannter Rolle und Folge für den bisherigen Verwalter (Prüfung Übernahme 21.11.2026)
        confirmAction(t("einr.role.confirmTitle"), t("einr.role.takeover"), () => {
          let ok = false;
          mutate(t("einr.role.takeover"), (d) => void (ok = takeOver(d)));
          if (ok) toast(t("einr.role.takenOver"));
        }, { body: t("einr.role.confirmBody", { role: detectedRole(s), name: stewardName(s) ?? "" }) });
      }}
    >
      {t("einr.role.takeover")}
    </Btn>
  );
}

// ---------------------------------------------------------------- Projekte übernehmen

/**
 * Projekte der Hauptablage (Rückmeldung 20.11.: jeden Ordner automatisch übernehmen): jeder Unterordner ist ein Projekt,
 * Bezeichnung = Ordnername, ohne Ankreuzen – schlank, bis jemand darin arbeitet (domain/folder-projects.ts). Hier nur
 * sehen und einzelne Ordner mit „Kein Projekt“ ausblenden bzw. wieder aufnehmen; Projektnummern sind optional.
 */
export function ImportFolders({ s, readOnly }: { s: State; readOnly?: boolean }) {
  const projects = s.projects.filter((p) => !p.archived).sort((a, b) => a.name.localeCompare(b.name, "de"));
  const all = detectFolders(s, { includeIgnored: true });
  const open = all.filter((f) => !f.candidate.ignored);
  const ignored = all.filter((f) => f.candidate.ignored);
  const scheme = numberSchemeOf(s);
  const shown = projects.slice(0, 200);
  return (
    <>
      {!projects.length && !open.length && <p className="app-muted">{s.graph?.lastSync || !live() ? t("einr.import.none") : t("einr.import.noneOffline")}</p>}
      {!!projects.length && (
        <>
          <p className="ab-hint app-muted">
            <Check size={13} strokeWidth={2.5} /> {t("einr.import.count", { count: projects.length })}
          </p>
          <div className="ei-rows" role="list" aria-label={t("einr.import.title")}>
            {shown.map((p) => (
              <div key={p.id} className="ei-row" role="listitem">
                <FolderTree size={15} className="app-muted" />
                <span className="ei-row-text" data-tip={p.folderOnly ? t("einr.import.asleepTip") : undefined}>
                  <span>{p.name}</span>
                  {p.folderOnly && <span className="ei-row-hint">{t("einr.import.asleep")}</span>}
                </span>
                {p.folderOnly && (
                  <Btn variant="ghost" disabled={readOnly} onClick={() => mutate(t("einr.import.never"), (d) => void excludeFolderProject(d, p.id))}>
                    {t("einr.import.never")}
                  </Btn>
                )}
              </div>
            ))}
            {projects.length > shown.length && (
              <div className="ei-row">
                <span className="ei-row-hint">{t("einr.confirm.more", { count: projects.length - shown.length })}</span>
              </div>
            )}
          </div>
        </>
      )}
      {/* Beispieldaten/älterer Stand: übrig gebliebene „Ordner ohne Projekt“ – ein Knopf, kein Ankreuzen */}
      {!!open.length && (
        <div className="ab-actions" style={{ marginTop: 12 }}>
          <Btn variant="primary" disabled={readOnly} onClick={() => {
            let ids: string[] = [];
            mutate(t("einr.import.done", { count: open.length }), (d) => void (ids = adoptFolders(d, open.map((f) => ({ candidateId: f.candidate.id, templateId: f.suggestedTemplateId ?? null })))));
            toast(t("einr.import.done", { count: ids.length }));
          }}>
            {t("einr.import.take", { count: open.length })}
          </Btn>
        </div>
      )}
      {!!ignored.length && (
        <>
          <h3 className="ei-h">{t("einr.import.ignored")}</h3>
          <div className="ei-rows">
            {ignored.map((f) => (
              <div key={f.candidate.id} className="ei-row" style={{ opacity: 0.7 }}>
                <FolderTree size={15} className="app-muted" />
                <span className="ei-row-text">{f.candidate.name}</span>
                <Btn variant="ghost" disabled={readOnly} onClick={() => (mutate(t("einr.import.again"), (d) => ignoreFolder(d, f.candidate.id, false)), void live()?.syncNow())}>
                  {t("einr.import.again")}
                </Btn>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="ei-rows" style={{ marginTop: 20 }}>
        <div className="ei-row">
          <span className="ei-row-text">
            <span>{t("einr.import.numbers")}</span>
            <span className="ei-row-hint">{t("einr.import.numbersHint")}</span>
          </span>
          <Toggle label={t("einr.import.numbers")} on={!!scheme} disabled={readOnly} onChange={(v) => mutate(t("numbering.changed"), (d) => updateSetup(d, { numberScheme: v ? defaultNumberScheme() : "" }))} />
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Firmenpostfach

/** Probe ohne Anmeldung (Beispieldaten): bekannte Firmenpostfächer sind lesbar, alles andere „kein Postfach“ */
const demoProbe = (s: State, address: string): MailboxProbe => (s.mailboxes.some((m) => m.kind === "shared" && m.address.toLowerCase() === address.toLowerCase()) ? "ok" : "notFound");

export async function runMailboxProbe(address: string): Promise<MailboxProbe> {
  const sync = live();
  const state = sync ? await probeMailbox(sync.transport, address).catch(() => "error" as const) : demoProbe(getState(), address);
  const before = mailboxProbeOf(getState(), address);
  mutate(
    t("einr.mailbox.check"),
    (d) => {
      setMailboxProbe(d, address, state);
      // eben lesbar geworden: Firmenpostfach gleich einbeziehen (abwählbar unter Persönlich)
      const box = d.mailboxes.find((m) => m.kind === "shared" && m.address.toLowerCase() === address.toLowerCase());
      if (state === "ok" && box && before !== "ok") toggleMailbox(d, box.id, true);
    },
    { undoable: false },
  );
  return state;
}

type MailboxKind = "mailbox" | "list" | "group" | "none";

/** Was die Probe nahelegt („erkannt: …“) – Vorschlag, die Wahl bleibt beim Menschen (Grundsatz 7) */
const recognized = (probe: MailboxProbe | null): MailboxKind | null => (probe === "ok" || probe === "forbidden" ? "mailbox" : probe === "notFound" ? "list" : null);

/**
 * Firmenpostfach-Schritt (für alle, Rückmeldung 20.11.: unter den möglichen Varianten selbst wählen können): vier Varianten in Alltagssprache mit Erkennungssatz – gemeinsames Postfach | Weiterleitung/
 * Verteiler | Microsoft-365-Gruppe (spätere Option, bräuchte erneute IT-Zustimmung) | keines; Adresse mit Sofortprobe
 * und „erkannt: …“-Vorschlag; bei fehlendem Vollzugriff ein fertiger Text an die IT.
 */
export function CompanyMailboxSetup({ s, readOnly }: { s: State; readOnly?: boolean }) {
  const cur = companyMailboxOf(s);
  const shared = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId && m.kind === "shared");
  const [address, setAddress] = useState(cur?.address ?? shared?.address ?? "");
  const [probe, setProbe] = useState<MailboxProbe | null>(cur?.address && cur.address === address ? (cur.probe ?? null) : null);
  const [busy, setBusy] = useState(false);
  const chosen: MailboxKind | null = cur?.kind ?? (shared ? "mailbox" : null);
  const suggestions = mailboxSuggestions(s).filter((x) => x.address !== address.toLowerCase());
  const guess = recognized(probe);
  const save = (kind: "mailbox" | "list" | "none", a = address, state = probe ?? undefined) => {
    let ok = false;
    mutate(t("einr.mailbox.title"), (d) => {
      ok = setCompanyMailbox(d, { kind, address: a, probe: state });
      // selbst lesbar: gleich in die eigenen Postfächer aufnehmen (abwählbar unter Persönlich)
      if (ok && kind === "mailbox" && state === "ok") toggleMailbox(d, d.company.sharedMailboxId, true);
    });
    if (!ok) return void toast(t("einr.mailbox.invalid"));
    toast(kind === "none" ? t("einr.mailbox.savedNone") : kind === "list" ? t("einr.mailbox.savedList", { address: a }) : t("einr.mailbox.saved", { address: a }));
    if (kind === "mailbox") void live()?.syncNow();
  };
  const check = async (value = address) => {
    const a = value.trim();
    if (!isMailAddress(a)) return void toast(t("einr.mailbox.invalid"));
    setBusy(true);
    const state = await runMailboxProbe(a);
    setProbe(state);
    setBusy(false);
    // eindeutig lesbar: gleich als gemeinsames Postfach speichern; sonst schlägt „erkannt“ vor, der Mensch wählt
    if (state === "ok") save("mailbox", a, state);
  };
  const user = me(s);
  const it = { subject: t("einr.mailbox.itSubject", { address }), body: t("einr.mailbox.itBody", { address, me: user.email || user.name }) };
  const card = (k: MailboxKind) => {
    const later = k === "group";
    const on = !later && chosen === k && (k === "none" || !address || cur?.address === address.toLowerCase());
    const key = k === "list" ? "List" : k === "none" ? "None" : k === "group" ? "Group" : "Mailbox";
    return (
      <button key={k} type="button" role="radio" aria-checked={on} aria-disabled={later} className={`ei-choice${on ? " is-on" : ""}`} disabled={readOnly || later || (k !== "none" && !isMailAddress(address))} onClick={() => save(k as "mailbox" | "list" | "none")}>
        <span className="ei-choice-text">
          <strong>
            {t(`einr.mailbox.kind${key}` as "einr.mailbox.kindList")}
            {later && <span className="app-tag is-grey" style={{ marginLeft: 8 }}>{t("einr.mailbox.later")}</span>}
            {guess === k && <span className="app-tag is-blue" style={{ marginLeft: 8 }}>{t("einr.mailbox.recognized")}</span>}
          </strong>
          <span className="ei-choice-hint">{t(`einr.mailbox.kind${key}Hint` as "einr.mailbox.kindListHint")}</span>
        </span>
      </button>
    );
  };
  return (
    <div className="ab-box">
      {cur && <p className="app-muted ab-hint">{cur.kind === "none" ? t("einr.mailbox.currentNone") : cur.kind === "list" ? t("einr.mailbox.currentList", { address: cur.address ?? "" }) : t("einr.mailbox.current", { address: cur.address ?? "" })}</p>}
      <span className="ei-mailbox-row">
        <input className="app-input" type="email" aria-label={t("einr.mailbox.address")} placeholder={t("einr.mailbox.address")} value={address} disabled={readOnly || busy} onChange={(e) => (setAddress(e.target.value), setProbe(null))} onKeyDown={(e) => e.key === "Enter" && void check()} />
        <Btn variant="primary" disabled={readOnly || busy || !address.trim()} onClick={() => check()}>
          {busy ? t("einr.mailbox.checking") : t("einr.mailbox.check")}
        </Btn>
      </span>
      {!!suggestions.length && !readOnly && (
        <span className="ei-suggest">
          {suggestions.map((x) => (
            <button key={x.address} type="button" className="app-tag is-outline" onClick={() => (setAddress(x.address), setProbe(null), void check(x.address))}>
              {x.address} · {x.source === "known" ? t("einr.mailbox.suggestKnown") : t("einr.mailbox.suggestMails", { count: x.count })}
            </button>
          ))}
        </span>
      )}
      {probe && <p className={`ei-state ${probe === "ok" ? "is-ok" : "is-bad"}`} role="status">{t(`einr.mailbox.${probe}` as "einr.mailbox.ok")}</p>}
      {probe === "forbidden" && (
        <>
          <span className="ei-row-hint">{t("einr.mailbox.itTitle")}</span>
          <pre className="ei-it">{it.body}</pre>
          <span className="ab-actions">
            <Btn icon={<Copy size={14} />} onClick={() => void navigator.clipboard?.writeText(`${it.subject}\n\n${it.body}`).then(() => toast(t("einr.mailbox.itCopied")))}>
              {t("einr.mailbox.itCopy")}
            </Btn>
            <Btn icon={<Mail size={14} />} onClick={() => openLink(mailto("", it.subject, it.body))}>
              {t("einr.mailbox.itMail")}
            </Btn>
          </span>
        </>
      )}
      <h3 className="ei-h">{t("einr.mailbox.kindTitle", { address: address.trim() || t("einr.mailbox.yourAddress") })}</h3>
      <div className="ei-choices" role="radiogroup" data-roving="focus" aria-label={t("einr.mailbox.title")}>
        {(["mailbox", "list", "group", "none"] as const).map(card)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Team & Rechte

/** Team aus der Ablage (Herkunft + ändern), Projektkanäle, wer die Einrichtung verwaltet, Übernahme */
export function TeamSetup({ s, readOnly }: { s: State; readOnly?: boolean }) {
  const team = teamOf(s);
  const joined = s.graph?.joinedTeams ?? [];
  const [changing, setChanging] = useState(false);
  const setup = companySetup(s);
  const steward = setup.steward;
  const owners = s.people.filter((p) => isTeamOwner(p));
  const sourceText = team.source === "storage" ? t("einr.team.fromStorage") : team.source === "chosen" ? t("einr.team.chosen") : team.source === "setup" ? t("teams.source.setup") : team.source === "name" ? t("teams.source.name") : "";
  return (
    <div className="ab-box">
      <div className="ei-rows">
        <div className="ei-row">
          <Users size={16} className="app-muted" />
          <span className="ei-row-text">
            <span>{team.source === "none" ? t("einr.team.noTeam") : team.name || "—"}</span>
            <span className="ei-row-hint">{team.source === "none" ? t("einr.team.noTeamHint") : sourceText}</span>
          </span>
          {!!joined.length && !readOnly && (
            <button type="button" className="ab-link" onClick={() => setChanging((x) => !x)}>
              {t("einr.team.change")}
            </button>
          )}
        </div>
        {team.source !== "none" && (
          <div className="ei-row">
            <span className="ei-row-text">
              <span>{t("einr.team.channels")}</span>
              {team.name && <span className="ei-row-hint">{t("einr.team.channelsHint", { name: team.name })}</span>}
            </span>
            <Toggle label={t("einr.team.channels")} on={setup.links.channel} disabled={readOnly || !moduleOn(s, "chat")} onChange={(v) => mutate(t("einr.team.channels"), (d) => updateSetup(d, { links: { ...companySetup(d).links, channel: v } }))} />
          </div>
        )}
      </div>
      {/* eine Zeile „Team · Besitzer · alle drin“, aufklappbar nur bei Abweichungen (features/voraussetzungen) */}
      <TeamOverview s={s} />
      {team.source === "unknown" && !!joined.length && <p className="ab-warn">{t("einr.team.notDerived")}</p>}
      {(changing || (team.source === "unknown" && !!joined.length)) && !readOnly && (
        <div className="ei-choices" role="radiogroup" data-roving="focus" aria-label={t("common.team")}>
          {joined.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={team.id === x.id} className={`ei-choice${team.id === x.id ? " is-on" : ""}`} onClick={() => (mutate(t("onboarding.teamChosen"), (d) => setTeam(d, { id: x.id, name: x.name })), setChanging(false))}>
              <Users size={15} className="app-muted" />
              <span className="ei-choice-text">
                <strong>{x.name}</strong>
              </span>
            </button>
          ))}
          <button type="button" role="radio" aria-checked={team.source === "none"} className={`ei-choice${team.source === "none" ? " is-on" : ""}`} onClick={() => (mutate(t("onboarding.teamChosen"), (d) => setTeam(d, null)), setChanging(false))}>
            <span className="ei-choice-text">
              <strong>{t("einr.team.noTeam")}</strong>
              <span className="ei-choice-hint">{t("einr.team.noTeamHint")}</span>
            </span>
          </button>
        </div>
      )}
      {!!owners.length && team.name && (
        <div className="ei-rows">
          {owners.map((p) => (
            <div key={p.id} className="ei-row">
              <Avatar person={p} size={24} title={false} />
              <span className="ei-row-text">{t("einr.team.owner", { name: p.name, team: team.name })}</span>
            </div>
          ))}
        </div>
      )}
      <h3 className="ei-h">{t("einr.team.whoManages")}</h3>
      <p className="ab-hint">{steward ? (steward.via === "takeover" ? t("einr.team.stewardTakeover", { name: steward.name, date: fmtDate(steward.since, { year: true }) }) : steward.via === "handover" ? t("einr.team.stewardHandover", { name: steward.name, date: fmtDate(steward.since, { year: true }) }) : t("einr.team.stewardSetup", { name: steward.name })) : <span data-tip={t("einr.team.stewardNoneTip")}>{t("einr.team.stewardNone")}</span>}</p>
      {steward && stewardLostRole(s) && <p className="ab-warn">{t("einr.team.lostRole", { name: steward.name, role: steward.role ? MS_ROLE_LABEL[steward.role] : "" })}</p>}
      {canTakeOver(s) && (
        <span className="ab-actions">
          <TakeoverButton primary />
        </span>
      )}
      {steward && <StewardsSetup s={s} />}
    </div>
  );
}

/** Mitverwalter benennen und Verwaltung weitergeben (Rückmeldung 21.11.2026) */
function StewardsSetup({ s }: { s: State }) {
  const [handing, setHanding] = useState(false);
  const steward = s.setup!.steward!;
  const edit = canEditStewards(s);
  const user = me(s);
  const isSteward = user.id === steward.id || (!!user.email && user.email.toLowerCase() === steward.email.toLowerCase());
  const co = s.setup?.coStewards ?? [];
  const sameAs = (p: { id: string; email: string }, x: { id: string; email: string }) => p.id === x.id || (!!p.email && !!x.email && p.email.toLowerCase() === x.email.toLowerCase());
  const colleagues = s.people.filter((p) => !!p.email && !sameAs(p, steward) && (isTeamMember(p) || rolesUnknown(s) || co.some((x) => sameAs(p, x))));
  return (
    <>
      <h3 className="ei-h">{t("einr.team.coStewards")}</h3>
      <p className="ab-hint">{t("einr.team.coStewardsHint")}</p>
      {edit ? (
        <div className="ei-rows">
          {colleagues.map((p) => (
            <label key={p.id} className="ei-row">
              <Checkbox checked={co.some((x) => sameAs(p, x))} label={p.name} onChange={(on) => mutate(on ? t("einr.team.coAdded", { name: p.name }) : t("einr.team.coRemoved", { name: p.name }), (d) => void setCoSteward(d, p.id, on))} />
              <Avatar person={p} size={24} title={false} />
              <span className="ei-row-text">
                <span>{p.name}</span>
                <span className="ei-row-hint">{p.email}</span>
              </span>
            </label>
          ))}
        </div>
      ) : (
        <p className="ab-hint">{co.length ? co.map((x) => x.name).join(", ") : t("einr.team.coStewardsNone")}</p>
      )}
      {isSteward && (
        <>
          <h3 className="ei-h">{t("einr.team.handover")}</h3>
          <p className="ab-hint">{t("einr.team.handoverHint")}</p>
          {!handing ? (
            <span className="ab-actions">
              <Btn onClick={() => setHanding(true)}>{t("einr.team.handoverStart")}</Btn>
            </span>
          ) : (
            <div className="ei-choices" role="radiogroup" data-roving="focus" aria-label={t("einr.team.handover")}>
              {colleagues.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={false}
                  className="ei-choice"
                  onClick={() =>
                    confirmAction(t("einr.team.handoverTitle", { name: p.name }), t("einr.team.handoverConfirm"), () => {
                      let ok = false;
                      mutate(t("einr.team.handover"), (d) => void (ok = handOver(d, p.id)));
                      if (ok) toast(t("einr.team.handedOver", { name: p.name }));
                      setHanding(false);
                    }, { body: t("einr.team.handoverBody", { name: p.name }) })
                  }
                >
                  <Avatar person={p} size={22} title={false} />
                  <span className="ei-choice-text">
                    <strong>{p.name}</strong>
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Persönlich (ein Bildschirm)

const NOTIFY_KEYS = ["mail", "tasks", "shared", "chat", "notices"] as const;
/** Nur in der Handy-App: Erinnerungen, die sonst Outlook meldet (mobileReminders.ts) */
const MOBILE_NOTIFY_KEYS = ["events", "due"] as const;

export function PersonalScreen({ s }: { s: State }) {
  const setup = personalSetupOf(s);
  const [theme, toggleTheme] = useTheme();
  return (
    <div className="ab-box">
      <h3 className="ei-h">{t("einr.personal.mail")}</h3>
      <PersonalMailboxes s={s} />
      <h3 className="ei-h">{t("einr.personal.calendars")}</h3>
      <PersonalCalendars s={s} />

      <h3 className="ei-h">{t("einr.personal.notify")}</h3>
      <PersonalNotify s={s} />

      <h3 className="ei-h">{t("einr.personal.more")}</h3>
      <div className="ei-rows">
        <div className="ei-row">
          <Cloud size={15} className="app-muted" />
          <span className="ei-row-text">
            <span>{t("einr.personal.oneDrive")}</span>
            <span className="ei-row-hint">{storageLabel(oneDriveStorage(s, s.me))}</span>
          </span>
          <Toggle label={t("einr.personal.oneDrive")} on={setup.oneDriveConfirmed} onChange={(v) => mutate(t("firstRun.filesUse"), (d) => (v ? confirmOneDrive(d) : updatePersonalSetup(d, { oneDriveConfirmed: false })))} />
        </div>
        {moduleOn(s, "time") && (
          <div className="ei-row">
            <span className="ei-row-text">{t("firstRun.timeTracking")}</span>
            <Toggle label={t("firstRun.timeTracking")} on={timeTrackingEnabled(s)} onChange={(v) => mutate(t("firstRun.timeTracking"), (d) => setTimeTracking(d, v))} />
          </div>
        )}
        <div className="ei-row">
          <span className="ei-row-text">{t("firstRun.theme")}</span>
          <Segments label={t("firstRun.theme")} value={theme} onChange={(v) => v !== theme && toggleTheme()} options={[{ value: "light", label: t("firstRun.themeLight") }, { value: "dark", label: t("firstRun.themeDark") }]} />
        </div>
      </div>
    </div>
  );
}

/** Benachrichtigungen und „Zahl an deinem Namen“ – derselbe Baustein in Einrichtung und Meine Einstellungen */
/** Benachrichtigungen; `count` = auch „Zahl an deinem Namen“ (Einrichtung). Meine Einstellungen zeigt die Zahl unter Mail. */
export function PersonalNotify({ s, count = true }: { s: State; count?: boolean }) {
  const notify = personalSetupOf(s).notify ?? {};
  const mobile = platform.caps.mobile && !!platform.notifications;
  const [denied, setDenied] = useState(false);
  const setNotify = async (key: (typeof NOTIFY_KEYS)[number] | (typeof MOBILE_NOTIFY_KEYS)[number], on: boolean) => {
    // erst bei Bedarf laden (sonst stünde der Chunk-Name im Startpfad, Bundle-Budget)
    const state: NotifyPermission = on ? await import("../../platform/notify").then((m) => m.notifyPermission(true)) : "default";
    setDenied(mobile && state === "denied");
    mutate(t("einr.personal.notify"), (d) => updatePersonalSetup(d, { notify: { ...(personalSetupOf(d).notify ?? {}), [key]: on } }));
  };
  const label = { mail: t("firstRun.notifyMail"), tasks: t("firstRun.notifyTasks"), shared: t("firstRun.notifyShared"), chat: t("firstRun.notifyChat"), notices: t("firstRun.notifyNotices") };
  const mobileLabel = { events: t("android.notifyEvents"), due: t("android.notifyDue") };
  return (
    <div className="ei-rows">
      {NOTIFY_KEYS.filter((k) => k !== "tasks" || moduleOn(s, "tasks")).map((k) => (
        <div key={k} className="ei-row">
          <Bell size={15} className="app-muted" />
          <span className="ei-row-text">{label[k]}</span>
          <Toggle label={label[k]} on={notifyOn(s, k)} onChange={(v) => void setNotify(k, v)} />
        </div>
      ))}
      {mobile &&
        MOBILE_NOTIFY_KEYS.filter((k) => k !== "due" || moduleOn(s, "tasks")).map((k) => (
          <div key={k} className="ei-row">
            <Bell size={15} className="app-muted" />
            <span className="ei-row-text">{mobileLabel[k]}</span>
            <Toggle label={mobileLabel[k]} on={!!notify[k]} onChange={(v) => void setNotify(k, v)} />
          </div>
        ))}
      {denied && <div className="ei-row-hint">{t("android.denied")}</div>}
      {count && <div className="ei-row">
        <span className="ei-row-text" data-tip={t("firstRun.countHint")}>
          <span>{t("firstRun.sumCount")}</span>
        </span>
        <Segments label={t("firstRun.sumCount")} value={areaCountMode(s)} onChange={(v) => mutate(t("firstRun.sumCount"), (d) => updatePersonalSetup(d, { areaCount: v }))} options={[{ value: "intake", label: t("firstRun.countIntake") }, { value: "all", label: t("firstRun.countAll") }]} />
      </div>}
    </div>
  );
}

/** Postfächer: eigenes + Firmenpostfach mit eigener Probe (lesbar / kein Vollzugriff / Verteiler / keines) */
export function PersonalMailboxes({ s }: { s: State }) {
  const user = me(s);
  const setup = personalSetupOf(s);
  const company = companyMailboxOf(s);
  const shared = s.mailboxes.find((m) => m.id === s.company.sharedMailboxId && m.kind === "shared");
  const address = company?.kind === "mailbox" ? company.address : shared?.address;
  const probe = mailboxProbeOf(s, address);
  const included = includedMailboxIds(s);
  const [busy, setBusy] = useState(false);
  // eigene Probe einmal je Öffnen (nur echte Anmeldung)
  useEffect(() => {
    if (live() && address && faellig(msPruefung(s, msId("postfach", address)))) void runMailboxProbe(address);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address]);
  const recheck = async () => {
    if (!address) return;
    setBusy(true);
    await runMailboxProbe(address);
    setBusy(false);
  };
  return (
    <div className="ei-rows">
      <div className="ei-row">
        <Mail size={16} className="app-muted" />
        <span className="ei-row-text">
          <span>{t("einr.personal.ownMailbox")}</span>
          <span className="ei-row-hint">{user.email}</span>
        </span>
        <Toggle label={t("einr.personal.ownMailbox")} on disabled tip={t("einr.personal.ownMailboxTip")} onChange={() => undefined} />
      </div>
      <div className="ei-row">
        <Mail size={16} className="app-muted" />
        <span className="ei-row-text">
          <span>{t("einr.personal.companyMailbox")}</span>
          {company?.kind === "none" || (!company && !shared) ? (
            <span className="ei-row-hint">{t("einr.personal.companyNone")}</span>
          ) : company?.kind === "list" ? (
            <span className="ei-row-hint">{t("einr.personal.companyList", { address: company.address ?? "" })}</span>
          ) : (
            <>
              <span className="ei-row-hint">{address}</span>
              {probe && <span className={`ei-state ${probe === "ok" ? "is-ok" : "is-bad"}`}>{t(`einr.mailbox.${probe}` as "einr.mailbox.ok")}</span>}
            </>
          )}
        </span>
        {address && company?.kind !== "list" && company?.kind !== "none" && (
          <>
            <Btn variant="ghost" icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void recheck()}>
              {t("einr.personal.recheck")}
            </Btn>
            {probe === "forbidden" && <Btn onClick={() => openLink(mailto("", t("einr.mailbox.itSubject", { address }), t("einr.mailbox.itBody", { address, me: user.email || user.name })))}>{t("einr.mailbox.itMail")}</Btn>}
            {shared && <Toggle label={t("einr.personal.companyMailbox")} on={included.includes(shared.id)} disabled={probe !== "ok" && probe !== undefined} tip={probe !== "ok" && probe !== undefined ? t(`einr.mailbox.${probe}` as "einr.mailbox.ok") : undefined} onChange={(v) => mutate(t("onboarding.mailbox"), (d) => toggleMailbox(d, shared.id, v))} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Kalender: eigener + Kollegen mit Freigabe-Status (eigene Probe) und „um Freigabe bitten“ */
export function PersonalCalendars({ s }: { s: State }) {
  const user = me(s);
  const setup = personalSetupOf(s);
  // Konten ohne Exchange-Postfach (Cloud-Admin u. ä.) haben keinen Kalender: nicht anbieten (#203)
  const colleagues = s.people.filter((p) => p.id !== s.me && p.email && !ohnePostfach(s, p.email));
  // Freigabe je Kollege über die Prüfstelle (domain/ms-pruefung.ts): beim Öffnen prüfen, was nie geprüft wurde oder als
  // Fehlschlag abgelaufen ist (bis 0.1.21 blieb ein einmal gemerktes „nicht freigegeben“ für immer stehen – auch nach
  // der Freigabe in Outlook und auch bei abgelaufener Anmeldung)
  const ids = colleagues.slice(0, 20).map((p) => msId("kalender", p.email));
  useEffect(() => {
    if (live()) void nachpruefen(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(",")]);
  return (
    <div className="ei-rows">
      <div className="ei-row">
        <Avatar person={user} size={22} title={false} />
        <span className="ei-row-text">{t("einr.personal.ownCalendar")}</span>
        <Toggle label={t("einr.personal.ownCalendar")} on disabled onChange={() => undefined} />
      </div>
      {colleagues.map((p) => {
        const id = msId("kalender", p.email);
        const r = msPruefung(s, id);
        const state = !r || r.temp ? undefined : r.ok ? "ok" : "none";
        const on = resolvePersonIds(s, setup.calendarIds ?? []).includes(p.id);
        return (
          <div key={p.id} className="ei-row">
            <Avatar person={p} size={22} title={false} />
            <span className="ei-row-text">
              <span>{p.name}</span>
              <span className={`ei-state ${state === "ok" ? "is-ok" : state === "none" ? "is-bad" : ""}`} data-tip={state === "none" ? (msMeldung(id, r, s) ?? undefined) : undefined}>
                {state === "ok" ? t("einr.personal.calShared") : state === "none" ? (grundKurz(id, r) ?? t("einr.personal.calNotShared")) : t("einr.personal.calUnknown")}
              </span>
            </span>
            {/* bleibt nach Erfolg stehen, damit „jetzt freigegeben ✓“ sichtbar wird */}
            <NeuPruefen id={id} nurErgebnis={state !== "none"} />
            {state === "none" && (
              <button type="button" className="ab-link" onClick={() => openLink(mailto(p.email, t("einr.personal.calAskSubject"), t("einr.personal.calAskBody", { name: p.name.split(" ")[0] ?? p.name })))}>
                {t("einr.personal.calAsk")}
              </button>
            )}
            {/* nie gesperrt: ein alter Fehlschlag darf das Einbinden nicht verhindern (der Abgleich prüft bei jedem Lauf) */}
            <Toggle label={p.name} on={on} onChange={(v) => mutate(t("einr.personal.calendars"), (d) => toggleCalendar(d, p.id, v))} />
          </div>
        );
      })}
      {!colleagues.length && (
        <div className="ei-row">
          <span className="ei-row-hint">{t("einr.personal.calNoPeople")}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Dieser PC

export function DeviceSetup({ s }: { s: State }) {
  const storage = companySetup(s).projectsStorage;
  const chosen = !!s.setup?.origin || !!s.setup?.completedAt || !!s.graph?.docs?.setup;
  const [roots, setRoots] = useState<SyncedRoot[] | null>(null);
  const load = () => void syncRootsHere().then(setRoots);
  useEffect(load, []);
  // Ordner der Hauptablage auf diesem PC: wie ihn der Dateiabgleich auflöst (Sync-Einträge des Geräts samt Unterordner-
  // Sync und Verknüpfungen, domain/sync-scope.ts), sonst aus der Liste des OneDrive-Clients. Bis 0.1.20 schrieb diese
  // Ansicht den Ordner der Hauptablage als Ordner der ganzen Bibliothek in die Geräte-Einträge – Projektordner darunter
  // zeigten dann ins Leere; die Einträge pflegt jetzt allein der Dateiabgleich (platform/sync-scopes.ts).
  const device = currentDevice(s, false);
  const fromDevice = device && storage.kind !== "network" ? storageLocalPath(storage, device) : null;
  const path = fromDevice ?? (roots ? localPathOn(storage, roots, platform.info?.platform === "win32") : null);
  if (!chosen) return <p className="app-muted">{t("einr.device.noStorage")}</p>;
  if (!isNative) return <p className="app-muted">{t("einr.device.web")}</p>;
  return (
    <div className="ab-box">
      <div className="ab-current">
        <Crumbs loc={storage} />
      </div>
      {path ? (
        <div className="ei-rows">
          <div className="ei-row">
            {storage.kind === "network" ? <HardDrive size={16} className="app-muted" /> : <Check size={16} className="app-fg-green" />}
            <span className="ei-row-text">
              <span>{storage.kind === "network" ? t("einr.device.network") : t("einr.device.here")}</span>
              <span className="ei-row-hint">{path}</span>
            </span>
            {platform.caps.reveal && <Btn onClick={() => platform.files?.reveal(path).catch((e) => toast(userError(e, "setup")))}>{t("einr.device.show")}</Btn>}
          </div>
        </div>
      ) : roots ? (
        <div className="ei-rows">
          <div className="ei-row">
            <FolderTree size={16} className="app-muted" />
            <span className="ei-row-text">
              <span>{t("einr.device.missing")}</span>
              <span className="ei-row-hint">{t("einr.device.missingHint")}</span>
            </span>
          </div>
          <div className="ei-row">
            <Btn onClick={() => openLink(storageUrl(storage))}>{t("einr.device.openSharePoint")}</Btn>
            <Btn onClick={() => openLink(oneDriveSyncUrl(storage))}>{t("einr.device.sync")}</Btn>
            <Btn variant="ghost" icon={<RefreshCw size={13} />} onClick={load}>
              {t("einr.device.recheck")}
            </Btn>
          </div>
        </div>
      ) : null}
      {platform.quickAccess && <QuickAccessRow />}
    </div>
  );
}

/**
 * Offene Projekte im Explorer-Schnellzugriff (#192): je Gerät, Standard aus; nur Windows. Angeheftet bzw. gelöst wird
 * sofort beim Umschalten (platform/quick-access.ts); von Hand Angeheftetes bleibt unberührt.
 */
function QuickAccessRow() {
  const status = useSyncExternalStore(onQuickAccess, quickAccessStatus, quickAccessStatus);
  const [busy, setBusy] = useState(false);
  useEffect(() => void refreshQuickAccess().catch(() => undefined), []);
  const label = t("einr.device.quickAccess");
  const toggle = (on: boolean) => {
    setBusy(true);
    void setQuickAccess(on)
      .catch((e) => toast(userError(e, "setup")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="ei-rows">
      <div className="ei-row">
        <Pin size={16} className="app-muted" />
        <span className="ei-row-text">
          <span>{label}</span>
          {status?.enabled && <span className="ei-row-hint">{t("einr.device.quickAccessPinned", { count: status.pinned })}</span>}
        </span>
        <Toggle label={label} on={!!status?.enabled} disabled={busy || !status} onChange={toggle} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Admin-Zustimmung (echt)

/** Stand aus den Berechtigungen der Anmeldung statt simuliertem „Zustimmen“/„Anfrage gesendet“ (Grundsatz 6) */
export function ConsentStatus({ s }: { s: State }) {
  const account = graphSync()?.status().account;
  const kind: AccountKind = account ? (account.tenantId === "9188040d-6c67-4c5b-b112-36a304b66dad" ? "personal" : "work") : getMode() === "real" ? "none" : "work";
  const report = accessReport(s, account?.scopes ?? (getMode() === "real" ? [] : simulatedScopes(s, false)), kind);
  const waiting = waitingForAdmin(report).length;
  // Büro mit älterer Freigabe: nur neue Funktionen fehlen, nichts ging verloren (#373)
  const missing = waitingForAdmin(report).flatMap((r) => r.missing);
  const newOnly = onlyNewMissing(missing);
  const checked = personalSetupOf(s).firstRun?.checkedAt;
  const setup = companySetup(s);
  const [busy, setBusy] = useState(false);
  const recheck = async () => {
    setBusy(true);
    await graphSync()?.refreshAccess().catch((e) => toast(userError(e, "setup")));
    setBusy(false);
  };
  return (
    <div className="ab-box">
      <div className="ei-rows">
        {kind === "none" ? (
          <div className="ei-row">
            <span className="ei-row-hint">{t("einr.consent.local")}</span>
          </div>
        ) : (
          <div className="ei-row">
            <KeyRound size={16} className={waiting && !newOnly ? "app-fg-orange" : "app-fg-green"} />
            <span className="ei-row-text">
              <span>{newOnly ? t("access.newWaiting", { count: missing.length }) : waiting ? t("einr.consent.waiting", { count: waiting }) : t("einr.consent.full")}</span>
              <span className="ei-row-hint">{newOnly ? t("access.newWaitingHint") : waiting ? t("einr.consent.waitingHint") : checked ? t("einr.consent.fullHint", { time: fmtRelative(checked) }) : null}</span>
            </span>
            {account && (
              <Btn variant="ghost" icon={<RefreshCw size={13} />} disabled={busy} onClick={() => void recheck()}>
                {t("einr.consent.recheck")}
              </Btn>
            )}
            {!!waiting && <Btn onClick={() => openDialog({ type: "full-access" })}>{t("einr.consent.open")}</Btn>}
          </div>
        )}
      </div>
      {!!setup.history?.length && (
        <>
          <h3 className="ei-h">{t("einr.consent.history")}</h3>
          <div className="ei-rows">
            {setup.history.map((h) => (
              <div key={`${h.at}:${h.action}`} className="ei-row">
                <span className="ei-row-hint">{h.action === "created" ? t("einr.consent.created", { name: h.by.name, date: fmtDate(h.at, { year: true }) }) : h.action === "handover" ? t("einr.consent.handover", { name: h.by.name, whom: h.whom?.name ?? "", date: fmtDate(h.at, { year: true }) }) : h.action === "co-added" ? t("einr.consent.coAdded", { name: h.by.name, whom: h.whom?.name ?? "", date: fmtDate(h.at, { year: true }) }) : h.action === "co-removed" ? t("einr.consent.coRemoved", { name: h.by.name, whom: h.whom?.name ?? "", date: fmtDate(h.at, { year: true }) }) : h.from?.name ? t("einr.consent.takeoverFrom", { name: h.by.name, from: h.from.name, date: fmtDate(h.at, { year: true }) }) : t("einr.consent.takeover", { name: h.by.name, date: fmtDate(h.at, { year: true }) })}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Hat diese Person die Chef-Rolle (für Texte) */
export const chefRole = (s: State) => hasMsRole(me(s), "team-owner", "global-admin");

// ---------------------------------------------------------------- Banner

/**
 * Hinweise außerhalb der Einrichtung: „Jonas hat berg:work für eure Firma eingerichtet – beitreten“ (wer gewartet
 * hat), „… – du hast die Chef-Rolle: übernehmen“, „wartet auf die Firmen-Einrichtung – Firmenordner wählen“.
 * „Später“ blendet bis zum nächsten Start aus.
 */
export function EinrichtungBanner() {
  const s = useAppState();
  const dialog = useUIValue("dialog");
  const [hidden, setHidden] = useState<string | null>(null);
  if (dialog || getMode() !== "real") return null;
  const join = joinReady(s);
  const take = takeoverOffer(s);
  const waiting = !!personalSetupOf(s).waitingSince && !companyExists(s);
  // zweite Einrichtung neben der eigenen (domain/setup-join.ts): vergleichen und beitreten oder eigene behalten
  const rival = !join && !take ? rivalOffer(s) : null;
  const proposal = !join && !take && !rival ? (s.graph?.proposals ?? [])[0] : undefined;
  if (rival || proposal) return <StandBanner s={s} hidden={hidden} hide={setHidden} />;
  const key = join ? "join" : take ? "takeover" : waiting ? "waiting" : null;
  if (!key || hidden === key) return null;
  const reopen = () => mutate(t("einr.banner.joinAction"), (d) => reopenAsMember(d), { undoable: false });
  return (
    <div className="ei-banner" role="status">
      <Building2 size={18} className="app-muted" />
      <span className="ei-banner-text">
        {join ? (join.by ? t("einr.banner.join", { name: join.by, company: join.company }) : t("einr.banner.joinUnknown", { company: join.company })) : take ? (take.gone ? t("anm.takeover.gone", { name: take.by }) : take.lostRole ? t("einr.banner.takeoverLostRole", { name: take.by }) : t("einr.banner.takeover", { name: take.by })) : t("einr.banner.waiting")}
      </span>
      <span className="ei-banner-actions">
        <Btn variant="ghost" onClick={() => setHidden(key)}>
          {t("einr.banner.later")}
        </Btn>
        {join && (
          <Btn variant="primary" onClick={() => mutate(t("einr.banner.joinAction"), (d) => (stopWaiting(d), reopenAsMember(d)), { undoable: false })}>
            {t("einr.banner.joinAction")}
          </Btn>
        )}
        {!join && take && <TakeoverButton primary />}
        {!join && !take && waiting && (
          <Btn variant="primary" onClick={reopen}>
            {t("einr.banner.waitingPick")}
          </Btn>
        )}
      </span>
    </div>
  );
}

/** Wo die zweite Einrichtung gefunden wurde (Herkunft, damit niemand rätselt, woher sie kommt) */
function rivalVia(r: NonNullable<NonNullable<State["graph"]>["rivalSetup"]>): string {
  const place = r.place ?? "";
  if (r.via === "team") return t("stand.rival.via.team", { place });
  if (r.via === "site") return t("stand.rival.via.site", { place });
  if (r.via === "library") return t("stand.rival.via.library", { place });
  return place ? t("stand.rival.via.search", { place }) : t("stand.rival.via.searchNoPlace");
}

/** Zweite Einrichtung bzw. Vorschläge von Kollegen (Verwalter): sichtbar, mit Wahl – nie still entschieden */
function StandBanner({ s, hidden, hide }: { s: State; hidden: string | null; hide: (k: string) => void }) {
  const rival = rivalOffer(s);
  const proposal = !rival ? (s.graph?.proposals ?? [])[0] : undefined;
  const key = rival ? `rival:${rival.at ?? rival.anchor}` : proposal ? `proposal:${proposal.itemId}:${proposal.at}` : "";
  if (!key || hidden === key) return null;
  const closeProp = (apply: boolean) => proposal && import("./JoinDialog").then((m) => m.settleWhole(proposal, apply));
  return (
    <div className="ei-banner" role="status">
      <Building2 size={18} className="app-muted" />
      <span className="ei-banner-text">
        {rival
          ? rival.by
            ? t("stand.rival", { company: rival.company ?? "", name: rival.by, date: rival.at ? fmtDate(rival.at, { year: true }) : "" })
            : t("stand.rivalUnknown", { company: rival.company ?? "" })
          : t("stand.proposal", { count: proposal!.labels.length, name: proposal!.by.name ?? proposal!.by.email ?? "", items: proposal!.labels.join(", ") })}
        {rival?.via && <span className="app-muted ei-banner-via">{rivalVia(rival)}</span>}
      </span>
      <span className="ei-banner-actions">
        {rival ? (
          <>
            <Btn variant="ghost" onClick={() => mutate(t("stand.rival.keep"), (d) => keepOwnSetup(d), { undoable: false })}>
              {t("stand.rival.keep")}
            </Btn>
            {/* alte Einrichtung archivieren (nichts gelöscht, mit Rückfrage; graph/setup-aufraeumen.ts) – nur wer verwaltet */}
            {/* i18n-ignore (Modulpfad) */}
            {canManageCompany(me(s), s) && rival.anchor.includes("/") && <Btn variant="ghost" onClick={() => import("../voraussetzungen/actions").then((m) => m.cleanupRival())}>{t("vor.cleanup")}</Btn>}
            <Btn variant="primary" onClick={() => (hide(key), openDialog({ type: "setup-join", anchor: rival.anchor, company: rival.company }))}>
              {t("stand.rival.compare")}
            </Btn>
          </>
        ) : (
          <>
            <Btn variant="ghost" onClick={() => closeProp(false)}>
              {t("stand.proposal.reject")}
            </Btn>
            {proposal!.labels.length > 1 ? (
              <Btn variant="primary" onClick={() => (hide(key), openDialog({ type: "setup-join", anchor: "", proposal: proposal!.itemId }))}>
                {t("stand.proposal.view")}
              </Btn>
            ) : (
              <Btn variant="primary" onClick={() => closeProp(true)}>
                {t("stand.proposal.apply")}
              </Btn>
            )}
          </>
        )}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- Projektordner (Überordner, eine Logik)

/**
 * Meine Einstellungen › Projektordner (Rückmeldung 20.11.): die Firmen-Hauptablage für alle (nur Anzeige, ändern unter
 * Unternehmenseinstellungen) plus beliebig viele eigene Projekt-Überordner – derselbe Ablage-Baustein mit Tiefe.
 * Entfernen löst nur aus der App, die Ordner bleiben (domain/project-bases.ts).
 */
export function PersonalProjectFolders({ s, startAdding = false }: { s: State; /** gleich mit dem Ablage-Baustein beginnen („+“ an der Projektleiste) */ startAdding?: boolean }) {
  const [adding, setAdding] = useState(startAdding);
  const bases = projectBases(s);
  const shareText = (x: string) => (x === "link:anonymous" ? t("einr.folders.linkAnyone") : x === "link:organization" ? t("einr.folders.linkOrg") : x);
  const add = (storage: StorageLocation, depth: number) => {
    let r: { id: string } | { problem: string } = { problem: "" };
    mutate(t("einr.folders.add"), (d) => void (r = addProjectFolder(d, { storage, depth, name: storage.crumbs?.at(-1) })));
    if ("problem" in r) return void toast(r.problem);
    setAdding(false);
    void live()?.syncNow();
  };
  const remove = (id: string, name: string) =>
    confirmAction(t("einr.folders.removeTitle", { name }), t("einr.folders.remove"), () => {
      mutate(t("einr.folders.remove"), (d) => removeProjectFolder(d, id));
      // rein lokal lösen – nicht über mutate, sonst entstünden Löschaufträge für Aufgaben
      applyExternal((d) => void detachBaseProjects(d, id));
    }, { body: t("einr.folders.removeBody") });
  return (
    <div className="ab-box">
      <div className="ei-rows">
        {bases.map((b, i) => {
          const shared = b.scope === "personal" ? sharedWithOf(s, b.id) : [];
          return (
            <div key={b.id} className="ei-row">
              <FolderTree size={16} className="app-muted" />
              <span className="ei-row-text">
                {b.scope === "company" ? (
                  <span>{b.name}</span>
                ) : (
                  <input
                    className="app-input"
                    aria-label={t("einr.folders.name")}
                    defaultValue={b.name}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      // geleert: wieder der gespeicherte Name statt eines leeren Felds, das nichts speichert
                      if (!v) e.target.value = b.name;
                      else if (v !== b.name) mutate(t("einr.folders.name"), (d) => void updateProjectFolder(d, b.id, { name: v }));
                    }}
                  />
                )}
                <Crumbs loc={b.storage} />
                <span className="ei-row-hint">{b.scope === "company" ? t("einr.folders.company") : shared.length ? t("einr.folders.sharedWith", { who: shared.map(shareText).join(", ") }) : t("einr.folders.onlyMe")}</span>
              </span>
              {b.scope === "personal" && (
                <>
                  <Segments label={t("einr.depth.title")} value={String(b.depth)} onChange={(v) => mutate(t("einr.depth.title"), (d) => void updateProjectFolder(d, b.id, { depth: Number(v) }))} options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? t("einr.depth.here") : t("einr.depth.deeper", { count: n }) }))} />
                  <Btn variant="ghost" disabled={i <= 1} tip={i <= 1 ? t("einr.folders.upTip") : undefined} onClick={() => mutate(t("einr.folders.up"), (d) => moveProjectFolder(d, b.id, -1))}>
                    {t("einr.folders.up")}
                  </Btn>
                  <Btn variant="ghost" onClick={() => remove(b.id, b.name)}>
                    {t("einr.folders.remove")}
                  </Btn>
                </>
              )}
            </div>
          );
        })}
      </div>
      {adding ? (
        <AblagePicker s={s} mode="personal" onPicked={add} />
      ) : (
        <span className="ab-actions">
          <Btn onClick={() => setAdding(true)}>{t("einr.folders.add")}</Btn>
        </span>
      )}
    </div>
  );
}
