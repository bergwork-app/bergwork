// #335 (Rückmeldung 17.12.2026: Übersicht, wie Ordner synchronisiert werden und woher die App Daten liest, mit
// einfacher Änderung): seit #343 Kontomenü › Überblick, Abschnitt Ablagen (die zwei Orte und
// Aktionen im aufgeklappten Detail einer Zeile). Desktop-Vorschau mit simulierter Platte
// (Prüfmandant `?seed=gross`, echter Dateiabgleich, nur Beispieldaten): ein Projektordner wird auf der Platte umbenannt →
// Hinweis „Ordner der Ablage fehlt“ → die Ansicht zeigt ihn oben mit „Ordner zuordnen …“; „Online“ schaltet um und bleibt
// nach dem Neuladen; „Neu einlesen“ liest genau diese Ablage einmal; „Im Überblick zeigen“ am Hinweis springt zur Ablage.
// Bilder für die Abnahme mit BERGWORK_SHOTS=<ordner> (754 und 1600 px).
import { expect, test, type Page } from "@playwright/test";
import { oeffneUeberblick } from "./laden";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1&haupt=1";
const shots = process.env.BERGWORK_SHOTS;

type Root = { id: string; kind: string; projectId?: string; localPaths?: Record<string, string>; linked?: unknown };
type S = { fileRoots: Root[]; projects: { id: string; number?: string; name: string; archived?: boolean }[] };
type Api = {
  store: { getState(): S };
  platform: { files: { apply(ops: unknown[]): Promise<unknown>; scan: (...a: unknown[]) => Promise<unknown> } };
  sync: { scanLevel(rootId: string, rel: string): Promise<void>; settled(): Promise<void> };
};
const W = () => (window as unknown as { __bergworkTest: Api }).__bergworkTest;

async function api(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
}

/**
 * Ablagen angemeldet: erst danach den Ordner umbenennen. Vorher legt das Anmelden beim Start (im Leerlauf, je zehn)
 * Projektordner an bzw. die simulierte Platte entsteht erst – ein früher umbenannter Ordner wäre wieder da (#337).
 */
async function angemeldet(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => ((await (window as unknown as { __bergworkMod(n: string): Promise<unknown> }).__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog().some((l) => l.includes("[ablage] Projektordner beim Start:"))), { timeout: 90_000 })
    .toBe(true);
  await page.evaluate(() => (window as unknown as { __bergworkTest: Api }).__bergworkTest.sync.settled());
}

const oeffnen = oeffneUeberblick;

async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

/** Projektordner mit Ordner auf der simulierten Platte (Gerät der Vorschau) und die Unternehmensablage */
async function orte(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
    const roots = s.fileRoots.filter((x) => x.kind === "project" && !x.linked && x.localPaths?.web && !archived.has(x.projectId!));
    const [r, r2] = [roots[0]!, roots[1]!];
    const p2 = s.projects.find((p) => p.id === r2.projectId)!;
    const company = s.fileRoots.find((x) => x.kind === "company" && x.localPaths?.web)!;
    return { rootId: r.id, projectId: r.projectId!, path: r.localPaths!.web!, companyId: company.id, zweit: { rootId: r2.id, path: r2.localPaths!.web!, name: p2.number ? `${p2.number} ${p2.name}` : p2.name } };
  });
}

