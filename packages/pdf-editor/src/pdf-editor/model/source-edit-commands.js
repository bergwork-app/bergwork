// Umbau U5a2: the command building of a live source edit, moved unchanged out of pdf-tools-shell.jsx.
// - `buildSourceEditCommands`: the forward commands and their inverses for one text, image or object gesture
//   (delete, retype, frame, move, resize, rotate, colour, opacity, image replacement, the underline companion, marks and
//   paragraph lines carried along, the whole-document snapshot as the inverse where a reconstruction would be lossy).
//   The shell hands it the bound object and the steps that need the engine or the page's markup.
// - `textCommandForEdit` and the text helpers it shares with the preview (`textFramePreviewCommandFor`,
//   `textCommitSourceTexts`), the gesture kinds, and the PDF matrix geometry of a transform.
import { annotationLayerKey, firstFinite, richTextDocumentForSourceCommit, transformRectForRotation } from './live-commit-runtime.js';
import { layerPresentationFor } from './layer-presentation.js';
import { textWithPreservedNativeSuffix } from '../text/native-source-text.js';
import { isFallbackFontProgram } from '../text/bundled-font-programs.js';
import { CommandType, createPdfCommand } from './commands.js';
import { uid } from '../../../../web-kit/src/utils.js';
import { log } from '../../../../web-kit/src/debug-log.js';
import { assertNativeDirectMoveBaseline, directMoveBaseline } from '../interaction/native-move-baseline.js';
import { nativeTextOpacityPropertyChange } from './native-text-opacity.js';
import { nativeObjectOpacityInversePayload, normalizeNativeObjectOpacityPayload } from './native-object-opacity.js';
import { nativeImageOpacityPropertyChange } from './native-image-opacity.js';
import { companionMatrix, findUnderlineCompanion } from './underline-companion.js';
import {
  LINK_ANNOTATION_SUBTYPE, linkMoveCommandInputs, linksOnText, pureTranslation, sourcePageLinkCount,
} from './text-link-companions.js';
import { exactMarkCommandInput, lineCompanionCommandInputs, marksOnParts, pathsNearLine, textNearLine } from './line-companion-commands.js';

export const GestureKind = Object.freeze({
  MOVE: 'move',
  RESIZE: 'resize',
  ROTATE: 'rotate',
  TEXT_COMMIT: 'text-commit',
  STYLE: 'style',
  POLICY: 'policy',
});

// The fonts a text asks for: those chosen for it. The list of a frame also names the fallback fonts the engine wrote it with; the
// engine loads those itself, only the ones a text needs. Asked for as a resource, such a font was "unavailable": a text box of a
// draft from 0.1.2 (all five named) took no more letters, and a text box in a font of its own could not be copied.
export function chosenFontResourceHashes({ fontResourceHashes, fontResourceHash } = {}) {
  return [...new Set([...(Array.isArray(fontResourceHashes) ? fontResourceHashes : []), fontResourceHash].filter(Boolean))]
    .filter(hash => hash === fontResourceHash || !isFallbackFontProgram(hash));
}

export function textFontIdentity(edit = {}) {
  return JSON.stringify({
    fontKey: edit.fontKey || '',
    fontWeight: edit.fontWeight || '',
    fontStyle: edit.fontStyle || '',
    fontResourceHash: edit.fontResourceHash || '',
    fontResourceHashes: Array.isArray(edit.fontResourceHashes) ? edit.fontResourceHashes : [],
    embeddedFontFamily: edit.embeddedFontFamily || '',
  });
}

export function complexTextTransactionFontDependencies(nextEdit = {}, previous = {}, currentObject = null) {
  const verifiedComplexFrameFontHashes = currentObject?.textFrame === true &&
    currentObject?.complexText === true &&
    currentObject?.nativeTypeName === 'form'
    ? new Set((currentObject.fontResourceHashes || []).filter(hash => /^[a-f0-9]{64}$/iu.test(String(hash || ''))))
    : new Set();
  const requestedUploadedFontHash = /^[a-f0-9]{64}$/iu.test(String(nextEdit.fontResourceHash || '')) &&
    nextEdit.fontOverride === true &&
    nextEdit.fontResourceHash !== previous.fontResourceHash
    ? nextEdit.fontResourceHash
    : '';
  return {
    fontResourceHashes: Array.isArray(nextEdit.fontResourceHashes)
      ? chosenFontResourceHashes(nextEdit).filter(hash => (
          !verifiedComplexFrameFontHashes.has(hash) || hash === requestedUploadedFontHash
        ))
      : [],
    fontResourceHash: nextEdit.fontResourceHash && (
      !verifiedComplexFrameFontHashes.has(nextEdit.fontResourceHash) ||
      nextEdit.fontResourceHash === requestedUploadedFontHash
    )
      ? nextEdit.fontResourceHash
      : '',
  };
}

export function deletionSnapshotFromDescriptor(descriptor, edit = {}) {
  if (!descriptor) return null;
  const matrix = descriptor.matrix
    ? [
        descriptor.matrix.a,
        descriptor.matrix.b,
        descriptor.matrix.c,
        descriptor.matrix.d,
        descriptor.matrix.e,
        descriptor.matrix.f,
      ].map(Number)
    : undefined;
  return {
    typeName: descriptor.typeName || edit.typeName || '',
    kind: descriptor.typeName || edit.typeName || '',
    objectIndex: Number.isInteger(Number(descriptor.objectIndex)) ? Number(descriptor.objectIndex) : undefined,
    insertIndex: Number.isInteger(Number(descriptor.objectIndex)) ? Number(descriptor.objectIndex) : undefined,
    matrix,
    bounds: descriptor.bounds || edit.bounds,
    text: descriptor.text ?? edit.currentText ?? edit.text,
    fontSize: firstFinite(descriptor.fontSize, edit.primitives?.fontSize, edit.sourceFontSize),
    fillColor: descriptor.fillColor,
    strokeColor: descriptor.strokeColor,
    strokeWidth: descriptor.strokeWidth,
    opacity: descriptor.opacity,
    segments: descriptor.path?.sampledSegments,
    drawMode: descriptor.drawMode,
    formPath: descriptor.formPath || [],
    nested: descriptor.nested === true,
  };
}

export function uniformlyScaledPdfMatrixAtPoint(object, scale, anchor = null) {
  const matrix = object?.matrix;
  if (!matrix || !anchor || !(scale > 0)) return null;
  const anchorX = Number(anchor.x);
  const anchorY = Number(anchor.y);
  if (![anchorX, anchorY].every(Number.isFinite)) return null;
  return [
    Number(matrix.a) * scale,
    Number(matrix.b) * scale,
    Number(matrix.c) * scale,
    Number(matrix.d) * scale,
    anchorX + (Number(matrix.e) - anchorX) * scale,
    anchorY + (Number(matrix.f) - anchorY) * scale,
  ];
}

export function scaledPdfMatrixAtPoint(object, scaleX, scaleY, anchor = null) {
  const matrix = object?.matrix;
  if (!matrix || !anchor || !(scaleX > 0) || !(scaleY > 0)) return null;
  const anchorX = Number(anchor.x);
  const anchorY = Number(anchor.y);
  if (![anchorX, anchorY].every(Number.isFinite)) return null;
  const determinant = Number(matrix.a) * Number(matrix.d) - Number(matrix.b) * Number(matrix.c);
  if (Math.abs(determinant) < 0.000000001) return null;
  const offsetX = anchorX - Number(matrix.e);
  const offsetY = anchorY - Number(matrix.f);
  const localAnchorX = (Number(matrix.d) * offsetX - Number(matrix.c) * offsetY) / determinant;
  const localAnchorY = (-Number(matrix.b) * offsetX + Number(matrix.a) * offsetY) / determinant;
  const a = Number(matrix.a) * scaleX;
  const b = Number(matrix.b) * scaleX;
  const c = Number(matrix.c) * scaleY;
  const d = Number(matrix.d) * scaleY;
  return [
    a,
    b,
    c,
    d,
    anchorX - a * localAnchorX - c * localAnchorY,
    anchorY - b * localAnchorX - d * localAnchorY,
  ];
}

export function rotatedPdfObjectMatrix(object, degrees) {
  const matrix = object?.matrix;
  const bounds = object?.bounds;
  // Editor angles are clockwise in page coordinates; PDF matrices use an
  // upward Y axis, so the native rotation has the opposite sign.
  const radians = -Number(degrees || 0) * Math.PI / 180;
  if (!matrix || !bounds || !Number.isFinite(radians) || Math.abs(radians) < 0.000001) return null;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const centerX = (Number(bounds.left) + Number(bounds.right)) / 2;
  const centerY = (Number(bounds.bottom) + Number(bounds.top)) / 2;
  const translateX = centerX - cos * centerX + sin * centerY;
  const translateY = centerY - sin * centerX - cos * centerY;
  return [
    cos * Number(matrix.a) - sin * Number(matrix.b),
    sin * Number(matrix.a) + cos * Number(matrix.b),
    cos * Number(matrix.c) - sin * Number(matrix.d),
    sin * Number(matrix.c) + cos * Number(matrix.d),
    cos * Number(matrix.e) - sin * Number(matrix.f) + translateX,
    sin * Number(matrix.e) + cos * Number(matrix.f) + translateY,
  ];
}

export function effectivePageObjectForTransform(object) {
  if (!object) return null;
  return {
    ...object,
    matrix: object.pageMatrix || object.matrix,
    bounds: object.pageBounds || object.bounds,
  };
}

// A comment's icon: PDFium draws it 20 pt wide and high and makes /Rect that size from its lower left corner. Written with
// the 24 pt of the editor's own mark, the pin sat 4 pt lower once the file was opened again. The upper left corner is the
// same in both; another program's icon keeps its own size (`noteSize`).
const NOTE_ICON_SIZE = 20;

