// @vitest-environment node
// App-Symbole von PDF und Image kommen aus branding/bergwork/logos/werkzeichen (Tinte, helle Kachel): kein altes und kein
// fremdes Zeichen in den Icon-Ordnern. Neu erzeugen: node branding/bergwork/scripts/app-icons.mjs
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../../", import.meta.url).pathname;
const masters = "branding/bergwork/logos/werkzeichen/";
const sha = (file: string) => createHash("sha256").update(readFileSync(root + file)).digest("hex");
const files = (dir: string): string[] =>
  readdirSync(root + dir).flatMap((name) => (statSync(`${root}${dir}/${name}`).isDirectory() ? files(`${dir}/${name}`) : [`${dir}/${name}`]));
const sums = JSON.parse(readFileSync(`${root}${masters}icons.sha256.json`, "utf8")) as Record<string, { master: string; files: Record<string, string> }>;
const APPS = {
  pdf: { icons: "apps/bergwork-pdf/src-tauri/icons", android: "apps/bergwork-pdf/src-tauri/gen/android/app/src/main/res", favicon: "apps/bergwork-pdf/web/public/pdf-mark.svg", page: "apps/bergwork-pdf/web/index.html" },
  image: { icons: "apps/bergwork-image/src-tauri/icons", android: null, favicon: "apps/bergwork-image/src/bergwork-image.svg", page: "apps/bergwork-image/index.html" },
};

describe("app icons come from their master", () => {
  for (const [id, app] of Object.entries(APPS)) {
    it(id, () => {
      const master = readFileSync(`${root}${masters}${id}.svg`, "utf8");
      expect(sums[id]!.master).toBe(sha(`${masters}${id}.svg`));
      const launcher = app.android ? files(app.android).filter((file) => file.includes("/ic_launcher")) : [];
      const there = [...files(app.icons), ...launcher, app.favicon].sort();
      expect(there).toEqual(Object.keys(sums[id]!.files).sort());
      for (const file of there) expect(sha(file), file).toBe(sums[id]!.files[file]);
      expect(readFileSync(`${root}${app.icons}/icon.svg`, "utf8")).toBe(master);
      expect(readFileSync(root + app.favicon, "utf8")).toBe(master);
      expect(readFileSync(root + app.page, "utf8")).toMatch(new RegExp(`rel="icon" href="/[^"]*${app.favicon.split("/").pop()!.replace(".", "\\.")}"`));
    });
  }

  it("the three apps share the light tile of Projects, each with its own drawing", () => {
    const svgs = ["projects", "pdf", "image"].map((id) => readFileSync(`${root}${masters}${id}.svg`, "utf8").trim());
    const tile = (svg: string) => /^<svg[^>]*><rect[^>]*\/><rect[^>]*\/>/.exec(svg)![0];
    expect(new Set(svgs.map(tile)).size).toBe(1);
    expect(new Set(svgs).size).toBe(3);
    for (const svg of svgs) expect(svg).toContain('stroke="#1c1b19" stroke-width="15"');
  });
});
