// @ts-check

import bidiFactory from 'bidi-js';

const bidi = bidiFactory();
let harfbuzz = null;
let harfbuzzPromise = null;
const PREPARED_FONT_CANDIDATES = Symbol('prepared-font-candidates');

export async function initializeComplexTextShaper(
  loader = () => import('harfbuzzjs'),
) {
  if (!harfbuzzPromise) {
    harfbuzzPromise = Promise.resolve(loader()).then(module => {
      harfbuzz = module;
      return Object.freeze({
        engine: 'HarfBuzz',
        version: typeof module.versionString === 'function' ? module.versionString() : '',
      });
    }).catch(error => {
      harfbuzzPromise = null;
      throw error;
    });
  }
  return harfbuzzPromise;
}

function requireHarfBuzz() {
  if (!harfbuzz) {
    throw new Error('Complex text shaper is not initialized.');
  }
  return harfbuzz;
}

function logicalBidiRuns(text, levels) {
  if (!text.length) return [];
  const runs = [];
  let start = 0;
  let parity = levels[0] & 1;
  for (let index = 1; index < text.length; index += 1) {
    const nextParity = levels[index] & 1;
    if (nextParity === parity) continue;
    runs.push({ start, end: index - 1, direction: parity ? 'rtl' : 'ltr' });
    start = index;
    parity = nextParity;
  }
  runs.push({ start, end: text.length - 1, direction: parity ? 'rtl' : 'ltr' });
  return runs;
}

function visualRunOrder(text, embedding, runs) {
  const runByCharacter = new Int32Array(text.length);
  for (let runIndex = 0; runIndex < runs.length; runIndex += 1) {
    for (let index = runs[runIndex].start; index <= runs[runIndex].end; index += 1) {
      runByCharacter[index] = runIndex;
    }
  }
  const visualCharacters = Array.from({ length: text.length }, (_, index) => index);
  for (const [start, end] of bidi.getReorderSegments(text, embedding)) {
    const reversed = visualCharacters.slice(start, end + 1).reverse();
    visualCharacters.splice(start, reversed.length, ...reversed);
  }
  const order = [];
  for (const characterIndex of visualCharacters) {
    const runIndex = runByCharacter[characterIndex];
    if (order.at(-1) !== runIndex) order.push(runIndex);
  }
  return order;
}

function mirroredRunText(text, embedding, start, end) {
  const mirrored = bidi.getMirroredCharactersMap(text, embedding, start, end);
  if (!mirrored.size) return text.slice(start, end + 1);
  const characters = text.slice(start, end + 1).split('');
  for (const [index, replacement] of mirrored) {
    characters[index - start] = replacement;
  }
  return characters.join('');
}

function clusterTextMap(runText, glyphs) {
  const clusters = [...new Set(glyphs.map(glyph => glyph.cluster))]
    .filter(cluster => Number.isSafeInteger(cluster) && cluster >= 0 && cluster < runText.length)
    .sort((left, right) => left - right);
  const textByCluster = new Map();
  for (let index = 0; index < clusters.length; index += 1) {
    const start = clusters[index];
    const end = clusters[index + 1] ?? runText.length;
    textByCluster.set(start, runText.slice(start, end));
  }
  return textByCluster;
}

function shapeRun(font, sourceText, shapedText, run, options) {
  const hb = requireHarfBuzz();
  const buffer = new hb.Buffer();
  try {
    buffer.addText(shapedText);
    buffer.setDirection(
      run.direction === 'rtl' ? hb.Direction.RTL : hb.Direction.LTR,
    );
    if (options.script) buffer.setScript(options.script);
    if (options.language) buffer.setLanguage(options.language);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer, options.features || []);
    const glyphs = buffer.getGlyphInfosAndPositions();
    const textByCluster = clusterTextMap(sourceText, glyphs);
    const emittedClusters = new Set();
    return glyphs.map(glyph => {
      const firstForCluster = !emittedClusters.has(glyph.cluster);
      emittedClusters.add(glyph.cluster);
      return {
        glyphId: glyph.codepoint,
        cluster: glyph.cluster,
        unicode: firstForCluster ? textByCluster.get(glyph.cluster) || '' : '',
        xAdvance: glyph.xAdvance || 0,
        yAdvance: glyph.yAdvance || 0,
        xOffset: glyph.xOffset || 0,
        yOffset: glyph.yOffset || 0,
        flags: glyph.flags || 0,
      };
    });
  } finally {
    buffer.destroy?.();
  }
}

