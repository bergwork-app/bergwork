/**
 * Encodes AVIF and JPEG XL off the page (image-codecs.js sends the pixels): {id, format, width, height, data, quality}
 * -> {id, bytes} | {id, error}. The page cancels an encode by terminating this worker.
 */
import { encodeAvif, encodeJxl } from './image-codecs.js';

self.onmessage = async (event) => {
  const { id, format, width, height, data, quality } = event.data;
  try {
    const imageData = { data: new Uint8ClampedArray(data), width, height };
    const blob = await (format === 'avif' ? encodeAvif : encodeJxl)(imageData, quality);
    const bytes = await blob.arrayBuffer();
    self.postMessage({ id, bytes }, [bytes]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
