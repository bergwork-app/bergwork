// Von Hand gepflegt: Anfragen, die Microsoft dokumentiert, die aber in der maschinenlesbaren Beschreibung
// (msgraph-metadata, openapi-subset.ts) fehlen. Jede Zeile mit Beleg; der Prüfer nimmt sie zur Teilmenge dazu, damit
// diese Anfragen nicht ohne Prüfung (`validate: undefined`) bleiben. Das Skript extract-openapi.py meldet sie weiter als
// „nicht gefunden“ – das ist hier erwartet.

import type { OpenApiSubset } from "./openapi-subset";

/** Rohinhalt eines Anhangs (Datei- oder Element-Anhang), Antwort ohne JSON-Körper */
const rawAttachment = {
  summary: "Get raw contents of an attachment ($value) – https://learn.microsoft.com/graph/api/attachment-get#http-request",
  body: null,
} as const;

/** Teambesitzer nimmt auf bzw. macht zum Besitzer (TeamMember.ReadWrite.All); Teilmenge kennt nur das Lesen */
const conversationMember = { contentType: "application/json", ref: "microsoft.graph.conversationMember" } as const;

const purge = { summary: "message: permanentDelete – https://learn.microsoft.com/graph/api/message-permanentdelete#http-request", body: null };

const readMessage = { summary: "Get chatMessage – https://learn.microsoft.com/graph/api/chatmessage-get", body: null };
const restoreMessage = { summary: "chatMessage: undoSoftDelete – https://learn.microsoft.com/graph/api/chatmessage-undosoftdelete", body: null };