function graphemeRanges(text, start, end) {
  const value = text.slice(start, end + 1);
  if (!value) return [];
  if (typeof Intl?.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return [...segmenter.segment(value)].map((entry, index, entries) => ({
      start: start + entry.index,
      end: start + (entries[index + 1]?.index ?? value.length) - 1,
    }));
  }
  const ranges = [];
  let offset = 0;
  for (const character of value) {
    ranges.push({
      start: start + offset,
      end: start + offset + character.length - 1,
    });
    offset += character.length;
  }
  return ranges;
}

function shapeFontFallbackSegments(
  sourceText,
  embedding,
  bidiRun,
  fontCandidates,
  options,
) {
  const segments = [];
  for (const range of graphemeRanges(sourceText, bidiRun.start, bidiRun.end)) {
    const rangeSourceText = sourceText.slice(range.start, range.end + 1);
    const rangeShapedText = mirroredRunText(
      sourceText,
      embedding,
      range.start,
      range.end,
    );
    let selected = null;
    const preferredFamily = /[\u0600-\u08ff\ufb1d-\ufefc]/u.test(rangeSourceText)
      ? 'arab'
      : /[\u0590-\u05ff\ufb1d-\ufb4f]/u.test(rangeSourceText)
        ? 'hebrew'
        : /[\u0900-\u097f]/u.test(rangeSourceText)
          ? 'devanagari'
          : /[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]/u.test(rangeSourceText)
            ? 'sc'
            : '';
    const candidates = preferredFamily
      ? [...fontCandidates].sort((left, right) => {
          const leftPreferred = left.family.toLowerCase().includes(preferredFamily) ? 0 : 1;
          const rightPreferred = right.family.toLowerCase().includes(preferredFamily) ? 0 : 1;
          return leftPreferred - rightPreferred || left.fontIndex - right.fontIndex;
        })
      : fontCandidates;
    for (const candidate of candidates) {
      const glyphs = shapeRun(
        candidate.font,
        rangeSourceText,
        rangeShapedText,
        bidiRun,
        options,
      );
      const missingGlyphCount = glyphs.filter(glyph => glyph.glyphId === 0).length;
      if (!selected || missingGlyphCount < selected.missingGlyphCount) {
        selected = { ...candidate, missingGlyphCount };
      }
      if (missingGlyphCount === 0) break;
    }
    if (!selected) {
      throw new RangeError('No font resource is available for complex text shaping.');
    }
    const previous = segments.at(-1);
    if (
      previous &&
      previous.fontIndex === selected.fontIndex &&
      previous.end + 1 === range.start
    ) {
      previous.end = range.end;
      previous.missingGlyphCount += selected.missingGlyphCount;
    } else {
      segments.push({
        start: range.start,
        end: range.end,
        direction: bidiRun.direction,
        fontIndex: selected.fontIndex,
        missingGlyphCount: selected.missingGlyphCount,
      });
    }
  }
  return segments.map(segment => {
    const candidate = fontCandidates[segment.fontIndex];
    const runSourceText = sourceText.slice(segment.start, segment.end + 1);
    const runShapedText = mirroredRunText(
      sourceText,
      embedding,
      segment.start,
      segment.end,
    );
    const glyphs = shapeRun(
      candidate.font,
      runSourceText,
      runShapedText,
      segment,
      options,
    );
    const missingGlyphCount = glyphs.filter(glyph => glyph.glyphId === 0).length;
    return {
      ...segment,
      glyphs,
      missingGlyphCount,
      unitsPerEm: candidate.unitsPerEm,
    };
  });
}

