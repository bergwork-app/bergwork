// #331 (Rückmeldung 15.–17.12.2026): JS-Heap des Fensters wuchs je Abgleich um ~4–5 MB bis zum Absturz bei 4,2 GB, Abgleiche
// mit gescheiterter Aktivität (fast immer projects:main, gedrosselt) um ~18 MB. Drei Ursachen:
// 1. domain/indexes.ts: der fortgeschriebene Mail-Index hielt über die Pfeile seiner noch nicht gebauten Teile den
//    vorigen Index fest – eine Kette über alle Abgleiche mit jeder alten Mail-Liste samt ihrem Suchtext
//    (domain/search.ts `corpora`). Die ganze Web-App in Chromium: +0,92 MB je Abgleich schon mit 324 Mails.
// 2. platform/activity.ts behielt den Rückruf „Erneut versuchen“ jeder gescheiterten Aktivität für immer (`actions`),
//    auch nachdem der Eintrag aus der Liste gefallen war.
// 3. graph/sync.ts legte diesen Rückruf mitten im Abgleich an: in V8 teilte er sich den Kontext mit dem Lese-Stand –
//    jeder festgehaltene Rückruf hielt einen ganzen Stand (Mails, Termine, Ordner aller Bereiche) fest.
// Gemessen nach erzwungener Speicherbereinigung (V8-Schalter zur Laufzeit) über WeakRef bzw. mit großzügigen Schwellen.

import { afterEach, describe, expect, it } from "vitest";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createMockGraph } from "./mock/server";
import { harness } from "./testing";
import { noteThrottle, resetThrottle } from "./throttle";
import { seed } from "../domain/seed";
import { dismissActivity, getActivities, resetActivities, startActivity } from "../platform/activity";
import { mailIndex, markStateCommitted } from "../domain/indexes";
import type { MailMessage, State } from "../domain/types";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const settle = () => new Promise((r) => setTimeout(r, 50));
async function collect() {
  for (let i = 0; i < 3; i += 1) {
    gc();
    await settle();
  }
}
const heapMb = async () => (await collect(), process.memoryUsage().heapUsed / 1048576);

/** Eine gescheiterte Aktivität, deren Rückruf eine Last festhält (wie den Lese-Stand im Kontext des Abgleichs) */
function failOnce(i: number): WeakRef<object> {
  const last = { daten: new Array(2000).fill(i) };
  const h = startActivity({ key: "projects:main", kind: "projects", showAfter: 0, retry: () => void last.daten.length });
  h.fail(new Error("throttled"));
  return new WeakRef(last);
}

afterEach(() => {
  resetActivities();
  resetThrottle();
});

const mail = (i: number, read = false): MailMessage => ({ id: `m${i}`, conversationId: `c${i % 17}`, folderId: `f${i % 5}`, mailboxId: "b1", date: "", read }) as MailMessage;

/** Ein Abgleich ändert eine Mail: neue Liste (wie applyExternal), Index fortgeschrieben, nur `byProject` gelesen */
function nextVersion(prev: readonly MailMessage[], step: number, conversations: Record<string, string>): { list: MailMessage[]; ref: WeakRef<object> } {
  const list = prev.slice();
  const at = step % list.length;
  list[at] = { ...list[at]!, read: !list[at]!.read };
  const s = { mails: list, conversations } as unknown as State;
  markStateCommitted(s);
  void mailIndex(s)!.byProject;
  return { list, ref: new WeakRef(list) };
}

describe("#331 Speicher: Mail-Index hält keine alten Mail-Listen", () => {
  it("200 Abgleiche mit je einer geänderten Mail: alte Listen werden frei (nicht gebaute Teile halten den Vorgänger nicht)", async () => {
    const conversations = { c1: "p1", c2: "p2" };
    let list = Array.from({ length: 300 }, (_, i) => mail(i));
    const refs: WeakRef<object>[] = [];
    for (let k = 0; k < 200; k += 1) {
      const v = nextVersion(list, k, conversations);
      list = v.list;
      refs.push(v.ref);
    }
    await collect();
    const alive = refs.filter((r) => r.deref()).length;
    // vorher: alle 200 (Kette über `prevIx`); jetzt: nur die letzte(n), die der Index als Grundlage behält
    expect(alive).toBeLessThanOrEqual(3);
    expect(list.length).toBe(300);
  });
});

describe("#331 Speicher: gescheiterte Aktivitäten halten nichts fest", () => {
  it("200 Fehlschläge derselben Arbeit: höchstens die Rückrufe der Einträge in der Liste leben noch", async () => {
    const refs: WeakRef<object>[] = [];
    for (let i = 0; i < 200; i += 1) refs.push(failOnce(i));
    await collect();
    const alive = refs.filter((r) => r.deref()).length;
    const inList = getActivities().length;
    // vorher: alle 200 leben (Map `actions` wurde nie aufgeräumt)
    expect(inList).toBeLessThanOrEqual(30);
    expect(alive).toBeLessThanOrEqual(inList);
    // „Ausblenden“ gibt auch den Rückruf frei
    for (const a of [...getActivities()]) dismissActivity(a.id);
    await collect();
    expect(refs.filter((r) => r.deref()).length).toBe(0);
  });

  it("gescheitertes Einlesen der Projektordner (gedrosselt) hält nicht den Lese-Stand des Abgleichs fest", async () => {
    const me = seed().people.find((p) => p.id === "u-tobias")!.email;
    const mock = createMockGraph({});
    // großer Postfach-Stand: der Lese-Stand eines Abgleichs wiegt einige MB
    for (let i = 0; i < 4000; i += 1) mock.receive(me, { subject: `Mail ${i}`, from: `absender${i % 40}@extern.example`, body: "x".repeat(4000) });
    resetActivities();
    // wie im Büro: Ablage gedrosselt → projects:main scheitert mit „throttled“; im ersten (vollen) Abgleich, dessen
    // Lese-Stand alle Mails trägt
    // Sperre länger als das Lesen im Abgleich wartet (5 s), kürzer als die Grenze für übrige Anfragen (20 s): die
    // Einrichtung wird gelesen, die Projektordner werden ausgelassen (#332: länger gesperrt ginge an drive gar nichts raus)
    noteThrottle("GET", "/drives/x/items/y/children", 429, 15_000, 0);
    const h = await harness({ mock, user: me });
    resetThrottle();
    mock.forgetRequests();
    const failed = getActivities().filter((a) => a.state === "error");
    expect(failed.map((a) => a.key)).toContain("projects:main");
    const mit = await heapMb();
    // Eintrag ausblenden: was jetzt frei wird, hielt der Rückruf fest
    for (const a of failed) dismissActivity(a.id);
    const ohne = await heapMb();
    const gehalten = mit - ohne;
    console.log(`#331 vom Rückruf gehalten: ${gehalten.toFixed(1)} MB`);
    // vorher: ~3 MB (ganzer Lese-Stand mit 4000 Mails; im Büro ~13 MB je Fehlschlag); jetzt: ~0,1 MB
    expect(gehalten).toBeLessThan(1);
    h.sync.stop();
  }, 120_000);
});
