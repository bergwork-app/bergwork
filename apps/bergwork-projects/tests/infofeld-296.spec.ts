// #296 (Bildschirmfoto 03.12.2026): schmale Dateiansicht mit offenem Projekt-Infofeld rechts – die markierte Dateizeile
// lief unter dem Infofeld weiter und lag sichtbar darüber. Die Ansicht endet am Trenner; was im Infofeld liegt, gehört
// zum Infofeld.
import { expect, test } from "@playwright/test";

const SHOTS = process.env.SHOTS_296;

for (const [width, wide] of [[980, false], [1100, true]] as const) {
  test(`Dateizeilen enden am Infofeld (${width} px${wide ? ", Infofeld breit" : ""})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto("#/project/p-sonnenhain/files");
    const item = page.locator(".view .fx-item[data-kind=file]").first();
    await page.locator(".view .fx-item[data-kind=folder]", { hasText: "07_Bilder" }).dblclick();
    await item.waitFor();
    await item.click();
    await page.getByRole("button", { name: "Eigenschaften" }).first().click();
    const peek = page.locator(".peek-slot");
    await expect(peek).toBeVisible();
    // wie auf Florians Bild: Infofeld breit gezogen, die Dateiansicht bleibt schmal
    if (wide) {
      const divider = page.getByRole("separator", { name: "Eigenschaften" });
      await divider.focus();
      for (let i = 0; i < 30; i += 1) await divider.press("ArrowLeft");
    }
    await page.waitForTimeout(300);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/infofeld-${width}${wide ? "-breit" : ""}.png` });
    const box = (await peek.boundingBox())!;
    // Punkte knapp rechts vom Trenner auf Höhe jeder sichtbaren Zeile: oben liegt das Infofeld, keine Zeile der Ansicht
    const leaks = await page.evaluate((x) => {
      const out: string[] = [];
      for (const row of document.querySelectorAll<HTMLElement>(".view .fx-item")) {
        const r = row.getBoundingClientRect();
        if (r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue;
        const hit = document.elementFromPoint(x, r.top + r.height / 2);
        if (hit && !hit.closest(".peek-slot")) out.push(`${row.textContent?.slice(0, 30)} → ${hit.className}`);
      }
      return out;
    }, box.x + 6);
    expect(leaks).toEqual([]);
    // nichts aus der Ansicht ragt sichtbar über den Trenner (Werkzeugleiste, Zeilen, Markierung)
    const over = await page.evaluate((edge) => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(".view *")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.right <= edge + 1) continue;
        const st = getComputedStyle(el);
        if (st.visibility === "hidden" || st.display === "none") continue;
        const hit = document.elementFromPoint(Math.min(r.right - 2, edge + 4), r.top + r.height / 2);
        if (hit && el.contains(hit)) out.push(`${el.tagName}.${el.className}`.slice(0, 60));
      }
      return out;
    }, box.x);
    expect(over).toEqual([]);
    // das Infofeld bleibt lesbar: nicht schmaler als sein Trenner erlaubt
    expect(box.width).toBeGreaterThanOrEqual(299);
    // und die Zeile selbst endet vor dem Infofeld (sonst wäre ihr Ende samt Markierung abgeschnitten statt eingepasst)
    const right = await item.evaluate((el) => el.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(box.x + 1);
  });
}
