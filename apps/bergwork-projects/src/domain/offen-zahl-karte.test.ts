// Karte an der Zahl (#275): Was die Karte aufzählt, ergibt genau die Zahl am Element – Projektzeilen unter „Meine“,
// „Alle“ und je Person, Zahl am eigenen Namen und am Unternehmen, Reiter, Glocke. Mit Firmen- und Teamdaten (Firmen-
// postfach bzw. Firmen-Eingang, geteilte Projektmails, Rollen, Termine von Kollegen).

import { describe, expect, it } from "vitest";
import type { State } from "./types";
import { seed } from "./seed";
import { seedAgentur } from "./seed-agentur";
import { edgeSeed } from "./seed-edge";
import { openCountOf, mailsCountAsOpen } from "./selectors";
import { companyIntakeCount, personalIntakeCount } from "./intake";
import { openDownloadsCount } from "./downloads";
import { mailTabCount } from "./mail-actions";
import { noticeFeed, openCount, SINCE_KEY } from "./notices";
import { areaCard, bellCard, projectCard, tabCard } from "./count-card";
import { intakeFileCount, intakeFolderIds } from "./intake";

const NOW = new Date();

/** Mehr Teamdaten: zugeordnete Mails offen, Rolle „ohne Zuständige“, Projektmails teilen */
function withTeam(s: State): State {
  for (const [i, m] of s.mails.entries()) if (i % 3 === 0) m.done = false;
  s.setup = { ...(s.setup ?? {}), unassignedTasksFor: "lead" } as State["setup"];
  return s;
}

const STATES: [string, () => State][] = [
  ["Standard", () => seed()],
  ["Standard + Team", () => withTeam(seed())],
  ["Agentur", () => seedAgentur()],
  ["Grenzfälle", () => edgeSeed(NOW)],
];

function tabCountsOf(s: State, scope: "personal" | "company", projectId: string | null) {
  // wie shell/PageHeader.tsx `tabCounts`
  if (!projectId && scope === "company") return { mail: mailTabCount(s, { scope, projectId }) };
  const ids = projectId ? [projectId] : s.projects.filter((p) => !p.archived).map((p) => p.id);
  let calendar = 0;
  let tasks = 0;
  for (const id of ids) {
    const open = openCountOf(s, id, scope, NOW);
    calendar += open.events;
    tasks += open.tasks;
  }
  const files = !projectId && scope === "personal" ? intakeFileCount(s, intakeFolderIds(s, "personal")) + openDownloadsCount(s) : 0;
  return { mail: mailTabCount(s, { scope, projectId }), calendar, tasks, files };
}

describe("Karte an der Zahl: Summe = Zahl", () => {
  for (const [name, make] of STATES) {
    it(`${name}: Projektzeilen (Meine, Alle, je Person), Bereiche, Reiter, Glocke`, () => {
      const s = make();
      let nonZero = 0;
      const circles = ["personal", "company", ...s.people.map((p) => `person:${p.id}` as const)] as const;
      for (const p of s.projects) {
        for (const c of circles) {
          const want = openCountOf(s, p.id, c, NOW).total;
          const got = projectCard(s, p.id, c, [], NOW);
          expect(got.total, `${p.id} ${c}`).toBe(want);
          expect(got.rows.reduce((n, r) => n + r.n, 0)).toBe(want);
          if (want) nonZero += 1;
        }
      }
      expect(nonZero).toBeGreaterThan(0);

      expect(areaCard(s, "personal").total, "eigener Name").toBe(personalIntakeCount(s));
      expect(areaCard(s, "company").total, "Unternehmen").toBe(companyIntakeCount(s));
      // Einstellung „alle offenen“ am eigenen Namen (shell/Sidebar.tsx `personalOpen`)
      const all = { ...s, personalSetup: { ...s.personalSetup, [s.me]: { ...s.personalSetup?.[s.me], areaCount: "all" } } } as State;
      const allWant = all.projects.filter((p) => !p.archived).reduce((n, p) => n + openCountOf(all, p.id, "personal", NOW).total, 0) + openDownloadsCount(all);
      expect(areaCard(all, "personal").total, "alle offenen").toBe(allWant);

      for (const scope of ["personal", "company"] as const) {
        for (const projectId of [null, ...s.projects.map((p) => p.id)]) {
          const want = tabCountsOf(s, scope, projectId) as Record<string, number>;
          for (const tab of ["mail", "tasks", "calendar", "files"] as const) {
            if (want[tab] === undefined) continue;
            expect(tabCard(s, tab, scope, projectId, NOW).total, `${tab} ${scope} ${projectId}`).toBe(want[tab]);
          }
        }
      }

      const feed = noticeFeed(s, { seen: { [SINCE_KEY]: "2000-01-01T00:00:00.000Z" }, now: NOW.getTime() });
      expect(bellCard(feed).total, "Glocke").toBe(openCount(feed));
    });
  }

  it("Mails zählen nicht als offene Arbeit: Reiter Mail im Projekt = ungelesene, Karte ebenso", () => {
    const s = seed();
    s.personalSetup![s.me] = { ...s.personalSetup![s.me], behavior: { "pref.mail.counts-as-open": { enabled: false } } } as never;
    expect(mailsCountAsOpen(s)).toBe(false);
    for (const p of s.projects) expect(tabCard(s, "mail", "personal", p.id, NOW).total).toBe(mailTabCount(s, { scope: "personal", projectId: p.id }));
  });

  it("Reihenfolge: ! oben getrennt, dann Mails, Aufgaben (überfällig zuerst), Termine", () => {
    const s = seed();
    const p = s.projects.find((x) => openCountOf(s, x.id, "company", NOW).total > 2)!;
    const c = projectCard(s, p.id, "company", [], NOW);
    const kinds = c.rows.map((r) => r.kind);
    const rank = { mail: 1, task: 2, event: 3 } as Record<string, number>;
    expect(kinds).toEqual([...kinds].sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9)));
    const tasks = c.rows.filter((r) => r.kind === "task");
    const firstOk = tasks.findIndex((r) => !r.overdue);
    if (firstOk >= 0) expect(tasks.slice(firstOk).some((r) => r.overdue)).toBe(false);
    for (const r of c.rows) expect(r.go?.item, r.key).toBeTruthy();
  });
});
