export function uniqueFileName(name, usedNames) {
  const used = usedNames instanceof Set ? usedNames : new Set();
  const normalized = String(name || 'converted.bin');
  const dot = normalized.lastIndexOf('.');
  const base = dot > 0 ? normalized.slice(0, dot) : normalized;
  const ext = dot > 0 ? normalized.slice(dot) : '';
  let candidate = normalized;
  let suffix = 2;
  while (used.has(candidate.toLocaleLowerCase())) {
    candidate = `${base} (${suffix})${ext}`;
    suffix += 1;
  }
  used.add(candidate.toLocaleLowerCase());
  return candidate;
}

export function errorMessage(error, fallback = 'Unknown conversion error') {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error.message === 'string' && error.message.trim()) return error.message;
  return fallback;
}
