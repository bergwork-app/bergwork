// Der eine Knopf je Voraussetzung (domain/voraussetzungen.ts): behebt sie selbst, wo die Rechte reichen, sonst öffnet
// er den üblichen Microsoft-Weg (Teams, Freigabe-Seite). Danach läuft alles von selbst weiter (nächster Abgleich).

import type { Prereq } from "../../domain/voraussetzungen";
import { companyTeam } from "../../domain/voraussetzungen";
import { getState, applyExternal } from "../../store/store";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { openAppLink } from "../m365/OpenIn";
import { copyText } from "../../ui/clipboard";
import { currentAppVersion } from "../../domain/doc-format";
import { t } from "../../i18n";
import "../../i18n/voraussetzungen";
export { prereqLabel, prereqText } from "./texte";

const ENTRA_GROUP_MEMBERS = (groupId: string) => `https://entra.microsoft.com/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Members/groupId/${encodeURIComponent(groupId)}`;
const teamsChat = (emails: string[], message?: string) => `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(emails.join(","))}${message ? `&message=${encodeURIComponent(message)}` : ""}`;

async function sync() {
  const { graphSync } = await import("../../graph/boot");
  return graphSync();
}

/** Team in Teams öffnen (Mitglieder verwalten: „…“ › Mitglied hinzufügen); ohne bekannte Adresse die Gruppe in Entra */
export function openCompanyTeam() {
  const s = getState();
  const team = companyTeam(s);
  const url = s.graph?.docs?.team?.id === team.id ? s.graph?.docs?.team?.webUrl : undefined;
  openAppLink(url || (team.id ? ENTRA_GROUP_MEMBERS(team.id) : "https://teams.microsoft.com"));
}

/**
 * „Teammitglieder schreiben“ fehlt (Büro mit älterer Freigabe): der eine Zustimmungslink für die ganze Liste
 * (domain/access.ts `adminConsentUrl`); danach „Neu prüfen“ holt sie still (ohne neue Anmeldung)
 */
export async function allowTeamWrite(): Promise<void> {
  const [{ authConfig }, { adminConsentUrl }] = await Promise.all([import("../onboarding/firstrun/shared"), import("../../domain/access")]);
  const cfg = await authConfig();
  if (!cfg?.clientId) return void openDialog({ type: "full-access" });
  openAppLink(adminConsentUrl({ clientId: cfg.clientId, tenant: getState().graph?.account?.tenantId ?? cfg.tenantId, authorityHost: cfg.authorityHost }));
  toast(t("vor.allowWriteOpened"), { label: t("vor.recheckAccess"), run: () => void sync().then((gs) => gs?.refreshAccess()) });
}

/** Bitte eines Kollegen erledigt (ausblenden; kommt mit einer neuen Nachricht wieder) */
export function markHandled(messageId: string) {
  applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, handledRequests: { ...(d.graph?.handledRequests ?? {}), [messageId]: new Date().toISOString() } }));
}

/** Verwalter bzw. Teambesitzer (die, die freigeben können) */
async function fixers() {
  const { teamOwnersFor } = await import("../../graph/personen-sync");
  return teamOwnersFor(getState());
}

/**
 * Bitte per Teams-Nachricht (einmal je Art und Empfänger; `requestsSent`), sonst Teams mit vorbereiteter Nachricht.
 * Der Empfänger sieht sie als Hinweis mit Knopf (domain/anfragen-chat.ts), auch ohne geteilte Datei.
 */
