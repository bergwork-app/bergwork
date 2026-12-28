// Benachrichtigungen in der App (#174/#184, domain/notices.ts): rechnet die Liste bei jeder Änderung von Zustand,
// „zur Kenntnis genommen“ (Konto, chat.json `seen.*`) und Chat-Gelesen-Stand nach und meldet Zahl und !-Projekte an
// shell/noticeBadge.ts. Abhaken geht über das Konto – abgehakt auf einem Gerät = abgehakt auf allen.
// Nur der Haken nimmt einen Eintrag weg (#278, Rückmeldung 30.11.2026): Öffnen (Klick in der Liste oder direkt in der
// Ansicht) führt hin, lässt ihn aber stehen.
// Nachgeladen kurz nach dem Start (shell/TitleBar.tsx), nicht im Startpfad.

import { getState, mutate, onStateChange } from "../../store/store";
import { navigate } from "../../store/nav";
import { revealProject } from "../../store/reveal";
import { accountPrefs, MIGRATED_AT } from "../../domain/account-prefs";
import { ackFields, emptyMailTally, feedKinds, flaggedAt, flaggedProjects, noticeFeed, notifyColleague, openCount, openRefs, SEEN_PREFIX, SINCE_KEY, staleSeen, STICKY_KEY, type FeedEntry } from "../../domain/notices";
import type { LinkKind } from "../../domain/object-link";
import { appObjectLink } from "../../domain/object-link";
import type { ID, Notice, TabId } from "../../domain/types";
import { baseIdOf } from "../../domain/project-bases";
import { muted, readBaseline, reads } from "../chat/local";
import { setNoticeBadge } from "../../shell/noticeBadge";
import { logFeedOpen, logMailTally } from "../../shell/bellLog";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import "../../i18n/benachrichtigen";

const prefs = accountPrefs();
let feed: FeedEntry[] = [];
const listeners = new Set<() => void>();

function compute() {
  const seen = prefs.group(SEEN_PREFIX);
  const s = getState();
  const tally = emptyMailTally();
  feed = noticeFeed(s, { seen, reads: reads.get(), muted: muted.get(), readBaseline: readBaseline(), now: Date.now() }, tally);
  const open = openCount(feed);
  setNoticeBadge({ count: open, flagged: flaggedProjects(feed), refs: openRefs(feed) });
  // Protokoll (#267): was die Liste zählt – neben `[glocke] gezeichnet` (shell/NoticesMenu.tsx)
  logFeedOpen(open, feedKinds(feed));
  // Protokoll (#285): Mails je Abgleich – geprüft, gemeldet, Kopien, ausgeschlossen und warum
  logMailTally(tally, s.graph?.lastSync);
  for (const l of listeners) l();
}

export const currentFeed = () => feed;
export function onFeed(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Abhaken („zur Kenntnis genommen“) – nur die Benachrichtigung, das Objekt bleibt offen */
export function ack(entries: readonly FeedEntry[]) {
  if (!entries.length) return;
  const now = Date.now();
  for (const [k, v] of Object.entries(ackFields(entries, now))) prefs.set(SEEN_PREFIX + k, v);
  // alte Häkchen aufräumen (die Benachrichtigungen dazu zeigen sich ohnehin nicht mehr)
  for (const k of staleSeen(prefs.group(SEEN_PREFIX), now)) prefs.remove(SEEN_PREFIX + k);
}

/**
 * Haken am ! eines Reiters bzw. Fenster-Tabs (#262): alle offenen Einträge darunter zur Kenntnis genommen – Ort wie
 * `flaggedAt` (Projekt bzw. Bereich ohne Projekt, optional Reiter)
 */
export function ackAt(place: Parameters<typeof flaggedAt>[1]) {
  const keys = new Set(flaggedAt(openRefs(feed), place).map((r) => r.key));
  ack(feed.filter((e) => keys.has(e.key)));
}

/**
 * Haken am ! einer Zeile (Mail, Aufgabe, Termin, Chat; #285): alle offenen Einträge, die zu diesem Objekt führen,
 * zur Kenntnis genommen
 */
export function ackObject(kind: LinkKind, id: ID) {
  const base = id.split("@")[0];
  ack(feed.filter((e) => e.target?.kind === kind && (e.target.id === id || (kind === "chat" && e.target.channelId === id) || (kind === "event" && e.target.id?.split("@")[0] === base))));
}

/**
 * ! in der Projektleiste abhaken: alle offenen Einträge dieses Projekts (Kollegen, Mail, Chat) – das ! zeigt sie alle
 * an; vorher nahm der Haken nur die der Kollegen, bei neuer Mail oder Chat blieb das ! stehen (#285)
 */
export const ackProject = (projectId: ID) => ack(feed.filter((e) => e.projectId === projectId));
/** ! am Kopf einer zugeklappten Gruppe: alle Projekte darin */
export function ackProjects(ids: readonly ID[]) {
  const set = new Set(ids);
  ack(feed.filter((e) => !!e.projectId && set.has(e.projectId)));
}

const TAB: Record<LinkKind, TabId> = { project: "files", task: "tasks", mail: "mail", event: "calendar", file: "files", note: "notes", chat: "chat", contact: "contacts" };

/** nach dem nächsten Bild und wenn der Browser Luft hat (spätestens nach 1 s) */
const afterPaint = (fn: () => void) => requestAnimationFrame(() => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 0)));

