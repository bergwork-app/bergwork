// Empfänger im echten Feld: Einfügen über Markiertes, Klick auf Senden mit offener Eingabe, Vorschlag, Verschieben (#434)
import { test, expect } from "@playwright/test";
import { klassischVorab } from "./darstellung";
import { KEY } from "./links-helfer";

test.beforeEach(klassischVorab);
test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });

const a = "eva@tal.example";
const b = "lisa@tal.example";
const FAELLE: { name: string; einfuegen?: string; soll: [string[], string[], string[]] }[] = [
  { name: "Excel", einfuegen: `Eva Müller\t${a}`, soll: [[a], [], []] },
  { name: "Zwei Zellen", einfuegen: `${a}\t${b}`, soll: [[a, b], [], []] },
  { name: "Leerzeichen", einfuegen: `${a} ${b}`, soll: [[a, b], [], []] },
  { name: "Senden mit offener Eingabe", soll: [[a], [], []] },
  { name: "Vorschlag anklicken", soll: [["c.lenz@studio-lenz.example"], [], []] },
  { name: "Verschieben", soll: [[], [], [a]] },
];

for (const { name, einfuegen, soll } of FAELLE) {
  test(`Empfänger: ${name}`, async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".tabbar").waitFor();
    await page.getByRole("button", { name: "Neu", exact: true }).first().click();
    const cm = page.locator("[data-composer]").first();
    const to = cm.getByRole("textbox", { name: "An", exact: true });
    const subject = `Probe ${name}`;
    await cm.getByRole("textbox", { name: "Betreff", exact: true }).fill(subject);
    await cm.getByRole("textbox", { name: "Nachricht", exact: true }).fill("Hallo");
    if (einfuegen) {
      await to.fill("alt@tal.example");
      await to.press("Control+a");
      await page.evaluate((t) => navigator.clipboard.writeText(t), einfuegen);
      await to.press("Control+v");
    } else if (name === "Vorschlag anklicken") {
      await to.fill("clenz@studio-lenz.example");
      await cm.getByRole("option").filter({ hasText: soll[0][0] }).first().click();
    } else {
      await to.fill(a);
      if (name === "Verschieben") {
        await to.press("Enter");
        await cm.getByRole("button", { name: "Cc/Bcc" }).click();
        for (const i of [1, 2]) await cm.locator(".ml-chip").first().dragTo(cm.locator(".ml-chips").nth(i));
      }
    }
    await cm.locator("button.is-primary").first().click();
    await expect
      .poll(() =>
        page.evaluate(([k, betreff]) => {
          const raw = JSON.parse(localStorage.getItem(k!) ?? "null");
          type Mail = { isDraft?: boolean; subject: string } & Record<"to" | "cc" | "bcc", { email: string }[] | undefined>;
          return ((raw?.state ?? raw)?.mails as Mail[] | undefined)?.filter((m) => !m.isDraft && m.subject === betreff).map((m) => (["to", "cc", "bcc"] as const).map((f) => (m[f] ?? []).map((x) => x.email)));
        }, [KEY, subject]),
      )
      .toEqual([soll]);
  });
}
