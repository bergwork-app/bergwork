// Verschieben zwischen Ablagen: Microsoft 365 verschiebt nur innerhalb eines Laufwerks, die Platte nur zwischen Ordnern, die
// dieses Gerät führt. Über diese Grenze hinweg ginge die Quelle weg, ohne dass das Ziel sie bekommt – dort nur kopieren.
import type { ID, State } from "../domain/types";
import { nodeById, rootById, topLevel, type Target } from "../domain/files";
import { platform } from "./index";
import { onlineHere } from "./filesync-here";

/** hier online geführte Ablagen (wie graph/boot.ts `onlineRoots`) */
const online = (s: State): Set<ID> => (platform.caps.mobile || !platform.caps.localFiles ? new Set(s.fileRoots.filter((r) => r.storage).map((r) => r.id)) : onlineHere(s));

/** Geht das Verschieben an diesen Ort nur als Kopie? */
export function nurKopieren(s: State, ids: ID[], target: Pick<Target, "rootId">, hier = online(s)): boolean {
  if (!s.graph?.account) return false;
  const laufwerk = (rootId: ID) => rootById(s, rootId)?.graph?.extra?.driveId;
  const ziel = hier.has(target.rootId);
  return topLevel(s, ids).some((n) => {
    if (n.rootId === target.rootId) return false;
    const quelle = hier.has(n.rootId);
    if (quelle !== ziel) return true;
    const von = nodeById(s, n.id)?.graph?.extra?.driveId ?? laufwerk(n.rootId);
    const nach = laufwerk(target.rootId);
    return quelle && !!von && !!nach && von !== nach;
  });
}
