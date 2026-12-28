// Regex Tester: runs the pattern off the main thread, so catastrophic backtracking ((a+)+$ on "aaaa…b") cannot freeze
// the page. The page terminates this worker when a run takes longer than its limit (text-tools.js, regexRunner).
import { executeRegex } from './text-tools-core.js';

self.addEventListener('message', (event) => {
  const { id, pattern, text, flags, replacement, limit } = event.data;
  try {
    const result = executeRegex(pattern, text, flags, { replacement, limit });
    self.postMessage({
      id,
      result: {
        truncated: result.truncated,
        replacement: result.replacement,
        extracted: result.extracted,
        matches: result.matches.map(match => ({ index: match.index, 0: match[0], length: match.length, captures: match.slice(1), groups: match.groups ? { ...match.groups } : undefined })),
      },
    });
  } catch (error) {
    self.postMessage({ id, error: error?.message || 'Invalid pattern' });
  }
});
