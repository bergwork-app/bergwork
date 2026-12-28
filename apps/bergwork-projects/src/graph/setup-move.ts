// Alte Einrichtung dorthin bringen, wo Kollegen sie lesen (Rückmeldung 23.11.2026: ein Teammitglied sieht nicht
// dieselben Projekte; auch das muss robust sein).
//
// Bis 0.1.11 lag die Einrichtung ohne Team im eigenen App-Ordner (`approot`), mit Team in der Team-Ablage; seit 0.1.12
// gehört sie nach `.bergwork/` der Hauptablage, mit Wegweiser an der Bibliothekswurzel. Umgezogen wurde sie aber nur,
// wenn die einrichtende Person danach eine Firmen-Einstellung änderte und die Hauptablage schon feste IDs hatte – eine
// früh gewählte Hauptablage hat keine, also blieb die Einrichtung für Kollegen unlesbar. Jetzt beim Abgleich: IDs aus
// der gelesenen Hauptablage nachtragen, die Einrichtung (mit Wegweiser) neu schreiben – ohne Rückfrage, protokolliert,
// je Ort einmal je Start.

import type { State, StorageLocation } from "../domain/types";
import { canManageCompany } from "../domain/onboarding";
import { stampOrigin } from "../domain/einrichtung";
import type { GraphSnapshot } from "./pull";

export type SetupMoveReason = "approot" | "team" | "sign";

const samePerson = (a: { id?: string; email?: string } | undefined, b: { id?: string; email?: string } | undefined) =>
  !!a && !!b && ((!!a.id && a.id === b.id) || (!!a.email && !!b.email && a.email.toLowerCase() === b.email.toLowerCase()));

type Snap = Pick<GraphSnapshot, "setupAnchor" | "signMissing" | "docs" | "projectsDrive" | "projectsDriveOf" | "me">;

const norm = (x: string | undefined) => decodeURIComponent(x ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();

/** Der Abgleich hat genau diese Hauptablage gelesen (nicht die des vorigen Stands) */
function readHere(storage: StorageLocation, snap: Snap): boolean {
  const of = snap.projectsDriveOf;
  return !!snap.projectsDrive && !!of && of.kind === storage.kind && norm(of.url) === norm(storage.url) && norm(of.path) === norm(storage.path);
}

/**
 * Muss die eben gelesene Einrichtung umziehen bzw. ihr Wegweiser neu geschrieben werden – und von diesem Gerät?
 * `approot`: liegt im eigenen App-Ordner (also meine). `team`: in der Team-Ablage, ich verwalte sie (ohne Verwalter:
 * zuletzt von mir geschrieben). `sign`: in der Hauptablage, aber ohne Wegweiser.
 */
export function setupMoveReason(s: State, snap: Snap, account: "work" | "personal"): SetupMoveReason | null {
  const anchor = snap.setupAnchor;
  const storage = s.setup?.projectsStorage;
  if (account !== "work" || !anchor || !snap.docs.setup || !storage || storage.kind === "network") return null;
  const me = s.people.find((p) => p.id === s.me);
  if (!canManageCompany(me, s)) return null;
  // ohne feste IDs nur, wenn der Abgleich die Hauptablage eben gelesen hat (dann trägt sync.ts sie nach)
  if (!(storage.driveId && storage.itemId) && !readHere(storage, snap)) return null;
  if (anchor === "approot") return "approot";
  // Team-Ablage (ältere Stände mit Team): meine, wenn ich sie verwalte bzw. – ohne Verwalter – zuletzt geschrieben habe.
  // Die alte Datei bekommt `movedTo` mit dem neuen Stand (exec.ts `forwardSetup`); jedes Gerät folgt ihm (pull.ts)
  if (anchor.startsWith("team:")) {
    const steward = s.setup?.steward;
    const mine = steward ? samePerson(steward, { id: me?.id, email: me?.email }) : snap.docs.setup.item.lastModifiedBy?.user?.id === snap.me.id;
    return mine ? "team" : null;
  }
  return anchor.includes("/") && snap.signMissing ? "sign" : null;
}

/**
 * Hauptablage-IDs nachtragen (aus dem eben gelesenen Ordner) und eine Einrichtung aus dem eigenen App-Ordner ohne
 * Ursprung als meine stempeln (angelegt, als die Datei entstand). Liefert, ob die Hauptablage jetzt feste IDs hat.
 */
export function prepareSetupMove(d: State, snap: Snap): boolean {
  const setup = d.setup;
  if (!setup) return false;
  const storage = setup.projectsStorage;
  if (!(storage.driveId && storage.itemId) && snap.projectsDrive && readHere(storage, snap)) setup.projectsStorage = { ...storage, driveId: snap.projectsDrive.driveId, itemId: snap.projectsDrive.folderId };
  // ohne Ursprung: aus dem eigenen App-Ordner bzw. (Team-Ablage) zuletzt von mir geschrieben – also meine
  if ((snap.setupAnchor === "approot" || snap.setupAnchor?.startsWith("team:")) && !setup.origin) {
    const created = snap.docs.setup?.item.createdDateTime;
    stampOrigin(d, created && !Number.isNaN(Date.parse(created)) ? new Date(created) : new Date());
  }
  return !!(setup.projectsStorage.driveId && setup.projectsStorage.itemId);
}
