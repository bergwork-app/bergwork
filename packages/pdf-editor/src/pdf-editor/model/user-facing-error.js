// @ts-check
import { t as tr } from '../i18n.js';

const TECHNICAL_PDF_ERROR = /\b(?:stable\s*(?:id|binding)?|binding|(?:not|uniquely)\s+bound|page\s*epoch|(?:native|object|page)\s+matrix|object\s+mapping|pdfium|checkpoint|locator|descriptor|handle|transaction)\b/iu;
const USER_RELEVANT_PDF_ERROR = /\b(?:glyph|font|password|encrypted|permission|read[ -]?only|unsupported\s+(?:font|file|image|pdf)|ttf|otf|ttc|xfa)\b/iu;
const PAGE_CHANGED_ERROR = /\b(?:stable\s*(?:id|binding)?|binding|(?:not|uniquely)\s+bound|page\s*epoch|(?:native|object|page)\s+matrix|object\s+mapping)\b/iu;

// Engine reasons the user can act on, said in plain words (PDF-F3). The raw text still goes to the debug log.
const PLAIN_ENGINE_MESSAGES = [
  [/^Delete target could not be (?:uniquely bound|inspected):/iu, () => tr("Couldn't identify the selected object safely. Nothing was deleted. Wait for the page to load, then select the object again.")],
  [/^Delete target page is no longer present/iu, () => tr("The page is no longer in the document. Nothing was deleted.")],
  [/Color-only editing requires/iu, () => tr("This color can't be changed because the object's transparency can't be kept. Change its transparency instead.")],
  [/Base-?14 character styles require/iu, () => tr("This text style isn't available for this font in this PDF. Choose another font or style.")],
  [/Styled text is not encodable|Base-?14 glyph metrics are unavailable/iu, () => tr("Some characters of this text aren't available in this standard font. Choose another font or remove them.")],
  [/Font file registered, but (.+?) could not be applied/iu, match => tr("The font file {v1} can't be used for this text. Choose another font.", { v1: match[1] })],
  [/exceeds the content verification memory limit/iu, () => tr("This PDF is too large for this change. Nothing was changed.")],
  [/cannot be (?:safely edited|edited safely)|native transparency channels/iu, () => tr("This can't be changed without damaging the page. Nothing was changed.")],
  [/(?:detached|reattached|rebuilt) safely/iu, () => tr("This part can't be separated from the rest of the drawing. Nothing was changed.")],
];

/** A chosen file that was moved, deleted or replaced before it was read. '' for any other error. */
export function fileNoLongerThere(error, name = '') {
  return /requested file (?:or directory )?could not be (?:found|read)/iu.test(String(error?.message || error || ''))
    ? tr("{v1} was moved, deleted or replaced meanwhile. Choose it again.", { v1: name ? `“${name}”` : tr("The file") }) : '';
}

function sentence(value, fallback) {
  const text = String(value || fallback || "This PDF action could not be completed.").trim();
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

/**
 * Keeps implementation details out of notifications while retaining the raw
 * error for console/debug capture. Genuine user-actionable reasons remain
 * verbatim (missing glyphs, passwords, unsupported fonts, permissions).
 */
export function userFacingError(error, actionLabel = "This PDF action could not be completed.") {
  const raw = String(error?.message || error || '').trim();
  if (!raw) return tr(sentence(actionLabel));
  const gone = fileNoLongerThere(error);
  if (gone) return gone;
  for (const [pattern, say] of PLAIN_ENGINE_MESSAGES) {
    const match = pattern.exec(raw);
    if (!match) continue;
    globalThis.__fernworkDebugLog?.write?.('warn', 'pdf.user-facing-error-mapped', {
      action: sentence(actionLabel), code: error?.code || '', error: raw,
    });
    return say(match);
  }
  if (USER_RELEVANT_PDF_ERROR.test(raw) && !PAGE_CHANGED_ERROR.test(raw)) return tr(raw);
  if (!TECHNICAL_PDF_ERROR.test(raw)) return tr(raw);

  console.warn('[PDF action details]', {
    action: sentence(actionLabel),
    code: error?.code || '',
    message: raw,
    details: error?.details || null,
  });
  globalThis.__fernworkDebugLog?.write?.('warn', 'pdf.user-facing-error-mapped', {
    action: sentence(actionLabel),
    code: error?.code || '',
    error: raw,
  });
  if (PAGE_CHANGED_ERROR.test(raw)) {
    return tr("Couldn't change this object because the page changed. Select it again and retry.");
  }
  return tr(sentence(actionLabel));
}

export function refreshableBindingError(error) {
  if (error?.bindingRefreshAttempted === true) return false;
  const text = String(error?.message || error || '');
  return PAGE_CHANGED_ERROR.test(text) || [
    'binding-not-found',
    'binding-ambiguous',
    'stale-page-epoch',
  ].includes(String(error?.code || ''));
}
