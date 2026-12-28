// Abgelegte Mailanhänge ohne Inhalt (Ablage nach der Anhangsregel): Inhalt aus Outlook bzw. der geteilten .eml holen.
// Erst danach schreibt die Ablage die Datei (platform/localfs `materialize`, graph/ops `file.upload`) – nie eine leere
// Datei. Dazu Reparatur 0.1.14: bis 0.1.13 lokal mit 0 Byte geschriebene Anhänge (Name + Quell-Mail passen) bekommen den
// Inhalt und werden überschrieben; was nicht passt, steht nur im Protokoll. Aus graph/sync.ts ausgelagert und erst bei
// Bedarf geladen (Abgleich-Chunk im Budget, scripts/bundle-budget.mjs).

import type { ID, State } from "../domain/types";
import { appLog, errorText, kurz, logInfo } from "../platform/applog";
import { base64ToBytes as base64Bytes, bytesToBase64 as bytesBase64 } from "./http";
import { MAIL_DIR } from "./mailshare";
import type { GraphTransport } from "./types";

export interface FillHost {
  t: GraphTransport;
  state(): State;
  /** Bytes (Base64) im Blob-Speicher ablegen, liefert den Schlüssel */
  storeBlob(b64: string, mime: string): Promise<string>;
  /** Änderung am Zustand (eigener Schritt „Anhänge ablegen“) */
  change(fn: (d: State) => void): void;
}

