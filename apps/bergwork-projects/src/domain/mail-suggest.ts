// Projekt-Vorschlag beim Zuordnen einer Mail (Handy-Etappe 2, Rückmeldung 21.11.): nur aus festen Daten, nie aus dem Text,
// nie automatisch – die Ansicht zeigt ihn als erste Zeile im Projekt-Blatt mit sichtbarem „Warum“, zugeordnet wird erst
// mit einem Tipp. Gründe:
//   1. Absender ist Kontakt im Projekt (mit Rolle aus der Vorlage, sonst Kontakt mit Projektbezug),
//   2. frühere Mails dieses Absenders liegen in dem Projekt (Anzahl).
// Ein Vorschlag nur, wenn genau ein Projekt vorne liegt; bei Gleichstand keiner (lieber nichts als geraten).

import type { ID, State } from "./types";

export interface SuggestReason {
  kind: "role" | "contact" | "history";
  /** Name des Absenders */
  name: string;
  /** Name der Projektrolle des Kontakts bei `role` */
  role?: string;
  /** Zahl früherer Mails bei `history` */
  count?: number;
}

export interface ProjectSuggestion {
  projectId: ID;
  reasons: SuggestReason[];
}

const norm = (email: string) => email.trim().toLowerCase();

/**
 * Vorschläge für viele Zeilen (Liste am Handy): Absender, Kontakte, Rollen und Absender-Historie einmal je Zustand
 * aufbauen (ein Durchlauf über die Mails), dann je Konversation nur nachschlagen.
 */
export function makeSuggester(s: State): (conversationId: ID) => ProjectSuggestion | null {
  // Absender je Konversation: letzte eingehende Mail (bei nur ausgehenden: erster Empfänger)
  const sender = new Map<ID, { email: string; name: string; key: string }>();
  // frühere Mails je Absender: Projekt → Konversationen
  const history = new Map<string, Map<ID, Set<ID>>>();
  for (const m of s.mails) {
    const a = m.direction === "in" ? m.from : m.to[0];
    if (a?.email) {
      const key = (m.direction === "in" ? "1" : "0") + m.date;
      const cur = sender.get(m.conversationId);
      if (!cur || key > cur.key) sender.set(m.conversationId, { email: norm(a.email), name: a.name || a.email, key });
    }
    const pid = s.conversations[m.conversationId];
    if (pid && m.direction === "in" && m.from.email) {
      const email = norm(m.from.email);
      const byProject = history.get(email) ?? new Map<ID, Set<ID>>();
      const set = byProject.get(pid) ?? new Set<ID>();
      set.add(m.conversationId);
      byProject.set(pid, set);
      history.set(email, byProject);
    }
  }
  const contactsByEmail = new Map<string, typeof s.contacts>();
  for (const c of s.contacts)
    for (const e of c.emails) {
      const list = contactsByEmail.get(norm(e)) ?? [];
      list.push(c);
      contactsByEmail.set(norm(e), list);
    }
  const open = s.projects.filter((p) => !p.archived);
  const openIds = new Set(open.map((p) => p.id));
  const cache = new Map<ID, ProjectSuggestion | null>();

  const suggest = (conversationId: ID): ProjectSuggestion | null => {
    const from = sender.get(conversationId);
    if (!from) return null;
    const assigned = s.conversations[conversationId];
    const score = new Map<ID, { points: number; reasons: SuggestReason[] }>();
    const add = (projectId: ID, points: number, reason: SuggestReason) => {
      if (!openIds.has(projectId) || assigned === projectId) return;
      const e = score.get(projectId) ?? { points: 0, reasons: [] };
      e.points += points;
      e.reasons.push(reason);
      score.set(projectId, e);
    };
    // 1. Kontakt im Projekt: Rolle (stärker) oder Projektbezug des Kontakts
    const contacts = contactsByEmail.get(from.email) ?? [];
    const ids = new Set(contacts.map((c) => c.id));
    const name = contacts[0]?.name ?? from.name;
    const withRole = new Set<ID>();
    if (ids.size)
      for (const p of open)
        for (const r of p.roles ?? [])
          if (r.kind !== "person" && r.contactIds?.some((id) => ids.has(id)) && !withRole.has(p.id)) {
            withRole.add(p.id);
            add(p.id, 3, { kind: "role", name, role: r.label });
          }
    for (const c of contacts) for (const pid of c.projectIds) if (!withRole.has(pid)) add(pid, 2, { kind: "contact", name });
    // 2. frühere Mails dieses Absenders in Projekten (je Konversation einmal, die eigene nicht)
    for (const [pid, convs] of history.get(from.email) ?? []) {
      const n = convs.size - (convs.has(conversationId) ? 1 : 0);
      if (n > 0) add(pid, Math.min(n, 3), { kind: "history", name, count: n });
    }
    const ranked = [...score.entries()].sort((a, b) => b[1].points - a[1].points);
    if (!ranked.length || (ranked[1] && ranked[1][1].points === ranked[0]![1].points)) return null;
    return { projectId: ranked[0]![0], reasons: ranked[0]![1].reasons };
  };
  return (id) => {
    if (!cache.has(id)) cache.set(id, suggest(id));
    return cache.get(id)!;
  };
}

export function projectSuggestion(s: State, conversationId: ID): ProjectSuggestion | null {
  return makeSuggester(s)(conversationId);
}

/** Projekte, denen zuletzt Mails zugeordnet wurden (Rückfall für „Zuletzt verwendet“ ohne eigene Liste) */
export function recentMailProjects(s: State, limit = 4): ID[] {
  const latest = new Map<ID, string>();
  for (const m of s.mails) {
    const pid = s.conversations[m.conversationId];
    if (pid && (latest.get(pid) ?? "") < m.date) latest.set(pid, m.date);
  }
  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  return [...latest.entries()].filter(([id]) => !archived.has(id)).sort((a, b) => b[1].localeCompare(a[1])).slice(0, limit).map(([id]) => id);
}
