// Mock-Mandant mit zwei berg:work-Einrichtungen (tests/beitreten.spec.ts, `serve.ts --zweite-einrichtung`): Tobias hat
// selbst eingerichtet (Bibliothek „Projekte“, Ordner `Extern/Projekte`), Jana hat vorher auf der SharePoint-Seite
// „Verwaltung“ eingerichtet, die Tobias weder über ein Team noch per Sync erreicht. Tobias findet Janas Einrichtung über
// die Microsoft-Suche (Banner mit Herkunft), vergleicht und tritt bei (JoinDialog.tsx).

import type { MockGraph } from "../src/graph/mock/server";
import { b64, drivePath, mockId, newDrive, putFile } from "../src/graph/mock/store";
import { chooseAnchor, setTeam } from "../src/domain/einrichtung";
import { setupToDoc } from "../src/graph/docs";
import type { State, StorageLocation } from "../src/domain/types";

const json = (v: unknown) => b64(JSON.stringify(v));

export function zweiteEinrichtung(mock: MockGraph): { chef: string; kollegin: string } {
  const t = mock.tenant;
  const base: State = JSON.parse(JSON.stringify(mock.seed.state));
  for (const p of base.people) p.graph = { id: mock.seed.aad[p.id] ?? p.id };
  delete base.setup!.origin;
  delete base.setup!.steward;
  const loc = base.setup!.projectsStorage;
  const tobiasId = mock.seed.aad["u-tobias"]!;
  const janaId = mock.seed.aad["u-jana"]!;

  // Jana: Einrichtung auf der Seite „Verwaltung“ (eigene Nummern und Ordner), Wegweiser an der Bibliothekswurzel
  const host = new URL(loc.url).host;
  const jdrive = newDrive(t, "Dokumente", `https://${host}/sites/Verwaltung/Dokumente`);
  t.sites.set(`${host}:/sites/Verwaltung`, { id: mockId("site"), webUrl: `https://${host}/sites/Verwaltung`, drives: [jdrive.id] });
  const jfolder = drivePath(jdrive, jdrive.rootId, "Projekte", true, janaId)!;
  drivePath(jdrive, jfolder.id, "P-001 Gutachten Lenz", true, janaId);
  const j: State = structuredClone(base);
  j.me = "u-jana";
  const jloc: StorageLocation = { ...loc, site: "Verwaltung", library: "Dokumente", url: jdrive.webUrl, path: "Projekte", driveId: jdrive.id, itemId: jfolder.id, crumbs: ["Verwaltung", "Dokumente", "Projekte"] };
  chooseAnchor(j, jloc, null, new Date(Date.now() - 9 * 86_400_000));
  setTeam(j, null);
  j.setup!.numberScheme = "P-{NNN}";
  j.setup!.folders = [{ name: "Pläne", children: [] }, { name: "Schriftverkehr", children: [] }];
  delete j.setup!.kindLabels;
  putFile(jdrive, drivePath(jdrive, jfolder.id, ".bergwork", true, janaId)!.id, "einrichtung.json", json(setupToDoc(j)), "application/json", janaId);
  putFile(jdrive, drivePath(jdrive, jdrive.rootId, ".bergwork", true, janaId)!.id, "wegweiser.json", json({ format: 1, einrichtung: { driveId: jdrive.id, itemId: jfolder.id }, company: j.company.name }), "application/json", janaId);

  // Tobias: eigene Einrichtung in `Extern/Projekte` der Projektbibliothek (wie mock-graph/buero.ts, ohne Team-Ablage)
  const drive = [...t.drives.values()].find((d) => d.webUrl === loc.url)!;
  const folder = drivePath(drive, drive.rootId, "Extern/Projekte", true, tobiasId)!;
  drivePath(drive, folder.id, "26-001 Neubau Meier", true, tobiasId);
  const s: State = structuredClone(base);
  s.me = "u-tobias";
  const at = new Date(Date.now() - 2 * 86_400_000);
  chooseAnchor(s, { ...loc, path: "Extern/Projekte", driveId: drive.id, itemId: folder.id }, null, at);
  setTeam(s, { id: t.team!.id as string, name: t.team!.displayName as string });
  putFile(drive, drivePath(drive, folder.id, ".bergwork", true, tobiasId)!.id, "einrichtung.json", json(setupToDoc(s)), "application/json", tobiasId);
  putFile(drive, drivePath(drive, drive.rootId, ".bergwork", true, tobiasId)!.id, "wegweiser.json", json({ format: 1, einrichtung: { driveId: drive.id, itemId: folder.id }, company: s.company.name }), "application/json", tobiasId);
  const teamDrive = t.drives.get(t.groupDrives.get(t.team!.id as string)!);
  const old = teamDrive && drivePath(teamDrive, teamDrive.rootId, ".bergwork/einrichtung.json");
  if (teamDrive && old) teamDrive.items.delete(old.id);
  if (!t.userDrives.has(tobiasId)) {
    const u = t.users.get(tobiasId)!;
    t.userDrives.set(tobiasId, newDrive(t, "OneDrive", `https://${u.mail.split("@")[1]!.split(".")[0]}-my.sharepoint.com/personal/${u.mail.replace(/[@.]/g, "_")}/Documents`, tobiasId).id);
  }
  const own = t.drives.get(t.userDrives.get(tobiasId)!)!;
  putFile(own, drivePath(own, own.rootId, "Apps/Bergwork Projects", true, tobiasId)!.id, "einstellungen.json", json({ format: 2, "setup.joinedSetup": { anchor: `${drive.id}/${folder.id}`, at: at.toISOString(), originAt: s.setup!.origin!.at, by: s.setup!.origin!.name } }), "application/json", tobiasId);
  const mail = (id: string) => base.people.find((p) => p.id === id)!.email;
  return { chef: mail("u-tobias"), kollegin: mail("u-jana") };
}