function createOwnedFontCandidates(resourceDescriptors) {
  const hb = requireHarfBuzz();
  const candidates = [];
  try {
    for (let fontIndex = 0; fontIndex < resourceDescriptors.length; fontIndex += 1) {
      const descriptor = resourceDescriptors[fontIndex];
      const source = descriptor?.bytes;
      if (!(source instanceof Uint8Array) || !source.byteLength) {
        throw new TypeError('Complex text shaping requires font bytes.');
      }
      const bytes = source.slice();
      let blob; let face; let font;
      try {
        blob = new hb.Blob(bytes.buffer);
        face = new hb.Face(blob, 0);
        font = new hb.Font(face);
        const unitsPerEm = Math.max(1, face.upem || 1000);
        font.setScale(unitsPerEm, unitsPerEm);
        candidates.push({ fontIndex, bytes, blob, face, font, unitsPerEm,
          family:String(descriptor?.family || ''), resourceId:String(descriptor?.resourceId || ''),
          kind:String(descriptor?.kind || ''), weight:String(descriptor?.weight || '400'),
          style:String(descriptor?.style || 'normal') });
      } catch (error) {
        font?.destroy?.(); face?.destroy?.(); blob?.destroy?.();
        throw error;
      }
    }
    return candidates;
  } catch (error) {
    for (const candidate of candidates) candidate.font.destroy?.();
    for (const candidate of candidates) candidate.face.destroy?.();
    for (const candidate of candidates) candidate.blob.destroy?.();
    throw error;
  }
}

function disposeFontCandidates(candidates) {
  for (const candidate of candidates) candidate.font.destroy?.();
  for (const candidate of candidates) candidate.face.destroy?.();
  for (const candidate of candidates) candidate.blob?.destroy?.();
}

export function createComplexTextShapingScope(fontResources) {
  if (!Array.isArray(fontResources) || !fontResources.length) {
    throw new TypeError('Complex text shaping requires font resources.');
  }
  const sourceDescriptors = fontResources.map(resource => ({ ...resource }));
  const candidates = createOwnedFontCandidates(sourceDescriptors);
  const descriptors = sourceDescriptors.map((resource, index) => ({
    ...resource, bytes:candidates[index].bytes,
  }));
  let disposed = false;
  return Object.freeze({
    /**
     * @param {{text: unknown, fontSize: number, originX?: number, baselineY?: number,
     * direction?: string, language?: string, script?: string, features?: any[],
     * allowMissingGlyphs?: boolean, styleRuns?: any}} options
     */
    shape(options) {
      if (disposed) throw new Error('Complex text shaping scope is disposed.');
      return shapeComplexText({ ...options, fontBytes:undefined, fontResources:descriptors,
        direction:options.direction, [PREPARED_FONT_CANDIDATES]:candidates });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeFontCandidates(candidates);
    },
  });
}

/** Expand tabs before shaping because PDF text has no portable tab glyph or
 * tab-stop operator. Four-column stops give pasted and typed tabs stable,
 * editable geometry while preserving the surrounding run style.
 * @param {unknown} text
 * @param {Array<Record<string, any>> | null} styleRuns
 * @param {number} tabSize
 */
export function expandTabsForPdfText(text, styleRuns = null, tabSize = 4) {
  const source = String(text ?? '');
  if (!source.includes('\t')) return { text: source, styleRuns };
  const width = Number.isSafeInteger(tabSize) && tabSize > 0 ? tabSize : 4;
  const offsets = new Array(source.length + 1);
  let expanded = '';
  let column = 0;
  for (let index = 0; index < source.length; index += 1) {
    offsets[index] = expanded.length;
    const character = source[index];
    if (character === '\t') {
      const spaces = width - (column % width);
      expanded += ' '.repeat(spaces);
      column += spaces;
    } else {
      expanded += character;
      column = character === '\n' || character === '\r' ? 0 : column + 1;
    }
  }
  offsets[source.length] = expanded.length;
  const expandedRuns = Array.isArray(styleRuns)
    ? styleRuns.map(run => ({ ...run, start: offsets[run.start], end: offsets[run.end] }))
    : styleRuns;
  return { text: expanded, styleRuns: expandedRuns };
}

/**
 * Shapes a mixed-direction string with Unicode Bidi and HarfBuzz. Coordinates
 * are returned in PDF points relative to the supplied baseline origin.
 */
