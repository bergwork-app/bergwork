import { applyCharacterFormatting, applyCharacterRgbFormatting, createRichTextDocument } from '../model/rich-text-document.js';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function graphemeSelection(text, start, end = start) {
  const boundaries = [0];
  for (const entry of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (!boundaries.includes(entry.index)) boundaries.push(entry.index);
  }
  if (boundaries.at(-1) !== text.length) boundaries.push(text.length);
  const floor = value => [...boundaries].reverse().find(boundary => boundary <= value) ?? 0;
  const ceil = value => boundaries.find(boundary => boundary >= value) ?? text.length;
  return start === end
    ? { start: floor(start), end: floor(start) }
    : { start: floor(start), end: ceil(end) };
}

export function textareaReplacement(previousText, nextText, selection) {
  let start = Number(selection?.start);
  let end = Number(selection?.end);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > previousText.length) {
    throw new RangeError('Textarea selection is outside the rich-text document.');
  }
  let suffixLength = previousText.length - end;
  const preservesSelectionOutside = () => nextText.slice(0, start) === previousText.slice(0, start) &&
    (!suffixLength || nextText.slice(-suffixLength) === previousText.slice(end));
  if (!preservesSelectionOutside()) {
    const inputType = String(selection?.inputType || '');
    if (!inputType.startsWith('delete') && inputType !== 'historyUndo' && inputType !== 'historyRedo') {
      throw new Error('Textarea input did not preserve text outside its selected range.');
    }
    let prefix = 0;
    while (prefix < previousText.length && prefix < nextText.length && previousText[prefix] === nextText[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < previousText.length - prefix && suffix < nextText.length - prefix &&
      previousText[previousText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]) suffix += 1;
    const actual = graphemeSelection(previousText, prefix, previousText.length - suffix);
    start = actual.start;
    end = actual.end;
    suffixLength = previousText.length - end;
    if (!preservesSelectionOutside()) throw new Error('Textarea deletion is not grapheme-aligned.');
  }
  return {
    selection: { start, end },
    replacement: nextText.slice(start, nextText.length - suffixLength),
  };
}

export function selectedCharacterState(document, selection, typingStyle) {
  const styles = selection.start === selection.end
    ? [typingStyle]
    : document.runs.filter(run => run.start < selection.end && run.end > selection.start).map(run => run.style);
  const value = key => styles.length && styles.every(style => style?.[key] === styles[0]?.[key])
    ? styles[0]?.[key]
    : null;
  const decorationValue = key => styles.length && styles.every(style =>
    Boolean(style?.decoration?.[key]) === Boolean(styles[0]?.decoration?.[key]))
    ? Boolean(styles[0]?.decoration?.[key])
    : null;
  return {
    resourceId: value('resourceId'), family: value('family'), fontSize: value('fontSize'),
    weight: value('weight'), style: value('style'), color: value('color'),
    decoration: { underline: decorationValue('underline'), strike: decorationValue('strike') },
    mixed: styles.length > 1 && !styles.every(style => same(style, styles[0])),
  };
}

export function matchingFontFace(resources, current, patch) {
  const family = patch.family ?? current.family;
  const weight = patch.weight ?? current.weight;
  const style = patch.style ?? current.style;
  const exact = resources.find(resource => resource.family === family && resource.weight === weight && resource.style === style);
  if (exact || !['italic', 'oblique'].includes(style)) return exact || null;
  const alternate = style === 'italic' ? 'oblique' : 'italic';
  return resources.find(resource => resource.family === family && resource.weight === weight && resource.style === alternate) || null;
}

/**
 * Umbau U2c0: one style step on the whole text of a rich frame, as the frame's own toolbar does it with nothing
 * selected (a step that waited behind the change that made the line a frame runs here, on the frame).
 * `step`: { kind: 'bold' | 'italic' } toggles the face of every run (the matching face must be among `resources`,
 * else `null`, and nothing may change); { kind: 'decoration', key, enabled } sets underline/strike, with
 * `enabled: 'toggle'` it turns it off when the whole text has it, else on.
 * Returns the new document, or `null` when the step cannot be made.
 */
