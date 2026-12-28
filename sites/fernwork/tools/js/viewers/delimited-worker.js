import { parseDelimitedBytes } from './delimited-data.js';

self.addEventListener('message', (event) => {
  const { id, buffer, preferredDelimiter } = event.data;
  try {
    self.postMessage({ id, result: parseDelimitedBytes(buffer, preferredDelimiter) });
  } catch (error) {
    self.postMessage({ id, error: error?.message || 'Could not parse delimited file' });
  }
});
