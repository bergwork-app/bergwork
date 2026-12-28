export function normalizeMarkdownAssetPath(value) {
  const raw = String(value || '').trim();
  if (!raw || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(raw)) return '';
  const withoutSuffix = raw.split(/[?#]/, 1)[0].replace(/\\/g, '/').replace(/^\.\//, '');
  try { return decodeURIComponent(withoutSuffix).toLowerCase(); }
  catch { return withoutSuffix.toLowerCase(); }
}

export function findMarkdownAsset(source, files) {
  const wanted = normalizeMarkdownAssetPath(source);
  if (!wanted) return null;
  const basename = wanted.split('/').pop();
  return (files || []).find((file) => {
    const relative = String(file.webkitRelativePath || file.name || '').replace(/\\/g, '/').toLowerCase();
    return relative === wanted || relative.endsWith(`/${wanted}`) || String(file.name || '').toLowerCase() === basename;
  }) || null;
}