export function wholeTextStyleStep(document, resources, step) {
  return rangeStyleStep(document, resources, step, { start: 0, end: document?.text?.length || 0 });
}

/**
 * The same step on the characters `range` ({ start, end }) of the frame; toggles look at those characters only.
 * Also { kind: 'property', name: 'size' | 'color', value }.
 */
export function rangeStyleStep(document, resources, step, range) {
  const length = document?.text?.length || 0;
  const all = { start: Math.max(0, range?.start ?? 0), end: Math.min(length, range?.end ?? length) };
  if (all.end <= all.start) return null;
  const whole = all.start === 0 && all.end === length;
  if (step?.kind === 'property') {
    return step.name === 'size'
      ? applyCharacterFormatting(document, all, { fontSize: Number(step.value) })
      : applyCharacterRgbFormatting(document, all, String(step.value).slice(0, 7).toLowerCase());
  }
  if (step?.kind === 'decoration') {
    if (!['underline', 'strike'].includes(step.key)) return null;
    const on = step.enabled === 'toggle'
      ? selectedCharacterState(document, all, document.defaultCharacterStyle).decoration[step.key] !== true
      : step.enabled !== false;
    return applyCharacterFormatting(document, all, { decoration: { [step.key]: on } });
  }
  if (step?.kind !== 'bold' && step?.kind !== 'italic') return null;
  const runs = document.runs.filter(run => run.start < all.end && run.end > all.start);
  const styles = runs.map(run => run.style);
  let patch;
  if (step.kind === 'bold') {
    const state = selectedCharacterState(document, all, document.defaultCharacterStyle);
    patch = { weight: state.weight === '700' ? '400' : '700' };
  } else {
    const slanted = styles.length > 0 && styles.every(style => ['italic', 'oblique'].includes(style.style));
    patch = { style: slanted ? 'normal' : 'italic' };
  }
  const faceOf = style => matchingFontFace(resources, style, patch);
  if (styles.some(style => !faceOf(style))) return null;
  // The style of what is typed next goes along with the whole text. It can be another one than the letters have (a word all made
  // bold in a regular frame): its face has to be among the frame's, too, or the document is refused.
  const defaultFace = whole ? matchingFontFace(resources, document.defaultCharacterStyle, patch) : null;
  const known = new Set(document.fontResources.map(resource => resource.resourceId));
  const additions = [];
  for (const face of [...styles.map(faceOf), ...(defaultFace ? [defaultFace] : [])]) {
    if (!known.has(face.resourceId)) { known.add(face.resourceId); additions.push(face); }
  }
  let next = additions.length
    ? createRichTextDocument({ ...document, fontResources: [...document.fontResources, ...additions] })
    : document;
  for (const run of runs) {
    const face = faceOf(run.style);
    next = applyCharacterFormatting(next, { start: Math.max(run.start, all.start), end: Math.min(run.end, all.end) },
      { resourceId: face.resourceId, family: face.family, weight: face.weight, style: face.style });
  }
  const defaultCharacterStyle = defaultFace ? { ...next.defaultCharacterStyle, resourceId: defaultFace.resourceId,
    family: defaultFace.family, weight: defaultFace.weight, style: defaultFace.style } : next.defaultCharacterStyle;
  // As the frame's own toolbar: when every face in use is embedded, only those stay in the frame.
  const used = new Set([defaultCharacterStyle.resourceId, ...next.runs.map(run => run.style.resourceId)]);
  const usedResources = next.fontResources.filter(resource => used.has(resource.resourceId));
  const embeddedOnly = usedResources.length > 0 && usedResources.every(resource => resource.kind === 'embedded');
  return createRichTextDocument({
    ...next, defaultCharacterStyle,
    fontResources: embeddedOnly ? next.fontResources.filter(resource => resource.kind === 'embedded') : next.fontResources,
  });
}