export function shapeComplexText({
  text,
  fontBytes,
  fontResources,
  fontSize,
  originX = 0,
  baselineY = 0,
  direction,
  language = '',
  script = '',
  features = /** @type {any[]} */ ([]),
  allowMissingGlyphs = false,
  styleRuns = /** @type {any} */ (null),
  [PREPARED_FONT_CANDIDATES]: preparedFontCandidates = /** @type {ReturnType<typeof createOwnedFontCandidates> | null} */ (null),
}) {
  const expandedTabs = expandTabsForPdfText(text, styleRuns);
  const sourceText = expandedTabs.text;
  styleRuns = expandedTabs.styleRuns;
  const hb = requireHarfBuzz();
  if (!sourceText) throw new TypeError('Complex text shaping requires non-empty text.');
  assertWellFormedShapingText(sourceText);
  const resourceDescriptors = Array.isArray(fontResources) && fontResources.length
    ? fontResources
    : [{ bytes: fontBytes, family: '' }];
  const resourceBytes = resourceDescriptors.map(resource => resource?.bytes);
  if (
    resourceBytes.some(bytes => !(bytes instanceof Uint8Array) || !bytes.byteLength)
  ) {
    throw new TypeError('Complex text shaping requires font bytes.');
  }
  if (!nativePositiveNumber(fontSize) || ![originX, baselineY].every(Number.isFinite)) {
    throw new TypeError('Complex text shaping requires finite coordinates and a positive native font size.');
  }
  const canonicalStyles = styleRuns == null ? null
    : normalizedStyleRuns(sourceText, styleRuns, resourceDescriptors, fontSize);
  if (canonicalStyles && sourceText.length * canonicalStyles.length > 8_000_000) {
    throw new RangeError('Styled shaping context workload exceeds the safe limit.');
  }
  const styleStats = canonicalStyles ? { coverageProbeCount: 0, contextShapeCount: 0, contextCodeUnits: 0 } : null;

  const embedding = bidi.getEmbeddingLevels(sourceText, direction);
  const logicalRuns = logicalBidiRuns(sourceText, embedding.levels);
  const fontCandidates = preparedFontCandidates || [];
  const ownsFontCandidates = !preparedFontCandidates;
  try {
    if (ownsFontCandidates) fontCandidates.push(...createOwnedFontCandidates(resourceDescriptors));
    const fallbackRuns = canonicalStyles
      ? shapeStyledFallbackSegments(sourceText, embedding, logicalRuns, canonicalStyles,
          fontCandidates, { language, script, features }, styleStats)
      : logicalRuns.flatMap(run => shapeFontFallbackSegments(
          sourceText, embedding, run, fontCandidates, { language, script, features }));
    const order = visualRunOrder(sourceText, embedding, fallbackRuns);
    const shapedRuns = fallbackRuns.map((run, index) => {
    const runSourceText = sourceText.slice(run.start, run.end + 1);
    if (run.missingGlyphCount > 0 && !allowMissingGlyphs) {
      throw new RangeError(
        `No uploaded or bundled fallback font covers the complete ${run.direction.toUpperCase()} text run.`,
      );
    }
    const { glyphs, unitsPerEm, fontIndex, missingGlyphCount } = run;
    const runStyle = 'style' in run ? /** @type {any} */ (run.style) : null;
    const runFontSize = runStyle?.fontSize || fontSize;
    const pointScale = runFontSize / unitsPerEm;
    const advance = glyphs.reduce(
      (sum, glyph) => sum + Math.abs(glyph.xAdvance || glyph.yAdvance || 0) * pointScale,
      0,
    );
    return {
      ...run,
      style: runStyle,
      index,
      text: runSourceText,
      glyphs,
      fontIndex,
      unitsPerEm,
      pointScale,
      fontSize: runFontSize,
      color: runStyle?.color || null,
      decoration: runStyle?.decoration || Object.freeze({ underline: false, strike: false }),
      advance,
      missingGlyphCount,
    };
  });

  const positionedGlyphs = [];
  const visualRuns = [];
  let visualCursor = Number(originX);
  let cid = 1;
  for (const runIndex of order) {
    const run = shapedRuns[runIndex];
    const pointScale = run.pointScale;
    const runStart = visualCursor;
    // HarfBuzz returns the glyphs of a horizontal buffer in visual order,
    // left to right, for RTL runs too (their clusters descend). Placing them
    // from the run's right edge leftwards mirrored every Hebrew and Arabic
    // word: an edit to "וכילשה" painted and extracted as "השליכו".
    let cursor = runStart;
    const runGlyphs = [];
    for (const glyph of run.glyphs) {
      const advance = Math.abs(glyph.xAdvance || glyph.yAdvance || 0) * pointScale;
      const x = cursor + glyph.xOffset * pointScale;
      const positioned = Object.freeze({
        cid,
        glyphId: glyph.glyphId,
        cluster: glyph.absoluteCluster ? glyph.cluster : run.start + glyph.cluster,
        unicode: glyph.unicode,
        x,
        y: Number(baselineY) + glyph.yOffset * pointScale,
        advance,
        xOffset: glyph.xOffset * pointScale,
        yOffset: glyph.yOffset * pointScale,
        direction: run.direction,
        flags: glyph.flags,
        fontIndex: run.fontIndex,
        fontSize: run.fontSize,
        color: run.color,
        resourceId: fontCandidates[run.fontIndex].resourceId,
        resourceKind: fontCandidates[run.fontIndex].kind,
        family: fontCandidates[run.fontIndex].family,
        weight: fontCandidates[run.fontIndex].weight,
        style: fontCandidates[run.fontIndex].style,
        requestedResourceId: run.style
          ? String(resourceDescriptors[run.style.candidateIndexes[0]]?.resourceId || '')
          : fontCandidates[run.fontIndex].resourceId,
        ...(glyph.unicode === '' ? {
          outline: Object.freeze(fontCandidates[run.fontIndex].font.glyphToJson(glyph.glyphId)
            .map(segment => Object.freeze({
              type: segment.type,
              values: Object.freeze(segment.values.map(value => value * pointScale)),
            }))),
        } : {}),
      });
      positionedGlyphs.push(positioned);
      runGlyphs.push(positioned);
      cid += 1;
      cursor += advance;
    }
    visualRuns.push(Object.freeze({
      index: run.index,
      start: run.start,
      end: run.end,
      direction: run.direction,
      fontIndex: run.fontIndex,
      fontSize: run.fontSize,
      color: run.color,
      decoration: run.decoration,
      text: run.text,
      x: runStart,
      advance: run.advance,
      glyphs: Object.freeze(runGlyphs),
    }));
    visualCursor += run.advance;
  }

  const caretByCluster = new Map([[0, Number(originX)], [sourceText.length, visualCursor]]);
  for (const glyph of positionedGlyphs) {
    if (!caretByCluster.has(glyph.cluster)) caretByCluster.set(glyph.cluster, glyph.x);
  }
  const caretStops = [...caretByCluster]
    .sort(([left], [right]) => left - right)
    .map(([cluster, x]) => Object.freeze({ cluster, x }));

    return Object.freeze({
    text: sourceText,
    direction: embedding.paragraphs?.[0]?.level & 1 ? 'rtl' : 'ltr',
    unitsPerEm: fontCandidates[0].unitsPerEm,
    fonts: Object.freeze(fontCandidates.map(candidate => Object.freeze({
      fontIndex: candidate.fontIndex,
      unitsPerEm: candidate.unitsPerEm,
    }))),
    fontSize,
    width: visualCursor - Number(originX),
    missingGlyphCount: shapedRuns.reduce(
      (sum, run) => sum + run.missingGlyphCount,
      0,
    ),
    runs: Object.freeze(visualRuns),
    glyphs: Object.freeze(positionedGlyphs),
    caretStops: Object.freeze(caretStops),
    ...(styleStats ? { shapingStats: Object.freeze({ ...styleStats }) } : {}),
    });
  } finally {
    if (ownsFontCandidates) disposeFontCandidates(fontCandidates);
  }
}

