// Rückmeldung 22.11.2026: die Mail selbst als .msg oder .eml mit ablegen, der relative Zielordner steht in einer
// Variablen – mitgelieferte Automation „Mailanhänge
// ablegen“ 1.1.0 mit der Einstellung „Mail selbst als .eml mitablegen“ (saveMail, Standard aus); die Mail landet im
// selben Ordner wie die Anhänge (Einstellung „Ordner im Projekt“). Installierte 1.0.0 (0.1.16) wird beim
// Freigebenden angehoben, Werte bleiben, keine neue Freigabe; bis dahin läuft sie überall weiter als mitgeliefert.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { ID } from "../../domain/types";
import { approvedByMe, codeHash, findAutomation, isActive, setAutomationValues, setOverride, settingValues } from "../../domain/automations";
import { ATTACHMENTS_AUTOMATION, attachmentsAutomation } from "../../domain/workspace";
import { assignConversation } from "../../domain/mail";
import { applyExternal, getState, mutate, onStateChange, startDemo } from "../../store/store";
import { inLang, setLangPref } from "../../i18n";
import { builtins } from "./builtins";
import { __test, adoptLegacyRules, drainQueue, runsHereNow, saveFromCode, trustedBuiltin, upgradeBuiltins, waitingOf } from "./engine";

const ALEX = "u-alex"; // Verwaltung, hat die Automation freigegeben
const MIRA = "u-mira"; // Projektmitglied ohne Vorlagen-Recht

const attach = () => builtins().find((b) => b.key === "mail-attachments")!;
const deviceOf = (id: ID) => applyExternal((d) => void (d.me = id));

