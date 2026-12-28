import { devices } from '../lib/paper.mjs';
import { readFileSync } from 'node:fs';
import config from '../../site.config.mjs';
import { escapeHtml, productMark } from '../lib/html.mjs';
import { localPath } from '../lib/layout.mjs';

// “For your IT”: what berg:work Projects may do in Microsoft 365 and why. The list and its reasons are the app's own
// (content/permissions.json, kept equal to apps/bergwork-projects src/graph/scopes.ts and src/i18n/onboarding.ts by
// check.mjs); the rest follows apps/bergwork-projects/docs/onboarding/FUER-DIE-IT.md, without its licence line.
const groups = JSON.parse(readFileSync(new URL('../../content/permissions.json', import.meta.url), 'utf8'));
const count = groups.reduce((sum, group) => sum + group.scopes.length, 0);

const T = {
  en: {
    title: 'Information for IT: Microsoft 365 permissions for berg:work Projects', kicker: 'berg:work Projects', h1: 'Information for IT',
    description: `berg:work Projects requests ${count} delegated Microsoft 365 permissions once. Full list with reasons, admin approval steps and revocation instructions.`,
    lead: 'Permissions, approval steps and revocation details for deploying berg:work Projects in Microsoft 365.',
    facts: [
      ['Single approval', `The app requests exactly the ${count} permissions listed below once. An administrator approves them for the entire organisation, with no further consent requests afterwards.`],
      ['No berg:work server', 'The app runs locally on computers and phones and communicates directly with Microsoft 365. Its only contact with berg:work is the update check at updates.bergwork.app, without any Microsoft 365 data.'],
      ['Delegated access only', 'Every permission is delegated: the app acts strictly as the signed-in user and can never do more than that person is allowed to do. There is no background access and no directory, group or role administration.'],
    ],
    howH: 'How to grant approval', howK: 'Setup (approx. 2 minutes)',
    how: [
      'Open the approval link shown in the app. Your tenant is already filled in.',
      'Sign in as Global Administrator, Privileged Role Administrator, Cloud Application Administrator or Application Administrator and choose “Accept”.',
      'The browser displays “Approval granted.” and the app continues automatically.',
    ],
    howNote: 'In smaller offices where the person signing in is already an administrator, no separate link is needed: the app opens the consent prompt directly after sign-in.',
    listH: 'All requested permissions', listK: 'Microsoft Graph (delegated)', scope: 'Permission', why: 'Purpose',
    listNote: 'Also includes openid, profile and offline_access for signing in and keeping sessions active.',
    strongH: 'Three broader permissions explained', strongK: 'Used for specific actions',
    strong: [
      ['TeamMember.ReadWrite.All', 'Used for “Add” and “Make owner” in the team overview. Only existing team owners can perform these actions, matching Teams behaviour. The same scope reads team membership.'],
      ['Channel.Delete.All', 'Used for “Delete project…” when the optional “Delete Teams channel” checkbox is ticked. The box is never preselected, the app asks for confirmation again, and Teams retains deleted channels for 30 days.'],
      ['Sites.Manage.All', 'Creates the hidden “berg:work-Daten” library once. The app does not modify other SharePoint lists or libraries with this permission.'],
    ],
    notH: 'Permissions not requested', notK: 'Scope limits',
    not: 'No application permissions and no access without a signed-in user. No directory, user, group or role permissions (Directory.*, User.ReadWrite.All, Group.ReadWrite.All, RoleManagement.*). No Sites.ReadWrite.All and no Sites.FullControl.All.',
    goodH: 'Verification, tokens and revocation', goodK: 'Technical details',
    good: [
      ['Publisher status', 'Microsoft currently displays “unverified” in the consent dialog. Publisher verification requires a registered business and will be added later; it does not affect the granted permissions.'],
      ['Client ID', `<code>2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3</code>`],
      ['Sign-in tokens', 'Stored in the operating system keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service or Android Keystore).'],
      ['Revoking access', 'Can be revoked at any time in the Microsoft Entra admin center under “berg:work Projects” (Permissions). The app detects revocation on the next sync.'],
    ],
    contact: 'Contact:', contactText: 'For IT enquiries, write to', back: 'Back to berg:work Projects',
  },
  de: {
    title: 'Infos für die IT: Microsoft-365-Rechte von berg:work Projects', kicker: 'berg:work Projects', h1: 'Infos für die IT',
    description: `berg:work Projects fragt einmalig ${count} delegierte Rechte in Microsoft 365 an. Vollständige Liste mit Begründung, Freigabeschritten und Widerruf.`,
    lead: 'Berechtigungen, Freigabe und Widerruf für den Einsatz von berg:work Projects in Microsoft 365.',
    facts: [
      ['Einmalige Zustimmung', `Die App fragt einmalig genau die ${count} unten aufgeführten Rechte an. Ein Administrator gibt sie einmal für das gesamte Unternehmen frei, danach folgen keine weiteren Anfragen.`],
      ['Kein berg:work-Server', 'Die App läuft lokal auf Computer oder Smartphone und spricht direkt mit Microsoft 365. Der einzige Kontakt zu berg:work ist die Update-Prüfung bei updates.bergwork.app ohne Daten aus Microsoft 365.'],
      ['Nur delegierte Rechte', 'Alle Rechte sind delegiert: Die App handelt ausschließlich im Namen der angemeldeten Person und kann nie mehr tun, als diese selbst darf. Es gibt keinen Hintergrundzugriff und keine Rechte auf Verzeichnis, Gruppen oder Rollen.'],
    ],
    howH: 'So erteilst du die Freigabe', howK: 'Einrichtung (ca. 2 Minuten)',
    how: [
      'Öffne den Freigabe-Link aus der App. Euer Mandant ist darin bereits eingetragen.',
      'Melde dich als Globaler Administrator, Administrator für privilegierte Rollen, Cloudanwendungsadministrator oder Anwendungsadministrator an und wähle „Akzeptieren“.',
      'Im Browser erscheint „Freigabe erteilt.“, und in der App geht es automatisch weiter.',
    ],
    howNote: 'Ist die anmeldende Person in einem kleineren Büro selbst Administrator, wird kein separater Link benötigt: Die App öffnet die Zustimmung direkt nach der Anmeldung.',
    listH: 'Alle Rechte im Detail', listK: 'Microsoft Graph (delegiert)', scope: 'Recht', why: 'Zweck',
    listNote: 'Hinzu kommen openid, profile und offline_access zum Anmelden und zum Erhalt der Sitzung.',
    strongH: 'Drei besondere Rechte erklärt', strongK: 'Für einzelne Aktionen genutzt',
    strong: [
      ['TeamMember.ReadWrite.All', 'Wird für „Aufnehmen“ und „Zum Besitzer machen“ in der Team-Übersicht verwendet. Das dürfen wie in Teams nur Teambesitzer. Dasselbe Recht liest außerdem die Mitgliederliste.'],
      ['Channel.Delete.All', 'Wird bei „Projekt löschen…“ genutzt, wenn die Option „Teams-Kanal löschen“ angehakt wird. Der Haken ist nie vorab gesetzt, die App fragt ein zweites Mal nach, und Teams kann gelöschte Kanäle 30 Tage lang wiederherstellen.'],
      ['Sites.Manage.All', 'Legt einmalig die versteckte Bibliothek „berg:work-Daten“ an. Andere SharePoint-Listen oder Bibliotheken verändert die App damit nicht.'],
    ],
    notH: 'Bewusst nicht angefragt', notK: 'Abgrenzung',
    not: 'Keine Anwendungsberechtigungen und kein Zugriff ohne angemeldete Person. Keine Rechte auf Verzeichnis, Benutzer, Gruppen oder Rollen (Directory.*, User.ReadWrite.All, Group.ReadWrite.All, RoleManagement.*). Kein Sites.ReadWrite.All und kein Sites.FullControl.All.',
    goodH: 'Herausgeber, Tokens und Widerruf', goodK: 'Technische Angaben',
    good: [
      ['Herausgeber-Status', 'Im Zustimmungsdialog zeigt Microsoft derzeit „Nicht verifiziert“ an. Die Herausgeber-Verifizierung setzt ein eingetragenes Gewerbe voraus und folgt später; an den erteilten Rechten ändert das nichts.'],
      ['Client-ID', `<code>2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3</code>`],
      ['Anmelde-Tokens', 'Liegen im Schlüsselbund des jeweiligen Geräts (Windows-Anmeldeinformationsverwaltung, macOS-Schlüsselbund, Linux Secret Service oder Android Keystore).'],
      ['Widerruf', 'Jederzeit im Microsoft Entra Admin Center bei der App „berg:work Projects“ (Berechtigungen) möglich. Die App erkennt den Widerruf beim nächsten Abgleich.'],
    ],
    contact: 'Kontakt:', contactText: 'Bei Rückfragen schreib an', back: 'Zurück zu berg:work Projects',
  },
};