export function topLeftEditToPdfBounds(page, edit) {
  const note = edit.type === 'comment' ? { w: NOTE_ICON_SIZE, h: NOTE_ICON_SIZE, ...edit.noteSize } : null;
  const hasCanonicalSourceRect = [
    edit.targetSourceX,
    edit.targetSourceY,
    edit.targetSourceW,
    edit.targetSourceH,
  ].every(value => Number.isFinite(value));
  const sourceRect = hasCanonicalSourceRect
    ? {
        x: Number(edit.targetSourceX),
        y: Number(edit.targetSourceY),
        w: Math.max(0.01, Number(edit.targetSourceW)),
        h: Math.max(0.01, Number(edit.targetSourceH)),
      }
    : sourceRectForDisplayRect(page, {
        x: firstFinite(edit.x, edit.sourceX, 0),
        y: firstFinite(edit.y, edit.sourceY, 0),
        w: Math.max(0.01, firstFinite(note?.w, edit.w, edit.sourceW, 1)),
        h: Math.max(0.01, firstFinite(note?.h, edit.h, edit.sourceH, 1)),
      });
  const viewBox = Array.isArray(page?.viewBox) && page.viewBox.length === 4
    ? page.viewBox.map(Number)
    : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
  const sourceLeft = Number.isFinite(viewBox[0]) ? viewBox[0] : 0;
  const sourceTop = Number.isFinite(viewBox[3]) ? viewBox[3] : Number(page?.height || 0);
  return {
    left: sourceLeft + sourceRect.x,
    bottom: sourceTop - sourceRect.y - sourceRect.h,
    right: sourceLeft + sourceRect.x + sourceRect.w,
    top: sourceTop - sourceRect.y,
  };
}

export function translatedPdfObjectMatrix(object, beforeBounds, afterBounds) {
  const matrix = object?.matrix;
  if (!matrix || !beforeBounds || !afterBounds) return null;
  const values = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].map(Number);
  const deltaX = Number(afterBounds.left) - Number(beforeBounds.left);
  const deltaY = Number(afterBounds.bottom) - Number(beforeBounds.bottom);
  if (![...values, deltaX, deltaY].every(Number.isFinite)) return null;
  // Preserve the complete 2x2 glyph/object transform. Only its PDF-space
  // translation changes, so a drag can never condense, stretch, or rotate it.
  return [values[0], values[1], values[2], values[3], values[4] + deltaX, values[5] + deltaY];
}

export function coalescedTransformMatrix(object, page, steps = []) {
  const sourceMatrix = object?.pageMatrix || object?.matrix;
  if (!sourceMatrix || !steps.length) return null;
  let matrix = [
    sourceMatrix.a, sourceMatrix.b, sourceMatrix.c,
    sourceMatrix.d, sourceMatrix.e, sourceMatrix.f,
  ].map(Number);
  if (!matrix.every(Number.isFinite)) return null;
  for (const step of steps) {
    // No start: refused, never taken as the page's corner (topLeftEditToPdfBounds reads a missing place as 0).
    if (!['targetSourceX', 'x', 'sourceX'].some(key => Number.isFinite(step.previous?.[key]))) return null;
    const currentObject = {
      ...object,
      matrix: {
        a: matrix[0], b: matrix[1], c: matrix[2],
        d: matrix[3], e: matrix[4], f: matrix[5],
      },
    };
    if (step.gestureKind === GestureKind.MOVE) {
      matrix = translatedPdfObjectMatrix(
        currentObject,
        topLeftEditToPdfBounds(page, step.previous),
        topLeftEditToPdfBounds(page, step.next),
      );
    } else if (step.gestureKind === GestureKind.RESIZE) {
      matrix = Number(step.next?.resizeScaleX) > 0 && Number(step.next?.resizeScaleY) > 0
        ? scaledPdfMatrixAtPoint(
            currentObject,
            Number(step.next.resizeScaleX),
            Number(step.next.resizeScaleY),
            step.next.resizeAnchorPdf,
          )
        : uniformlyScaledPdfMatrixAtPoint(
            currentObject,
            Number(step.next?.resizeScale || 0),
            step.next?.resizeAnchorPdf,
          );
    } else if (step.gestureKind === GestureKind.ROTATE) {
      const bounds = topLeftEditToPdfBounds(page, step.previous || step.next);
      const anchor = bounds ? {
        x: (Number(bounds.left) + Number(bounds.right)) / 2,
        y: (Number(bounds.bottom) + Number(bounds.top)) / 2,
      } : null;
      matrix = rotatedPdfObjectMatrixAtPoint(
        currentObject,
        Number(step.next?.pendingRotationDegrees || 0),
        anchor,
      );
    }
    if (!Array.isArray(matrix) || !matrix.every(Number.isFinite)) return null;
  }
  return matrix;
}

export function pdfiumColorToHex(value, fallback = '#000000') {
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value)) return value;
  if (!value || typeof value !== 'object') return fallback;
  const component = channel => Math.max(0, Math.min(255, Math.round(Number(channel) || 0)))
    .toString(16).padStart(2, '0');
  return `#${component(value.r)}${component(value.g)}${component(value.b)}`;
}

export function pageDimensions(page) {
  const rotated = page.rotation % 180 !== 0;
  return {
    width: rotated ? page.height : page.width,
    height: rotated ? page.width : page.height,
  };
}

export function sourceRectForDisplayRect(page, rect) {
  const display = pageDimensions(page || { ...rect, rotation: 0 });
  return transformRectForRotation(rect, display.width, display.height, -(page?.rotation || 0));
}

function canonicalRichTextPlainText(edit, ...fallbacks) {
  if (edit?.richTextDocument && typeof edit.richTextDocument.text === 'string') {
    return edit.richTextDocument.text;
  }
  const fallback = fallbacks.find(value => value != null);
  return String(fallback ?? '');
}

export function canonicalSemanticSourceText(edit, isRichFrame, ...fallbacks) {
  if (isRichFrame) return canonicalRichTextPlainText(edit, ...fallbacks);
  const fallback = fallbacks.find(value => value != null);
  if (fallback != null) return String(fallback);
  return canonicalRichTextPlainText(edit);
}

export function textDisplayAngleRadians(textLike = {}) {
  return Number.isFinite(Number(textLike.orientationDegrees))
    ? Number(textLike.orientationDegrees) * Math.PI / 180
    : Number(textLike.angle || 0);
}

export function textAxisMetrics(textLike = {}) {
  const angle = textDisplayAngleRadians(textLike);
  const rotatedInline = Math.abs(Math.sin(angle)) > 0.7;
  const inlineSize = Math.max(1, firstFinite(
    textLike.inlineSize,
    rotatedInline ? textLike.h : textLike.w,
    textLike.w,
    1,
  ));
  const blockSize = Math.max(1, firstFinite(
    textLike.blockSize,
    rotatedInline ? textLike.w : textLike.h,
    textLike.h,
    1,
  ));
  return { angle, inlineSize, blockSize, rotatedInline };
}

/** The Stable IDs of the objects a line is made of. */
export function lettersOfLine(inspection, stableId) {
  return new Set([stableId, ...((inspection?.textLines || []).find(line =>
    [line.stableId, line.carrierStableId].includes(stableId))?.members || []).map(member => member.stableId)]);
}

// The command the inline editor's commit sends for `nextEdit` (finishEdit → commitLiveSourceEdit, gesture
// 'text-commit'), for the PDFium preview of a text frame while it is typed (PDF-A15 step 2b): the same helpers and the
// same override rules, so the preview's dry run writes what the commit writes.
export function textFramePreviewCommandFor({ nextEdit, previous }, currentObject) {
  const semanticNextText = String(nextEdit.text ?? '').replace(/\r\n?/gu, '\n');
  const texts = textCommitSourceTexts({ previous, nextEdit, currentObject, semanticNextText });
  const { textCommandType, textPayload } = textCommandForEdit({ nextEdit, previous, currentObject,
    beforeLocator: texts.beforeLocator, previousText: texts.previousText, nextText: texts.semanticNativeNextText,
    legacyTextCommit: true, inlineTextCommit: true, keepFrameRect: true });
  return previewTextCommand(textCommandType, textPayload, { nextEdit, previous }, currentObject);
}

// The command a whole-text style commit sends for `nextEdit` (Properties › Font: commitTextProperty or uploadTextFont →
// commitLiveSourceEdit, gesture kind STYLE, not a legacy or inline text commit), for the PDFium preview of the font
// list's hovered face (PDF-A15 rest, font-hover-preview-jumps-on-choose): the commit's helpers and override rules, so
// the hovered face is drawn as the click on it writes it.
export function textStylePreviewCommandFor({ nextEdit, previous, sourceId = '' }, currentObject) {
  const semanticNextText = canonicalSemanticSourceText(nextEdit, nextEdit.textFrame === true || nextEdit.nativeTypeName === 'form',
    nextEdit.currentText, nextEdit.text, previous.currentText, previous.liveCommitted?.text, previous.richTextDocument?.text);
  const texts = textCommitSourceTexts({ previous, nextEdit, currentObject, semanticNextText });
  const { textCommandType, textPayload } = textCommandForEdit({ nextEdit, previous, currentObject,
    beforeLocator: texts.beforeLocator, previousText: texts.previousText, nextText: texts.semanticNativeNextText,
    legacyTextCommit: false, inlineTextCommit: false, keepFrameRect: true });
  if (sourceId) textPayload.semanticSourceId = sourceId;
  return previewTextCommand(textCommandType, textPayload, { nextEdit, previous }, currentObject);
}

function previewTextCommand(textCommandType, textPayload, { nextEdit, previous }, currentObject) {
  const previousPrimitiveFontSize = firstFinite(currentObject?.fontSize, previous.primitives?.fontSize,
    previous.sourceFontSize, previous.fontSize, nextEdit.primitives?.fontSize);
  textPayload.fontSizeOverride = textPayload.fontSizeOverride === true && (!Number.isFinite(previousPrimitiveFontSize) ||
    Math.abs(previousPrimitiveFontSize - textPayload.fontSize) > 0.000001);
  textPayload.fontOverride = nextEdit.fontOverride === true &&
    (previous.fontOverride !== true || textFontIdentity(previous) !== textFontIdentity(nextEdit));
  if (!textPayload.fontOverride && currentObject?.nested === true) {
    delete textPayload.fontResourceHashes;
    delete textPayload.fontResourceHash;
  }
  return { type: textCommandType, payload: JSON.parse(JSON.stringify(textPayload)) };
}

