/**
 * Pure video encoding policy shared by the WebCodecs (Mediabunny) path and
 * the FFmpeg.wasm fallback. No DOM or engine access here so it can be unit
 * tested in Node.
 *
 * The FFmpeg fallback only uses LGPL/BSD encoders: libopenh264 for the
 * H.264 containers, libvpx-vp9 for WebM, libtheora for OGV, the native
 * mpeg4 encoder for AVI and the native gif encoder.
 */

export const VIDEO_QUALITY_LEVELS = ['very-high', 'high', 'medium', 'low', 'very-low'];
export const DEFAULT_VIDEO_QUALITY = 'high';

// Same 0..1 scale Mediabunny uses for its qualitative levels.
const QUALITY_VALUES = {
  'very-low': 0,
  low: 0.25,
  medium: 0.5,
  high: 0.75,
  'very-high': 1,
};

/**
 * Outputs the WebCodecs path can produce. Video codecs are tried in order;
 * audio codecs are the container-appropriate preference list. When the source
 * audio already uses one of them it is copied, otherwise the first one the
 * browser can encode is used (AAC is missing in Firefox and Linux Chrome, so
 * MP4 falls back to Opus and MOV to PCM).
 */
export const WEBCODECS_VIDEO_TARGETS = {
  mp4: { container: 'mp4', videoCodecs: ['avc'], audioCodecs: ['aac', 'opus'] },
  m4v: { container: 'mp4', videoCodecs: ['avc'], audioCodecs: ['aac', 'opus'] },
  mov: { container: 'mov', videoCodecs: ['avc'], audioCodecs: ['aac', 'pcm-s16'] },
  mkv: { container: 'mkv', videoCodecs: ['avc'], audioCodecs: ['aac', 'opus', 'vorbis', 'flac'] },
  webm: { container: 'webm', videoCodecs: ['vp9', 'vp8'], audioCodecs: ['opus', 'vorbis'] },
};

export const H264_OUTPUTS = new Set(['mp4', 'm4v', 'mov', 'mkv']);

export function normalizeVideoQuality(level) {
  return Object.hasOwn(QUALITY_VALUES, level) ? level : DEFAULT_VIDEO_QUALITY;
}

export function videoQualityValue(level) {
  return QUALITY_VALUES[normalizeVideoQuality(level)];
}

function even(value) {
  return Math.max(2, Math.round(value / 2) * 2);
}

/** Parses a resolution option ("1280:720") into its short edge (720). */
export function resolutionShortEdge(resolution) {
  const parts = String(resolution || '').split(':').map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return parts.length ? Math.min(...parts) : 0;
}

/**
 * Output frame size for a source size and resolution option. The option
 * names the short edge ("720p"), so portrait videos stay portrait and the
 * aspect ratio is kept. Dimensions are even, as 4:2:0 encoders require.
 * Returns null when the source size is unknown.
 */
export function targetVideoSize(sourceWidth, sourceHeight, resolution = '') {
  const width = Number(sourceWidth);
  const height = Number(sourceHeight);
  if (!(width > 0) || !(height > 0)) return null;
  const shortEdge = resolutionShortEdge(resolution);
  if (!shortEdge) return { width: even(width), height: even(height) };
  if (width >= height) {
    return { width: even((width * shortEdge) / height), height: even(shortEdge) };
  }
  return { width: even(shortEdge), height: even((height * shortEdge) / width) };
}

/**
 * Bitrate estimate in bits per second. Mirrors Mediabunny's quality model
 * (3 Mbps for 1080p AVC at the reference level, exponential in quality) so
 * both engines produce comparable files for the same setting.
 */
export function estimateVideoBitrate(codec, width, height, level) {
  const pixels = Math.max(1, Number(width) * Number(height));
  const efficiency = { avc: 1, hevc: 0.6, vp9: 0.6, av1: 0.4, vp8: 1.2 }[codec] ?? 1;
  const factor = 0.3 * Math.exp(2.5538 * videoQualityValue(level));
  const bitrate = 3_000_000 * Math.pow(pixels / (1920 * 1080), 0.95) * efficiency * factor;
  return Math.max(100_000, Math.ceil(bitrate / 1000) * 1000);
}

/**
 * FFmpeg scale filter for the selected resolution. With a resolution, the
 * short edge is set and the long edge follows the aspect ratio (rounded to
 * even). Without one, H.264 outputs are only rounded down to even sizes.
 */
export function ffmpegScaleFilter(resolution, { requireEven = false } = {}) {
  const shortEdge = resolutionShortEdge(resolution);
  if (shortEdge) {
    return `scale='if(gte(iw,ih),-2,${shortEdge})':'if(gte(iw,ih),${shortEdge},-2)'`;
  }
  return requireEven ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2' : '';
}

/** Encoder arguments for the FFmpeg fallback of a re-encoded video output. */
export function ffmpegVideoEncoderArgs(format, { quality, width, height } = {}) {
  const level = normalizeVideoQuality(quality);
  const value = videoQualityValue(level);
  if (H264_OUTPUTS.has(format)) {
    const bitrate = estimateVideoBitrate('avc', width || 1280, height || 720, level);
    return [
      '-c:v', 'libopenh264',
      '-b:v', String(bitrate),
      '-maxrate', String(Math.round(bitrate * 1.5)),
      '-pix_fmt', 'yuv420p',
    ];
  }
  if (format === 'webm') {
    // Mediabunny's VP9 quantizer range: 52 (worst) .. 20 (best).
    const crf = Math.round(52 + (20 - 52) * value);
    return ['-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0'];
  }
  if (format === 'ogv') {
    // libtheora -q:v 0..10, higher is better.
    return ['-c:v', 'libtheora', '-q:v', String(Math.round(3 + value * 6))];
  }
  if (format === 'avi') {
    // mpeg4 -q:v 1..31, lower is better.
    return ['-c:v', 'mpeg4', '-q:v', String(Math.round(12 - value * 10))];
  }
  return [];
}

/**
 * Reads the first video stream size from `ffmpeg -i` log output, applying
 * display rotation so the result matches the autorotated output frame.
 */
export function parseFfmpegVideoSize(log) {
  const text = String(log || '');
  const stream = text.match(/Stream #\d+:\d+[^\n]*?: Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  if (!stream) return null;
  let width = Number(stream[1]);
  let height = Number(stream[2]);
  const rotation = text.match(/rotation of (-?\d+(?:\.\d+)?) degrees/) || text.match(/\brotate\s*:\s*(-?\d+)/);
  if (rotation && Math.abs(Math.round(Number(rotation[1]))) % 180 === 90) {
    [width, height] = [height, width];
  }
  return { width, height };
}
