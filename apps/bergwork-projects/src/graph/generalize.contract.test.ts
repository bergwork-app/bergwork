// Vertragstest Verallgemeinerung Pakete 3 + 4: Ordnerrollen liegen in .bergwork/projekt.json (zweites Gerät legt
// Anhänge in denselben Ordner, auch nach Umbenennen), Mail-Kategorien kommen aus Outlook (`masterCategories`),
// Verhalten und Nummernschema liegen in der Einrichtung (einrichtung.json / einstellungen.json).

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { roleFolderId } from "../domain/folder-roles";
import { mailCategories } from "../domain/mail-tools";
import { renameNode } from "../domain/files";
import { setCompanyBehavior, setPersonalBehavior, behaviorOn, TASK_FROM_MAIL_COMPLETES_MAIL } from "../domain/behavior";
import type { ProjectDoc, SetupDoc } from "./docs";
import { harness } from "./testing";

const P = "p-sonnenhain";
const nameOf = (s: State, id: string | null) => s.files.find((f) => f.id === id)?.name;
const puts = <T,>(h: Awaited<ReturnType<typeof harness>>, re: RegExp) =>
  h.mock.requests.filter((r) => r.method === "PUT" && re.test(r.path)).map((r) => (typeof r.body === "string" ? (JSON.parse(r.body) as T) : (r.body as T)));
const flushAll = async (h: Awaited<ReturnType<typeof harness>>) => {
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) await h.sync.flush();
};

describe("Eingangsordner in Microsoft 365", () => {
  it("projekt.json trägt keine Ordnerrollen mehr; zweites Gerät findet den Eingang über das Muster, auch umbenannt", async () => {
    // mobil bzw. ohne Sync: Projektordner direkt online (Ordnerbaum kommt aus OneDrive/SharePoint)
    const online = (s: State) => new Set(s.fileRoots.filter((r) => r.kind === "project").map((r) => r.id));
    const a = await harness({ onlineRoots: online });
    await a.pull();
    const sa = a.store.getState();
    const incoming = roleFolderId(sa, P, "incoming");
    expect(nameOf(sa, incoming)).toBe("01_Eingang");
    await a.change((d) => {
      renameNode(d, incoming!, "03_Eingang");
      d.projects.find((p) => p.id === P)!.lastActivity = new Date().toISOString();
    });
    await flushAll(a);
    const doc = puts<ProjectDoc>(a, /projekt\.json/).filter((d) => d.id === P).at(-1)!;
    expect(doc).not.toHaveProperty("folderRoles");

    const b = await harness({ mock: a.mock, onlineRoots: online });
    await b.pull();
    const sb = b.store.getState();
    expect(nameOf(sb, roleFolderId(sb, P, "incoming"))).toBe("03_Eingang");
    expect(nameOf(sb, roleFolderId(sb, P, "outgoing"))).toBe("02_Ausgang");
  });
});