async function settle() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("Mailanhänge ablegen: Mail selbst als .eml", () => {
  it("Schalter an: Mail zuordnen → Anhänge und die Mail als .eml im selben Ordner", async () => {
    startDemo();
    __test.reset();
    expect(await adoptLegacyRules()).toBe(true);
    const auto = attachmentsAutomation(getState())!;
    expect(settingValues(auto).saveMail).toBe(false);
    mutate("an", (d) => setAutomationValues(d, auto.id, { ...settingValues(auto), saveMail: true }));

    const s = getState();
    const mail = s.mails.find((m) => m.direction === "in" && m.attachments.length > 0 && !m.isDraft && !m.shared && !m.archivedFolderId)!;
    mutate("frei", (d) => void (d.conversations[mail.conversationId] = undefined as unknown as string));
    const off = onStateChange(__test.onChange);
    try {
      mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, "p-sonnenhain"));
      await settle();
      await drainQueue();
    } finally {
      off();
    }
    const run = getState().automationRuns!.find((r) => r.automationId === ATTACHMENTS_AUTOMATION);
    expect(run?.status, run?.error).toBe("ok");
    expect(run?.calls.map((c) => c.op)).toEqual(["mail_attachments_file", "mail_file_eml"]);
    const after = getState();
    const folder = after.mails.find((m) => m.id === mail.id)!.archivedFolderId!;
    const inFolder = after.files.filter((f) => f.parentId === folder && f.kind === "file" && f.sourceMailId === mail.id && !f.trashedAt);
    const eml = inFolder.filter((f) => f.mailCopy);
    expect(eml.map((f) => f.name)).toEqual([expect.stringMatching(/\.eml$/)]);
    expect(eml[0]).toMatchObject({ mime: "message/rfc822", content: { type: "blob" } });
    expect(inFolder.length).toBeGreaterThan(1);
  });

  it("frühere Fassung 1.0.0 wörtlich wiedererkannt (Stand 0.1.16, deutsch und englisch)", async () => {
    // Englisch einmal laden (wie beim Umschalten in der App), danach wieder Deutsch
    await setLangPref("en");
    await setLangPref("de");
    const b = attach();
    expect(codeHash(inLang("de", () => b.previous!()[0]!))).toBe("1bgq1dgsmtk");
    expect(codeHash(inLang("en", () => b.previous!()[0]!))).toBe("2bsdaayr0o0");
    // 1.1.0 (bis 0.1.18) ebenso wörtlich (Hash des Codes aus 0.1.18)
    expect(codeHash(inLang("de", () => b.previous!()[1]!))).toBe("92gxp48pnm");
    expect(codeHash(inLang("en", () => b.previous!()[1]!))).toBe("ldjekg4l44");
    // 1.2.0 (bis 0.1.24) ebenso wörtlich wiedererkannt
    expect(codeHash(inLang("de", () => b.previous!()[2]!))).toBe("870dkchfsp");
    expect(b.code()).toContain('version: "1.3.0"');
    expect(trustedBuiltin({ builtin: "mail-attachments", code: inLang("de", () => b.previous!()[1]!) })).toBe(true);
    expect(trustedBuiltin({ builtin: "mail-attachments", code: inLang("en", () => b.previous!()[0]!) })).toBe(true);
    expect(trustedBuiltin({ builtin: "mail-attachments", code: `${b.previous!()[0]}\n// anders` })).toBe(false);
  });

  it("installierte 1.0.0: beim Freigebenden angehoben, Werte und Abweichungen bleiben, keine neue Freigabe", async () => {
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const v1 = attach().previous!()[0]!;
    const r = await saveFromCode({ code: v1, scope: "company", enabled: true, builtin: "mail-attachments", values: { path: "Pläne/{Absender}", skipInlineImages: false, emptyFolders: false } });
    if ("problems" in r) throw new Error(r.problems.join("; "));
    mutate("Abweichung", (d) => setOverride(d, { kind: "project", id: "p-uferbogen" }, ATTACHMENTS_AUTOMATION, { enabled: false }));
    const entry = () => findAutomation(getState(), ATTACHMENTS_AUTOMATION)!;

    // anderes Gerät (Mira): hebt nicht an, die 1.0.0 läuft dort weiter als mitgeliefert
    deviceOf(MIRA);
    expect(await upgradeBuiltins()).toBe(0);
    expect(entry().def.code).toBe(v1);
    expect(runsHereNow(getState(), entry(), "mine")).toBe(true);
    expect(waitingOf(getState(), entry())).toBeNull();

    // Gerät der freigebenden Person
    deviceOf(ALEX);
    expect(await upgradeBuiltins()).toBe(1);
    const def = entry().def;
    expect(def.code).toBe(attach().code());
    expect(def.manifest.version).toBe("1.3.0");
    expect(def).toMatchObject({ builtin: "mail-attachments", enabled: true, values: { path: "Pläne/{Absender}", skipInlineImages: false, emptyFolders: false } });
    expect(settingValues(def).saveMail).toBe(false);
    expect(getState().projects.find((p) => p.id === "p-uferbogen")!.automationOverrides?.[ATTACHMENTS_AUTOMATION]).toEqual({ enabled: false });
    expect(isActive(entry())).toBe(true);
    expect(approvedByMe(getState(), def)).toBe(true);
    expect(waitingOf(getState(), entry())).toBeNull();
    expect(await upgradeBuiltins()).toBe(0);

    // Mira mit der neuen Fassung: mitgeliefert, keine Rückfrage
    deviceOf(MIRA);
    expect(trustedBuiltin(entry().def)).toBe(true);
    expect(runsHereNow(getState(), entry(), "mine")).toBe(true);
    expect(waitingOf(getState(), entry())).toBeNull();
  });

  it("geänderter Code wird nie angehoben (und läuft nicht als mitgeliefert)", async () => {
    startDemo();
    __test.reset();
    deviceOf(ALEX);
    const code = `${attach().previous!()[0]}\n// eigene Änderung`;
    const r = await saveFromCode({ code, scope: "company", enabled: true, builtin: "mail-attachments" });
    if ("problems" in r) throw new Error(r.problems.join("; "));
    expect(await upgradeBuiltins()).toBe(0);
    expect(findAutomation(getState(), ATTACHMENTS_AUTOMATION)!.def.code).toBe(code);
    expect(trustedBuiltin(findAutomation(getState(), ATTACHMENTS_AUTOMATION)!.def)).toBe(false);
  });
});