/** Eintrag öffnen: zum Objekt; nicht (mehr) gefunden → über den Link suchen (features/locate/openLink.ts). Der Eintrag bleibt. */
export async function openEntry(e: FeedEntry) {
  const target = e.target;
  if (target?.id) {
    const item = target.kind === "chat" && !target.projectId && target.scope === "personal" ? (target.channelId ?? target.id) : target.id;
    if (target.projectId) {
      navigate({ projectId: target.projectId, tab: TAB[target.kind], item });
      const p = getState().projects.find((x) => x.id === target.projectId);
      // Projektleiste erst danach (#285): `revealProject` zeichnet sie synchron neu – vorher kam das vor der Ansicht mit
      // dem Eintrag und hielt den Klick spürbar auf (großer Mandant ~0,3 s von rund 1 s bis zum Dialog)
      if (p) afterPaint(() => revealProject(p.id, { baseId: baseIdOf(p) }));
    } else navigate({ scope: target.scope, projectId: null, tab: TAB[target.kind], item });
    return;
  }
  if (e.link) {
    const { openBergworkLink } = await import("../locate/openLink");
    await openBergworkLink(appObjectLink(e.link));
  }
}

/** Kollegen an einem Objekt benachrichtigen (Knopf „Benachrichtigen“) */
export function notify(kind: Notice["kind"], id: ID, to: ID) {
  const name = getState().people.find((p) => p.id === to)?.name ?? "";
  mutate(t("notices.notified", { name }), (d) => void notifyColleague(d, kind, id, to));
  toast(t("notices.notified", { name }));
}

if (typeof window !== "undefined") {
  // Startpunkt für Mail und Chat: erster Start mit Benachrichtigungen (sonst stünde der ganze Posteingang da)
  // mit alter Änderungszeit: ein Startpunkt, den ein anderes Gerät schon gesetzt hat, gewinnt beim Zusammenführen
  if (!prefs.get(SEEN_PREFIX + SINCE_KEY)) prefs.adopt([["all", SEEN_PREFIX + SINCE_KEY, { v: new Date().toISOString(), at: MIGRATED_AT }]], true);
  // ab jetzt bleiben auch gelesene Mails und Chats bis zum Haken (#278); vorher Eingegangenes wie bisher
  if (!prefs.get(SEEN_PREFIX + STICKY_KEY)) prefs.adopt([["all", SEEN_PREFIX + STICKY_KEY, { v: new Date().toISOString(), at: MIGRATED_AT }]], true);
  compute();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(compute, 150);
  };
  onStateChange((prev, next) => {
    if (prev.notices !== next.notices || prev.mails !== next.mails || prev.chat !== next.chat || prev.tasks !== next.tasks || prev.channels !== next.channels || prev.events !== next.events || prev.graph?.lastSync !== next.graph?.lastSync) soon();
  });
  // nur bei Änderung von Häkchen, Gelesen-Stand oder Stummschalten (gleiche Objekte bis dahin, domain/account-prefs.ts)
  let last: unknown[] = [prefs.group(SEEN_PREFIX), reads.get(), muted.get()];
  prefs.subscribe(() => {
    const now = [prefs.group(SEEN_PREFIX), reads.get(), muted.get()];
    if (now.every((x, i) => x === last[i])) return;
    last = now;
    soon();
  });
  // Zeitfenster wandern (30 Tage, 14 Tage): einmal je Stunde nachrechnen
  setInterval(compute, 3_600_000);
}