// The native text a text commit replaces and writes (commitLiveSourceEdit), and the locator of the line before it.
// Shared with the PDFium preview of a text frame while it is typed (PDF-A15 step 2b).
export function textCommitSourceTexts({ previous, nextEdit, currentObject, semanticNextText }) {
  const currentIsRichFrame = currentObject?.textFrame === true ||
    currentObject?.nativeTypeName === 'form';
  const uiPreviousText = canonicalSemanticSourceText(previous, currentIsRichFrame,
    previous.currentText, previous.liveCommitted?.text, previous.text, previous.sourceText,
    nextEdit.originalText, nextEdit.sourceText,
    currentObject?.richTextDocument?.text, currentObject?.text);
  const compactUiPreviousText = uiPreviousText.replace(/\s+/g, '').toLowerCase();
  const nativePreviousText = canonicalSemanticSourceText(currentObject, currentIsRichFrame,
    previous.liveCommitted?.text, currentObject?.text);
  const compactNativePreviousText = nativePreviousText.replace(/\s+/g, '').toLowerCase();
  // PDF.js can split one native text object at a large word-spacing boundary.
  // When the native object is a strict continuation of the selected UI run,
  // use its complete text as the semantic primitive so replacement cannot
  // leave an invisible suffix behind. The opposite prefix direction denotes
  // a fragmented native group and intentionally keeps the complete UI text.
  const previousText = compactUiPreviousText &&
    compactNativePreviousText.startsWith(compactUiPreviousText)
    ? nativePreviousText
    : uiPreviousText;
  // A geometry/style gesture can carry PDF.js display spacing without
  // changing the text. Keep the native string in the confirmed state;
  // otherwise the next Undo would insert those synthetic display spaces.
  const semanticNativeNextText = semanticNextText === uiPreviousText
    ? previousText
    : textWithPreservedNativeSuffix(previousText, uiPreviousText, semanticNextText);
  return {
    uiPreviousText,
    previousText,
    semanticNativeNextText,
    beforeLocator: {
      semanticText: true,
      sourceText: previousText,
      sourceX: firstFinite(previous.liveCommitted?.x, previous.targetSourceX, previous.sourceX, nextEdit.sourceX, previous.x, 0),
      sourceY: firstFinite(previous.liveCommitted?.y, previous.targetSourceY, previous.sourceY, nextEdit.sourceY, previous.y, 0),
      sourceW: firstFinite(previous.liveCommitted?.w, previous.targetSourceW, previous.sourceW, nextEdit.sourceW, previous.w, 1),
      sourceH: firstFinite(previous.liveCommitted?.h, previous.targetSourceH, previous.sourceH, nextEdit.sourceH, previous.h, 1),
    },
  };
}

/**
 * The marked characters on the text the command carries: in characters (the editor counts UTF-16 units), found again by their own
 * text where the two texts differ in their spaces.
 */
export function characterStyleOnText({ start, end, text, ...style }, commandText) {
  const whole = String(commandText ?? '');
  const marked = String(text ?? '').trim();
  if (!marked) return null;
  let at = whole.startsWith(marked, start) ? start : -1;
  for (let found = whole.indexOf(marked); at !== start && found >= 0; found = whole.indexOf(marked, found + 1)) {
    if (at < 0 || Math.abs(found - start) < Math.abs(at - start)) at = found;
  }
  if (at < 0) at = start;
  const last = whole.slice(at, at + marked.length) === marked ? at + marked.length : Math.min(whole.length, end);
  const characters = index => Array.from(whole.slice(0, index)).length;
  return { ...style, start: characters(at), end: characters(last) };
}

/** PDF-D1: whether a resize makes the frame narrower. It then grows downwards until its wrapped lines fit (frameGrownToText). */
export function narrowsTextFrame(next, previous, currentObject = null) {
  const width = value => firstFinite(value?.inlineSize, value?.targetSourceW, value?.w, value?.sourceW);
  const before = firstFinite(previous?.inlineSize, previous?.sourceInlineSize, currentObject?.block?.width, width(previous));
  return Number(width(next)) < Number(before) - 0.01;
}

/** How high a frame can get downwards from its first line before it leaves the page: below its edge the handles are out of reach. */
export function frameHeightToPageEdge(page, frame) {
  const { angle, blockSize } = textAxisMetrics(frame), { width, height } = pageDimensions(page);
  const [x, y, w, h] = [frame.x, frame.y, frame.w, frame.h].map(Number);
  // The way down the lines, on the shown page (y downwards).
  const right = -Math.sin(angle), down = Math.cos(angle);
  const rooms = [down > 1e-6 ? (height - y - h) / down : Infinity, down < -1e-6 ? y / -down : Infinity,
    right > 1e-6 ? (width - x - w) / right : Infinity, right < -1e-6 ? x / -right : Infinity];
  return blockSize + Math.max(0, Math.min(...rooms));
}

// Some programs write the space between two words as one glyph that reads "tab, line break, space" (an invoice's "IBAN:\t\r  DE34").
// A line holds no break: read as one, any change of its font or text put each word on a line of its own. Breaks that were in the
// line are its spaces; one typed since stays a break.
export function withoutBreaksOfTheLine(nextText, lineText) {
  const breaks = text => String(text ?? '').replace(/\r\n?/gu, '\n');
  const own = new Set(breaks(lineText).match(/\s*\n\s*/gu) || []);
  return own.size ? breaks(nextText).replace(/\s*\n\s*/gu, gap => (own.has(gap) ? ' ' : gap)) : nextText;
}

