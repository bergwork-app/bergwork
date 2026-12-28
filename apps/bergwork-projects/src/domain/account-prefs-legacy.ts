// Einmalige Übernahme der Werte, die vor der Etappe „Synchron“ (0.1.17) in eigenen localStorage-Schlüsseln lagen
// (domain/account-prefs.ts lädt das beim ersten Start nach). Ansichten behalten ihren Namen.

import type { StorageLike } from "./account-prefs";

export function legacyPrefs(storage: StorageLike): [string, unknown][] {
  const out: [string, unknown][] = [];
  const read = (k: string) => storage.getItem(k);
  const json = (raw: string | null) => {
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  };
  const images = json(read("bergwork-projects:mail-remote-images"));
  if (Array.isArray(images)) for (const a of images) if (typeof a === "string") out.push([`mail.images.${a}`, true]);
  const tabs = json(read("bergwork-projects:mobile-tabs"));
  if (tabs && typeof tabs === "object") for (const [set, list] of Object.entries(tabs)) if (Array.isArray(list)) out.push([`tabs.${set}`, list]);
  const chat: [string, string][] = [
    ["read", "chat-read"],
    ["muted", "chat-muted"],
    ["closed", "chat-closed"],
    ["draft", "chat-drafts"],
  ];
  const files: Record<string, unknown> = {};
  for (const [name, old] of chat) {
    const map = json(read(`bergwork-projects:${old}`));
    if (!map || typeof map !== "object") continue;
    for (const [k, v] of Object.entries(map)) {
      // Entwürfe: Anhänge bleiben am Gerät (Inhalt liegt nur hier), Text & Co. folgen dem Konto (chat/local.ts)
      if (name === "draft" && v && typeof v === "object" && "attachments" in v) {
        const { attachments, ...rest } = v as { attachments?: unknown };
        if (Array.isArray(attachments) && attachments.length) files[k] = attachments;
        out.push([`chat.${name}.${k}`, rest]);
      } else out.push([`chat.${name}.${k}`, v]);
    }
  }
  if (Object.keys(files).length && read("bergwork-projects:chat-draft-files") === null) storage.setItem("bergwork-projects:chat-draft-files", JSON.stringify(files));
  for (const k of ["bergwork:props-peek", "bergwork:peek-full"]) {
    const v = read(k);
    if (v !== null) out.push([k, v === "1"]);
  }
  for (let i = 0; i < (storage.length ?? 0); i += 1) {
    const k = storage.key?.(i);
    if (k && /^(tasks:(mode|group|collapsed):|cal:(view|layers):|cal:side$|files:prefs$|bergwork:(projects-view|list-filter|insights-))/.test(k)) out.push([k, json(read(k))]);
  }
  return out;
}
