import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadTextEngine, type TextEngine } from '../../src/text';
import { EditorSession } from '../../src/core/session';
import { prepareEmbeddedSource } from '../../src/io/embedded';
import { placeEmbeddedContent } from '../../src/core/embedded';
import { cpuCompositeRegion } from '../../src/render/cpuRender';
import { decodePngNativeRGBA, encodePng } from '../../src/io/png';

let engine: TextEngine;
beforeAll(async () => { engine = await loadTextEngine({ wasmUrl: path.resolve('node_modules/canvaskit-wasm/bin/canvaskit.wasm') }); });
afterAll(() => engine.dispose());
const place = (body: string) => prepareEmbeddedSource(new TextEncoder().encode(
  `<svg width="8" height="8" xmlns="http://www.w3.org/2000/svg">${body}</svg>`), 'logo.svg', { svgEngine: engine });

it('keeps tomato opaque through placement, compositing and PNG export', async () => {
  const logo = await place('<circle cx="4" cy="4" r="3" fill="tomato"/>');
  const session = new EditorSession();
  session.createNewProject(8, 8);
  expect(placeEmbeddedContent(session, logo)).toBeTruthy();
  const flat = cpuCompositeRegion(session.document!, { x: 0, y: 0, width: 8, height: 8 });
  const result = decodePngNativeRGBA(encodePng(flat, 8, 8, 4));
  expect([...result.data.slice(144, 148)]).toEqual([255, 99, 71, 255]);
});

it.each([
  ['fill="LightGoldenRodYellow"', [250, 250, 210, 255]],
  ['style="fill: RebeccaPurple"', [102, 51, 153, 255]],
  ['style="color: cyan; fill: currentColor" fill="red"', [0, 255, 255, 255]],
  ['color="blue"', [0, 0, 255, 255]],
  ['', [255, 165, 0, 255]],
  ['fill="rgb(100% 0% 0% / 50%)"', [255, 0, 0, 128]],
  ['fill="rgba(0,255,0,1)" fill-opacity="50%"', [0, 255, 0, 128]],
  ['style="fill:hsl(0.5turn 100% 50%)"', [0, 255, 255, 255]],
  ['fill="hsl(240,100%,50%)"', [0, 0, 255, 255]],
  ['fill="none" style="stroke:currentColor;stroke-width:6"', [255, 165, 0, 255]],
] as const)('resolves %s in the inherited style', async (attr, expected) => {
  const source = await place(`<g color="orange" fill="currentColor"><rect x="2" y="2" width="4" height="4" ${attr}/></g>`);
  expect([...source.raster!.pixel(4, 4)]).toEqual(expected);
});

it.each(['<rect width="8" height="8" fill="bogus"/>', '<rect style="stroke:url(#bad)" width="8" height="8"/>',
  '<style>.logo {fill:red}</style><rect class="logo" width="8" height="8"/>'])('reports unsupported SVG instead of a partial image', async (body) => {
  await expect(place(body)).rejects.toThrow(/SVG.*(?:bogus|url|style)/i);
});