function normalizedStyleRuns(sourceText, styleRuns, resourceDescriptors, defaultFontSize) {
  if (!Array.isArray(styleRuns) || !styleRuns.length || styleRuns.length > 100000) {
    throw new TypeError('Styled shaping requires bounded style runs.');
  }
  const boundaries = new Set([0, sourceText.length]);
  for (const segment of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(sourceText)) boundaries.add(segment.index);
  const resourceIndex = validatedStyledResources(resourceDescriptors);
  let cursor = 0;
  return styleRuns.map(run => {
    const start = run?.start;
    const end = run?.end;
    const style = run?.style || {};
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start !== cursor || end <= start ||
        end > sourceText.length || !boundaries.has(start) || !boundaries.has(end)) {
      throw new RangeError('Style runs must cover text contiguously at grapheme boundaries.');
    }
    const primary = resourceIndex.get(String(style.resourceId || ''));
    if (style.fallbackResourceIds != null && !Array.isArray(style.fallbackResourceIds)) {
      throw new TypeError('Style fallback resource list is invalid.');
    }
    const fallbackIds = style.fallbackResourceIds || [];
    if (fallbackIds.some(id => typeof id !== 'string' || !id)) {
      throw new TypeError('Style fallback resource list is invalid.');
    }
    const candidates = [primary, ...fallbackIds.map(id => resourceIndex.get(String(id || '')))];
    if (candidates.some(index => !Number.isSafeInteger(index)) || new Set(candidates).size !== candidates.length) {
      throw new TypeError('Style run references an unavailable or duplicate font resource.');
    }
    const descriptor = resourceDescriptors[primary];
    const fontSize = Number(style.fontSize ?? defaultFontSize);
    const color = String(style.color || '#000000ff').toLowerCase();
    const decorationValue = style.decoration;
    if (decorationValue != null && (
      typeof decorationValue !== 'object' || Array.isArray(decorationValue) ||
      Object.keys(decorationValue).some(key => !['underline', 'strike'].includes(key)) ||
      Object.values(decorationValue).some(value => typeof value !== 'boolean')
    )) throw new TypeError('Style run decoration is invalid.');
    const decoration = Object.freeze({
      underline: decorationValue?.underline ?? false,
      strike: decorationValue?.strike ?? false,
    });
    if (!(fontSize > 0) || !Number.isFinite(Math.fround(fontSize)) || Math.fround(fontSize) <= 0 ||
        !/^#[0-9a-f]{8}$/u.test(color) ||
        (style.family != null && String(style.family) !== String(descriptor.family || '')) ||
        (style.weight != null && String(style.weight) !== String(descriptor.weight || '400')) ||
        (style.style != null && String(style.style) !== String(descriptor.style || 'normal'))) {
      throw new TypeError('Style run has invalid or unavailable face attributes.');
    }
    cursor = end;
    return { start, end, candidateIndexes: candidates, fontSize, color, decoration };
  }).map((run, index, runs) => {
    if (index === runs.length - 1 && run.end !== sourceText.length) throw new RangeError('Style runs must cover the complete text.');
    return run;
  });
}

