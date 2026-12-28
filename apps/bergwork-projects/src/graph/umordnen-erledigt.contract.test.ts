// Rückmeldung 23.11.2026: eine Mail wurde erst dem falschen, dann dem richtigen Projekt zugeordnet und stand danach
// unter „Erledigt“. Umordnen (A → B) ändert nie den Erledigt-Zustand – auf keinem Weg (Zuordnen,
// Ziehen, Strg Z, Outlook-Ordner), bei keiner Stellung der Mail-Schalter, weder beim Zuordner noch bei der Kollegin
// (eigene CC-Kopie, geteilte Projektkopie) noch auf seinem zweiten Gerät.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { moveToProject, taskFromConversation } from "../domain/dnd";
import { HIDE_ASSIGNED_IN_INBOX, MAILS_COUNT_AS_OPEN, setPersonalBehavior, TASK_FROM_MAIL_COMPLETES_MAIL } from "../domain/behavior";
import { personalGroup } from "../domain/selectors";
import { updatePersonalSetup } from "../domain/onboarding";
import { harness, type Harness } from "./testing";

const P = "p-uferbogen";
const Q = "p-sonnenhain";
const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const settle = async (...hs: Harness[]) => {
  for (let round = 0; round < 2; round += 1)
    for (const h of hs) {
      await h.pull();
      await flushAll(h);
    }
};

type Switches = { hide: boolean; count: boolean; taskDone: boolean };
const SWITCHES: Switches[] = [];
for (const hide of [true, false]) for (const count of [true, false]) for (const taskDone of [true, false]) SWITCHES.push({ hide, count, taskDone });
const label = (w: Switches) => `Posteingang ohne Zugeordnete ${w.hide ? "an" : "aus"}, Mails zählen ${w.count ? "an" : "aus"}, Aufgabe erledigt Mail ${w.taskDone ? "an" : "aus"}`;

function applySwitches(d: State, w: Switches) {
  // Beginn mit berg:work vor den Testmails (sonst setzt der nächste Abruf ihn danach, und sie gelten als „vor der
  // Einrichtung“, zählen also nicht als offen)
  updatePersonalSetup(d, { since: new Date(Date.now() - 3_600_000).toISOString() });
  setPersonalBehavior(d, HIDE_ASSIGNED_IN_INBOX, w.hide);
  setPersonalBehavior(d, MAILS_COUNT_AS_OPEN, w.count);
  setPersonalBehavior(d, TASK_FROM_MAIL_COMPLETES_MAIL, w.taskDone);
}

