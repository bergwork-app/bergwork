// Ein Knoten je physischem Ort (domain/mounts.ts, src-tauri/src/places.rs): Unternehmensablage = Hauptablage, die
// Projektordner liegen darin (Lage seit 0.1.15). Im Unternehmen-Explorer zeigt der Projektordner die Knoten des
// Projekts selbst – mit dem Pfad der Unternehmensablage in der Adresszeile, „Hoch“ führt zurück.
// Großer Prüfmandant auf der simulierten Platte: `?seed=gross&haupt=1&e2e=1`.
import { expect, test, type Page } from "@playwright/test";

const BASE = "?seed=gross&haupt=1&e2e=1";
const PROJECT = "p-g299";

type T = { store: { getState(): { files: { id: string; rootId: string; parentId: string | null; name: string; kind: string; trashedAt?: string }[]; fileRoots: { id: string; kind: string; projectId?: string; localPaths?: Record<string, string> }[] } }; files: { childrenOf(s: unknown, rootId: string, parentId: string | null): { id: string; name: string }[] } };

/** Projektordner (Name auf der Platte), sein Ordner in der Unternehmensablage, die Projektknoten der obersten Ebene */
async function layout(page: Page) {
  return page.evaluate((projectId) => {
    const t = (window as unknown as { __bergworkTest?: T }).__bergworkTest;
    if (!t) return null;
    const s = t.store.getState();
    const company = s.fileRoots.find((r) => r.kind === "company")!;
    const proot = s.fileRoots.find((r) => r.projectId === projectId)!;
    const name = proot.localPaths?.web?.split("/").pop() ?? "";
    const mount = s.files.find((f) => f.rootId === company.id && f.parentId === null && f.name === name && !f.trashedAt);
    if (!mount) return null;
    const projectTop = t.files.childrenOf(s, proot.id, null);
    const viaCompany = t.files.childrenOf(s, company.id, mount.id);
    const shadow = s.files.filter((f) => f.rootId === company.id && f.parentId === mount.id).length;
    return { name, mountId: mount.id, projectTop: projectTop.map((f) => f.id), viaCompany: viaCompany.map((f) => f.id), shadow };
  }, PROJECT);
}

test("Projektordner im Unternehmen-Explorer: Projektknoten, Pfad der Unternehmensablage, hoch zurück", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${BASE}#/company/files`);
  await page.locator(".fx-item").first().waitFor({ timeout: 90_000 });
  await expect.poll(async () => (await layout(page))?.mountId ?? null, { timeout: 90_000 }).not.toBeNull();
  const first = (await layout(page))!;
  const companyLabel = (await page.locator(".fx-address .fx-crumb").first().innerText()).trim();

  // Projektordner öffnen (wie aus der Liste: Auswahl im Link)
  await page.evaluate((id) => (location.hash = `/company/files?item=${id}`), first.mountId);
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText([companyLabel, first.name], { timeout: 30_000 });
  await expect.poll(async () => (await layout(page))?.projectTop.length ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
  const now = (await layout(page))!;
  expect(now.viaCompany).toEqual(now.projectTop);
  expect(now.shadow).toBe(0);
  // die Liste zeigt genau die Projektknoten (gleiche IDs, kein zweiter Baum)
  await expect.poll(async () => (await page.locator(".fx-item[data-id]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id).sort())).join(","), { timeout: 30_000 }).toBe([...now.projectTop].sort().join(","));

  // tiefer: Pfad bleibt der der Unternehmensablage
  const sub = page.locator('.fx-item[data-kind="folder"]').first();
  const subName = (await sub.locator(".fx-name").innerText()).trim();
  await sub.dblclick();
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText([companyLabel, first.name, subName]);
  await page.screenshot({ path: test.info().outputPath("unternehmen-projektordner.png") });

  // hoch, hoch: zurück in der Unternehmensablage, der Projektordner ist ausgewählt
  const upBtn = page.getByRole("button", { name: /Übergeordneter Ordner|Parent folder/ });
  await upBtn.click();
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText([companyLabel, first.name]);
  await upBtn.click();
  await expect(page.locator(".fx-address .fx-crumb")).toHaveText([companyLabel]);
  // ausgewählt (die Liste zeichnet bei über 300 Ordnern nur den sichtbaren Ausschnitt; die Auswahl steht im Link)
  await expect.poll(() => page.evaluate(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("item"))).toBe(first.mountId);
});
