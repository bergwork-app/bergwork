/**
 * Palette search: forgiving, no dependencies. Every word of the query must match somewhere; a word matches
 *  - the start of the label or of a label word (best), a substring of the label,
 *  - the location ("Home › Font"), the keywords or the id (lower),
 *  - or its letters in order inside the label ("tbl" → "Insert Table", lowest).
 * Recently used commands rank above equal matches; with an empty query they come first.
 */
const fold = text => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/gu, '');

function subsequence(word, text) {
  let at = 0;
  for (const char of text) { if (char === word[at]) at += 1; if (at === word.length) return true; }
  return false;
}

function labelScore(word, label) {
  if (label === word) return 100;
  if (label.startsWith(word)) return 90;
  if (label.split(/[\s\-/()]+/u).some(part => part.startsWith(word))) return 75;
  if (label.includes(word)) return 60;
  return 0;
}

function wordScore(word, item) {
  const label = item._label;
  const best = Math.max(labelScore(word, label), ...item._aliases.map(alias => labelScore(word, alias) - 3));
  if (best > 0) return best;
  if (item._location.includes(word)) return 40;
  if (item._keywords.includes(word) || item._id.includes(word)) return 35;
  if (word.length >= 2 && subsequence(word, label)) return 15;
  return 0;
}

/** Search `items` ({ label, location, keywords, id }); `recent` is a list of item keys, newest first. Returns the matches, best first. */
export function searchCommands(items, query, { recent = [], limit = 80 } = {}) {
  const words = fold(query).split(/\s+/u).filter(Boolean);
  const recentRank = new Map(recent.map((key, index) => [key, index]));
  const rows = [];
  for (const item of items) {
    const prepared = item._label !== undefined ? item : Object.assign(item, {
      _label: fold(item.label), _aliases: (item.aliases || []).map(fold), _location: fold(item.location), _keywords: fold(item.keywords), _id: fold(item.id),
    });
    let score = 0;
    let ok = true;
    for (const word of words) {
      const part = wordScore(word, prepared);
      if (!part) { ok = false; break; }
      score += part;
    }
    if (!ok) continue;
    // The whole query is the start of the label (or of an alias): "insert table" finds Insert Table, not Insert Table of Figures.
    const phrase = words.join(' ');
    if (words.length > 1 && [prepared._label, ...prepared._aliases].some(label => label === phrase)) score += 60;
    else if (words.length > 1 && [prepared._label, ...prepared._aliases].some(label => label.startsWith(phrase))) score += 20;
    const rank = recentRank.get(item.key ?? item.id);
    if (rank !== undefined) score += words.length ? 12 : 1000 - rank;
    rows.push({ item, score });
  }
  rows.sort((a, b) => b.score - a.score || a.item.label.length - b.item.label.length || a.item.label.localeCompare(b.item.label, 'en'));
  return rows.slice(0, limit).map(row => row.item);
}

/** Recently run palette commands, kept in the browser (newest first, at most 8). Storage failures are ignored. */
export function createRecent(app, storage = typeof localStorage !== 'undefined' ? localStorage : null, max = 8) {
  const name = `fw-office-recent:${app}`;
  const read = () => {
    try { const list = JSON.parse(storage?.getItem(name) || '[]'); return Array.isArray(list) ? list.filter(key => typeof key === 'string') : []; } catch { return []; }
  };
  return {
    list: read,
    push(key) {
      const list = [key, ...read().filter(other => other !== key)].slice(0, max);
      try { storage?.setItem(name, JSON.stringify(list)); } catch { /* private window or blocked storage: no history */ }
      return list;
    },
  };
}
