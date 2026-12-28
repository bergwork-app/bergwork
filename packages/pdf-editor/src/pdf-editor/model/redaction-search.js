// Find and redact looks at everything a reader sees on a page. The page text does not have comments, stamps and form fields.

// Fields have their own search (model/form-fields.js); a popup shows the text of its comment, a link the text of the page.
const NOT_SEARCHED = ['widget', 'popup', 'link', 'redact'];
const KINDS = { text: 'note', freetext: 'text box', square: 'shape', circle: 'shape', stamp: 'stamp', fileattachment: 'attached file' };

/**
 * PDF.js annotations of one page that `holds` accepts: { found: [{ annotation, kind, text }], unread }. `unread`: how many stamps tell no
 * text of their own; what they show is a picture. `skip(annotation)`: found elsewhere already. A `reply` has the place of its comment: it is
 * deleted (replyRemovalPlan), not marked, or the comment and the text under it went as well.
 */
export function annotationsHolding(annotations, holds, skip = () => false) {
  const found = [];
  let unread = 0;
  for (const annotation of annotations || []) {
    const subtype = String(annotation?.subtype || '').toLowerCase();
    if (NOT_SEARCHED.includes(subtype) || skip(annotation)) continue;
    const texts = [annotation.contentsObj?.str, annotation.textContent?.join(' '), annotation.titleObj?.str, annotation.richText].map(text => String(text || '').trim()).filter(Boolean);
    const text = texts.find(holds);
    const [left, bottom, right, top] = annotation.rect || [];
    if (text && right - left > 0.5 && top - bottom > 0.5) found.push({ annotation, kind: annotation.reply ? 'reply' : KINDS[subtype] || 'drawing', text });
    else if (text || (subtype === 'stamp' && annotation.hasAppearance !== false)) unread += 1;
  }
  return { found, unread };
}

const pages = indexes => `${indexes.length === 1 ? 'Page' : 'Pages'} ${indexes.map(index => index + 1).join(', ')}`;

/** What the search could not look at, one sentence each. Page numbers start at 0 in `notSearched`. */
export function notSearchedSentences({ withoutText = [], fields = [], stamps = [], comments = false } = {}) {
  return [
    withoutText.length && `${pages(withoutText)} ${withoutText.length === 1 ? 'has' : 'have'} no text to search. If ${withoutText.length === 1 ? 'it is a scan' : 'they are scans'}, run Make searchable first, or mark the place by hand.`,
    fields.length && `${pages(fields)}: the form fields could not be read. Look at them yourself.`,
    stamps.length && `${pages(stamps)}: a stamp is a picture and was not searched. Look at it yourself.`,
    comments && 'The comments could not be read. Look at them yourself.',
  ].filter(Boolean);
}