for (const width of [1600, 754]) {
  test(`Ablagen: fehlender Ordner oben mit Empfehlung, Online lesen bleibt, Neu einlesen einmal, Sprung aus dem Hinweis (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 1000 ? 1000 : 900 });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    const o = await orte(page);
    // erst nach dem Start (Ablagen angemeldet, Abgleich ruhig): davor rechnet `?seed=gross` noch Sekunden auf dem
    // Hauptfaden – unter Last kam der Klick auf „Überblick“ an, der Dialog aber erst nach > 5 s (#361)
    await angemeldet(page);

    // Ansicht öffnen: Hauptablage, Projektordner, Unternehmensablage; noch nichts zu beheben. Die zwei Orte erst auf Klick
    let dialog = await oeffnen(page);
    await expect(dialog.locator('.ueb-ablagen [data-ablage="main"]')).toBeVisible();
    await expect(dialog.locator('.ueb-ablagen [data-ablage="projects"]')).toBeVisible();
    const company = dialog.locator(`.ueb-ablagen [data-ablage="${o.companyId}"]`);
    await expect(company).toBeVisible();
    await expect(company.locator('[data-ort="pc"]')).toHaveCount(0);
    await company.locator(":scope > button").click();
    await expect(company.locator('[data-ort="pc"]')).toContainText("/gross");
    await expect(dialog.locator(`[data-problem="ablage:${o.rootId}"]`)).toHaveCount(0);
    await shot(page, `ablagen-${width}`);
    await dialog.locator(".app-dialog-close").click();

    // Ordner auf der Platte umbenannt → der Dateiabgleich meldet „Ordner der Ablage fehlt“
    const umbenannt = await page.evaluate(async ({ path, rootId }) => {
      const w = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
      const r = await w.platform.files.apply([{ op: "move", from: path, to: `${path} (alt)` }]);
      await w.sync.scanLevel(rootId, "");
      return r;
    }, o);
    expect(umbenannt).toEqual([{ ok: true }]);

    // „lokal fehlt“: oben unter „Zu beheben“, genau eine empfohlene Aktion „Ordner zuordnen …“
    dialog = await oeffnen(page);
    const problem = dialog.locator(`[data-problem="ablage:${o.rootId}"]`);
    await expect(problem).toBeVisible({ timeout: 30_000 });
    await expect(problem).toHaveAttribute("data-lage", "ordnerFehlt");
    await expect(problem).toContainText("Ordner fehlt auf diesem PC");
    await expect(problem.locator(".app-btn.is-primary")).toHaveCount(1);
    await expect(problem.locator(".app-btn.is-primary")).toHaveText("Ordner zuordnen …");
    const projekte = dialog.locator('.ueb-ablagen [data-ablage="projects"]');
    await projekte.locator(":scope > button").click();
    await expect(dialog.locator(`.abl-rows [data-ablage="${o.rootId}"]`)).toHaveAttribute("data-lage", "ordnerFehlt");
    await shot(page, `ablagen-problem-${width}`);

    // „Neu einlesen“ an einem Projektordner (Zeile, Menü): genau ein Einlesen dieser Ablage von der Platte. Gezählt wird
    // erst, wenn die Platte 3 s ruhig ist (der Start meldet die 230 Projektordner stückweise im Leerlauf an).
    await page.evaluate(() => {
      const files = (window as unknown as { __bergworkTest: Api }).__bergworkTest.platform.files;
      const orig = files.scan.bind(files);
      (window as unknown as { __scans: unknown[][] }).__scans = [];
      files.scan = (...a: unknown[]) => {
        (window as unknown as { __scans: unknown[][] }).__scans.push(a);
        return orig(...a);
      };
    });
    const anzahl = () => page.evaluate(() => (window as unknown as { __scans: unknown[][] }).__scans.length);
    for (let ruhig = 0, vorher = -1, i = 0; ruhig < 3 && i < 90; i += 1) {
      const n = await anzahl();
      ruhig = n === vorher ? ruhig + 1 : 0;
      vorher = n;
      await page.waitForTimeout(1000);
    }
    await page.evaluate(() => void ((window as unknown as { __scans: unknown[][] }).__scans.length = 0));
    await projekte.getByRole("button", { name: /^Alle .* zeigen$/ }).click();
    await projekte.getByRole("searchbox", { name: "Projektordner suchen" }).fill(o.zweit.name);
    const zeile = projekte.locator(`[data-ablage="${o.zweit.rootId}"]`);
    await expect(zeile).toBeVisible();
    await zeile.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "Neu einlesen" }).click();
    await expect(page.getByText("Neu eingelesen").first()).toBeVisible();
    await page.waitForTimeout(1500);
    const scans = await page.evaluate(() => (window as unknown as { __scans: unknown[][] }).__scans.map((a) => String(a[0])));
    expect(scans).toEqual([o.zweit.path]);

    // „Online lesen“ an der Unternehmensablage (aufgeklappt): Markierung wandert zu Microsoft 365, zurück auf Lokal und wieder Online
    await company.locator(":scope > button").click();
    await company.getByRole("radio", { name: "Online" }).click();
    await expect(company.getByRole("radio", { name: "Online" })).toHaveAttribute("aria-checked", "true");
    await expect(company.locator('[data-ort="m365"]')).toHaveClass(/is-read/);
    await expect(company.locator('[data-ort="pc"]')).not.toHaveClass(/is-read/);
    await company.getByRole("radio", { name: "Lokal" }).click();
    await expect(company.locator('[data-ort="pc"]')).toHaveClass(/is-read/);

    // wieder online, und nach dem Neuladen bleibt es so
    await company.getByRole("radio", { name: "Online" }).click();
    await expect(company.getByRole("radio", { name: "Online" })).toHaveAttribute("aria-checked", "true");
    await page.reload();
    await api(page);
    dialog = await oeffnen(page);
    const nachher = dialog.locator(`.ueb-ablagen [data-ablage="${o.companyId}"]`);
    await nachher.locator(":scope > button").click();
    await expect(nachher.getByRole("radio", { name: "Online" })).toHaveAttribute("aria-checked", "true");
    await expect(nachher.locator('[data-ort="m365"]')).toHaveClass(/is-read/);
    await dialog.locator(".app-dialog-close").click();

    // Einstieg aus dem Hinweis am Projektordner: „Im Überblick zeigen“ springt zur betroffenen Ablage
    await page.goto(`${BASE}#/project/${o.projectId}/files`);
    await api(page);
    // die simulierte Platte entsteht beim Neuladen neu: Ordner wieder umbenennen
    await angemeldet(page);
    const wieder = await page.evaluate(async ({ path, rootId }) => {
      const w = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
      const r = await w.platform.files.apply([{ op: "move", from: path, to: `${path} (alt)` }]);
      await w.sync.scanLevel(rootId, "");
      return r;
    }, o);
    expect(wieder).toEqual([{ ok: true }]);
    const hinweis = page.locator(`[data-hinweis="ordner:${o.rootId}"]`);
    await expect(hinweis).toBeVisible({ timeout: 30_000 });
    await hinweis.getByRole("button", { name: "Im Überblick zeigen" }).click();
    dialog = page.getByRole("dialog", { name: "Überblick" });
    const ziel = dialog.locator(`.ueb-ablagen [data-ablage="${o.rootId}"]`);
    await expect(ziel).toHaveClass(/is-target/);
    await expect(ziel).toBeInViewport();
    await shot(page, `ablagen-sprung-${width}`);
  });
}
