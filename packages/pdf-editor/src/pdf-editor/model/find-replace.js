import { findQueryInText } from '../text/text-query.js';
import { createRichTextDocument, replaceRichText } from './rich-text-document.js';
import { CommandType, createPdfCommand } from './commands.js';
import { textFramePreviewCommandFor } from './source-edit-commands.js';

export const DOES_NOT_FIT = 'The replacement does not fit here.';
export const SPLIT_TEXT = 'The match spans separate pieces of text.';

// Ranges refer to the unmodified UTF-16 string, never the folded text or a string already changed by another hit.
export function occurrences(target, query, options) {
  const { text, richTextDocument } = target;
  let previous = -1;
  const hits = [];
  for (const range of findQueryInText(text, query, { ...options, flagPartial: true })) {
    const { start, end } = range;
    if (start < previous) continue;
    previous = end;
    const mixed = richTextDocument?.runs?.some(run => run.start > start && run.start < end);
    const reason = target.reason || (range.partial ? 'Only part of a ligature or letter matches.'
      : mixed ? 'The match has more than one text style.' : '');
    hits.push({ target, start, end, reason, id: target.key + '-' + start, text: text.slice(start, end),
      context: text.slice(Math.max(0, start - 22), end + 22), pageIndex: target.pageIndex, pageId: target.pageId });
  }
  return hits;
}

export function changedText(target, hits, replacement) {
  let text = target.text;
  let rich = target.richTextDocument && createRichTextDocument(target.richTextDocument);
  if (rich && rich.text !== text) throw new Error('The text and its formatting no longer agree.');
  const space = char => char === ' ' || char === '\u00a0';
  for (const { start, end, reason, text: matched } of [...hits].sort((a, b) => b.start - a.start)) {
    if (reason || text.slice(start, end) !== matched) throw new Error(reason || 'The text changed. Find it again.');
    // Consume a space only where removing this occurrence would join two existing spaces.
    const to = !replacement && space(text[start - 1]) && space(text[end]) ? end + 1 : end;
    if (rich) {
      const style = rich.runs.find(run => run.start <= start && start < run.end)?.style;
      rich = replaceRichText(rich, { start, end: to }, replacement, style);
    }
    text = text.slice(0, start) + replacement + text.slice(to);
  }
  return { text, ...(rich ? { richTextDocument: { version: 1, ...rich } } : {}) };
}

export function replacementGroups(hits, replacement) {
  const left = [], groups = new Map();
  for (const hit of hits) {
    if (hit.reason || hit.text === replacement) {
      left.push({ ...hit, reason: hit.reason || 'Already identical.' });
      continue;
    }
    if (!groups.has(hit.target)) groups.set(hit.target, []);
    groups.get(hit.target).push(hit);
  }
  const changes = [];
  for (const [target, group] of groups) {
    try {
      changes.push({ target, hits: group, next: changedText(target, group, replacement) });
    } catch (error) {
      left.push(...group.map(hit => ({ ...hit, reason: error.message })));
    }
  }
  return { changes, left };
}

// Use the inline editor's command, including its baseline, block layout, font provenance and natural width.
export function replacementCommand({ target, next }, commandId) {
  const { item, object, sourceId, pageIndex } = target;
  const identity = { commandId, targetId: object.stableId };
  if (!next.text.trim()) return createPdfCommand({ ...identity, type: CommandType.OBJECT_DELETE,
    payload: { pageIndex, semanticSourceId: sourceId, semanticText: true, sourceText: target.text,
      sourceX: item.sourceX, sourceY: item.sourceY, sourceW: item.sourceW, sourceH: item.sourceH } });
  const previous = { ...item, text: target.text, currentText: target.text };
  const block = object.block;
  const nextEdit = { ...previous, ...next, currentText: next.text,
    ...(block ? { inlineSize: block.width, blockSize: block.height, lineHeight: block.lineHeight,
      textAlign: block.align, verticalAlign: block.verticalAlign, textOverflow: block.overflow } : {}) };
  const { type, payload } = textFramePreviewCommandFor({ previous, nextEdit }, object);
  if (payload.text !== next.text) throw new Error(SPLIT_TEXT);
  return createPdfCommand({ ...identity, type, payload: { ...payload, pageIndex, semanticSourceId: sourceId } });
}

// A failed batch has no published changes. Bisect only rejected transactions on the private session.
// A failure after a write invalidates the whole trial. The caller must discard that session.
export async function tryReplacementGroups(changes, write, signal, progress) {
  const done = [], left = [];
  const attempt = async batch => {
    signal.throwIfAborted();
    try {
      await write(batch);
      done.push(...batch);
    } catch (error) {
      signal.throwIfAborted();
      if (!error.rejected) throw error;
      if (batch.length > 1) {
        const middle = Math.floor(batch.length / 2);
        await attempt(batch.slice(0, middle));
        await attempt(batch.slice(middle));
        return;
      }
      left.push(...batch[0].hits.map(hit => ({ ...hit, reason: error.message })));
    }
    progress(done.reduce((sum, group) => sum + group.hits.length, 0) + left.length);
    signal.throwIfAborted();
  };
  for (let i = 0; i < changes.length; i += 32) await attempt(changes.slice(i, i + 32));
  return { done, left };
}

// Refresh geometry and live object identities after Replace. Keep only the original, still pending occurrences.
export function remainingMatches(previous, replaced, fresh) {
  const pending = new Set(previous.filter(hit => hit !== replaced).map(hit => hit.id));
  const owner = replaced.target.key;
  return fresh.filter(hit => {
    if (hit.target?.key !== owner) return pending.has(hit.id);
    // Deletion can also consume one space. Measure the actual shift instead of assuming the replacement length.
    const delta = hit.target.text.length - replaced.target.text.length;
    const start = hit.end <= replaced.start ? hit.start : hit.start - delta;
    return (hit.end <= replaced.start || start >= replaced.end) && pending.has(owner + '-' + start);
  });
}
