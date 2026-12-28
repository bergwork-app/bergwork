// 1-Seiten-Anleitung für die IT: App registrieren (nur ohne Client-ID, samt PowerShell-Skript), Administratorzustimmung
// über den fertigen Link, Zugriff auf das Firmenpostfach (Exchange). Daraus entstehen das PDF
// (features/onboarding/firstrun/guidePdf.ts), der Mail-Entwurf im eigenen Postfach (angemeldet) bzw. die Mail im
// Standard-Mailprogramm (`mailto:`, vor der Anmeldung) – alle mit denselben Texten.
// Quellen der Schritte: docs/GRAPH.md §2–3, docs/onboarding/IT-FIRMENPOSTFACH.md.

import type { Attachment, State } from "./types";
import { ACCESS, CONSENT_PAGE_URL, isClientId, type AccessDef } from "./access";
import type { DraftInput } from "./mail-actions";
import { saveDraft } from "./mail-actions";
import { tenantLabel } from "./workspace";
import { fmtDate } from "./dates";
import { t } from "../i18n";
import "../i18n/onboarding";

export interface GuideSection {
  title: string;
  lines: string[];
  /** Adresse, die im PDF anklickbar ist */
  link?: string;
  /** Befehlszeilen (Schreibmaschinenschrift, im PDF kopierbar) */
  code?: string[];
}

export interface ItGuide {
  title: string;
  intro: string;
  sections: GuideSection[];
  /** Admin-Berechtigungen mit Begründung */
  scopes: { scope: string; why: string }[];
  footer: string;
  fileName: string;
  subject: string;
  /** enthält die Registrierung (PDF ohne Bildschirmfoto, damit es eine Seite bleibt) */
  register: boolean;
}

export interface ItGuideInput {
  /** Client-ID der App-Registrierung (fehlt → Schritt „App registrieren“) */
  clientId?: string;
  consentUrl?: string;
  /** fehlende Funktionen, die eine Administratorzustimmung brauchen */
  missing: AccessDef[];
  /**
   * Nur Administratorzustimmung (eingebaute Client-ID, Anmeldung scheiterte an der Zustimmungsrichtlinie des Mandanten):
   * kein Registrierungsabschnitt, eigener Einleitungstext, alle Berechtigungen in der Liste (domain/consent.ts)
   */
  consentOnly?: boolean;
  now?: Date;
}

const ME = (s: State) => s.people.find((p) => p.id === s.me);

/** Microsoft Graph (Ressourcen-App, in allen Mandanten gleich) */
const GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000";
/** Längste Skriptzeile: passt im PDF ohne Umbruch in den Kasten (ein Umbruch würde den Befehl beim Kopieren zerteilen) */
export const CODE_WIDTH = 88;

/**
 * Registrierung per Microsoft Graph PowerShell, jede Zeile eine eigene, kurze Anweisung (einzeln oder am Stück
 * einfügbar): öffentlicher Client mit http://localhost (Plattform „Mobile und Desktop“), nur dieses Verzeichnis
 * (AzureADMyOrg), alle delegierten Berechtigungen aus domain/access.ts (= docs/GRAPH.md §3); gibt Client-ID und Mandant
 * aus. Belegt auf learn.microsoft.com: Connect-MgGraph -Scopes Application.ReadWrite.All (application-post-applications),
 * Get-MgServicePrincipal -Filter "appId eq '…'" und Oauth2PermissionScopes mit Value/Id (grant-consent-single-user,
 * how-to-grant-revoke-api-permissions), New-MgApplication -BodyParameter mit camelCase-Schlüsseln wie im JSON
 * (displayName, signInAudience, publicClient.redirectUris, requiredResourceAccess.resourceAppId/resourceAccess id/type
 * "Scope"), Rückgabe AppId (new-mgapplication), Get-MgContext → TenantId (get-mgcontext).
 */
export function registerCommand(): string[] {
  const scopes = [...new Set(ACCESS.flatMap((a) => a.scopes))];
  const lines = ["Connect-MgGraph -Scopes Application.ReadWrite.All", `$g = Get-MgServicePrincipal -Filter "appId eq '${GRAPH_APP_ID}'"`];
  // Berechtigungen in Zeilen bis CODE_WIDTH
  const row = (list: string[]) => `$p ${lines.length > 2 ? "+=" : "="} "${list.join(" ")}" -split " "`;
  let chunk: string[] = [];
  for (const sc of scopes) {
    if (chunk.length && row([...chunk, sc]).length > CODE_WIDTH) {
      lines.push(row(chunk));
      chunk = [];
    }
    chunk.push(sc);
  }
  lines.push(row(chunk));
  lines.push(
    "$s = $g.Oauth2PermissionScopes | Where-Object { $_.Value -in $p }",
    '$ra = @($s | ForEach-Object { @{ id = $_.Id; type = "Scope" } })',
    '$b = @{ displayName = "berg:work Projects"; signInAudience = "AzureADMyOrg" }',
    '$b.publicClient = @{ redirectUris = @("http://localhost") }',
    "$b.requiredResourceAccess = @(@{ resourceAppId = $g.AppId; resourceAccess = $ra })",
    "$a = New-MgApplication -BodyParameter $b",
    `"Client-ID: $($a.AppId)   ${t("itGuide.tenantLabel")}: $((Get-MgContext).TenantId)"`,
  );
  return lines;
}

