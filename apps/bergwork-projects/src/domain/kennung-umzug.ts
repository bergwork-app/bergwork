// Eine neue Mail hat bis zum Abgleich eine eigene Kennung der Unterhaltung (`conv-…`), danach die von Exchange. Was an der
// alten hängt, zieht hier mit: Projekt, „nur für mich“, angefangene Antworten. Der Wechsel selbst bleibt gemerkt
// (`graph.umgezogen`), damit Ansichten, offene Schreibfenster und Reiter die Unterhaltung weiter finden.
import { findIn, rawItems, where } from "./draft";
import type { ID, MailMessage, State } from "./types";

const MERKEN = 200;
const LISTEN = ["privateMail", "assignedMail"] as const;

/** `m` bekommt gleich die Kennung `to` (graph/map.ts); die bestehende Zuordnung der neuen Unterhaltung gilt */
export function ziehUm(s: State, m: Pick<MailMessage, "id" | "conversationId">, to: ID) {
  const from = m.conversationId;
  if (from === to) return;
  for (const d of where(s.mails, (x) => x.isDraft && x.conversationId === from && x.inReplyTo === m.id && x.id !== m.id)) d.conversationId = to;
  // sofort und vor dem Teilen: sonst gälte „nur für mich“ für die neue Kennung nicht
  const eigene = s.personalSetup?.[s.me];
  for (const k of LISTEN) if (eigene?.[k]?.includes(from) && !eigene[k]!.includes(to)) eigene[k] = [...eigene[k]!, to];
  const projectId = s.conversations[from];
  const leer = !findIn(s.mails, (x) => x.conversationId === from && x.id !== m.id);
  if (projectId && !s.conversations[to]) {
    s.conversations[to] = projectId;
    // die alte ID nur lösen, wenn keine Nachricht mehr dort hängt (die gerade umziehende zählt nicht)
    if (leer) delete s.conversations[from];
  }
  if (leer) s.graph = { pending: 0, ...s.graph, umgezogen: Object.fromEntries([...Object.entries(s.graph?.umgezogen ?? {}).filter(([k]) => k !== from), [from, to]].slice(-MERKEN)) };
}

/** heutige Kennung einer Unterhaltung */
export function jetzigeKennung(s: Pick<State, "graph">, id: ID): ID {
  const um = s.graph?.umgezogen;
  for (let i = 0; um?.[id] && i < 5; i += 1) id = um[id]!;
  return id;
}

/** Kennung für einen Entwurf aus dem Schreibfenster: Es kennt noch die alte, wenn der Abgleich sie inzwischen ersetzt hat */
export function konversationFuer(s: State, input: { conversationId?: ID; inReplyTo?: ID }, m?: Pick<MailMessage, "id" | "conversationId">): ID | undefined {
  const c = input.conversationId;
  if (!c) return m?.conversationId;
  if (c === m?.conversationId || rawItems(s.mails).some((x) => x.conversationId === c && x.id !== m?.id)) return c;
  return m?.conversationId ?? (input.inReplyTo ? rawItems(s.mails).find((x) => x.id === input.inReplyTo)?.conversationId : undefined) ?? jetzigeKennung(s, c);
}

/** Einstellungen des Kontos, in denen noch die alte Kennung steht (Datei: graph/sync.ts überträgt die Änderung) */
export const offeneEinstellungen = (s: State): boolean => LISTEN.some((k) => s.personalSetup?.[s.me]?.[k]?.some((c) => jetzigeKennung(s, c) !== c));

export function einstellungenUmziehen(s: State) {
  const eigene = s.personalSetup?.[s.me];
  for (const k of LISTEN) if (eigene?.[k]?.some((c) => jetzigeKennung(s, c) !== c)) eigene[k] = [...new Set(eigene[k]!.map((c) => jetzigeKennung(s, c)))];
}

const LOKAL = /^conv-([a-z0-9]{8})[a-z0-9]{5,}$/;
const TAG = 86_400_000;
/** hier vergeben (`uid("conv")`), noch nicht die von Exchange */
export const lokaleKennung = (c: ID): boolean => LOKAL.test(c);

/**
 * „Nur für mich“ steht mit einer Kennung im Konto, die nur das Gerät kennt, auf dem die Mail geschrieben wurde. Bis es die
 * neue nachträgt, könnte jede seither selbst begonnene Unterhaltung gemeint sein: Dieses Gerät trägt sie nicht von sich aus
 * fürs Team ein. Was hier geschrieben wurde, ist bekannt; nach 30 Tagen gilt die Wahl als verwaist (Entwurf verworfen).
 */
export function vielleichtPrivat(s: State, now = Date.now()): (conversationId: ID) => boolean {
  const mails = rawItems(s.mails);
  const seit = (s.personalSetup?.[s.me]?.privateMail ?? []).flatMap((c) => {
    const am = parseInt(LOKAL.exec(c)?.[1] ?? "", 36);
    return am > now - 30 * TAG && jetzigeKennung(s, c) === c && !mails.some((m) => m.conversationId === c) ? [am] : [];
  });
  if (!seit.length) return () => false;
  // Uhren zweier Geräte gehen nicht gleich
  const ab = new Date(Math.min(...seit) - TAG / 24).toISOString();
  const erste = new Map<ID, MailMessage>();
  for (const m of mails) if (!m.shared && !m.isDraft && !(erste.get(m.conversationId)?.date! <= m.date)) erste.set(m.conversationId, m);
  const hier = new Set(Object.values(s.graph?.umgezogen ?? {}));
  return (c) => {
    const m = erste.get(c);
    return !!m && m.direction === "out" && m.date >= ab && !hier.has(c);
  };
}

/** Zugeordnete Unterhaltungen, die dieses Gerät deshalb nicht von sich aus teilt (Protokoll) */
export function zurueckgehalten(s: State): number {
  const unklar = vielleichtPrivat(s);
  return Object.keys(s.conversations).filter((c) => unklar(c)).length;
}
