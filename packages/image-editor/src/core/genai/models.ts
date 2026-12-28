import type { ModelHost, ResolvedModel } from '../../platform/hosts/types';

/** Largest picture the local AI takes; covers phone photos of 4032 × 3024 and 4080 × 3072. The texts name it as 13 megapixels. */
export const AI_MAX_PIXELS = 13_000_000;

export type GenAiModelId = 'realesrgan-x2plus' | 'realesrgan-x4plus';

export interface GenAiModelSpec {
  readonly id: GenAiModelId;
  readonly byteLength: number;
  readonly sha256: string;
  readonly urls: readonly string[];
  readonly license: 'BSD-3-Clause';
  readonly scale: 2 | 4;
}

const ESRGAN_REVISION = '766bac4b35aaeefe85a065ece8ee2f827b1314d8';

/**
 * Real-ESRGAN ONNX exports. See THIRD_PARTY_NOTICES.md for the provider's licence statement and
 * artifacts/genai.md for provenance and training-data notes.
 */
export const GENAI_MODELS: Readonly<Record<GenAiModelId, GenAiModelSpec>> = {
  'realesrgan-x2plus': {
    id: 'realesrgan-x2plus', byteLength: 67_156_218,
    sha256: '35d016524a6eb7e9a99f192cfa81b6cf1f80fdf8f1b51605d77f0763f5ccba7f',
    urls: [`https://huggingface.co/fernandotonon/QtMeshEditor-realesrgan-onnx/resolve/${ESRGAN_REVISION}/RealESRGAN_x2plus.onnx`],
    license: 'BSD-3-Clause', scale: 2,
  },
  'realesrgan-x4plus': {
    id: 'realesrgan-x4plus', byteLength: 67_132_609,
    sha256: 'c999e5e3365a23cda6d627c407005076c160f420d6b122a0ef7c9d4210aee96a',
    urls: [`https://huggingface.co/fernandotonon/QtMeshEditor-realesrgan-onnx/resolve/${ESRGAN_REVISION}/RealESRGAN_x4plus.onnx`],
    license: 'BSD-3-Clause', scale: 4,
  },
};

/** Cache-only lookup. Omitting the URL and setting userInitiated=false makes a network request impossible by contract. */
export function cachedGenAiModel(host: ModelHost, id: GenAiModelId): Promise<ResolvedModel | null> {
  const spec = GENAI_MODELS[id];
  return host.resolveModel({ id: spec.id, sha256: spec.sha256, byteLength: spec.byteLength, userInitiated: false });
}

/** The sole remote-resolution entry point; call directly from the Download button. */
export async function downloadGenAiModel(host: ModelHost, id: GenAiModelId,
  progress?: (loaded: number, total: number | null) => void, signal?: AbortSignal): Promise<ResolvedModel> {
  const spec = GENAI_MODELS[id];
  const value = await host.resolveModel({ id: spec.id, sha256: spec.sha256, byteLength: spec.byteLength,
    urls: spec.urls, userInitiated: true }, progress, signal);
  if (!value) throw new Error('The model is not cached and this host did not allow downloading it.');
  return value;
}
