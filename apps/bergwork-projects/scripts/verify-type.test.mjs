import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCss, checkTsx, verifyType } from "./verify-type.mjs";

test("feste Schriftgrößen in CSS werden gefunden", () => {
  assert.equal(checkCss(".a { font-size: 13px; }").length, 1);
  assert.equal(checkCss(".a {\n  font-size: 13.5px;\n}").length, 1);
  assert.equal(checkCss(".a { font: 600 12px/18px var(--ui-font); }").length, 1);
  assert.equal(checkCss(".a { font: 1rem system-ui; }").length, 1);
  assert.equal(checkCss(".a { --cht-title-size: 13px; }").length, 0, "nur Schrift-Variablen zählen");
  assert.equal(checkCss(".a { --app-text-x: 13px; }").length, 1);
});

test("Tokens, relative Größen und Kommentare sind erlaubt", () => {
  assert.equal(checkCss(".a { font-size: var(--ui-text-body); }").length, 0);
  assert.equal(checkCss(".a { font: 600 var(--ui-text-caption)/18px var(--ui-font); }").length, 0);
  assert.equal(checkCss(".a { font-size: calc((var(--ui-text-dense) + var(--ui-text-body)) / 2); }").length, 0);
  assert.equal(checkCss(".a { font-size: 1.05em; line-height: 18px; }").length, 0);
  assert.equal(checkCss("/* font-size: 13px */ .a { width: 13px; }").length, 0);
});

test("Inline-Styles in TSX, SVG-Attribute nicht", () => {
  assert.equal(checkTsx('<div style={{ fontSize: 13 }} />').length, 1);
  assert.equal(checkTsx('<div style={{ fontSize: "13px" }} />').length, 1);
  assert.equal(checkTsx('<text fontSize="7" />').length, 0);
  assert.equal(checkTsx('<div style={{ fontSize: "var(--ui-text-body)" }} />').length, 0);
});

test("die App hat keine festen Schriftgrößen", () => {
  assert.deepEqual(verifyType(), []);
});
