// @vitest-environment node
// Je Programm sein eigenes Zeichen, nie das eines anderen und nie Logo A der Dachmarke (Rückmeldung 27.12.2026).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TitleBar } from "../../src/TitleBar";
import { Brand, type Product } from "./Brand";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const paths = (svg: string) => [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
const masters = "../../../../branding/bergwork/logos/werkzeichen/";
const MARKS: Record<Product, string[]> = {
  Projects: ["M72 92H160M100 128H184M72 164H140"],
  PDF: paths(read(`${masters}pdf.svg`)) as string[],
  Image: paths(read(`${masters}image.svg`)) as string[],
};
const LOGO_A = "M128 160 188 220H68Z"; // der rote Gipfel, sites/bergwork
const bar = (product: Product) =>
  renderToStaticMarkup(createElement(TitleBar, { product, appearance: { theme: "dark", corners: "round" }, onAppearance: () => undefined }));
const logo = (html: string) => /<svg class="bw-logo".*?<\/svg>/.exec(html)![0];

describe("the mark next to berg:work", () => {
  for (const product of Object.keys(MARKS) as Product[]) {
    it(`${product}: its own mark, in the title bar and everywhere else`, () => {
      expect(MARKS[product].length).toBeGreaterThan(0);
      for (const html of [bar(product), renderToStaticMarkup(createElement(Brand, { product }))]) {
        expect(paths(logo(html))).toEqual(MARKS[product]);
        expect(html).toMatch(new RegExp(`berg<i>:</i>work</strong>.*${product}`));
        expect(html).not.toContain(LOGO_A);
      }
    });
  }
});
