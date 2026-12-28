/**
 * WebCodecs video conversion through the vendored Mediabunny bundle
 * (MPL-2.0, tools/vendor/mediabunny). Used for re-encoded MP4/MOV/M4V/MKV
 * (H.264) and WebM (VP9/VP8) outputs. Anything this path cannot do returns
 * a `fallback` result so the caller can use FFmpeg.wasm instead.
 */

import {
  WEBCODECS_VIDEO_TARGETS,
  normalizeVideoQuality,
  targetVideoSize,
} from './video-encoding.js';

const MEDIABUNNY_URL = new URL('../../vendor/mediabunny/mediabunny.js', import.meta.url).href;

let mediabunnyPromise = null;

/** Cheap synchronous gate: is there any chance the WebCodecs path applies? */
export function webCodecsVideoCandidate(format, { audioOnly = false, streamCopy = false } = {}) {
  return !audioOnly
    && !streamCopy
    && Object.hasOwn(WEBCODECS_VIDEO_TARGETS, format)
    && typeof globalThis.VideoEncoder === 'function'
    && typeof globalThis.VideoDecoder === 'function';
}

export function loadMediabunny() {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import(MEDIABUNNY_URL).catch((error) => {
      mediabunnyPromise = null;
      throw error;
    });
  }
  return mediabunnyPromise;
}

function createOutputFormat(mb, container) {
  if (container === 'mov') return new mb.MovOutputFormat({ fastStart: 'in-memory' });
  if (container === 'mkv') return new mb.MkvOutputFormat();
  if (container === 'webm') return new mb.WebMOutputFormat();
  return new mb.Mp4OutputFormat({ fastStart: 'in-memory' });
}

function fallback(reason, detail = '') {
  return { fallback: true, reason, detail };
}

function describeDiscarded(discardedTracks) {
  return discardedTracks
    .map((entry) => `${entry.track?.type || 'track'}: ${entry.reason}`)
    .join(', ');
}

/**
 * Converts one file. Resolves to `{ buffer, audioCodec, videoCodec }` on
 * success or `{ fallback: true, reason }` when FFmpeg should take over:
 * unsupported input container, undecodable source codec, no WebCodecs
 * encoder for the output size, or any encoder/decoder failure. Throws only
 * for cancellation.
 *
 * @param {File} file
 * @param {object} options
 * @param {string} options.format  output key (mp4, mov, m4v, mkv, webm)
 * @param {string} [options.resolution]  "1280:720" style option, '' = original
 * @param {string} [options.quality]  qualitative level (very-low..very-high)
 * @param {string|number} [options.fps]
 * @param {boolean} [options.stripAudio]
 * @param {{start:number,end:number}|null} [options.trim]
 * @param {(progress:number)=>void} [options.onProgress]
 * @param {{ cancelled: boolean, throwIfCancelled(): void, onCancel(fn: () => unknown): void }} job
 */
export async function convertVideoWithWebCodecs(file, options, job) {
  try {
    return await convertOrFallback(file, options, job);
  } catch (error) {
    job.throwIfCancelled();
    if (error?.name === 'ConversionCanceledError' || error?.name === 'AbortError') throw error;
    return fallback('error', String(error?.message || error));
  }
}

