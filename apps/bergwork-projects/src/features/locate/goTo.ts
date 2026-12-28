// Ort → Navigation: EIN Weg für Adresszeile, Einfügen (Strg V), Ziehen (Pfad/Link als Text), den Rückweg aus dem
// Explorer (kopierter Pfad) und Links aus Mail/Chat. `domain/locate.ts` bestimmt Überordner/Gruppen/Projekt/Ordner;
// hier wird navigiert (Projekt + Reiter Dateien + Ordner/Datei), die Projektleiste markiert (store/reveal.ts) und
// ehrlich gemeldet, wenn kein Projekt gemeint ist. Wird nachgeladen (nicht im Startpfad).

import { getState, mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { revealProject } from "../../store/reveal";
import { locate, navTargetOf, type Located } from "../../domain/locate";
import { locateAny } from "../../graph/locate-link";
import { graphSync } from "../../graph/boot";
import { resolveStorageLink } from "../../graph/storage-link";
import { addProjectFolder, baseIdOf } from "../../domain/project-bases";
import { storageFromLocalPath } from "../../domain/storage-pick";
import { currentDevice, oneDriveStorage } from "../../domain/workspace";
import { syncRootsHere } from "../../platform/filesync";
import { refreshLocalCandidates } from "../projects/localCandidates";
import { parseTeamsLink, threadTarget } from "../../domain/teams-link";
import { t as tr } from "../../i18n";
import { isBergworkLink } from "../../domain/object-link";
import { openBergworkLink } from "./openLink";

/** `link`: berg:work-Link behandelt (gezeigt oder mit Hinweis) – nie im Browser öffnen */
export type GoResult = "project" | "root" | "container" | "outside" | "none" | "link";

/**
 * Zum Ort gehen. `currentRootId`: App-Pfade ohne bekannte erste Ebene gelten relativ dazu (Adresszeile).
 * `outside`: was bei unbekanntem Ort passiert – Hinweis mit „Als Projekt-Überordner hinzufügen“ oder still (Links in
 * Mails öffnen dann normal im Browser).
 */
export async function goToLocation(text: string, opts: { currentRootId?: string | null; outside?: "offer" | "quiet" } = {}): Promise<GoResult> {
  // berg:work-Link (neu bergwork://o/…, alt http://tauri.localhost/#/…): eigenes Objekt, nie im Browser
  if (isBergworkLink(text) && (await openBergworkLink(text))) return "link";
  const s = getState();
  // Teams: Datei-Link → die Datei in der Ablage; Kanal-/Nachrichten-Link → Projekt-Chat bzw. persönlicher Chat
  const teams = parseTeamsLink(text);
  if (teams?.kind === "file") return goToLocation(teams.url, opts);
  if (teams) {
    const hit = threadTarget(s, teams);
    if (!hit) {
      if (opts.outside !== "quiet") toast(tr("locate.teamsUnknown"));
      return "outside";
    }
    const { channel, message } = hit;
    if (channel.kind === "channel" && channel.projectId) {
      const p = s.projects.find((x) => x.id === channel.projectId);
      navigate({ projectId: channel.projectId, tab: "chat", item: message?.id ?? null });
      if (p) {
        const groupIds: string[] = [];
        for (let g = s.projectGroups?.find((x) => x.id === p.groupId); g; g = s.projectGroups?.find((x) => x.id === g!.parentId)) groupIds.unshift(g.id);
        revealProject(p.id, { baseId: baseIdOf(p), groupIds });
      }
      return "project";
    }
    navigate({ scope: "personal", projectId: null, tab: "chat", item: message?.id ?? channel.id });
    return "root";
  }
  const deviceId = currentDevice(s, false)?.id;
  const first = locate(s, text, { deviceId, currentRootId: opts.currentRootId });
  const l: Located | null = first?.kind === "shareLink" ? await locateAny(graphSync()?.transport ?? null, s, text, { deviceId, currentRootId: opts.currentRootId }) : first;
  if (!l || l.kind === "shareLink") return "none";
  const target = navTargetOf(l);
  if (l.kind === "project") {
    navigate(target.nav!);
    revealProject(l.projectId, { baseId: l.baseId, groupIds: l.groupIds });
    if (l.missing.length) toast(tr("locate.notFoundBelow", { path: l.missing.join("\\") }));
    return "project";
  }
  if (l.kind === "root") {
    const root = s.fileRoots.find((r) => r.id === l.rootId);
    navigate({ ...target.nav!, scope: root?.kind === "personal" ? "personal" : "company" });
    revealProject(null);
    if (l.missing.length) toast(tr("locate.notFoundBelow", { path: l.missing.join("\\") }));
    return "root";
  }
  if (l.kind === "container") {
    // Überordner/Gruppe selbst: kein Projekt – Leiste klappt die Gruppe auf, ohne etwas auszuwählen
    revealProject(null, { baseId: l.baseId, groupIds: l.groupIds });
    toast(tr("locate.noProject", { text: text.trim() }));
    return "container";
  }
  if (opts.outside === "quiet") return "outside";
  if (l.via === "path") toast(tr("files.wasnTFound", { text: text.trim() }));
  else toast(tr("locate.outside", { text: text.trim() }), { label: tr("locate.addAsProjectFolder"), run: () => void addAsProjectFolder(text) });
  return "outside";
}

/** Unbekannten Ort als persönlichen Projekt-Überordner hinzufügen (Pfad oder Link → Ablageort, dann lesen) */
export async function addAsProjectFolder(text: string): Promise<void> {
  const raw = text.trim().replace(/^"(.*)"$/, "$1");
  const s = getState();
  let storage;
  if (/^https?:\/\//i.test(raw)) {
    const t = graphSync()?.transport;
    const res = t ? await resolveStorageLink(t, raw) : null;
    if (!res?.ok) return void toast(res?.reason ?? tr("locate.cannotAdd"));
    storage = res.storage;
  } else {
    const roots = await syncRootsHere();
    storage = storageFromLocalPath(raw, roots, oneDriveStorage(s, s.me));
  }
  let problem: string | null = null;
  mutate(tr("locate.addAsProjectFolder"), (d) => {
    const r = addProjectFolder(d, { storage: storage! });
    if ("problem" in r) problem = r.problem;
  });
  if (problem) return void toast(problem);
  toast(tr("locate.added"));
  void graphSync()?.syncNow();
  void refreshLocalCandidates();
}