async function team(w: Switches, share: boolean) {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  const meM = martin.store.getState().me;
  await florian.change((d) => {
    d.setup!.shareProjectMails = share;
    for (const id of [P, Q]) {
      const p = d.projects.find((x) => x.id === id)!;
      for (const who of [d.me, meM]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
    }
    applySwitches(d, w);
  });
  await flushAll(florian);
  await martin.pull();
  await martin.change((d) => applySwitches(d, w));
  await flushAll(martin);
  return { florian, martin };
}

/** Mail an Florian (CC Martin), dazu eine nur an Florian (Martin sieht sie nur als geteilte Projektkopie) */
async function mails(florian: Harness, martin: Harness, tag: string) {
  const msgId = `<${tag}@example.org>`;
  const f = florian.mock.receive(FLORIAN, { subject: `Betreff ${tag}`, from: "erika.sommer@example.org", cc: [MARTIN], internetMessageId: msgId });
  const m = florian.mock.receive(MARTIN, { subject: `Betreff ${tag}`, from: "erika.sommer@example.org", cc: [MARTIN], internetMessageId: msgId });
  const only = florian.mock.receive(FLORIAN, { subject: `Nur Florian ${tag}`, from: "erika.sommer@example.org", internetMessageId: `<nur-${tag}@example.org>` });
  await florian.pull();
  await martin.pull();
  return { msgId, f: f.id as string, m: m.id as string, only: only.id as string, onlyMsgId: `<nur-${tag}@example.org>` };
}

const conv = (h: Harness, graphId: string) => h.store.getState().mails.find((m) => m.graph?.id === graphId)!.conversationId;
/** Erledigt-Stand aller Kopien einer Nachricht (Original, CC-Kopie, geteilte Kopie) an einem Gerät */
const doneOf = (h: Harness, msgId: string) =>
  h.store
    .getState()
    .mails.filter((m) => m.internetMessageId === msgId && m.direction === "in")
    .map((m) => ({ box: m.mailboxId, done: !!m.done }));
const projectOf = (h: Harness, graphId: string) => {
  const s = h.store.getState();
  const mail = s.mails.find((m) => m.graph?.id === graphId);
  return mail ? s.conversations[mail.conversationId] : undefined;
};
const outlookFlag = (h: Harness, address: string, graphId: string) => (h.mock.mailbox(address).messages.get(graphId)?.flag as { flagStatus?: string } | undefined)?.flagStatus;

type Way = "zuordnen" | "ziehen" | "strg-z" | "outlook";
const WAYS: Way[] = ["zuordnen", "ziehen", "strg-z", "outlook"];

async function outlookMove(h: Harness, address: string, graphId: string, folderName: string) {
  const target = h.mock.folder(address, folderName);
  const token = h.mock.issueToken(address);
  const res = await h.mock.fetch(`https://graph.microsoft.com/v1.0/me/messages/${graphId}/move`, {
    method: "POST",
    headers: { authorization: `Bearer ${typeof token === "string" ? token : (token as { access_token: string }).access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ destinationId: target.id }),
  });
  expect(res.status).toBe(201);
}

/** Falsch nach P, dann richtig nach Q – auf dem gewählten Weg */
async function reassign(florian: Harness, graphId: string, way: Way) {
  const c = conv(florian, graphId);
  if (way === "ziehen") await florian.change((d) => void moveToProject(d, "mail", c, P));
  else await florian.change((d) => assignConversation(d, c, P));
  await flushAll(florian);
  if (way === "strg-z") {
    florian.store.undo();
    await flushAll(florian);
    await florian.change((d) => assignConversation(d, c, Q));
  } else if (way === "outlook") {
    await outlookMove(florian, FLORIAN, graphId, "Neubau Sonnenhain");
    await new Promise((r) => setTimeout(r, 5));
    await florian.pull();
  } else if (way === "ziehen") await florian.change((d) => void moveToProject(d, "mail", c, Q));
  else await florian.change((d) => assignConversation(d, c, Q));
  await flushAll(florian);
}

describe("Umordnen ändert nie den Erledigt-Zustand", () => {
  for (const w of SWITCHES)
    for (const share of [true, false])
      it(`${label(w)}, Teilen ${share ? "an" : "aus"}: alle Wege, Florian, Martin, zweites Gerät`, async () => {
        const { florian, martin } = await team(w, share);
        const groupP = personalGroup(florian.store.getState(), P);
        for (const way of WAYS) {
          const x = await mails(florian, martin, `${way}-${share}-${w.hide}${w.count}${w.taskDone}`);
          await reassign(florian, x.f, way);
          await reassign(florian, x.only, way === "outlook" ? "zuordnen" : way);
          await settle(florian, martin);
          const florian2 = await harness({ mock: florian.mock, user: FLORIAN });
          await settle(florian2, florian, martin);
          const ctx = `${way}`;
          expect(projectOf(florian, x.f), ctx).toBe(Q);
          expect(projectOf(martin, x.m), ctx).toBe(Q);
          expect(projectOf(florian2, x.f), ctx).toBe(Q);
          for (const h of [florian, martin, florian2]) {
            for (const d of [...doneOf(h, x.msgId), ...doneOf(h, x.onlyMsgId)]) expect(d, `${ctx} ${h === martin ? "Martin" : h === florian ? "Florian" : "Florian PC 2"} ${d.box}`).toEqual({ box: d.box, done: false });
          }
          // Projektliste „Meine“: das richtige Projekt hat die offene Mail (Mails zählen an) bzw. bleibt, wie es war;
          // das falsche ist wieder wie vorher (Rückmeldung 23.11.: danach stand die Aufgabe unter „Erledigt“)
          if (w.count) expect(personalGroup(florian.store.getState(), Q), ctx).toBe("active");
          expect(personalGroup(florian.store.getState(), P), ctx).toBe(groupP);
          expect(outlookFlag(florian, FLORIAN, x.f), ctx).not.toBe("complete");
          expect(outlookFlag(martin, MARTIN, x.m), ctx).not.toBe("complete");
          expect(outlookFlag(florian, FLORIAN, x.only), ctx).not.toBe("complete");
          // geteilte Kopie bei Martin (nur Florians Mail): im richtigen Projekt, nicht erledigt
          if (share) {
            const copy = martin.store.getState().mails.find((m) => m.shared && m.internetMessageId === x.onlyMsgId);
            expect(copy?.shared?.projectId, ctx).toBe(Q);
            expect(!!copy?.done, ctx).toBe(false);
          }
        }
        expect(florian.mock.violations ?? []).toEqual([]);
      });
});

describe("Umordnen nach „Aufgabe aus Mail“ im falschen Projekt", () => {
  it("bleibt erledigt, solange die Aufgabe die Arbeit trägt (Schalter an) – das Umordnen selbst ändert nichts", async () => {
    const w = { hide: true, count: true, taskDone: true };
    const { florian, martin } = await team(w, true);
    const x = await mails(florian, martin, "aufgabe");
    const c = conv(florian, x.f);
    await florian.change((d) => void taskFromConversation(d, c, { projectId: P }));
    await flushAll(florian);
    const before = doneOf(florian, x.msgId).map((d) => d.done);
    await florian.change((d) => assignConversation(d, c, Q));
    await settle(florian, martin);
    expect(doneOf(florian, x.msgId).map((d) => d.done)).toEqual(before);
  });
});

