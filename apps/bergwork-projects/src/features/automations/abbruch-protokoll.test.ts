// Rückmeldung 24.11.2026: „Mailanhänge ablegen“ legte bei Martin die .eml nicht ab – im Protokoll stand keine einzige Zeile zu
// einer Automation. Jeder Lauf steht im Protokoll; ein Abbruch zusätzlich als Hinweis mit „Erneut ausführen“.
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { AutomationRun } from "../../domain/automations";
import { onAppLog } from "../../platform/applog";
import { getHinweise, resetHinweise } from "../../platform/hinweise";
import { protokolliere } from "./engine";

const run = (over: Partial<AutomationRun>): AutomationRun => ({ id: "run-1", automationId: "bw.mail-attachments", name: "Mailanhänge ablegen", scope: "company", trigger: "mail.assigned", target: { kind: "mail", id: "m-1" }, at: new Date().toISOString(), ms: 12, status: "ok", calls: [{ op: "mail_attachments_file", ok: true }], logs: [], ...over });

/** Der Hinweis kommt über ein nachgeladenes Modul: auf das Laden warten statt auf feste 100 ms (unter Last zu knapp, #391) */
const settle = async () => {
  await vi.dynamicImportSettled();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
};

describe("Automationslauf im Protokoll", () => {
  it("ok: eine Zeile mit Ziel und Aufrufen, kein Hinweis", async () => {
    resetHinweise();
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    protokolliere(run({}));
    off();
    await settle();
    expect(lines.some((l) => /^info \[automation\] .*mail.assigned mail .*ok in 12 ms \(mail_attachments_file\)/.test(l))).toBe(true);
    expect(getHinweise().filter((h) => h.key.startsWith("automation:"))).toEqual([]);
  });

  it("Abbruch: Warnung mit Grund und Hinweis mit „Erneut ausführen“", async () => {
    resetHinweise();
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    protokolliere(run({ status: "error", error: "Postfach nicht erreichbar", calls: [{ op: "mail_attachments_file", ok: true }, { op: "mail_file_eml", ok: false, error: "x" }] }));
    off();
    await settle();
    expect(lines.some((l) => /^warn \[automation\] .*abgebrochen .*mail_file_eml✗.*Postfach nicht erreichbar/.test(l))).toBe(true);
    const h = getHinweise().find((x) => x.key === "automation:abbruch:bw.mail-attachments");
    expect(h, JSON.stringify(getHinweise())).toBeTruthy();
    expect(h!.warum).toBe("Postfach nicht erreichbar");
    expect(h!.aktionen?.map((a) => a.label)).toEqual(["Erneut ausführen"]);
    expect(typeof h!.aktionen?.[0]?.run).toBe("function");
  });
});