export async function fillAttachments(h: FillHost, limit = 20) {
const s = h.state();
  const candidates = s.files.filter((f) => f.kind === "file" && f.sourceMailId && !f.trashedAt && (!f.content || emptyLocalFile(f)));
  const todo: { f: (typeof candidates)[number]; m: State["mails"][number]; a: State["mails"][number]["attachments"][number] | null }[] = [];
  // Geteilte Projektmail (Kopie eines Kollegen, domain/mail-share.ts): ihre Anhänge haben keine Outlook-ID – der Inhalt
  // steht in der .eml im Projektordner. Bis 0.1.23 blieb ein daraus abgelegter Anhang ohne Inhalt: nur in berg:work
  // sichtbar, nie auf der Platte, Öffnen meldete „nicht gefunden“ (Rückmeldung 24.11.2026: fehlte im
  // Explorer)
  const fromShare: typeof todo = [];
  const shareEml = (m: State["mails"][number] | undefined) => {
    if (!m?.shared?.file) return null;
    const p = s.projects.find((x) => x.id === m.shared!.projectId);
    const driveId = p?.graph?.extra?.driveId;
    const folderId = p?.graph?.extra?.folderId;
    return driveId && folderId ? `/drives/${driveId}/items/${folderId}:/${MAIL_DIR}/${encodeURIComponent(m.shared.file)}:/content` : null;
  };
  for (const f of candidates) {
    const m = s.mails.find((x) => x.id === f.sourceMailId);
    // die Mail selbst (.eml): Original-MIME aus Outlook bzw. die geteilte .eml
    if (f.mailCopy) {
      if (m?.graph && !m.shared) {
        if (todo.length < limit) todo.push({ f, m, a: null });
      } else if (m && shareEml(m)) {
        if (fromShare.length < limit) fromShare.push({ f, m, a: null });
      } else if (!reportedAttachments.has(f.id)) {
        reportedAttachments.add(f.id);
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "anhang", `Mail ${kurz(f.name)} ohne Inhalt: ${!m ? "Quell-Mail nicht mehr da" : "ohne Outlook-ID"} – nicht geschrieben`);
      }
      continue;
    }
    const a = m?.attachments.find((x) => fileNameMatches(f.name, x.name));
    if (m?.graph && a?.graph && a.size <= 25 * 1024 * 1024) {
      if (todo.length < limit) todo.push({ f, m, a });
      continue;
    }
    if (m && a && !a.graph && shareEml(m)) {
      if (fromShare.length < limit) fromShare.push({ f, m, a });
      continue;
    }
    if (reportedAttachments.has(f.id)) continue;
    reportedAttachments.add(f.id);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "anhang", `${f.content ? "0-Byte-Datei" : "Anhang ohne Inhalt"} ${kurz(f.name)}: ${!m ? "Quell-Mail nicht mehr da" : !a ? "kein Anhang dieses Namens in der Quell-Mail" : a.size > 25 * 1024 * 1024 ? "größer als 25 MB, nicht nachgeladen" : "ohne Outlook-ID"} – nicht geschrieben`);
  }
  const filled: Record<ID, { key: string; size?: number }> = {};
  for (const { f, m, a } of todo) {
    const box = s.mailboxes.find((b) => b.id === m.mailboxId);
    const base = !box || (box.kind === "personal" && box.ownerId === s.me) ? "/me" : `/users/${encodeURIComponent(box.address)}`;
    try {
      const path = a ? `${base}/messages/${m.graph!.id}/attachments/${a.graph!.id}/$value` : `${base}/messages/${m.graph!.id}/$value`;
      const res = await h.t.request<string>({ method: "GET", path, responseType: "base64" });
      if (res.status !== 200 || !res.body) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "anhang", `${kurz(f.name)} nicht ladbar (HTTP ${res.status}${res.body ? "" : ", leer"}) – nichts geschrieben, nächster Abgleich versucht es erneut`);
        continue;
      }
      // Bytes unverändert als Blob (domain/stored-content.ts): 8bit-Teile in windows-1252 gingen über Text kaputt
      filled[f.id] = { key: await h.storeBlob(res.body, a ? a.mime : "message/rfc822"), ...(a ? {} : { size: base64Size(res.body) }) };
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "anhang", `${kurz(f.name)} nicht ladbar: ${errorText(error)} – nichts geschrieben`);
    }
  }
  // geteilte .eml je Mail einmal lesen, Anhänge nach Namen herausnehmen
  const emls = new Map<string, Uint8Array | null>();
  for (const { f, m, a } of fromShare) {
    const path = shareEml(m)!;
    try {
      if (!emls.has(path)) {
        const res = await h.t.request<string>({ method: "GET", path, responseType: "base64" });
        emls.set(path, res.status === 200 && res.body ? base64Bytes(res.body) : null);
        // i18n-ignore (Protokoll, nicht für Nutzer)
        if (res.status !== 200 || !res.body) appLog("warn", "anhang", `geteilte Mail ${kurz(f.name)} nicht ladbar (HTTP ${res.status}) – nichts geschrieben, nächster Abgleich versucht es erneut`);
      }
      const raw = emls.get(path);
      if (!raw) continue;
      if (!a) {
        filled[f.id] = { key: await h.storeBlob(bytesBase64(raw), "message/rfc822"), size: raw.length };
        continue;
      }
      const { mimeAttachments } = await import("./mime");
      const hit = mimeAttachments(raw).find((x) => fileNameMatches(f.name, x.name) || x.name === a.name);
      if (!hit) {
        if (!reportedAttachments.has(f.id)) {
          reportedAttachments.add(f.id);
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("warn", "anhang", `${kurz(f.name)}: in der geteilten Mail nicht enthalten – nicht geschrieben`);
        }
        continue;
      }
      filled[f.id] = { key: await h.storeBlob(bytesBase64(hit.bytes), a.mime || hit.mime), size: hit.bytes.length };
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "anhang", `${kurz(f.name)} aus geteilter Mail nicht ladbar: ${errorText(error)} – nichts geschrieben`);
    }
  }
  if (Object.keys(filled).length) {
    const repaired = todo.filter((x) => filled[x.f.id] && x.f.content).length;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logInfo("anhang", `${Object.keys(filled).length} Anhänge nachgeladen${repaired ? `, davon ${repaired} 0-Byte-Dateien überschrieben` : ""}`);
    h.change((d) => {
      for (const f of d.files) {
        const x = filled[f.id];
        if (!x || (f.content && !emptyLocalFile(f))) continue;
        f.content = { type: "blob", key: x.key };
        if (x.size !== undefined) f.size = x.size;
      }
    });
  }
}

/** Bisher je Sitzung gemeldete Anhänge, die nicht nachladbar sind (Protokoll nicht bei jedem Abgleich wiederholen) */
const reportedAttachments = new Set<ID>();

/** Lokal mit 0 Byte geschriebene Datei (Inhalt zeigt auf die eigene leere Datei, `local:<id>@0-…`) */
function emptyLocalFile(f: State["files"][number]): boolean {
  return f.content?.type === "blob" && f.content.key.startsWith(`local:${f.id}@0-`);
}

/** Bytes hinter einem Base64-Text */
function base64Size(b64: string): number {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  return Math.floor((clean.length * 3) / 4) - (clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0);
}

/** Abgelegter Dateiname (bereinigt, ggf. „ (2)“) gehört zu diesem Anhang? */
function fileNameMatches(file: string, attachment: string): boolean {
  const clean = attachment.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  if (file === clean) return true;
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : "";
  return file.startsWith(`${stem} (`) && file.endsWith(`)${ext}`);
}