export const DOCUMENTED_PATHS: OpenApiSubset["paths"] = {
  "/chats/{chat-id}/messages/{chatMessage-id}": { get: readMessage },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}": { get: readMessage },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/replies/{chatMessage-id1}": { get: readMessage },
  "/users/{user-id}/chats/{chat-id}/messages/{chatMessage-id}/undoSoftDelete": { post: restoreMessage },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/undoSoftDelete": { post: restoreMessage },
  "/teams/{team-id}/channels/{channel-id}/messages/{chatMessage-id}/replies/{chatMessage-id1}/undoSoftDelete": { post: restoreMessage },
  "/me/mailFolders/{mailFolder-id}/messages/{message-id}/permanentDelete": { post: purge },
  "/users/{user-id}/mailFolders/{mailFolder-id}/messages/{message-id}/permanentDelete": { post: purge },
  // Kontakt vor dem Ändern frisch lesen (#417, graph/exec.ts `contact.patch`; Teilmenge kennt dort nur patch/delete)
  "/me/contacts/{contact-id}": { get: { summary: "Get contact – https://learn.microsoft.com/graph/api/contact-get#http-request", body: null } },
  "/users/{user-id}/contacts/{contact-id}": { get: { summary: "Get contact – https://learn.microsoft.com/graph/api/contact-get#http-request", body: null } },
  // Versionsverlauf einer Bergwork-Datei: letzte gültige Fassung wiederherstellen (graph/doc-file.ts)
  "/drives/{drive-id}/items/{driveItem-id}/versions": { get: { summary: "List versions of a driveItem – https://learn.microsoft.com/graph/api/driveitem-list-versions#http-request", body: null } },
  "/drives/{drive-id}/items/{driveItem-id}/versions/{driveItemVersion-id}/content": { get: { summary: "Download contents of a driveItemVersion – https://learn.microsoft.com/graph/api/driveitemversion-get-contents#http-request", body: null } },
  "/drives/{drive-id}/items/{driveItem-id}/versions/{driveItemVersion-id}/restoreVersion": { post: { summary: "Restore a previous version of a driveItem – https://learn.microsoft.com/graph/api/driveitemversion-restore#http-request", body: null } },
  "/me/messages/{message-id}/attachments/{attachment-id}/$value": { get: rawAttachment },
  "/users/{user-id}/messages/{message-id}/attachments/{attachment-id}/$value": { get: rawAttachment },
  // MIME einer Nachricht im freigegebenen Postfach (info@): .eml-Ablage (graph/sync.ts fillAttachments, Rückmeldung 24.11.2026)
  // Verschieben im freigegebenen Postfach (info@ › Projekte › <Projekt>, exec.ts mail.move)
  "/users/{user-id}/messages/{message-id}/move": { post: { summary: "message: move – https://learn.microsoft.com/graph/api/message-move#http-request", body: { contentType: "application/json", inline: { DestinationId: null }, open: false } } },
  // Senden aus dem freigegebenen Postfach (info@, „Senden als“): Entwurf dort anlegen, ändern, senden – die gesendete
  // Kopie liegt in dessen „Gesendete Elemente“ (exec.ts mail.draft/mail.send/mail.patch)
  // Suche über die Bergwork-ID im freigegebenen Postfach: Entwurf wiederfinden bzw. eigene verwaiste prüfen (#283, exec-mail.ts)
  "/users/{user-id}/messages": {
    get: { summary: "List messages – https://learn.microsoft.com/graph/api/user-list-messages#http-request", body: null },
    post: { summary: "Create message – https://learn.microsoft.com/graph/api/user-post-messages#http-request", body: { contentType: "application/json", ref: "microsoft.graph.message" } },
  },
  "/users/{user-id}/messages/{message-id}": {
    get: { summary: "Get message – https://learn.microsoft.com/graph/api/message-get#http-request", body: null },
    patch: { summary: "Update message – https://learn.microsoft.com/graph/api/message-update#http-request", body: { contentType: "application/json", ref: "microsoft.graph.message" } },
    delete: { summary: "Delete message – https://learn.microsoft.com/graph/api/message-delete#http-request", body: null },
  },
  // Anhänge am Entwurf im gemeinsamen Postfach (exec-mail.ts, exec-entwurf.ts): dieselben Aufrufe wie unter /me
  "/users/{user-id}/messages/{message-id}/attachments": {
    post: { summary: "Add attachment – https://learn.microsoft.com/graph/api/message-post-attachments#http-request", body: { contentType: "application/json", ref: "microsoft.graph.attachment" } },
  },
  "/users/{user-id}/messages/{message-id}/attachments/createUploadSession": {
    post: { summary: "attachment: createUploadSession – https://learn.microsoft.com/graph/api/attachment-createuploadsession#http-request", body: { contentType: "application/json", inline: { AttachmentItem: "microsoft.graph.attachmentItem" }, open: false } },
  },
  "/users/{user-id}/messages/{message-id}/attachments/{attachment-id}": {
    get: { summary: "Get attachment – https://learn.microsoft.com/graph/api/attachment-get#http-request", body: null },
    delete: { summary: "Delete attachment – https://learn.microsoft.com/graph/api/attachment-delete#http-request", body: null },
  },
  // Eigenen verwaisten Entwurf löschen (#283, exec-mail.ts `eigeneVerwaiste`; Teilmenge kennt dort nur get/patch)
  "/me/messages/{message-id}": { delete: { summary: "Delete message – https://learn.microsoft.com/graph/api/message-delete#http-request", body: null } },
  "/users/{user-id}/messages/{message-id}/send": { post: { summary: "message: send – https://learn.microsoft.com/graph/api/message-send#http-request", body: null } },
  "/users/{user-id}/messages/{message-id}/$value": { get: { summary: "Get MIME content of a message – https://learn.microsoft.com/graph/outlook-get-mime-message#get-mime-content-of-a-message", body: null } },
  // Änderungen im Laufwerk (Projektordner nur bei Änderung neu lesen); `token=latest` = nur der aktuelle Stand
  "/drives/{drive-id}/root/delta()": { get: { summary: "Track changes in a driveItem and its children – https://learn.microsoft.com/graph/api/driveitem-delta#http-request", body: null } },
  // Bilder und Dateien einer OneNote-Seite (#290, graph/note-media.ts); Graph verweist im Seiten-HTML darauf
  "/me/onenote/resources/{onenoteResource-id}/$value": { get: { summary: "Get OneNote image or other file resource – https://learn.microsoft.com/graph/onenote-get-content#image-or-other-file-resource", body: null } },
  "/groups/{group-id}/onenote/resources/{onenoteResource-id}/$value": { get: { summary: "Get OneNote image or other file resource – https://learn.microsoft.com/graph/onenote-get-content#image-or-other-file-resource", body: null } },
  // Datenbibliothek „berg:work-Daten“ finden und anlegen (#344, Anlegen mit Sites.Manage.All)
  "/sites/{site-id}/lists": {
    get: { summary: "List lists in a site – https://learn.microsoft.com/graph/api/list-list#http-request", body: null },
    post: { summary: "Create a new list – https://learn.microsoft.com/graph/api/list-create#http-request", body: { contentType: "application/json", inline: { displayName: null, list: null }, open: false } },
  },
  // Laufwerk einer (versteckten) Dokumentbibliothek: https://learn.microsoft.com/graph/api/drive-get#get-the-document-library-associated-with-a-list
  "/sites/{site-id}/lists/{list-id}/drive": { get: { summary: "Get the document library associated with a list – https://learn.microsoft.com/graph/api/drive-get#http-request", body: null } },
  // Zeitbuchung nach unklarem Ausgang im eigenen Kalender „Bergwork Zeiten“ über die lokale ID suchen (#417, exec-termine.ts `segmentCreate`)
  "/me/calendars/{calendar-id}/events": { get: { summary: "List events – https://learn.microsoft.com/graph/api/calendar-list-events#http-request", body: null } },
  // Inhalt einer vorhandenen Datei ersetzen, mit If-Match auf die gesehene Fassung (#417, exec-dateien.ts `file.upload`)
  "/drives/{drive-id}/items/{driveItem-id}/content": { put: { summary: "Upload or replace the contents of a driveItem – https://learn.microsoft.com/graph/api/driveitem-put-content#http-request", body: null } },
  "/teams/{team-id}/members": { post: { summary: "Add member to team – https://learn.microsoft.com/graph/api/team-post-members", body: conversationMember } },
  "/teams/{team-id}/members/{conversationMember-id}": { patch: { summary: "Update member in team – https://learn.microsoft.com/graph/api/team-update-members", body: conversationMember } },
};

/** Teilmenge plus dokumentierte Ergänzungen, je Pfad und Methode (Ergänzungen überschreiben keine Methode der Teilmenge) */
export function withDocumented(subset: OpenApiSubset): OpenApiSubset {
  const paths = { ...subset.paths };
  for (const [path, ops] of Object.entries(DOCUMENTED_PATHS)) paths[path] = { ...ops, ...(paths[path] ?? {}) };
  return { ...subset, paths };
}