async function bitte(art: "storage" | "calendar" | "mailbox", key: string, targets: { aad: string; name: string }[], text: (first: string) => string) {
  const gs = await sync();
  const s = getState();
  const me = s.people.find((p) => p.id === s.me)?.graph?.id ?? s.graph?.account?.userId;
  const caps = gs?.status().capabilities;
  const sentTo: string[] = [];
  if (gs && me && caps?.chats) {
    const { chatTo } = await import("../../graph/personen");
    for (const x of targets) if ((await chatTo(gs.transport, me, x.aad, text(x.name.split(" ")[0] || x.name)).catch(() => ({ ok: false }))).ok) sentTo.push(x.name);
  }
  if (sentTo.length) {
    applyExternal((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, requestsSent: { ...(d.graph?.requestsSent ?? {}), [`${art}:${key}`]: new Date().toISOString() } }));
    return toast(t("vor.sent", { names: sentTo.join(", ") }));
  }
  const emails = targets.map((x) => s.people.find((p) => p.graph?.id === x.aad)?.email).filter((e): e is string => !!e);
  openAppLink(emails.length ? teamsChat(emails, text(targets[0]?.name.split(" ")[0] ?? "")) : "https://teams.microsoft.com");
}

/** Zweite, alte Einrichtung archivieren (Rückfrage; nichts gelöscht) und nicht mehr melden */
export function cleanupRival() {
  const s = getState();
  const rival = s.graph?.rivalSetup;
  const st = s.setup?.projectsStorage;
  const valid = st?.driveId && st.itemId ? `${st.driveId}/${st.itemId}` : "";
  if (!rival?.anchor || !valid) return;
  confirmAction(t("vor.cleanupConfirm"), t("vor.cleanup"), async () => {
    const gs = await sync();
    if (!gs) return;
    const { archiveRivalSetup } = await import("../../graph/setup-aufraeumen");
    const res = await archiveRivalSetup(gs.transport, rival.anchor, valid, s.company.name).catch(() => ({ ok: false, status: 0 }));
    if (!res.ok) return failed(res.status ?? 0);
    // i18n-ignore (Modulpfad)
    const { keepOwnSetup } = await import("../../domain/einrichtung");
    applyExternal((d) => void keepOwnSetup(d));
    toast(t("vor.cleanupDone"));
    void gs.syncNow();
  }, { body: t("vor.cleanupBody") });
}

const failed = (status: number) => toast(t("vor.failed", { reason: `HTTP ${status || "–"}` }));

