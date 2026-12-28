export function fontFamilyIdentityKey(value) {
  return String(value || '')
    .replace(/^[A-Z]{6}\+/u, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    // PDFium exposes an embedded PostScript BaseFont name while the catalog
    // persists the typographic family. A terminal Regular is the same real
    // face; Bold/Italic/Oblique remain identity-bearing and are never erased.
    .replace(/regular$/u, '');
}

export function fontFamilyIdentityListsMatch(left = [], right = []) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
    left.every((value, index) => {
      const leftKey = fontFamilyIdentityKey(value);
      return Boolean(leftKey) && leftKey === fontFamilyIdentityKey(right[index]);
    });
}