async function convertOrFallback(file, options, job) {
  const target = WEBCODECS_VIDEO_TARGETS[options.format];
  if (!target) return fallback('unsupported-output');

  let mb;
  try {
    mb = await loadMediabunny();
  } catch (error) {
    return fallback('library-unavailable', String(error?.message || error));
  }
  job.throwIfCancelled();

  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = options.stripAudio ? null : await input.getPrimaryAudioTrack();
    if (!videoTrack) return fallback('no-video-track');
    if (!(await videoTrack.canDecode())) return fallback('undecodable-video', String(await videoTrack.getCodec()));
    job.throwIfCancelled();

    const quality = new mb.Quality(normalizeVideoQuality(options.quality));
    const displayWidth = await videoTrack.getDisplayWidth();
    const displayHeight = await videoTrack.getDisplayHeight();
    const size = targetVideoSize(displayWidth, displayHeight, options.resolution);
    if (!size) return fallback('unknown-video-size');
    const frameRate = Number(options.fps) > 0 ? Number(options.fps) : undefined;

    // Up-front encoder check at the real output size and quality.
    const videoCodec = await mb.getFirstEncodableVideoCodec(target.videoCodecs, {
      width: size.width,
      height: size.height,
      quality,
      ...(frameRate ? { frameRate } : {}),
    });
    if (!videoCodec) return fallback('no-video-encoder', `${target.videoCodecs.join('/')} ${size.width}x${size.height}`);
    job.throwIfCancelled();

    const resize = size.width !== displayWidth || size.height !== displayHeight;

    // Audio codec attempts, best first. The source codec is kept (copied) when
    // the container takes it, unless the container prefers a codec this
    // browser can encode (e.g. Opus source -> AAC for MP4 where AAC exists).
    // If copying turns out impossible (trim/timestamp constraints) and the
    // source codec is not encodable, the next attempt re-encodes.
    let audioAttempts = [null];
    if (audioTrack) {
      const sourceAudioCodec = await audioTrack.getCodec();
      const audioParams = {
        numberOfChannels: await audioTrack.getNumberOfChannels(),
        sampleRate: await audioTrack.getSampleRate(),
      };
      const preferred = target.audioCodecs;
      // Mediabunny resamples to 48 kHz stereo when an encoder rejects the
      // source layout (e.g. Opus at 44.1 kHz), so accept that as encodable.
      const encodable = await mb.getFirstEncodableAudioCodec(preferred, audioParams)
        ?? await mb.getFirstEncodableAudioCodec(preferred, { numberOfChannels: 2, sampleRate: 48000 });
      const sourceRank = preferred.indexOf(sourceAudioCodec);
      const keepSource = sourceRank >= 0 && (encodable === null || sourceRank <= preferred.indexOf(encodable));
      audioAttempts = [...new Set([keepSource ? sourceAudioCodec : null, encodable].filter(Boolean))];
      if (!audioAttempts.length) return fallback('no-audio-encoder', preferred.join('/'));
      if (!keepSource && !(await audioTrack.canDecode())) return fallback('undecodable-audio', String(sourceAudioCodec));
    }

    let conversion = null;
    let bufferTarget = null;
    let audioCodec = null;
    let rejected = '';
    for (const attemptCodec of audioAttempts) {
      job.throwIfCancelled();
      const attemptTarget = new mb.BufferTarget();
      const attempt = await mb.Conversion.init({
        input,
        output: new mb.Output({ format: createOutputFormat(mb, target.container), target: attemptTarget }),
        tracks: 'primary',
        showWarnings: false,
        // Allow a tiny shift so audio with priming packets before the trim
        // point (common for AAC) can still be copied into Matroska.
        copy: { shiftTolerance: 0.1 },
        ...(options.trim ? { trim: { start: options.trim.start, end: options.trim.end } } : {}),
        video: {
          codec: videoCodec,
          quality,
          forceTranscode: true,
          ...(resize ? { width: size.width, height: size.height, fit: 'fill' } : {}),
          ...(frameRate ? { frameRate } : {}),
        },
        audio: attemptCodec ? { codec: attemptCodec } : { discard: true },
      });
      const unexpectedDiscards = attempt.discardedTracks.filter((entry) => entry.reason !== 'discarded_by_user');
      if (attempt.isValid && !unexpectedDiscards.length) {
        conversion = attempt;
        bufferTarget = attemptTarget;
        audioCodec = attemptCodec;
        break;
      }
      rejected = describeDiscarded(unexpectedDiscards);
      await attempt.cancel().catch(() => {});
    }
    if (!conversion || !bufferTarget) return fallback('tracks-discarded', rejected);

    job.onCancel(() => conversion.cancel());
    job.throwIfCancelled();
    if (options.onProgress) conversion.onProgress = (progress) => options.onProgress(progress);
    await conversion.execute();
    job.throwIfCancelled();
    if (!bufferTarget.buffer) return fallback('empty-output');
    return {
      buffer: bufferTarget.buffer,
      videoCodec,
      audioCodec: options.stripAudio ? null : audioCodec,
    };
  } finally {
    input.dispose();
  }
}