// The text command commitLiveSourceEdit sends for the next edit of a line or frame, before its override checks
// (fontSizeOverride, fontOverride against the previous state). Shared with the PDFium preview of a text frame while it
// is typed (PDF-A15 step 2b), so the preview's dry run writes the frame the commit writes.
export function textCommandForEdit({ nextEdit, previous, currentObject, beforeLocator, previousText, nextText, legacyTextCommit,
  inlineTextCommit = false, keepFrameRect = false, resizedOn = null }) {
  const isLine = !nextEdit.textBlock && nextEdit.textFrame !== true && currentObject?.textFrame !== true;
  if (isLine) nextText = withoutBreaksOfTheLine(nextText, previousText);
  // A line of a PDF holds no line break: whatever way a text with one came here, it is written as a frame.
  if (isLine && /[\r\n]/u.test(String(nextText ?? ''))) {
    nextEdit = { ...nextEdit, textBlock: true, ...(Number(nextEdit.lineHeight) > 0 ? {} : { lineHeight: firstFinite(nextEdit.lineSpacing, 1.2) }) };
  }
  const textCommandType = nextEdit.textBlock
    ? CommandType.TEXT_BLOCK_REPLACE
    : CommandType.TEXT_REPLACE;
  const textPayload = nextEdit.textBlock
    ? {
        text: nextText,
        block: {
          // A rotated frame has two distinct geometries: block dimensions
          // in its local text axes and an outer page-aligned placement
          // rectangle. Feeding the latter back into layout rotates the
          // AABB a second time and inflates arbitrary-angle frames.
          width: firstFinite(nextEdit.inlineSize, nextEdit.targetSourceW, nextEdit.w, nextEdit.sourceW, 1),
          height: firstFinite(nextEdit.blockSize, nextEdit.targetSourceH, nextEdit.h, nextEdit.sourceH, 1),
          fontSize: firstFinite(nextEdit.fontSize, 12),
          minFontSize: firstFinite(nextEdit.minFontSize, 4),
          lineHeight: firstFinite(nextEdit.lineHeight, 1.2),
          align: nextEdit.textAlign || 'left',
          verticalAlign: nextEdit.verticalAlign || 'top',
          overflow: nextEdit.textOverflow || 'visible',
          ...(resizedOn && narrowsTextFrame(nextEdit, previous, currentObject) ? { growHeight: frameHeightToPageEdge(resizedOn, nextEdit) } : {}),
          ...(typeof nextEdit.block?.autoWidth === 'boolean'
            ? { autoWidth:nextEdit.block.autoWidth }
            : {}),
          // "Edit as paragraph" gives justified text natural word spacing (its lines were stretched).
          ...(Number.isFinite(nextEdit.block?.wordSpacing) ? { wordSpacing: nextEdit.block.wordSpacing } : {}),
          ...(Number.isSafeInteger(nextEdit.maxLines) ? { maxLines: nextEdit.maxLines } : {}),
        },
      }
    : { text: nextText };
  // A verified complex Form owns its embedded font programs. The worker
  // re-extracts and validates those exact hashes from the current native
  // object before replacement, so they are provenance rather than
  // transient upload dependencies. A newly selected upload remains an
  // explicit kernel resource requirement and must still fail closed when
  // unavailable.
  const {
    fontResourceHashes: transactionFontResourceHashes,
    fontResourceHash: transactionFontResourceHash,
  } = complexTextTransactionFontDependencies(nextEdit, previous, currentObject);
  // Umbau U4a3: typing or a style change on a frame (a line converted by an earlier commit) leaves the frame where it
  // is. The frame writer anchors the new frame's bottom at the bottom of this target rectangle, and the height typing
  // sent was measured from the DOM font (TextItem finishEdit → textWidthPatchForEdit, 12 pt) instead of the frame's own
  // (15.5 pt on a 10 pt line): the glyphs rose by the difference at every commit. The frame's own rectangle is that of
  // the committed object (beforeLocator, from PDFium); its top and height go out unchanged, its width still follows the
  // text. Not affected: a text block (resize), the first conversion of a line (no frame yet, anchored at the baseline)
  // and a frame rotated within the page (its rectangle is an axis-aligned hull).
  // Rahmenlage: a frame rotated within the page is placed by its axis-aligned hull (the worker sets the hull's bottom
  // left on the target's). The edit's rectangle of such a frame can be its unrotated size (82 × 12 pt for a line
  // turned 93°, whose hull is 22 × 117 pt): the frame jumped ~105 pt up at the first typing after Bold. It keeps its
  // whole committed hull instead; a frame that grows with its text (auto width) still moves along its hull.
  const frameMatrix = currentObject?.pageMatrix || currentObject?.matrix;
  const ownsFrame = keepFrameRect && currentObject?.textFrame === true && nextEdit.textBlock !== true &&
    Number.isFinite(beforeLocator?.sourceY) && Number(beforeLocator?.sourceH) > 0;
  const rotatedFrame = Math.abs(Number(frameMatrix?.b || 0)) >= 1e-6 || Math.abs(Number(frameMatrix?.c || 0)) >= 1e-6;
  const ownFrameRect = ownsFrame && !rotatedFrame
    ? { y: beforeLocator.sourceY, h: Number(beforeLocator.sourceH) }
    : ownsFrame && Number.isFinite(beforeLocator?.sourceX) && Number(beforeLocator?.sourceW) > 0
      ? { x: beforeLocator.sourceX, y: beforeLocator.sourceY, w: Number(beforeLocator.sourceW), h: Number(beforeLocator.sourceH) }
      : null;
  Object.assign(textPayload, {
    fontSize: firstFinite(nextEdit.primitives?.fontSize, nextEdit.fontSize, nextEdit.sourceFontSize),
    fontSizeOverride: nextEdit.fontSizeOverride === true,
    fontOverride: nextEdit.fontOverride === true,
    fontKey: nextEdit.fontKey || '',
    fontWeight: nextEdit.fontWeight || '',
    fontStyle: nextEdit.fontStyle || '',
    color: nextEdit.color || '',
    colorOverride: nextEdit.colorOverride === true,
    sourceFontName: nextEdit.sourceFontName || '',
    pdfFontName: nextEdit.pdfFontName || '',
    sourceText: previousText,
    sourceX: beforeLocator.sourceX,
    sourceY: beforeLocator.sourceY,
    sourceW: beforeLocator.sourceW,
    sourceH: beforeLocator.sourceH,
    sourceBaselineX: firstFinite(previous.targetSourceBaselineX, nextEdit.targetSourceBaselineX, nextEdit.sourceBaselineX, beforeLocator.sourceX),
    sourceBaselineY: firstFinite(previous.targetSourceBaselineY, nextEdit.targetSourceBaselineY, nextEdit.sourceBaselineY, beforeLocator.sourceY),
    targetSourceBaselineX: firstFinite(nextEdit.targetSourceBaselineX, nextEdit.sourceBaselineX, nextEdit.targetSourceX, nextEdit.x, 0),
    targetSourceBaselineY: firstFinite(nextEdit.targetSourceBaselineY, nextEdit.sourceBaselineY, nextEdit.targetSourceY, nextEdit.y, 0),
    targetSourceX: firstFinite(ownFrameRect?.x, nextEdit.targetSourceX, nextEdit.sourceX, nextEdit.x, 0),
    targetSourceY: ownFrameRect ? ownFrameRect.y : firstFinite(nextEdit.targetSourceY, nextEdit.sourceY, nextEdit.y, 0),
    targetSourceW: firstFinite(ownFrameRect?.w, nextEdit.targetSourceW, nextEdit.sourceW, nextEdit.w, 1),
    targetSourceH: ownFrameRect ? ownFrameRect.h : firstFinite(nextEdit.targetSourceH, nextEdit.sourceH, nextEdit.h, 1),
    // Inline text editing behaves like a real text object: the baseline and
    // font size stay fixed while the box grows with the replacement. Only
    // explicit text-block mode is allowed to shrink/clip into fixed bounds.
    allowNaturalWidth: nextEdit.textBlock !== true,
    // Only the inline editor's own commit carries the one-shot fit choice.
    fitToSourceWidth: nextEdit.fitToSourceWidth === true && inlineTextCommit &&
      nextEdit.textBlock !== true ? true : undefined,
    textBlock: nextEdit.textBlock === true,
    // The optimistic first resize is already presented as a frame, but
    // the native target is still a semantic PDF.js text group. Marking
    // that carrier as an existing frame makes worker preflight bind only
    // its first physical object and can leave an adjacent dash/word behind.
    textFrame: currentObject?.textFrame === true,
    complexText: nextEdit.complexText === true || currentObject?.complexText === true,
    nativeTypeName: nextEdit.nativeTypeName || currentObject?.nativeTypeName || '',
    ...((nextEdit.richTextDocument || currentObject?.richTextDocument)
      ? { richTextDocument: richTextDocumentForSourceCommit(nextEdit, currentObject,
          previousText, nextText, legacyTextCommit) } : {}),
    ...(nextEdit.richTextAutoWidth === true ? { richTextAutoWidth:true } : {}),
    ...(transactionFontResourceHashes.length
      ? { fontResourceHashes: transactionFontResourceHashes }
      : {}),
    ...(transactionFontResourceHash ? { fontResourceHash: transactionFontResourceHash } : {}),
    ...(nextEdit.fontSupplement && textCommandType === CommandType.TEXT_REPLACE ? { fontSupplement: nextEdit.fontSupplement } : {}),
    ...(nextEdit.language ? { language: nextEdit.language } : {}),
    ...(nextEdit.direction ? { direction: nextEdit.direction } : {}),
    ...(Array.isArray(nextEdit.features) ? { features: nextEdit.features } : {}),
  });
  return { textCommandType, textPayload };
}

export function rotatedPdfObjectMatrixAtPoint(object, degrees, anchor) {
  const matrix = object?.matrix;
  const radians = -Number(degrees || 0) * Math.PI / 180;
  const centerX = Number(anchor?.x);
  const centerY = Number(anchor?.y);
  if (!matrix || ![radians, centerX, centerY].every(Number.isFinite) || Math.abs(radians) < 0.000001) return null;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const translateX = centerX - cos * centerX + sin * centerY;
  const translateY = centerY - sin * centerX - cos * centerY;
  return [
    cos * Number(matrix.a) - sin * Number(matrix.b),
    sin * Number(matrix.a) + cos * Number(matrix.b),
    cos * Number(matrix.c) - sin * Number(matrix.d),
    sin * Number(matrix.c) + cos * Number(matrix.d),
    cos * Number(matrix.e) - sin * Number(matrix.f) + translateX,
    sin * Number(matrix.e) + cos * Number(matrix.f) + translateY,
  ];
}

export function pdfPointToSourceTopLeft(page, point) {
  const viewBox = Array.isArray(page?.viewBox) && page.viewBox.length === 4
    ? page.viewBox.map(Number)
    : [0, 0, Number(page?.width || 0), Number(page?.height || 0)];
  return {
    x: Number(point?.x || 0) - (Number.isFinite(viewBox[0]) ? viewBox[0] : 0),
    y: (Number.isFinite(viewBox[3]) ? viewBox[3] : Number(page?.height || 0)) - Number(point?.y || 0),
  };
}

// A single drop and a selection drop both transfer the original PDFium handles in one transaction.
export function addPageTransferCommands(addCommand, { currentObject, matrix, previous, sourcePage, page,
  liveBeforeSemanticLocator, liveAfterSemanticLocator }) {
  if (!currentObject?.matrix || !matrix) {
    throw new Error('The object cannot be moved across pages because its PDF matrix is unavailable.');
  }
  if (currentObject.nested) {
    throw new Error('Nested Form objects cannot yet be moved across pages without losing structure.');
  }
  const snapshot = deletionSnapshotFromDescriptor(currentObject, previous);
  const originalMatrix = [
    currentObject.matrix.a,
    currentObject.matrix.b,
    currentObject.matrix.c,
    currentObject.matrix.d,
    currentObject.matrix.e,
    currentObject.matrix.f,
  ].map(Number);
  const sourcePayload = {
    pageId: sourcePage.id,
    pageIndex: sourcePage.sourceIndex,
    insertIndex: currentObject.objectIndex,
    restoreDeleted: true,
    snapshot,
    matrix: originalMatrix,
    ...liveBeforeSemanticLocator,
  };
  const targetPayload = {
    pageId: page.id,
    pageIndex: page.sourceIndex,
    // On top of that page, as the drag shows it, not at its old place in the paint order.
    onTop: true,
    restoreDeleted: true,
    snapshot,
    matrix,
    ...liveAfterSemanticLocator,
  };
  addCommand(
    CommandType.OBJECT_DELETE,
    {
      pageId: sourcePage.id,
      pageIndex: sourcePage.sourceIndex,
      snapshot,
      ...liveBeforeSemanticLocator,
    },
    sourcePayload,
    CommandType.OBJECT_INSERT,
  );
  addCommand(
    CommandType.OBJECT_INSERT,
    targetPayload,
    {
      pageId: page.id,
      pageIndex: page.sourceIndex,
      snapshot,
      ...liveAfterSemanticLocator,
    },
    CommandType.OBJECT_DELETE,
  );
}

/**
 * The forward commands of one live source edit and their inverses, written into `built` (`complete` once done). The
 * moved body of commitLiveSourceEdit's command section: `input` is what the shell bound (page, stable id, current
 * object, semantic texts and locators), `steps` the shell functions that need the engine or the page's markup.
 */
