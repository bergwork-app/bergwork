// Rückmeldung 24.11.2026 (0.1.23): Mail aus dem geteilten Postfach info@ einem Projekt zugeordnet – die .eml wurde nicht automatisch abgelegt, ein Anhang schon. Mail aus dem freigegebenen Postfach zuordnen →
// .eml und alle Anhänge im Projektordner; bricht die Automation ab, steht das im Protokoll und als Hinweis.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { setAutomationValues, settingValues } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation } from "../../domain/workspace";
import { assignConversation } from "../../domain/mail";
import { applyExternal, getState, mutate, onStateChange, startDemo } from "../../store/store";
import { __test, adoptLegacyRules, drainQueue } from "./engine";

async function settle() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("Mailanhänge ablegen: Mail aus dem geteilten Postfach", () => {
  for (const me of ["u-alex", "u-mira"]) {
    it(`${me}: Mail aus info@ zuordnen → .eml und alle Anhänge im Projektordner`, async () => {
      startDemo();
      __test.reset();
      // Alex (Verwaltung) gibt die Automation frei und schaltet „Mail selbst als .eml“ ein; es läuft auf dem Gerät von `me`
      applyExternal((d) => void (d.me = "u-alex"));
      expect(await adoptLegacyRules()).toBe(true);
      const auto = attachmentsAutomation(getState())!;
      mutate("an", (d) => setAutomationValues(d, auto.id, { ...settingValues(auto), saveMail: true }));
      applyExternal((d) => void (d.me = me));
      const s = getState();
      const info = s.company.sharedMailboxId;
      let mail = s.mails.find((m) => m.mailboxId === info && m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId);
      if (!mail) {
        // Demo ohne Anhang in info@: einer Mail dort einen geben
        const any = s.mails.find((m) => m.mailboxId === info && m.direction === "in" && !m.isDraft && !m.shared)!;
        const src = s.mails.find((m) => m.attachments.length > 0)!;
        applyExternal((d) => void (d.mails.find((m) => m.id === any.id)!.attachments = structuredClone(src.attachments)));
        mail = getState().mails.find((m) => m.id === any.id)!;
      }
      applyExternal((d) => void delete d.conversations[mail!.conversationId]);
      const off = onStateChange(__test.onChange);
      try {
        mutate("Zuordnen", (d) => assignConversation(d, mail!.conversationId, "p-sonnenhain"));
        await settle();
        await drainQueue();
      } finally {
        off();
      }
      const run = getState().automationRuns!.find((r) => r.automationId === ATTACHMENTS_AUTOMATION && r.target?.id === mail!.id);
      expect(run?.status, JSON.stringify(run ?? getState().automationRuns?.slice(0, 3))).toBe("ok");
      expect(run?.calls.map((c) => c.op)).toEqual(["mail_attachments_file", "mail_file_eml"]);
      const after = getState();
      const folder = after.mails.find((m) => m.id === mail!.id)!.archivedFolderId!;
      const inFolder = after.files.filter((f) => f.parentId === folder && f.kind === "file" && f.sourceMailId === mail!.id && !f.trashedAt);
      expect(inFolder.filter((f) => f.mailCopy).map((f) => f.name)).toEqual([expect.stringMatching(/\.eml$/)]);
      expect(inFolder.filter((f) => !f.mailCopy)).toHaveLength(mail!.attachments.filter((a) => !a.inline).length);
    });
  }

  it("gesendete Mail aus info@ ins Projekt gezogen → Automation legt Anhang und .eml im Ausgang ab", async () => {
    startDemo();
    __test.reset();
    applyExternal((d) => void (d.me = "u-alex"));
    expect(await adoptLegacyRules()).toBe(true);
    const auto = attachmentsAutomation(getState())!;
    mutate("an", (d) => setAutomationValues(d, auto.id, { ...settingValues(auto), saveMail: true }));
    const s = getState();
    const sent = s.mails.find((m) => m.conversationId === "conv-info-out" && m.direction === "out")!;
    const src = s.mails.find((m) => m.attachments.length > 0)!;
    applyExternal((d) => {
      d.mails.find((m) => m.id === sent.id)!.attachments = structuredClone(src.attachments.slice(0, 1));
      delete d.conversations["conv-info-out"];
    });
    const off = onStateChange(__test.onChange);
    try {
      mutate("Zuordnen", (d) => assignConversation(d, "conv-info-out", "p-sonnenhain"));
      await settle();
      await drainQueue();
    } finally {
      off();
    }
    const run = getState().automationRuns!.find((r) => r.automationId === ATTACHMENTS_AUTOMATION && r.target?.id === sent.id);
    expect(run?.status, JSON.stringify(run)).toBe("ok");
    expect(run?.calls.map((c) => c.op)).toEqual(["mail_attachments_file", "mail_file_eml"]);
    const after = getState();
    const files = after.files.filter((f) => f.kind === "file" && f.sourceMailId === sent.id && !f.trashedAt);
    expect(files).toHaveLength(2);
    const names = (id: string | null): string[] => {
      const out: string[] = [];
      for (let p = id ? after.files.find((x) => x.id === id) : undefined; p; p = p.parentId ? after.files.find((x) => x.id === p!.parentId) : undefined) out.unshift(p.name);
      return out;
    };
    for (const f of files) {
      expect(names(f.parentId).some((n) => /Ausgang/i.test(n)), names(f.parentId).join("/")).toBe(true);
      expect(names(f.parentId).some((n) => /Eingang/i.test(n)), names(f.parentId).join("/")).toBe(false);
    }
  });
});
