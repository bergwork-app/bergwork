// Teams-Links → Ort in berg:work (Strg K, Einfügen, Ziehen über features/locate/goTo.ts):
// „Link zur Datei kopieren“ in Teams (…/l/file/…?objectUrl=<SharePoint-Adresse>) zeigt auf die Datei in der Ablage,
// „Link zum Kanal/zur Nachricht kopieren“ (…/l/channel/<Thread>/…, …/l/message/<Thread>/<Nachricht>) auf einen Kanal
// bzw. Chat. Ohne Netz: Kanäle über ihre Thread-ID (Graph-ID, im Demo-Modus `19:<id>@thread.tacv2`).

import type { ChatChannel, ChatMessage, State } from "./types";

export type TeamsLink = { kind: "file"; url: string } | { kind: "thread"; threadId: string; messageId?: string };

const TEAMS_HOST = /(^|\.)teams\.(microsoft|live)\.com$|^teams\.cloud\.microsoft$/i;

const decode = (x: string) => {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
};

export function parseTeamsLink(input: string): TeamsLink | null {
  let u: URL;
  try {
    u = new URL(input.trim().replace(/^"(.*)"$/, "$1"));
  } catch {
    return null;
  }
  if (!TEAMS_HOST.test(u.hostname)) return null;
  const file = u.searchParams.get("objectUrl");
  if (file && /^https?:\/\//i.test(file)) return { kind: "file", url: file };
  const m = u.pathname.match(/^\/l\/(channel|message|chat)\/([^/]+)(?:\/([^/]+))?/i);
  if (!m || m[2] === "0") return null;
  const threadId = decode(m[2]!);
  return m[1]!.toLowerCase() === "message" && m[3] ? { kind: "thread", threadId, messageId: decode(m[3]) } : { kind: "thread", threadId };
}

const demoThread = (c: Pick<ChatChannel, "id" | "kind">) => `19:${c.id}@thread.${c.kind === "channel" ? "tacv2" : "v2"}`;

/** Kanal/Chat und ggf. Nachricht eines Thread-Links (null = in berg:work nicht bekannt) */
export function threadTarget(s: State, link: Extract<TeamsLink, { kind: "thread" }>): { channel: ChatChannel; message?: ChatMessage } | null {
  const key = link.threadId.toLowerCase();
  const channel = s.channels.find((c) => c.graph?.id.toLowerCase() === key || demoThread(c).toLowerCase() === key);
  if (!channel) return null;
  const message = link.messageId ? s.chat.find((m) => m.channelId === channel.id && (m.graph?.id === link.messageId || m.id === link.messageId)) : undefined;
  return { channel, message };
}