const heading = (id, kicker, title) => `<div class="section-heading"><p class="kicker">${kicker}</p><h2 id="${id}">${title}</h2></div>`;

export function render(context, lang = 'en') {
  const t = T[lang], mail = escapeHtml(config.contactEmail);
  return {
    current: 'it', product: 'projects', lang, path: localPath('/projects/it/', lang), og: 'ogProjects', title: t.title, description: t.description,
    body: `<header class="page-band illustrated"><div>${productMark('projects', 'large')}<p class="kicker kicker--name">${t.kicker}</p><h1>${t.h1}</h1><p>${t.lead}</p></div>${devices()}</header>
    <section class="commitments ruled-section" aria-label="${t.h1}"><div class="commitment-grid">${t.facts.map(([h, p]) => `<article><h2>${h}</h2><p>${p}</p></article>`).join('')}</div></section>
    <section class="ruled-section" aria-labelledby="it-how">${heading('it-how', t.howK, t.howH)}<ol class="steps">${t.how.map((step) => `<li>${step}</li>`).join('')}</ol><p class="also-line">${t.howNote}</p></section>
    <section class="ruled-section" aria-labelledby="it-list">${heading('it-list', t.listK, t.listH)}
      <div class="scopes">${groups.map((group) => `<h3>${escapeHtml(group[lang])}</h3><dl>${group.scopes.map((scope) => `<div><dt><code>${escapeHtml(scope.name)}</code></dt><dd>${escapeHtml(scope[lang])}</dd></div>`).join('')}</dl>`).join('')}</div>
      <p class="also-line">${t.listNote}</p></section>
    <section class="ruled-section" aria-labelledby="it-strong">${heading('it-strong', t.strongK, t.strongH)}<ul class="plain-list">${t.strong.map(([scope, text]) => `<li><strong><code>${scope}</code></strong><br />${text}</li>`).join('')}</ul></section>
    <section class="ruled-section" aria-labelledby="it-not">${heading('it-not', t.notK, t.notH)}<p class="wide-text">${t.not}</p></section>
    <section class="ruled-section" aria-labelledby="it-good">${heading('it-good', t.goodK, t.goodH)}<ul class="plain-list plain-list--compact">${t.good.map(([h, text]) => `<li><strong>${h}:</strong> ${text}</li>`).join('')}</ul>
      <p class="also-line"><strong>${t.contact}</strong> ${t.contactText} <a href="mailto:${mail}">${mail}</a>. <a href="${localPath('/projects/', lang)}">${t.back}</a></p></section>`,
  };
}
