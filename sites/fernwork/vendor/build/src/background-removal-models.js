/**
 * The two background-removal models of Image Tools. They are the ones of the
 * image editor (Image Pro and berg:work Image): same files, same sources, same
 * pre/post-processing and same browser cache, so a model downloaded in one of
 * them is not downloaded again in the other.
 *
 * - fast: U²-Netp, served by this site next to Image Pro
 * - best: BiRefNet_lite, from updates.bergwork.app, Hugging Face as a fallback
 *
 * Licences: packages/image-editor/MODEL_LICENSES.md.
 */
import {
  postprocessBiRefNet, postprocessU2Net, preprocessBiRefNet, preprocessU2Net,
} from '../../../../../packages/image-editor/src/core/subject/maskProcessing';
import { SUBJECT_MODELS } from '../../../../../packages/image-editor/src/core/subject/models';

// The ids are part of the cache key the image editor uses.
const CACHE_IDS = { fast: 'u2netp', best: 'birefnet-lite' };

/** `overrides` replaces fields per quality; the browser tests use it to run a tiny model instead. */
export function backgroundModel(quality, overrides = globalThis.FERNWORK_BACKGROUND_MODELS) {
  const spec = SUBJECT_MODELS[quality];
  if (!spec) throw new Error(`Unknown background removal quality: ${quality}`);
  return { ...spec, id: CACHE_IDS[quality], ...overrides?.[quality] };
}

/** RGBA pixels, already resized to the model's square input, to the model's input tensor. */
export function modelInput(model, rgba) {
  const preprocess = model.kind === 'best' ? preprocessBiRefNet : preprocessU2Net;
  return preprocess(rgba, model.inputSize, model.inputSize);
}

/** Model output to one alpha byte per pixel of the model's square input. */
export function modelAlpha(model, output) {
  const postprocess = model.kind === 'best' ? postprocessBiRefNet : postprocessU2Net;
  const { pixels, dynamicRange } = postprocess(output, model.inputSize, model.inputSize);
  if (!(dynamicRange > 1e-6)) { // also NaN
    throw new Error('No foreground was found in this image. Try an image with a more distinct subject.');
  }
  return pixels;
}
