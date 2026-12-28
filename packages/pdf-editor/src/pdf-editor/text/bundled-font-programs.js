// Font programs shipped with the editor, by SHA-256. Exported text frames
// embed subsets of these programs; the full face can be fetched again when a
// reopened frame needs more glyphs. The Latin hashes come from the generated
// font catalogue, so the importer and runtime registry cannot drift apart.

import { BUNDLED_FONT_LIBRARY } from '../interaction/bundled-font-library.js';

const FALLBACK_PROGRAMS = [
  ['fallback-fonts/NotoSans-Regular.ttf', 'fe8c022f48d8dd29f17b744d16f9346f4357e16f7d4f7be58b000ae7c291b614'],
  ['fallback-fonts/NotoNaskhArabic-Regular.ttf', '45664d3913368eb216be981969ed383e31143cef790ae803afd4f69b87d7923b'],
  ['fallback-fonts/NotoSansHebrew-Regular.ttf', '898ed1f83dcebdd4d9abcfc9aa4582fb36f2eeb704a3dcbb588ce01132a40f13'],
  ['fallback-fonts/NotoSansDevanagari-Variable.ttf', '9ce7b04f60e363d8870e5997744cf85cf69d38a4d7d129d364d92a3b14b461d7'],
  ['fallback-fonts/NotoSansSC-Regular.ttf', '95bb5d849be021fc655a3feed76e2ba1a7b5bc56ba8664f997724943cbeaee05'],
];

const BUNDLED_FONT_PROGRAMS = Object.freeze([
  ...FALLBACK_PROGRAMS,
  ...BUNDLED_FONT_LIBRARY.flatMap(family => family.faces.map(face => [
    `fallback-fonts/latin/${face.file}`, face.sha256,
  ])),
].map(([path, sha256]) => Object.freeze({ path, sha256 })));

const fallbackHashes = new Set(FALLBACK_PROGRAMS.map(([, sha256]) => sha256));

/** One of the fonts the engine adds by itself for letters another font lacks. */
export function isFallbackFontProgram(sha256) {
  return fallbackHashes.has(String(sha256 || '').toLowerCase());
}

const byHash = new Map(BUNDLED_FONT_PROGRAMS.map(entry => [entry.sha256, entry]));

export function bundledFontPrograms() {
  return BUNDLED_FONT_PROGRAMS;
}

export function bundledFontProgram(sha256) {
  return byHash.get(String(sha256 || '').toLowerCase()) || null;
}

export function bundledFontLabel(entry) {
  const file = String(entry?.path || '').split('/').pop();
  const family = BUNDLED_FONT_LIBRARY.find(item => item.faces.some(face => face.file === file));
  if (family) return family.label;
  return file.replace(/\.(?:ttf|otf)$/u, '').replace(/-(?:Regular|Variable)$/u, '')
    .replace(/([a-z])([A-Z])/gu, '$1 $2').replace(/ S C$/u, ' SC');
}