const BASE14_STYLE_FACES = Object.freeze({
  'base14:Courier': ['Courier', '400', 'normal'],
  'base14:Courier-Bold': ['Courier', '700', 'normal'],
  'base14:Courier-Oblique': ['Courier', '400', 'oblique'],
  'base14:Courier-BoldOblique': ['Courier', '700', 'oblique'],
  'base14:Helvetica': ['Helvetica', '400', 'normal'],
  'base14:Helvetica-Bold': ['Helvetica', '700', 'normal'],
  'base14:Helvetica-Oblique': ['Helvetica', '400', 'oblique'],
  'base14:Helvetica-BoldOblique': ['Helvetica', '700', 'oblique'],
  'base14:Times-Roman': ['Times', '400', 'normal'],
  'base14:Times-Bold': ['Times', '700', 'normal'],
  'base14:Times-Italic': ['Times', '400', 'italic'],
  'base14:Times-BoldItalic': ['Times', '700', 'italic'],
  'base14:Symbol': ['Symbol', '400', 'normal'],
  'base14:ZapfDingbats': ['ZapfDingbats', '400', 'normal'],
});

function nativePositiveNumber(value) {
  return Number.isFinite(value) && value > 0 && Number.isFinite(Math.fround(value)) && Math.fround(value) > 0;
}