export async function buildSourceEditCommands({
  runtime, doc, kind, sourceId, previous, nextEdit, options, gestureKey, pageId, page, sourcePage, crossesPages,
  stableId, currentObject, sourceInspection, legacyTextCommit, semanticNextText, uiPreviousText, previousText,
  semanticNativeNextText, liveBeforeSemanticLocator, liveAfterSemanticLocator,
}, built, {
  checkpointToPdfSnapshotResource, imageDataUrlToRgbaResource, paragraphLineDeletionCommands,
  textMarkupChangeCommands, textMarkupTransitionChanges,
}) {

  const prefix = `live-${uid()}`;
  const commands = [];
  const inverseCommands = [];
  let committedImageResourceHash = previous.liveCommitted?.resourceHash || '';
  // Umbau U4 (text loss): the frame document the text command writes. Typing into a frame replaces the text of the
  // edit but keeps its old document (textEditBase spreads the edit); only the command carries the document with the
  // typed text (richTextDocumentForSourceCommit). The confirmed edit takes the written one, else the next commit
  // reads the old text as the previous one ("no longer matches its confirmed formatting", the typed text lost) and
  // the bar no longer sees the frame (Bold: "Rich-text command text must equal …").
  let committedRichTextDocument;
  let wholeDocumentInverse = null;
  if (options.pictureChange || currentObject?.nested === true || (Array.isArray(currentObject?.formPath) && currentObject.formPath.length)) {
    // Reconstructing a removed/replaced Form child would also have to restore
    // its holder resources and copy-on-write ancestry. Retain the exact
    // pre-edit bytes as the single inverse for every nested mutation.
    const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
    await runtime.kernel.registerResource(snapshotResource);
    wholeDocumentInverse = createPdfCommand({
      commandId: `${prefix}:inverse-nested-snapshot`,
      type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
      targetId: stableId,
      payload: { resourceHash: snapshotResource.hash },
    });
  }
  const currentTextMatrix = kind === 'text'
    ? currentObject?.pageMatrix || currentObject?.matrix
    : null;
  let canonicalTextBaseline = currentTextMatrix &&
    Number.isFinite(Number(currentTextMatrix.e)) &&
    Number.isFinite(Number(currentTextMatrix.f))
    ? pdfPointToSourceTopLeft(page, {
        x: Number(currentTextMatrix.e),
        y: Number(currentTextMatrix.f),
      })
    : kind === 'text' && Number.isFinite(nextEdit.targetSourceBaselineX) &&
        Number.isFinite(nextEdit.targetSourceBaselineY)
      ? { x: nextEdit.targetSourceBaselineX, y: nextEdit.targetSourceBaselineY }
      : null;
  const addCommand = (type, payload, inversePayload = null, inverseType = type) => {
    const cleanPayload = Object.fromEntries(
      Object.entries({ ...payload, semanticSourceId: sourceId })
        .filter(([, value]) => value !== undefined),
    );
    commands.push(createPdfCommand({
      commandId: `${prefix}:command-${commands.length + 1}`,
      type,
      targetId: stableId,
      payload: cleanPayload,
    }));
    if (inversePayload) {
      const cleanInversePayload = Object.fromEntries(
        Object.entries({ ...inversePayload, semanticSourceId: sourceId })
          .filter(([, value]) => value !== undefined),
      );
      inverseCommands.unshift(createPdfCommand({
        commandId: `${prefix}:inverse-${inverseCommands.length + 1}`,
        type: inverseType,
        targetId: stableId,
        payload: cleanInversePayload,
      }));
    }
  };
  // Highlight, Underline and StrikeOut are the editor's own marks: they come from the UI transition.
  const addCompanions = plan => {
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    const objects = new Map((sourceInspection?.objects || []).map(object => [object.stableId, object]));
    const inputs = lineCompanionCommandInputs(plan, { pageIndex: sourcePage.sourceIndex, prefix,
      skip: annotation => [9, 10, 12].includes(annotation.subtype) });
    commands.push(...inputs.map(input => createPdfCommand(input)));
    // The way back, where the step has no snapshot of the document: each to the place it had.
    const undo = (input, payload) => inverseCommands.unshift(createPdfCommand({ ...input, commandId: `${input.commandId}-inverse`, payload }));
    for (const input of wholeDocumentInverse ? [] : inputs) {
      if (input.type === CommandType.OBJECT_TRANSFORM) {
        const matrix = objects.get(input.targetId)?.matrix;
        if (matrix) undo(input, { matrix: keys.map(key => Number(matrix[key])) });
      } else if (input.type === CommandType.ANNOTATION_SET) {
        const { annotationObjectNumber, annotationIndex } = input.payload;
        const from = plan.annotations.find(item => annotationObjectNumber ? item.objectNumber === annotationObjectNumber : item.index === annotationIndex);
        const [left, bottom, right, top] = from.before;
        undo(input, { ...input.payload, bounds: { left, bottom, right, top },
          ...(from.quadPointsBefore ? { quadPoints: from.quadPointsBefore } : {}) });
      }
    }
  };
  const addCrossPageMove = (matrix) => {
    if (!crossesPages) return false;
    addPageTransferCommands(addCommand, { currentObject, matrix, previous, sourcePage, page,
      liveBeforeSemanticLocator, liveAfterSemanticLocator });
    return true;
  };

  if (nextEdit.deleted) {
    addCommand(CommandType.OBJECT_DELETE, {
      pageId,
      pageIndex: page.sourceIndex,
    });
  } else if (kind === 'text') {
    const beforeSemanticLocator = liveBeforeSemanticLocator;
    const afterSemanticLocator = liveAfterSemanticLocator;
    const { textCommandType, textPayload } = textCommandForEdit({ nextEdit, previous, currentObject,
      beforeLocator: beforeSemanticLocator, previousText, nextText: semanticNativeNextText, legacyTextCommit,
      inlineTextCommit: options.gestureReason === 'text-commit',
      keepFrameRect: options.gestureKind === GestureKind.TEXT_COMMIT || options.gestureKind === GestureKind.STYLE,
      resizedOn: options.gestureKind === GestureKind.RESIZE ? page : null });
    // Bold or italic for some characters of a line, in their own font: one step, no field of the edit.
    const characterStyle = textCommandType === CommandType.TEXT_REPLACE && options.characterStyle
      ? characterStyleOnText(options.characterStyle, textPayload.text) : null;
    if (characterStyle) textPayload.characterStyle = characterStyle;
    const previousPrimitiveFontSize = firstFinite(
      currentObject?.fontSize,
      previous.primitives?.fontSize,
      previous.sourceFontSize,
      previous.fontSize,
      nextEdit.primitives?.fontSize,
    );
    const changesFontSize = textPayload.fontSizeOverride === true && (
      !Number.isFinite(previousPrimitiveFontSize) ||
      Math.abs(previousPrimitiveFontSize - textPayload.fontSize) > 0.000001
    );
    // An override records a changed primitive, not the fact that the user
    // once changed its size. Reconstructing an unchanged font discards the
    // existing object's character/word spacing during replacement and Undo.
    textPayload.fontSizeOverride = changesFontSize;
    const changesFontFamily = nextEdit.fontOverride === true &&
      (previous.fontOverride !== true || textFontIdentity(previous) !== textFontIdentity(nextEdit));
    textPayload.fontOverride = changesFontFamily;
    if (!changesFontFamily && currentObject?.nested === true) {
      delete textPayload.fontResourceHashes;
      delete textPayload.fontResourceHash;
    }
    const changesTextFrameColor = nextEdit.colorOverride === true && currentObject?.textFrame === true;
    const inverseTextPayload = {
      ...textPayload,
      ...(textCommandType === CommandType.TEXT_BLOCK_REPLACE
        ? {
            block: {
              ...(textPayload.block || {}),
              ...(textPayload.block?.growHeight ? { growHeight: false } : {}),
              width: firstFinite(
                previous.inlineSize,
                previous.sourceInlineSize,
                currentObject?.block?.width,
                previous.targetSourceW,
                previous.sourceW,
                previous.w,
                1,
              ),
              height: firstFinite(
                previous.blockSize,
                previous.sourceBlockSize,
                currentObject?.block?.height,
                previous.targetSourceH,
                previous.sourceH,
                previous.h,
                1,
              ),
              fontSize: previousPrimitiveFontSize,
              align: previous.textAlign || currentObject?.block?.align || 'left',
              verticalAlign: previous.verticalAlign || currentObject?.block?.verticalAlign || 'top',
              overflow: previous.textOverflow || currentObject?.block?.overflow || 'visible',
              lineHeight: firstFinite(previous.lineHeight, currentObject?.block?.lineHeight, 1.2),
              maxLines: Number.isSafeInteger(previous.maxLines ?? currentObject?.block?.maxLines)
                ? previous.maxLines ?? currentObject.block.maxLines
                : undefined,
            },
          }
        : {}),
      text: String(previousText),
      sourceText: semanticNativeNextText,
      fitToSourceWidth: undefined,
      sourceX: afterSemanticLocator.sourceX,
      sourceY: afterSemanticLocator.sourceY,
      sourceW: afterSemanticLocator.sourceW,
      sourceH: afterSemanticLocator.sourceH,
      targetSourceX: beforeSemanticLocator.sourceX,
      targetSourceY: beforeSemanticLocator.sourceY,
      targetSourceW: beforeSemanticLocator.sourceW,
      targetSourceH: beforeSemanticLocator.sourceH,
      targetSourceBaselineX: firstFinite(
        previous.targetSourceBaselineX,
        previous.sourceBaselineX,
        beforeSemanticLocator.sourceX,
      ),
      targetSourceBaselineY: firstFinite(
        previous.targetSourceBaselineY,
        previous.sourceBaselineY,
        beforeSemanticLocator.sourceY,
      ),
      fontSize: previousPrimitiveFontSize,
      fontSizeOverride: changesFontSize,
      fontOverride: previous.fontOverride === true,
      fontKey: previous.fontKey || nextEdit.fontKey || '',
      fontWeight: previous.fontWeight || nextEdit.fontWeight || '',
      fontStyle: previous.fontStyle || nextEdit.fontStyle || '',
      color: previous.color || nextEdit.color || '',
      colorOverride: true,
      sourceFontName: previous.sourceFontName || nextEdit.sourceFontName || '',
      pdfFontName: previous.pdfFontName || nextEdit.pdfFontName || '',
      // Never inherit the forward selection styles into the inverse payload.
      richTextDocument: previous.richTextDocument || currentObject?.richTextDocument || undefined,
    };
    const changesRichText = JSON.stringify(textPayload.richTextDocument || null) !==
      JSON.stringify(previous.richTextDocument || currentObject?.richTextDocument || null);
    const changesTextFrameLayout = nextEdit.textBlock === true && (
      previous.textBlock !== true && currentObject?.textBlock !== true ||
      (nextEdit.textAlign || 'left') !== (previous.textAlign || currentObject?.block?.align || 'left') ||
      (nextEdit.verticalAlign || 'top') !== (previous.verticalAlign || currentObject?.block?.verticalAlign || 'top') ||
      (nextEdit.textOverflow || 'visible') !== (previous.textOverflow || currentObject?.block?.overflow || 'visible') ||
      Math.abs(firstFinite(nextEdit.lineHeight, 1.2) -
        firstFinite(previous.lineHeight, currentObject?.block?.lineHeight, 1.2)) > 0.000001 ||
      (Number.isSafeInteger(nextEdit.maxLines) ? nextEdit.maxLines : null) !==
        (Number.isSafeInteger(previous.maxLines ?? currentObject?.block?.maxLines)
          ? previous.maxLines ?? currentObject.block.maxLines
          : null)
    );
    const gestureKind = options.gestureKind || null;
    const rotatedRichTextFrameResize = gestureKind === GestureKind.RESIZE &&
      currentObject?.textFrame === true && currentObject?.complexText === true &&
      currentTextMatrix && (
        Math.abs(Number(currentTextMatrix.b || 0)) > 0.000001 ||
        Math.abs(Number(currentTextMatrix.c || 0)) > 0.000001
      );
    const needsTextMutation = (gestureKind === GestureKind.RESIZE && nextEdit.textBlock === true) ||
      ![GestureKind.RESIZE, GestureKind.ROTATE].includes(gestureKind) && (
        semanticNextText !== uiPreviousText || changesFontFamily || changesFontSize || changesTextFrameColor ||
        changesRichText || changesTextFrameLayout || Boolean(characterStyle)
      );
    if (needsTextMutation) {
      let inversePayload = inverseTextPayload;
      let inverseType = textCommandType;
      const firstNativeTextFramePromotion = textCommandType === CommandType.TEXT_BLOCK_REPLACE &&
        currentObject?.typeName === 'text' &&
        currentObject?.textFrame !== true &&
        currentObject?.nativeTypeName !== 'form';
      // Retyping a native run rebuilds it from Unicode: TJ kerning, word
      // offsets and the original operators cannot be regenerated by an
      // inverse text replacement, so Undo restores the exact prior document.
      const replacesNativeTextRun = textCommandType === CommandType.TEXT_REPLACE &&
        semanticNextText !== uiPreviousText &&
        currentObject?.typeName === 'text' &&
        currentObject?.textFrame !== true &&
        currentObject?.complexText !== true &&
        currentObject?.nativeTypeName !== 'form';
      // The semantic inverse of a frame edit rebuilt the frame from its page rectangle: a line that overflows
      // its frame came back one line lower, over the next one. The document state is exact, and costs a few ms.
      const replacesTextFrameText = textCommandType === CommandType.TEXT_BLOCK_REPLACE && currentObject?.textFrame === true;
      const needsExactAppearanceInverse = changesFontFamily || changesFontSize ||
        changesTextFrameColor || firstNativeTextFramePromotion || changesRichText || Boolean(characterStyle) ||
        replacesNativeTextRun || rotatedRichTextFrameResize || replacesTextFrameText;
      if (needsExactAppearanceInverse) {
        // Replacing a text object can discard its embedded font dictionary,
        // subset program, widths, encoding, ToUnicode CMap and spacing.
        // Rotated rich frame reconstruction can also preserve the outer
        // rectangle while shifting its local glyph origin. Preserve the
        // exact confirmed document state for either case.
        const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
        await runtime.kernel.registerResource(snapshotResource);
        inversePayload = { resourceHash: snapshotResource.hash };
        inverseType = CommandType.DOCUMENT_RESTORE_SNAPSHOT;
      }
      addCommand(
        textCommandType,
        textPayload,
        inversePayload,
        inverseType,
      );
      if (needsExactAppearanceInverse) wholeDocumentInverse = inverseCommands[0];
      // Only a document that this text command writes becomes the confirmed one (not on a resize, rotation or a
      // gesture that leaves the text as it is: no text command goes out then).
      if (textPayload.richTextDocument && nextEdit.richTextDocument) committedRichTextDocument = textPayload.richTextDocument;
    }
    if ([GestureKind.MOVE, GestureKind.RESIZE, GestureKind.ROTATE].includes(gestureKind) &&
        !(gestureKind === GestureKind.RESIZE && nextEdit.textBlock === true)) {
      const transformObject = effectivePageObjectForTransform(currentObject);
      const directMove = gestureKind === GestureKind.MOVE &&
        !(options.coalescedTransformSteps?.length > 1 ||
          options.rebaseCoalescedTransform === true);
      const beforePlacement = directMove
        ? directMoveBaseline(runtime.confirmedUiStates?.get(gestureKey), previous, nextEdit)
        : {
            ...nextEdit,
            targetSourceX: firstFinite(previous.liveCommitted?.x, nextEdit.sourceX),
            targetSourceY: firstFinite(previous.liveCommitted?.y, nextEdit.sourceY),
            targetSourceW: firstFinite(previous.liveCommitted?.w, nextEdit.sourceW),
            targetSourceH: firstFinite(previous.liveCommitted?.h, nextEdit.sourceH),
          };
      const coalescedMatrix = (
        options.coalescedTransformSteps?.length > 1 ||
        options.rebaseCoalescedTransform === true
      )
        ? coalescedTransformMatrix(transformObject, page, options.coalescedTransformSteps)
        : null;
      const rotationMatrix = !coalescedMatrix && gestureKind === GestureKind.ROTATE
        ? rotatedPdfObjectMatrix(transformObject, Number(nextEdit.pendingRotationDegrees || 0))
        : null;
      const scaledMatrix = !coalescedMatrix && !rotationMatrix && gestureKind === GestureKind.RESIZE && nextEdit.textBlock !== true
        ? uniformlyScaledPdfMatrixAtPoint(
            transformObject,
            Number(nextEdit.resizeScale || 0),
            nextEdit.resizeAnchorPdf,
          )
        : null;
      const translationMatrix = !coalescedMatrix && !rotationMatrix && !scaledMatrix && gestureKind === GestureKind.MOVE
        ? translatedPdfObjectMatrix(
            transformObject,
            topLeftEditToPdfBounds(sourcePage, beforePlacement),
            topLeftEditToPdfBounds(page, nextEdit),
          )
        : null;
      const nextMatrix = coalescedMatrix || rotationMatrix || scaledMatrix || translationMatrix;
      if (!nextMatrix || !currentObject?.matrix) {
        throw new Error('Text cannot be transformed safely because its PDF matrix is unavailable.');
      }
      canonicalTextBaseline = pdfPointToSourceTopLeft(page, {
        x: Number(nextMatrix[4]),
        y: Number(nextMatrix[5]),
      });
      const transformTextFrame = nextEdit.textFrame === true || currentObject?.textFrame === true;
      const transformComplexText = nextEdit.complexText === true || currentObject?.complexText === true;
      if (!addCrossPageMove(nextMatrix)) {
        addCommand(
          CommandType.OBJECT_TRANSFORM,
          {
              matrix: nextMatrix,
              ...(transformTextFrame ? { textFrame: true } : {}),
              ...(transformComplexText ? { complexText: true } : {}),
              ...beforeSemanticLocator,
          },
          {
              matrix: [
                currentObject.matrix.a,
                currentObject.matrix.b,
                currentObject.matrix.c,
                currentObject.matrix.d,
                currentObject.matrix.e,
                currentObject.matrix.f,
              ],
              ...(transformTextFrame ? { textFrame: true } : {}),
              ...(transformComplexText ? { complexText: true } : {}),
              ...afterSemanticLocator,
          },
        );
      }
    }
    // The edit carries the stroke width it read from the object along. Only another one is a change: after Bold it sent a colour
    // command nobody asked for, which some pages refuse ("This color can't be changed").
    const strokeWidthChanged = nextEdit.strokeWidth != null &&
      ![previous.strokeWidth, currentObject?.strokeWidth].some(width => width != null && Number(width) === Number(nextEdit.strokeWidth));
    const styleChanged = (nextEdit.colorOverride && !changesTextFrameColor) || strokeWidthChanged;
    if (styleChanged) {
      if ((nextEdit.color || Number(currentObject?.logicalObjectCount || 1) > 1) && !wholeDocumentInverse) {
        // The inspector's RGB swatch cannot encode original CMYK/ICC paint
        // or distinct colors in a fragmented logical run. Undo retains that
        // complete appearance instead of reconstructing it from the swatch.
        const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
        await runtime.kernel.registerResource(snapshotResource);
        wholeDocumentInverse = createPdfCommand({
          commandId: `${prefix}:inverse-color-snapshot`,
          type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: stableId,
          payload: { resourceHash: snapshotResource.hash },
        });
      }
      // Umbau U2a: an unknown previous colour stays unknown (no inverse colour) instead of restoring black.
      const previousFillColor = pdfiumColorToHex(
        currentObject?.fillColor,
        previous.color || '',
      ) || undefined;
      addCommand(
        CommandType.OBJECT_SET_PROPERTIES,
        {
          ...afterSemanticLocator,
          fillColor: nextEdit.color || undefined,
          strokeWidth: nextEdit.strokeWidth,
          ...(nextEdit.color ? { preserveOpacityChannels: true } : {}),
        },
        { ...beforeSemanticLocator, fillColor: previousFillColor, strokeWidth: previous.strokeWidth, preserveOpacityChannels: true },
      );
    }
    // A verified TextFrame owns its painted alpha in the child text colors.
    // Reconstruct it through TEXT_BLOCK_REPLACE; changing the outer Form
    // alpha would multiply the existing child alpha after every edit.
    const opacityChange = nextEdit.opacity == null || currentObject?.textFrame === true
      ? null : nativeTextOpacityPropertyChange({
      previousDescriptor: currentObject,
      nextOpacity: nextEdit.opacity,
      gestureReason: options.gestureReason,
      logicalObjectCount: Number(currentObject?.logicalObjectCount || 1),
      beforeLocator: beforeSemanticLocator,
      afterLocator: afterSemanticLocator,
    });
    if (opacityChange) {
      addCommand(
        CommandType.OBJECT_SET_PROPERTIES,
        opacityChange.payload,
        opacityChange.inversePayload,
      );
    }
  } else {
    if (kind === 'image' && options.pictureChange?.crop) {
      addCommand(CommandType.IMAGE_CROP, options.pictureChange);
    } else if (
      kind === 'image' &&
      nextEdit.dataUrl &&
      nextEdit.dataUrl !== (previous.liveCommitted?.dataUrl || previous.dataUrl)
    ) {
      const nextResource = await imageDataUrlToRgbaResource(nextEdit.dataUrl);
      await runtime.kernel.registerResource(nextResource);
      committedImageResourceHash = nextResource.hash;
      const previousResourceHash = previous.liveCommitted?.resourceHash || '';
      const previousDataUrl = previous.dataUrl;
      let inversePayload = null;
      if (!wholeDocumentInverse && previousResourceHash) {
        inversePayload = { resourceHash: previousResourceHash };
      } else if (!wholeDocumentInverse && previousDataUrl) {
        const previousResource = await imageDataUrlToRgbaResource(previousDataUrl);
        await runtime.kernel.registerResource(previousResource);
        inversePayload = { resourceHash: previousResource.hash };
      } else if (!wholeDocumentInverse) {
        // The PDF's own image has no RGBA copy on this side (drop-to-replace). The exact pre-edit
        // document is the inverse, so Undo brings back the original image stream unchanged.
        const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
        await runtime.kernel.registerResource(snapshotResource);
        wholeDocumentInverse = createPdfCommand({
          commandId: `${prefix}:inverse-image-snapshot`,
          type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: stableId,
          payload: { resourceHash: snapshotResource.hash },
        });
      }
      addCommand(
        CommandType.IMAGE_REPLACE,
        { resourceHash: nextResource.hash, ...options.pictureChange },
        inversePayload,
      );
    }
    const directMove = options.gestureKind === GestureKind.MOVE &&
      !options.coalescedTransformSteps?.length;
    const beforePlacement = directMove
      ? directMoveBaseline(runtime.confirmedUiStates?.get(gestureKey), previous, nextEdit)
      : {
          ...nextEdit,
          targetSourceX: firstFinite(previous.liveCommitted?.x, nextEdit.sourceX),
          targetSourceY: firstFinite(previous.liveCommitted?.y, nextEdit.sourceY),
          targetSourceW: firstFinite(previous.liveCommitted?.w, nextEdit.sourceW),
          targetSourceH: firstFinite(previous.liveCommitted?.h, nextEdit.sourceH),
        };
    const transformObject = effectivePageObjectForTransform(currentObject);
    const gestureKind = options.gestureKind || null;
    if (directMove) {
      assertNativeDirectMoveBaseline(
        topLeftEditToPdfBounds(sourcePage, beforePlacement), transformObject?.bounds,
      );
    }
    // A queued gesture can start while its predecessor is already flushing.
    // Even a one-step accumulator must then express its own delta relative
    // to the freshly inspected native matrix; deriving it from the older UI
    // baseline would apply the predecessor's movement a second time.
    const coalescedMatrix = options.coalescedTransformSteps?.length
      ? coalescedTransformMatrix(transformObject, page, options.coalescedTransformSteps)
      : null;
    const rotationMatrix = !coalescedMatrix && gestureKind === GestureKind.ROTATE
      ? rotatedPdfObjectMatrix(transformObject, Number(nextEdit.pendingRotationDegrees || 0))
      : null;
    const affineResizeMatrix = !coalescedMatrix && !rotationMatrix && gestureKind === GestureKind.RESIZE
      ? Number(nextEdit.resizeScaleX) > 0 && Number(nextEdit.resizeScaleY) > 0
        ? scaledPdfMatrixAtPoint(
            transformObject,
            Number(nextEdit.resizeScaleX),
            Number(nextEdit.resizeScaleY),
            nextEdit.resizeAnchorPdf,
          )
        : uniformlyScaledPdfMatrixAtPoint(
            transformObject,
            Number(nextEdit.resizeScale || 0),
            nextEdit.resizeAnchorPdf,
          )
      : null;
    const translationMatrix = !coalescedMatrix && !rotationMatrix && !affineResizeMatrix && gestureKind === GestureKind.MOVE
      ? translatedPdfObjectMatrix(
          transformObject,
          topLeftEditToPdfBounds(sourcePage, beforePlacement),
          topLeftEditToPdfBounds(page, nextEdit),
        )
      : null;
    const needsObjectTransform = [
      GestureKind.MOVE,
      GestureKind.RESIZE,
      GestureKind.ROTATE,
      GestureKind.POLICY,
    ].includes(gestureKind);
    if (needsObjectTransform) {
      const nextMatrix = coalescedMatrix || rotationMatrix || affineResizeMatrix || translationMatrix || (
        gestureKind === GestureKind.POLICY && transformObject?.matrix
          ? [
              transformObject.matrix.a,
              transformObject.matrix.b,
              transformObject.matrix.c,
              transformObject.matrix.d,
              transformObject.matrix.e,
              transformObject.matrix.f,
            ]
          : null
      );
      if (!nextMatrix || !currentObject?.matrix) {
        throw new Error('Object cannot be transformed safely because its PDF matrix is unavailable.');
      }
      if (addCrossPageMove(nextMatrix)) {
        // The exact retained object handle is reinserted on the target page
        // with this matrix; no bounds-based reconstruction is involved.
      } else {
        addCommand(
          CommandType.OBJECT_TRANSFORM,
          {
          matrix: nextMatrix,
          },
          {
          matrix: [
            currentObject.matrix.a,
            currentObject.matrix.b,
            currentObject.matrix.c,
            currentObject.matrix.d,
            currentObject.matrix.e,
            currentObject.matrix.f,
          ],
          },
        );
      }
    }
    const objectPropertyKeys = [
      'fillColor',
      'strokeColor',
      'strokeWidth',
      'fillEnabled',
      'strokeEnabled',
      'opacity',
      'pathSegments',
    ];
    const previousObjectProperties = { ...(currentObject || {}), ...(previous || {}) };
    previousObjectProperties.pathSegments = previous.pathSegments || currentObject?.path?.sampledSegments;
    // The descriptor has these as its draw mode; without them Undo of the Fill and Stroke toggles sent nothing.
    previousObjectProperties.fillEnabled ??= currentObject?.drawMode ? Number(currentObject.drawMode.fillMode || 0) !== 0 : undefined;
    previousObjectProperties.strokeEnabled ??= currentObject?.drawMode ? currentObject.drawMode.stroke !== false : undefined;
    const changedObjectPropertyKeys = kind === 'object'
      ? objectPropertyKeys.filter(key => (
          nextEdit[key] != null &&
          (key === 'opacity'
            ? options.gestureReason === 'native-object-opacity' && (() => {
                const requested = normalizeNativeObjectOpacityPayload({ opacity: nextEdit.opacity });
                return requested.fill !== currentObject?.fillOpacity ||
                  requested.stroke !== currentObject?.strokeOpacity;
              })()
            : JSON.stringify(nextEdit[key]) !== JSON.stringify(previousObjectProperties[key]))
        ))
      : [];
    if (changedObjectPropertyKeys.length) {
      const propertyPayload = Object.fromEntries(
        changedObjectPropertyKeys.map(key => [key, nextEdit[key]]),
      );
      const inversePropertyPayload = Object.fromEntries(
        changedObjectPropertyKeys.map(key => [
          key,
          key === 'opacity' ? nativeObjectOpacityInversePayload(currentObject).opacityChannels : previousObjectProperties[key],
        ]),
      );
      if (Object.prototype.hasOwnProperty.call(inversePropertyPayload, 'opacity')) {
        inversePropertyPayload.opacityChannels = inversePropertyPayload.opacity;
        delete inversePropertyPayload.opacity;
      }
      if (changedObjectPropertyKeys.some(key => key === 'fillColor' || key === 'strokeColor') &&
          !changedObjectPropertyKeys.includes('opacity')) {
        propertyPayload.preserveOpacityChannels = true;
        inversePropertyPayload.preserveOpacityChannels = true;
        if (!wholeDocumentInverse) {
          const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
          await runtime.kernel.registerResource(snapshotResource);
          wholeDocumentInverse = createPdfCommand({
            commandId: `${prefix}:inverse-color-snapshot`,
            type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
            targetId: stableId,
            payload: { resourceHash: snapshotResource.hash },
          });
        }
      }
      addCommand(
        CommandType.OBJECT_SET_PROPERTIES,
        propertyPayload,
        inversePropertyPayload,
      );
    }
    const imageOpacityChange = kind === 'image' ? nativeImageOpacityPropertyChange({
      descriptor: currentObject,
      nextOpacity: nextEdit.opacity,
      gestureReason: options.gestureReason,
    }) : null;
    if (imageOpacityChange) {
      addCommand(
        CommandType.OBJECT_SET_PROPERTIES,
        imageOpacityChange.payload,
        imageOpacityChange.inversePayload,
      );
    }
  }
  // What belongs to the line (line-companions.js): with the new letters of a retyped line, the scale of a new size, or
  // the way of a moved or turned one. The engine is asked only when something lies beside the line.
  const lineBounds = kind === 'text' && !crossesPages && !nextEdit.deleted && currentObject?.matrix && !currentObject.nested &&
    currentObject.textFrame !== true && !(Array.isArray(currentObject.formPath) && currentObject.formPath.length) &&
    typeof runtime?.engine?.lineCompanions === 'function'
    ? topLeftEditToPdfBounds(sourcePage, {
        targetSourceX: liveBeforeSemanticLocator.sourceX, targetSourceY: liveBeforeSemanticLocator.sourceY,
        targetSourceW: liveBeforeSemanticLocator.sourceW, targetSourceH: liveBeforeSemanticLocator.sourceH,
      }) : null;
  const pathsNear = Boolean(lineBounds) && pathsNearLine(sourceInspection?.objects, lineBounds);
  // The letters of the line are no part beside it. A line not listed here is asked about once too often, never too little.
  const ownLetters = lettersOfLine(sourceInspection, stableId);
  const askCompanions = request => runtime.engine.lineCompanions({ ...request, pageIndex: sourcePage.sourceIndex, stableId,
    sourceText: previousText, bounds: lineBounds, pathsNear,
    textNear: textNearLine(sourceInspection?.objects, lineBounds, ownLetters) });
  let companionPlan = null;
  const moved = lineBounds && pathsNear && [GestureKind.MOVE, GestureKind.ROTATE].includes(options.gestureKind)
    ? commands.find(command => command.type === CommandType.OBJECT_TRANSFORM) : null;
  if (moved) {
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    // The page motion: the identity taken along as companionMatrix takes a line along.
    const motion = companionMatrix([1, 0, 0, 1, 0, 0], keys.map(key => Number(currentObject.matrix[key])), moved.payload.matrix);
    companionPlan = motion ? await askCompanions({ ...liveBeforeSemanticLocator, text: previousText, motion }) : null;
    if (companionPlan) addCompanions(companionPlan);
  }
  // The separate line a Word PDF draws under this text moves and turns with it, in one undo step.
  if (kind === 'text' && !crossesPages && !nextEdit.deleted && currentObject?.matrix &&
      [GestureKind.MOVE, GestureKind.ROTATE].includes(options.gestureKind)) {
    const transform = commands.find(command => command.type === CommandType.OBJECT_TRANSFORM);
    const before = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(currentObject.matrix[key]));
    const bounds = topLeftEditToPdfBounds(sourcePage, {
      targetSourceX: liveBeforeSemanticLocator.sourceX,
      targetSourceY: liveBeforeSemanticLocator.sourceY,
      targetSourceW: liveBeforeSemanticLocator.sourceW,
      targetSourceH: liveBeforeSemanticLocator.sourceH,
    });
    const axis = textAxisMetrics(nextEdit);
    const companion = transform && bounds && findUnderlineCompanion({
      textMatrix: [before[0], before[1], before[2], before[3]],
      center: { x: (bounds.left + bounds.right) / 2, y: (bounds.bottom + bounds.top) / 2 },
      inlineSize: axis.inlineSize,
      blockSize: axis.blockSize,
      fontSize: firstFinite(nextEdit.fontSize, currentObject.fontSize, 12),
      objects: sourceInspection?.objects,
    });
    const companionBefore = companion?.matrix && ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(companion.matrix[key]));
    const companionAfter = companionBefore && companionMatrix(companionBefore, before, transform.payload.matrix);
    if (companionAfter && !commands.some(command => command.targetId === companion.stableId)) {
      commands.push(createPdfCommand({
        commandId: `${prefix}:underline`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: companion.stableId,
        payload: { matrix: companionAfter },
      }));
      inverseCommands.unshift(createPdfCommand({
        commandId: `${prefix}:underline-inverse`,
        type: CommandType.OBJECT_TRANSFORM,
        targetId: companion.stableId,
        payload: { matrix: companionBefore },
      }));
    }
  }
  // The link areas (/Subtype /Link) on this line move with it, in one undo step (moved-text-leaves-link-behind).
  // Links of other lines stay. Only a page that has links asks the engine; any other move builds as before.
  if (kind === 'text' && !crossesPages && !nextEdit.deleted && currentObject?.matrix &&
      options.gestureKind === GestureKind.MOVE && !currentObject.nested && !companionPlan &&
      !(Array.isArray(currentObject.formPath) && currentObject.formPath.length) &&
      sourcePageLinkCount(doc, sourcePage) !== 0 && typeof runtime?.engine?.readAnnotations === 'function') {
    const transform = commands.find(command => command.type === CommandType.OBJECT_TRANSFORM);
    const before = ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(currentObject.matrix[key]));
    const shift = transform && pureTranslation(before, transform.payload.matrix);
    const bounds = shift && topLeftEditToPdfBounds(sourcePage, {
      targetSourceX: liveBeforeSemanticLocator.sourceX,
      targetSourceY: liveBeforeSemanticLocator.sourceY,
      targetSourceW: liveBeforeSemanticLocator.sourceW,
      targetSourceH: liveBeforeSemanticLocator.sourceH,
    });
    if (bounds) {
      const pageIndex = sourcePage.sourceIndex;
      const read = await runtime.engine.readAnnotations({ pageIndexes: [pageIndex], subtypes: [LINK_ANNOTATION_SUBTYPE] });
      const links = linksOnText(read?.pages?.[0], bounds);
      const moves = linkMoveCommandInputs(links, pageIndex, shift, prefix);
      commands.push(...moves.commands.map(input => createPdfCommand({ ...input, type: CommandType.ANNOTATION_SET })));
      inverseCommands.unshift(...moves.inverseCommands.map(input =>
        createPdfCommand({ ...input, type: CommandType.ANNOTATION_SET })));
    }
  }
  // The exact pre-edit document is the inverse of a retyped or resized line, so one Undo takes its companions back too.
  const rewritten = lineBounds && wholeDocumentInverse
    ? commands.find(command => command.type === CommandType.TEXT_REPLACE) : null;
  if (rewritten) {
    const { payload } = rewritten;
    if (payload.text !== previousText) companionPlan = await askCompanions(payload);
    else if (payload.fontSizeOverride === true) companionPlan = await askCompanions({ ...payload, sizeTo: payload.fontSize });
    if (companionPlan) addCompanions(companionPlan);
  }
  // Enter gave the text another line: what stands right below goes down by it, in the same step (text/room-below.js).
  const widened = kind === 'text' && !crossesPages && !options.paragraphLines?.length && !currentObject?.nested &&
    typeof runtime?.engine?.lineCompanions === 'function'
    ? commands.find(command => command.type === CommandType.TEXT_BLOCK_REPLACE && command.targetId === stableId) : null;
  const paragraphsOf = text => String(text ?? '').split(/\r\n|\r|\n/u).length;
  const gained = widened ? paragraphsOf(widened.payload.text) - paragraphsOf(previousText) : 0;
  if (gained > 0) {
    const { width, fontSize, lineHeight } = widened.payload.block;
    const room = await runtime.engine.lineCompanions({ pageIndex: sourcePage.sourceIndex, stableId,
      below: { stableIds: [...ownLetters], step: gained * lineHeight * fontSize, width, size: fontSize } });
    built.noRoomBelow = room.blocked === true;
    if (room.paths?.length) {
      companionPlan = { annotations: [], ...(companionPlan || {}), paths: [...(companionPlan?.paths || []), ...room.paths] };
      commands.push(...lineCompanionCommandInputs({ paths: room.paths }, { pageIndex: sourcePage.sourceIndex, prefix: `${prefix}:below` })
        .map(input => createPdfCommand(input)));
      if (!wholeDocumentInverse) {
        const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
        await runtime.kernel.registerResource(snapshotResource);
        wholeDocumentInverse = createPdfCommand({ commandId: `${prefix}:inverse-below-snapshot`, type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
          targetId: stableId, payload: { resourceHash: snapshotResource.hash } });
      }
    }
  }
  // Marks on this run that the gesture carried along (move, resize,
  // rotation, retyping, deletion) commit in the same transaction. Their
  // geometry comes from the UI transition that already shows them; the
  // exact pre-edit document is the inverse of the whole step.
  const markupChanges = kind === 'text' ? textMarkupTransitionChanges(options.uiTransition) : [];
  const markOf = new Map((companionPlan ? doc.annotations || [] : []).map(annotation => [annotation.annotationObjectNumber, annotation]));
  const partMarks = marksOnParts(companionPlan, markupChanges.map(({ previous, next }) => (next || previous).annotationObjectNumber),
    number => Boolean(markOf.get(number)) && layerPresentationFor(doc.layerPresentation, annotationLayerKey(markOf.get(number).id)).locked);
  commands.push(...lineCompanionCommandInputs({ annotations: partMarks }, { pageIndex: sourcePage.sourceIndex, prefix: `${prefix}:part` })
    .map(input => {
      // Under the name the editor knows the mark by.
      const mark = markOf.get(input.payload.annotationObjectNumber);
      return createPdfCommand(!mark ? input : { ...input, targetId: mark.liveStableId || input.targetId,
        payload: { ...input.payload, semanticSourceId: mark.id } });
    }));
  // "Edit as paragraph". The frame command above takes the paragraph's text; its other lines go in the
  // same transaction, and the pre-edit snapshot undoes all of it in one step.
  const paragraphLines = kind === 'text' ? options.paragraphLines || [] : [];
  if ((markupChanges.length || paragraphLines.length) && commands.length) {
    if (markupChanges.length) {
      const marks = await textMarkupChangeCommands(runtime, doc, markupChanges, prefix);
      commands.push(...marks.map(command => {
        const exact = companionPlan ? exactMarkCommandInput(command, companionPlan) : command;
        return exact === command ? command : createPdfCommand(exact);
      }));
    }
    if (paragraphLines.length) commands.push(...await paragraphLineDeletionCommands(runtime, doc, paragraphLines, prefix));
    if (!wholeDocumentInverse) {
      const snapshotResource = await checkpointToPdfSnapshotResource(runtime.engine, { retain: true });
      await runtime.kernel.registerResource(snapshotResource);
      wholeDocumentInverse = createPdfCommand({
        commandId: `${prefix}:inverse-${paragraphLines.length ? 'paragraph' : 'markup'}-snapshot`,
        type: CommandType.DOCUMENT_RESTORE_SNAPSHOT,
        targetId: stableId,
        payload: { resourceHash: snapshotResource.hash },
      });
    }
  }
  if (wholeDocumentInverse) {
    // The snapshot predates every command produced by this gesture, so it is
    // the complete inverse for any accompanying style or geometry change as
    // well. The worker intentionally accepts restore as a one-command atomic
    // transaction.
    inverseCommands.splice(0, inverseCommands.length, wholeDocumentInverse);
  }
  if (!commands.length) {
    log.warn('pdf.edit-no-commands', { kind, stableId, pageId: page?.id, gestureReason: options.gestureReason });
    const error = new Error(`The ${kind} edit did not produce a native PDF change.`);
    error.code = 'transaction-rejected';
    // The last step of a slider often lands on the value the file already has. Nothing went wrong.
    error.noNativeChange = true;
    throw error;
  }
  Object.assign(built, {
    commands, inverseCommands, committedImageResourceHash, committedRichTextDocument, canonicalTextBaseline,
    markupChanges, companionPlan, partMarks, complete: true,
  });
  return built;
}