/** Knopf ausführen */
export async function runPrereq(p: Prereq): Promise<void> {
  const gs = await sync();
  const caps = gs?.status().capabilities;
  const host = gs ? { t: gs.transport, getState, apply: (fn: Parameters<typeof applyExternal>[0]) => applyExternal(fn), now: Date.now } : null;
  switch (p.kind) {
    case "notInTeam": {
      if (p.requested || !host) {
        void gs?.syncNow();
        return;
      }
      const { requestTeam } = await import("../../graph/personen-sync");
      const team = p.team ?? "";
      // außenwirkung: Teambesitzer bekommen eine Teams-Nachricht – Klick „Aufnahme anfragen“ (Empfänger nennt der Hinweis danach)
      const res = await requestTeam(host, (name) => t("vor.requestMessage", { name: name.split(" ")[0] || name, team }), !!caps?.chats);
      if (res.notified) return toast(t("vor.requestSent", { names: res.owners.map((o) => o.name).filter(Boolean).join(", ") || "–", count: res.owners.length }));
      // kein Besitzer bekannt bzw. Teams-Chat nicht möglich: Teams mit vorbereiteter Nachricht öffnen
      const emails = res.owners.map((o) => getState().people.find((x) => x.graph?.id === o.aad)?.email).filter((e): e is string => !!e);
      openAppLink(emails.length ? teamsChat(emails, t("vor.requestMessage", { name: res.owners[0]?.name.split(" ")[0] ?? "", team })) : "https://teams.microsoft.com");
      toast(t("vor.requestOpenTeams"));
      return;
    }
    case "noTeam":
    case "storageTeam":
      openDialog({ type: "company-setup", section: "team" });
      return;
    case "memberMissing": {
      if (caps?.teamMembersWrite && host && p.aad) {
        const { addToTeam } = await import("../../graph/personen-sync");
        // außenwirkung: aufgenommene Person (Teams-Hinweis) – Klick Aufnehmen bei genau dieser Person
        if (await addToTeam(host, p.aad)) {
          toast(t("vor.added", { name: p.name ?? "", team: p.team ?? "" }));
          void gs?.syncNow();
        } else failed(0);
        return;
      }
      // ohne Schreibrecht: Adresse kopieren, Team in Teams öffnen (Mitglied hinzufügen)
      if (p.email) copyText(p.email, t("vor.addInTeams", { name: p.name || p.email }));
      openCompanyTeam();
      return;
    }
    case "stewardNotOwner": {
      if (caps?.teamMembersWrite && host && p.aad) {
        const { promoteOwner } = await import("../../graph/personen-sync");
        // außenwirkung: Person wird Teambesitzer (Teams-Hinweis) – Klick „Zum Besitzer machen“ bei genau dieser Person
        if (await promoteOwner(host, p.aad)) {
          toast(t("vor.madeOwner", { name: p.name ?? "", team: p.team ?? "" }));
          void gs?.syncNow();
        } else failed(0);
        return;
      }
      if (p.email) copyText(p.email, t("vor.addInTeams", { name: p.name || p.email }));
      openCompanyTeam();
      return;
    }
    case "ownerSingle":
      openCompanyTeam();
      return;
    case "teamUnknown":
      openDialog({ type: "full-access" });
      return;
    case "olderApp":
    case "notSynced":
      if (p.email) openAppLink(teamsChat([p.email], p.kind === "olderApp" ? t("vor.remindMessage", { name: (p.name ?? "").split(" ")[0] ?? "", app: currentAppVersion() || "" }) : undefined));
      return;
    case "newerApp":
      openDialog({ type: "update" });
      void import("../../platform/update").then((m) => m.checkForUpdates({ quiet: true }));
      return;
    case "channelTeam":
      if (p.projects?.[0]) openDialog({ type: "project-settings", projectId: p.projects[0], section: "links" });
      return;
    case "selfNotSynced":
      openDialog({ type: "personal-setup", section: "sync" });
      return;
    case "noStorageAccess": {
      // üblicher Microsoft-Weg: die Ablage öffnen (SharePoint bietet „Zugriff anfordern“); dazu einmal die Teams-Bitte
      if (p.address) openAppLink(p.address);
      if (!p.sent) await bitte("storage", "", await fixers(), (name) => t("vor.storageMessage", { name, where: p.address ?? "" }));
      return;
    }
    case "mailboxDenied": {
      const address = (p.address ?? "").toLowerCase();
      await bitte("mailbox", address, await fixers(), (name) => t("vor.mailboxMessage", { name, address: p.address ?? "" }));
      return;
    }
    case "calendarDenied": {
      const s = getState();
      const targets = (p.people ?? []).map((id) => s.people.find((x) => x.id === id)).filter((x) => !!x?.graph?.id).map((x) => ({ aad: x!.graph!.id, name: x!.name }));
      for (const id of p.people ?? []) {
        const x = targets.find((y) => s.people.find((z) => z.id === id)?.graph?.id === y.aad);
        if (x) await bitte("calendar", id, [x], (name) => t("vor.calendarMessage", { name }));
      }
      return;
    }
    case "storageRequest":
      if (p.email) copyText(p.email, t("vor.addInTeams", { name: p.name || p.email }));
      if (p.address) openAppLink(p.address);
      if (p.messageId) markHandled(p.messageId);
      return;
    case "calendarRequest":
      openAppLink("https://outlook.office.com/calendar/");
      if (p.messageId) markHandled(p.messageId);
      return;
    case "mailboxRequest":
      if (p.email) copyText(p.email, t("vor.addInTeams", { name: p.name || p.email }));
      openAppLink("https://admin.exchange.microsoft.com/#/mailboxes");
      if (p.messageId) markHandled(p.messageId);
      return;
    case "planBlocked": {
      const tenant = getState().graph?.account?.tenantId ?? "";
      const plan = p.plans?.[0];
      openAppLink(plan ? `https://tasks.office.com/${encodeURIComponent(tenant)}/Home/PlanViews/${encodeURIComponent(plan)}` : "https://planner.cloud.microsoft/");
      return;
    }
  }
}