function assertWellFormedShapingText(text) {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TypeError('Complex text cannot contain an unpaired surrogate.');
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError('Complex text cannot contain an unpaired surrogate.');
    }
  }
}

function validatedStyledResources(resources) {
  if (!Array.isArray(resources) || !resources.length || resources.length > 256) {
    throw new TypeError('Styled shaping requires bounded exact font resources.');
  }
  const result = new Map();
  resources.forEach((resource, index) => {
    const resourceId = String(resource?.resourceId || '');
    const kind = String(resource?.kind || '');
    const family = String(resource?.family || '');
    const weight = String(resource?.weight || '400');
    const style = String(resource?.style || 'normal');
    const base14 = BASE14_STYLE_FACES[resourceId];
    const validIdentity = kind === 'base14'
      ? base14?.[0] === family && base14?.[1] === weight && base14?.[2] === style
      : kind === 'embedded' && /^[0-9a-f]{64}$/u.test(resourceId);
    if (!validIdentity || result.has(resourceId) || !family || family.length > 256 ||
        !/^(?:[1-9]00)$/u.test(weight) || !['normal', 'italic', 'oblique'].includes(style)) {
      throw new TypeError('Styled font resource identity is invalid or ambiguous.');
    }
    result.set(resourceId, index);
  });
  return result;
}

function shapeStyledFallbackSegments(sourceText, embedding, bidiRuns, styles, fontCandidates, options, stats) {
  const segments = [];
  let styleIndex = 0;
  for (const bidiRun of bidiRuns) {
    while (styleIndex < styles.length && styles[styleIndex].end <= bidiRun.start) styleIndex += 1;
    for (let index = styleIndex; index < styles.length && styles[index].start <= bidiRun.end; index += 1) {
      const style = styles[index];
      const start = Math.max(bidiRun.start, style.start);
      const end = Math.min(bidiRun.end, style.end - 1);
      if (start > end) continue;
      for (const range of graphemeRanges(sourceText, start, end)) {
        const probeText = sourceText.slice(range.start, range.end + 1);
        let chosen = null;
        for (const fontIndex of style.candidateIndexes) {
          stats.coverageProbeCount += 1;
          const glyphs = shapeRun(fontCandidates[fontIndex].font, probeText, probeText,
            bidiRun, options);
          const missingGlyphCount = glyphs.filter(glyph => glyph.glyphId === 0).length;
          if (!chosen || missingGlyphCount < chosen.missingGlyphCount) chosen = { fontIndex, missingGlyphCount };
          if (!missingGlyphCount) break;
        }
        if (!chosen) throw new RangeError('Styled shaping has no verified font candidate.');
        const previous = segments.at(-1);
        if (previous && previous.end + 1 === range.start && previous.direction === bidiRun.direction &&
            previous.fontIndex === chosen.fontIndex && previous.style === style &&
            previous.contextStart === bidiRun.start && previous.contextEnd === bidiRun.end) previous.end = range.end;
        else segments.push({ ...range, direction: bidiRun.direction, fontIndex: chosen.fontIndex,
          missingGlyphCount: chosen.missingGlyphCount, style,
          contextStart: bidiRun.start, contextEnd: bidiRun.end });
      }
    }
  }
  if (sourceText.length * segments.length > 8_000_000) {
    throw new RangeError('Styled shaping resolved context workload exceeds the safe limit.');
  }
  return segments.map(segment => {
    const glyphs = shapeContextRun(fontCandidates[segment.fontIndex].font, sourceText,
      segment, options, stats);
    const { contextStart, contextEnd, ...publicSegment } = segment;
    return { ...publicSegment, glyphs, missingGlyphCount: glyphs.filter(glyph => glyph.glyphId === 0).length,
      unitsPerEm: fontCandidates[segment.fontIndex].unitsPerEm };
  });
}

