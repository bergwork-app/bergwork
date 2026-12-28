// #354: Werte, die über das Projekt hinaus wirken (hier: ein anderes Projekt als Ziel), gelten erst nach Freigabe durch
// die Person, mit deren Konto die Automation läuft. Am Feld steht knapp „wartet auf Freigabe“; ein Ordner im Projekt
// wartet nicht. Bilder bei 1600 und 754 px in den Testausgaben (mit WF_SHOTS in diesen Ordner).
import { expect, test, type Page } from "@playwright/test";

type Mod = (name: string) => Promise<unknown>;
const SHOTS = process.env.WF_SHOTS;
const shot = (name: string) => (SHOTS ? `${SHOTS}/${name}` : test.info().outputPath(name));

/** Unternehmens-Automation, freigegeben von Jana; Abweichung im Projekt Uferbogen (von jemand anderem gesetzt) */
async function prepare(page: Page) {
  await page.goto("#/personal/tasks");
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __bergworkMod?: Mod }).__bergworkMod === "function"), { timeout: 60_000 }).toBe(true);
  // erst mit geladener Einrichtung eingreifen, sonst ist `d.setup` unter Last noch leer (#391)
  await expect.poll(() => page.evaluate(async () => !!((await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")) as { getState(): { setup?: unknown } }).getState().setup), { timeout: 60_000 }).toBe(true);
  await page.evaluate(async () => {
    const mod = (window as unknown as { __bergworkMod: Mod }).__bergworkMod;
    const st = (await mod("store/store")) as { applyExternal(fn: (d: any) => void): void };
    const ui = (await mod("store/ui")) as { openDialog(r: unknown): void };
    const code = `export const manifest = { id: "bild.354", name: "Notiz anlegen", trigger: { event: "task.created" }, permissions: ["tasks.write", "files.write:project"],
  settings: { ziel: { type: "project", label: "Zielprojekt" }, ordner: { type: "folder", label: "Ordner", default: "Notizen" } } };
export default async function (event, bw, settings) {}`;
    const manifest = { id: "bild.354", name: "Notiz anlegen", trigger: { event: "task.created" }, permissions: ["tasks.write", "files.write:project"], settings: { ziel: { type: "project", label: "Zielprojekt" }, ordner: { type: "folder", label: "Ordner", default: "Notizen" } } };
    // Fingerabdruck wie domain/automations.ts `fingerprint` (SHA-256 über Code und Manifest, Schlüssel sortiert)
    const stable = (v: unknown): string =>
      Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v) ?? "null";
    const src = `bw-automation-v2\n${code}\n\u0000${stable(manifest)}`;
    const hex = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(src))), (b) => b.toString(16).padStart(2, "0")).join("");
    const at = new Date().toISOString();
    st.applyExternal((d) => {
      d.setup.automations = [...(d.setup.automations ?? []), { id: "bild.354", code, manifest, enabled: true, createdBy: "u-jana", createdAt: at, updatedAt: at, approved: { by: "u-jana", byName: "Jana", at, hash: `s256:${hex}`, values: {} } }];
      const p = d.projects.find((x: { id: string }) => x.id === "p-uferbogen");
      p.automationOverrides = { ...p.automationOverrides, "bild.354": { values: { ziel: "p-sonnenhain", ordner: "Pläne" } } };
    });
    ui.openDialog({ type: "project-settings", projectId: "p-uferbogen", section: "automations" });
  });
  const row = page.locator(".ps-dialog .auto-level-row").filter({ hasText: "Notiz anlegen" });
  await row.locator(".auto-level-name").click();
  return row;
}

for (const width of [1600, 754]) {
  test(`Abweichung mit anderem Projekt wartet auf Freigabe, Ordner im Projekt nicht (${width} px)`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const row = await prepare(page);
    const waiting = row.locator(".auto-setting-waiting");
    await expect(waiting).toHaveCount(1);
    await expect(waiting).toHaveText("wartet auf Freigabe");
    await expect(row.locator(".auto-setting").filter({ has: page.locator(".auto-setting-waiting") })).toContainText("Zielprojekt");
    // Jana hat freigegeben, nicht ich: kein „Freigeben“
    await expect(waiting.getByRole("button")).toHaveCount(0);
    await page.screenshot({ path: shot(`werte-freigabe-${width}.png`) });
  });
}
