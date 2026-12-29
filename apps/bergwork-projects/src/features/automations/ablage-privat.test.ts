// „Mailanhänge ablegen“ läuft von selbst: Anhänge einer „nur für mich“ gestellten Mail landeten im Projektordner des Teams.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { ID, MailMessage, State } from "../../domain/types";
import { setAutomationValues, settingValues } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation } from "../../domain/workspace";
import { assignConversation } from "../../domain/mail";
import { isPrivateConversation, setConversationSharing, setPrivate } from "../../domain/mail-share";
import { uid } from "../../domain/id";
import { getState, mutate, onStateChange, startDemo } from "../../store/store";
import { __test, adoptLegacyRules, catchUpDeps, drainQueue, runManually } from "./engine";
import { pumpMail } from "./catchup";
import { sentLane } from "../../domain/automation-backlog";
import { findAutomation } from "../../domain/automations";

const PID = "p-sonnenhain";
const settle = async () => {
  for (let i = 0; i < 60; i += 1) await new Promise((r) => setTimeout(r, 10));
};
const abgelegt = (id: ID) => getState().files.filter((f) => f.sourceMailId === id && f.kind === "file" && !f.trashedAt).map((f) => f.name);
const laeufe = () => (getState().automationRuns ?? []).filter((r) => r.automationId === ATTACHMENTS_AUTOMATION).length;

async function setup(): Promise<MailMessage> {
  startDemo();
  __test.reset();
  expect(await adoptLegacyRules()).toBe(true);
  const auto = attachmentsAutomation(getState())!;
  mutate("Einstellungen", (d) => setAutomationValues(d, auto.id, { ...settingValues(auto), saveMail: true }));
  const mail = getState().mails.find((m) => m.direction === "in" && m.attachments.some((a) => !a.inline) && !m.isDraft && !m.shared && !m.archivedFolderId)!;
  mutate("frei", (d) => void delete d.conversations[mail.conversationId]);
  return mail;
}
async function mitEreignissen(fn: (d: State) => void) {
  const off = onStateChange(__test.onChange);
  try {
    mutate("Test", fn);
    await settle();
    await drainQueue();
  } finally {
    off();
  }
}

describe("Mailanhänge ablegen und „nur für mich“", () => {
  it("geteilt: wie bisher; „nur für mich“ danach nimmt nichts weg", async () => {
    const mail = await setup();
    await mitEreignissen((d) => assignConversation(d, mail.conversationId, PID));
    const da = abgelegt(mail.id);
    expect(da.some((n) => n.endsWith(".eml"))).toBe(true);
    expect(da.length).toBeGreaterThan(1);
    await mitEreignissen((d) => setConversationSharing(d, mail.conversationId, false));
    expect(abgelegt(mail.id)).toEqual(da);
  });

  it("„nur für mich“ zugeordnet: nichts abgelegt, kein Lauf; später geteilt: genau einmal nachgeholt", async () => {
    const mail = await setup();
    await mitEreignissen((d) => assignConversation(d, mail.conversationId, PID, "bergwork", false));
    expect(isPrivateConversation(getState(), mail.conversationId)).toBe(true);
    expect([abgelegt(mail.id), laeufe()]).toEqual([[], 0]);
    await mitEreignissen((d) => setConversationSharing(d, mail.conversationId, true));
    const da = abgelegt(mail.id);
    expect(da.length).toBeGreaterThan(1);
    await mitEreignissen((d) => setConversationSharing(d, mail.conversationId, false));
    await mitEreignissen((d) => setConversationSharing(d, mail.conversationId, true));
    expect(abgelegt(mail.id)).toEqual(da);
  });

  it("von Hand: legt auch bei „nur für mich“ ab", async () => {
    const mail = await setup();
    await mitEreignissen((d) => assignConversation(d, mail.conversationId, PID, "bergwork", false));
    expect(await runManually(ATTACHMENTS_AUTOMATION, { kind: "mail", id: mail.id })).toMatchObject({ status: "ok" });
    expect(abgelegt(mail.id).length).toBeGreaterThan(1);
  });

  for (const [was, vorher, erwartet] of [
    ["geteilt", () => undefined, 1],
    ["„nur für mich“", (d: State, m: MailMessage) => setPrivate(d, m.conversationId, true, d.me), 0],
    ["Wahl eines anderen Geräts noch offen", (d: State) => setPrivate(d, uid("conv"), true, d.me), 0],
  ] as const)
    it(`Nachholen, ${was}: ${erwartet ? "läuft" : "ausgelassen"}`, async () => {
      const vorlage = await setup();
      const e = findAutomation(getState(), ATTACHMENTS_AUTOMATION)!;
      const deps = catchUpDeps();
      await pumpMail(deps, e, sentLane(vorlage.mailboxId));
      const jetzt = new Date(Date.now() + 1000).toISOString();
      mutate("neu", (d) => {
        d.mails.push({ ...structuredClone(vorlage), id: "m-neu-421", conversationId: "AAQ-neu-421", direction: "out", folderId: `${vorlage.mailboxId}:sent`, date: jetzt, internetMessageId: "<neu-421@x>" });
        d.conversations["AAQ-neu-421"] = PID;
        vorher(d, d.mails.at(-1)!);
      });
      const vor = laeufe();
      await pumpMail(deps, e, sentLane(vorlage.mailboxId));
      expect(laeufe() - vor).toBe(erwartet);
      expect(abgelegt("m-neu-421").length > 0).toBe(!!erwartet);
    });
});