/** Grund eines Rechts in einem Satz (Seite „Für deine IT“, PDF, Mail); unbekannte Rechte: der Name */
export function scopeWhy(scope: string): string {
  const key = `scope.${scope}`;
  // dynamischer Schlüssel (alle Rechte der Liste haben einen, graph/scopes.test.ts); unbekannt → der Name selbst
  const text = (t as unknown as (k: string) => string)(key);
  return !text || text === key ? scope : text;
}

/** `s` = null: vor der Anmeldung bzw. aus den Beispieldaten – dann ohne Person und Unternehmen (erste Person) */
export function buildItGuide(s: State | null, input: ItGuideInput): ItGuide {
  const me = s ? ME(s) : undefined;
  // Ohne Microsoft (lokal) gibt es keine Adresse und kein echtes Unternehmen: dann ebenfalls in der ersten Person – die
  // Mail bzw. das PDF schickt der Nutzer selbst
  const name = me?.email ? me.name : "";
  const company = s && s.company.name !== t("localMode.companyName") ? s.company.name : "";
  const tenant = s ? tenantLabel(s) || s.company.domain : "";
  const date = fmtDate((input.now ?? new Date()).toISOString(), { year: true });
  const sections: GuideSection[] = [];
  const consentOnly = !!input.consentOnly && !!input.clientId && !!input.consentUrl;
  if (!input.clientId)
    sections.push({
      title: t("itGuide.registerTitle"),
      lines: [t("itGuide.register1"), t("itGuide.register2"), name ? t("itGuide.register3", { name }) : t("itGuide.register3Me")],
      code: registerCommand(),
    });
  sections.push({
    title: t("itGuide.consentTitle"),
    lines: [
      input.consentUrl ? t("itGuide.consent1Link") : t("itGuide.consent1NoLink"),
      ...(input.consentUrl ? [consent2Of(input.consentUrl)] : []),
      // Vor der ersten Zustimmung gibt es die Unternehmensanwendung im Mandanten noch nicht – dann kein Entra-Umweg
      consentOnly ? (name ? t("itGuide.consentOnly3", { name }) : t("itGuide.consentOnly3Me")) : company ? t("itGuide.consent3", { company }) : t("itGuide.consent3NoCompany"),
      t("itGuide.consent4"),
    ],
    link: input.consentUrl,
  });
  const box = s?.mailboxes.find((m) => m.id === s.company.sharedMailboxId && m.kind === "shared");
  if (box?.address) {
    const who = me?.email || "person@firma";
    sections.push({
      title: t("itGuide.mailboxTitle", { mailbox: box.address }),
      lines: [t("itGuide.sharedMailbox.step1", { mailbox: box.address }), t("itGuide.sharedMailbox.step2"), t("itGuide.sharedMailbox.step3"), t("itGuide.sharedMailbox.step4")],
      code: [
        `Add-MailboxPermission -Identity ${box.address} -User ${who} -AccessRights FullAccess`,
        `Add-RecipientPermission -Identity ${box.address} -Trustee ${who} -AccessRights SendAs`,
      ],
    });
  }
  // je Recht der Grund in einem Satz (welcher Knopf es nutzt; i18n `scope.<Recht>`)
  const scopes = input.missing.flatMap((a) => a.scopes.map((scope) => ({ scope, why: scopeWhy(scope) })));
  // Datenweg, Herausgeber, Lizenz, Widerruf: schafft Vertrauen ohne Publisher-Verifizierung
  sections.push({ title: t("itInfo.trustTitle"), lines: [t("itInfo.noServer"), t("itInfo.publisher"), t("itInfo.unverified"), t("itInfo.revoke")] });
  if (consentOnly)
    return {
      title: t("itGuide.consentOnlyTitle"),
      intro: t("itGuide.consentOnlyIntro"),
      sections,
      scopes,
      footer: name ? t("itGuide.footer", { name, email: me!.email, date }) : t("itGuide.footerDate", { date }),
      fileName: `${t("itGuide.consentOnlyFileName")}.pdf`.replace(/[\\/:*?"<>|]+/g, " "),
      subject: t("itGuide.consentOnlySubject"),
      register: false,
    };
  return {
    title: company ? t("itGuide.title", { company }) : t("itGuide.titleNoCompany"),
    intro: name ? t("itGuide.intro", { name, tenant: tenant || company || "" }) : t("itGuide.introMe"),
    sections,
    scopes,
    footer: name ? t("itGuide.footer", { name, email: me!.email, date }) : t("itGuide.footerDate", { date }),
    fileName: `${company ? t("itGuide.fileName", { company }) : t("itGuide.fileNameNoCompany")}.pdf`.replace(/[\\/:*?"<>|]+/g, " "),
    subject: company ? t("itGuide.subject", { company }) : t("itGuide.subjectNoCompany"),
    register: !input.clientId,
  };
}

/** Klartext der Anleitung (Mail, „Text kopieren“); `pdf`: Hinweis, dass das PDF anhängt */
export function itGuideText(g: ItGuide, pdf = true): string {
  const out: string[] = [t("itGuide.mailHello"), "", g.intro, ""];
  g.sections.forEach((sec, i) => {
    out.push(`${i + 1}. ${sec.title}`);
    for (const l of sec.lines) out.push(`   – ${l}`);
    if (sec.link) out.push("", `   ${sec.link}`);
    if (sec.code) out.push("", ...sec.code.map((c) => `   ${c}`));
    out.push("");
  });
  if (g.scopes.length) {
    out.push(t("itGuide.scopesTitle"));
    for (const x of g.scopes) out.push(`   ${x.scope} – ${x.why}`);
    out.push("");
  }
  if (pdf) out.push(t("itGuide.mailPdf"), "");
  out.push(g.footer);
  return out.join("\n");
}

/**
 * Gesamtlänge einer `mailto:`-Adresse, die Windows (ShellExecute, INTERNET_MAX_URL_LENGTH 2083) und Outlook sicher
 * ungekürzt übergeben; darüber kürzen manche Mailprogramme den Text stillschweigend.
 */
export const MAILTO_MAX = 2000;

const mailto = (to: string, subject: string, body: string) => `mailto:${encodeURIComponent(to.trim()).replace(/%40/g, "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`;

/**
 * Mail an die IT im Standard-Mailprogramm (vor der Anmeldung gibt es in Bergwork kein Postfach). Passt die ganze
 * Anleitung nicht in die Längengrenze (mit Registrierungsskript nie, URL-kodiert wird es etwa doppelt so lang), enthält
 * die Mail die Kurzfassung und verweist aufs PDF, das der Nutzer anhängt (`full` = false; im PDF ist das Skript als Text
 * kopierbar, guidePdf.ts).
 */
export function itMailto(g: ItGuide, to: string): { url: string; full: boolean } {
  const full = mailto(to, g.subject, itGuideText(g, false));
  if (full.length <= MAILTO_MAX) return { url: full, full: true };
  // Ohne Registrierung (nur Zustimmungslink) reichen die Schritte – die Berechtigungsliste steht im PDF bzw. zeigt Microsoft beim Zustimmen
  if (!g.register) {
    const steps = mailto(to, g.subject, itGuideText({ ...g, scopes: [] }, false));
    if (steps.length <= MAILTO_MAX) return { url: steps, full: true };
  }
  // Nur Zustimmung: der Link gehört in die Mail selbst (ein Klick für die IT), Erklärung und Berechtigungen im PDF
  const link = !g.register ? g.sections.find((sec) => sec.link)?.link : undefined;
  const short = link
    ? [t("itGuide.mailHello"), "", t("itGuide.mailShortConsent"), "", link, "", consent2Of(link), "", g.footer].join("\n")
    : [t("itGuide.mailHello"), "", g.intro, "", t("itGuide.mailShort"), "", g.footer].join("\n");
  return { url: mailto(to, g.subject, short), full: false };
}

/** Mail-Entwurf an die IT im eigenen Postfach (Anleitung als PDF im Anhang) */
export function saveItMail(s: State, g: ItGuide, to: string, pdf?: Attachment, now = new Date()): string {
  const own = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
  if (!own) return "";
  const input: DraftInput = {
    mailboxId: own.id,
    to: to.trim() ? [{ name: "", email: to.trim() }] : [],
    cc: [],
    bcc: [],
    subject: g.subject,
    body: itGuideText(g),
    attachments: pdf ? [pdf] : [],
  };
  return saveDraft(s, input, now);
}

/** Werte aus der Antwort der IT: erste GUID = Client-ID, zweite = Mandant (das Skript gibt beide in einer Zeile aus) */
/** Hinweis nach dem Zustimmen: Freigabe-Seite von berg:work oder (eigene Registrierung) localhost */
function consent2Of(url: string | undefined): string {
  return url && new URL(url).searchParams.get("redirect_uri") === CONSENT_PAGE_URL ? t("itGuide.consent2Page") : t("itGuide.consent2");
}

export function parseItReply(text: string): { clientId: string; tenant?: string } {
  const ids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
  if (ids.length >= 2) return { clientId: ids[0]!, tenant: ids[1]! };
  if (ids.length === 1) return { clientId: ids[0]! };
  return { clientId: text };
}

/** Mandant: Verzeichnis-ID (GUID) oder Domain */
export const isTenant = (v: string) => isClientId(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v.trim());