function shapeContextRun(font, sourceText, run, options, stats) {
  const hb = requireHarfBuzz();
  const buffer = new hb.Buffer();
  try {
    stats.contextShapeCount += 1;
    stats.contextCodeUnits += sourceText.length;
    buffer.addText(sourceText, run.start, run.end - run.start + 1);
    buffer.setDirection(run.direction === 'rtl' ? hb.Direction.RTL : hb.Direction.LTR);
    if (options.script) buffer.setScript(options.script);
    if (options.language) buffer.setLanguage(options.language);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer, options.features || []);
    const glyphs = buffer.getGlyphInfosAndPositions();
    const clusters = [...new Set(glyphs.map(glyph => glyph.cluster))].sort((a, b) => a - b);
    const textByCluster = new Map(clusters.map((cluster, index) =>
      [cluster, sourceText.slice(cluster, clusters[index + 1] ?? run.end + 1)]));
    const emitted = new Set();
    return glyphs.map(glyph => {
      const first = !emitted.has(glyph.cluster);
      emitted.add(glyph.cluster);
      return {
        glyphId: glyph.codepoint,
        cluster: glyph.cluster,
        absoluteCluster: true,
        unicode: first ? textByCluster.get(glyph.cluster) || '' : '',
        xAdvance: glyph.xAdvance || 0,
        yAdvance: glyph.yAdvance || 0,
        xOffset: glyph.xOffset || 0,
        yOffset: glyph.yOffset || 0,
        flags: glyph.flags || 0,
      };
    });
  } finally {
    buffer.destroy?.();
  }
}

function utf16BeHex(text) {
  let hex = '';
  for (let index = 0; index < text.length; index += 1) {
    hex += text.charCodeAt(index).toString(16).padStart(4, '0');
  }
  return hex.toUpperCase();
}

function cidHex(cid) {
  return Number(cid).toString(16).padStart(4, '0').toUpperCase();
}

// Lam and alef drawn as one glyph. Mapped to its two letters, readers that turn a right-to-left line around letter by letter (Poppler,
// MuPDF, PDFium in Chrome) told them swapped, "\u0633\u0627\u0644\u0645" for "\u0633\u0644\u0627\u0645"; mapped to them swapped, pdf.js does. Unicode has one character
// for the glyph, and there is nothing to swap in it.
const LAM_ALEF = new Map([['\u0644\u0622', '\ufef5'], ['\u0644\u0623', '\ufef7'], ['\u0644\u0625', '\ufef9'], ['\u0644\u0627', '\ufefb']]);

/**
 * Builds the explicit CIDToGIDMap and ToUnicode CMap needed by
 * FPDFText_LoadCidType2Font. Each glyph occurrence receives a distinct CID so
 * ligatures and repeated glyphs retain deterministic extraction mappings.
 */
export function buildCidFontTables(shaped, { fontIndex = null } = {}) {
  const glyphs = (shaped?.glyphs || []).filter(glyph =>
    fontIndex == null || glyph.fontIndex === fontIndex);
  if (!glyphs.length) throw new TypeError('CID font tables require shaped glyphs.');
  if (glyphs.length > 65_534 || glyphs.some(glyph => glyph.glyphId < 0 || glyph.glyphId > 65_535)) {
    throw new RangeError('Shaped glyphs exceed the CID/GID limit.');
  }
  const maxCid = Math.max(...glyphs.map(glyph => glyph.cid));
  const cidToGid = new Uint8Array((maxCid + 1) * 2);
  for (const glyph of glyphs) {
    cidToGid[glyph.cid * 2] = (glyph.glyphId >>> 8) & 0xff;
    cidToGid[glyph.cid * 2 + 1] = glyph.glyphId & 0xff;
  }
  const mappings = glyphs
    .filter(glyph => glyph.unicode)
    .map(glyph => `<${cidHex(glyph.cid)}> <${utf16BeHex(LAM_ALEF.get(glyph.unicode) || glyph.unicode)}>`);
  const sections = [];
  for (let index = 0; index < mappings.length; index += 100) {
    const chunk = mappings.slice(index, index + 100);
    sections.push(`${chunk.length} beginbfchar\n${chunk.join('\n')}\nendbfchar`);
  }
  const toUnicodeCMap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def',
    '/CMapName /Fernwork-HarfBuzz def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...sections,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
  return Object.freeze({ cidToGid, toUnicodeCMap });
}
