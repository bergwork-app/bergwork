// Mock-Mandant wie Florians Büro (tests/voraussetzungen.spec.ts, `serve.ts --buero`): Einrichtung in `Extern/Projekte`
// einer SharePoint-Bibliothek ohne Team, eingerichtet von Tobias (Teambesitzer) mit gewähltem Firmenteam; Alex ist mit
// der Einrichtung verbunden (gemerkt in seinen Einstellungen, Beitrittsmarke), aber nicht im Firmenteam. Dazu die
// Steuerung `POST /$bergwork-team?add=<adresse>` bzw. `?remove=<adresse>` (Florian nimmt in Teams auf).

import type { MockGraph } from "../src/graph/mock/server";
import { b64, drivePath, newDrive, putFile } from "../src/graph/mock/store";
import { chooseAnchor, setTeam } from "../src/domain/einrichtung";
import { setupToDoc } from "../src/graph/docs";
import type { State } from "../src/domain/types";

const userByMail = (mock: MockGraph, address: string) => [...mock.tenant.users.values()].find((u) => u.mail.toLowerCase() === address.toLowerCase());

export function buero(mock: MockGraph, options: { ohneTeam?: boolean } = {}): { chef: string; kollege: string } {
  const t = mock.tenant;
  const s: State = JSON.parse(JSON.stringify(mock.seed.state));
  const tobias = s.people.find((p) => p.id === "u-tobias")!;
  const alex = s.people.find((p) => p.id === "u-alex")!;
  const chefId = mock.seed.aad["u-tobias"]!;
  const kollegeId = mock.seed.aad["u-alex"]!;
  s.me = tobias.id;
  for (const p of s.people) p.graph = { id: mock.seed.aad[p.id] ?? p.id };
  const loc = s.setup!.projectsStorage;
  const drive = [...t.drives.values()].find((d) => d.webUrl === loc.url)!;
  const folder = drivePath(drive, drive.rootId, "Extern/Projekte", true, chefId)!;
  drivePath(drive, folder.id, "26-001 Neubau Meier", true, chefId);
  const at = new Date(Date.now() - 86_400_000);
  delete s.setup!.origin;
  delete s.setup!.steward;
  chooseAnchor(s, { ...loc, path: "Extern/Projekte", driveId: drive.id, itemId: folder.id }, null, at);
  setTeam(s, options.ohneTeam ? null : { id: t.team!.id as string, name: t.team!.displayName as string });
  const doc = setupToDoc(s)!;
  putFile(drive, drivePath(drive, folder.id, ".bergwork", true, chefId)!.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json", chefId);
  putFile(drive, drivePath(drive, drive.rootId, ".bergwork", true, chefId)!.id, "wegweiser.json", b64(JSON.stringify({ format: 1, einrichtung: { driveId: drive.id, itemId: folder.id }, company: s.company.name })), "application/json", chefId);
  // die alte Einrichtung in der Team-Ablage gibt es hier nicht
  const teamDrive = t.drives.get(t.groupDrives.get(t.team!.id as string)!);
  const old = teamDrive && drivePath(teamDrive, teamDrive.rootId, ".bergwork/einrichtung.json");
  if (teamDrive && old) teamDrive.items.delete(old.id);
  // Alex: mit der Einrichtung verbunden (alle Geräte nehmen sie zuerst), Beitrittsmarke liegt
  const anchor = `${drive.id}/${folder.id}`;
  // beide Konten merken die Einrichtung (wie nach dem Einrichten bzw. Beitreten auf einem anderen Gerät)
  for (const id of [kollegeId, chefId]) {
    // eigenes OneDrive (der Mock legt es nur für den Standardbenutzer an)
    if (!t.userDrives.has(id)) {
      const u = t.users.get(id)!;
      t.userDrives.set(id, newDrive(t, "OneDrive", `https://${u.mail.split("@")[1]!.split(".")[0]}-my.sharepoint.com/personal/${u.mail.replace(/[@.]/g, "_")}/Documents`, id).id);
    }
    const own = t.drives.get(t.userDrives.get(id)!)!;
    putFile(own, drivePath(own, own.rootId, "Apps/Bergwork Projects", true, id)!.id, "einstellungen.json", b64(JSON.stringify({ format: 2, "setup.joinedSetup": { anchor, at: at.toISOString(), originAt: s.setup!.origin!.at, by: tobias.name } })), "application/json", id);
  }
  putFile(drive, drivePath(drive, folder.id, ".bergwork/verbunden", true, kollegeId)!.id, `${kollegeId}.json`, b64(JSON.stringify({ format: 1, at: at.toISOString() })), "application/json", kollegeId);
  // Alex ist nicht im Firmenteam
  t.team!.members = t.team!.members.filter((m) => m.userId !== kollegeId);
  return { chef: tobias.email, kollege: alex.email };
}

/** Steuerung: Mitglied aufnehmen bzw. entfernen (wie Teams › Mitglied hinzufügen) */
export function teamControl(mock: MockGraph, url: URL): boolean {
  const add = url.searchParams.get("add");
  const remove = url.searchParams.get("remove");
  const u = userByMail(mock, add ?? remove ?? "");
  const team = mock.tenant.team;
  if (!u || !team) return false;
  if (remove) team.members = team.members.filter((m) => m.userId !== u.id);
  else if (!team.members.some((m) => m.userId === u.id)) team.members.push({ id: `member-${u.id}`, userId: u.id, displayName: u.displayName, email: u.mail, roles: [] });
  return true;
}
