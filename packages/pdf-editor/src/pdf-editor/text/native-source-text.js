// The text a single-line text commit replaces, and what it writes, when the editor's text and the native run differ
// only in whitespace. PDF.js can end a logical line before a trailing space or split it at a wide word gap; the
// native run (PDFium) then carries more than the editor showed. The commit (commitLiveSourceEdit) and the inline
// editor's PDFium preview (worker textEditPreview) use these two rules, so the preview writes what the commit writes.

const compact = text => String(text || '').replace(/\s+/g, '').toLowerCase();

/** The commit's source text: the native run when it continues the editor's text, otherwise the editor's text. */
export function nativeSourceText(nativeText, uiText) {
  const ui = String(uiText ?? '');
  const compactUi = compact(ui);
  return compactUi && compact(nativeText).startsWith(compactUi) ? String(nativeText ?? '') : ui;
}

/**
 * The replacement for `uiNextText`: a native suffix the editor never showed (it continues past the editor's text)
 * stays behind the edited text instead of being dropped.
 */
export function textWithPreservedNativeSuffix(nativeText, uiPreviousText, uiNextText) {
  const native = String(nativeText || '');
  const previous = String(uiPreviousText || '');
  const next = String(uiNextText || '');
  const compactNative = compact(native);
  const compactPrevious = compact(previous);
  if (
    !compactPrevious ||
    compactNative === compactPrevious ||
    !compactNative.startsWith(compactPrevious)
  ) return next;
  const compactLength = Array.from(compactPrevious).length;
  let visibleCharacters = 0;
  let boundary = 0;
  for (const character of native) {
    boundary += character.length;
    if (!/\s/u.test(character)) visibleCharacters += 1;
    if (visibleCharacters >= compactLength) break;
  }
  return `${next}${native.slice(boundary)}`;
}

/** What a commit of `uiNextText` writes over `sourceText` (from nativeSourceText). */
export function nativeReplacementText(sourceText, uiPreviousText, uiNextText) {
  return String(uiNextText ?? '') === String(uiPreviousText ?? '')
    ? String(sourceText ?? '')
    : textWithPreservedNativeSuffix(sourceText, uiPreviousText, uiNextText);
}
