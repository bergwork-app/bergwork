import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_VIDEO_QUALITY,
  WEBCODECS_VIDEO_TARGETS,
  estimateVideoBitrate,
  ffmpegScaleFilter,
  ffmpegVideoEncoderArgs,
  normalizeVideoQuality,
  parseFfmpegVideoSize,
  targetVideoSize,
} from '../../../tools/js/converters/video-encoding.js';

test('resolution options set the short edge and keep the aspect ratio with even sizes', () => {
  assert.deepEqual(targetVideoSize(1920, 1080, '1280:720'), { width: 1280, height: 720 });
  assert.deepEqual(targetVideoSize(1080, 1920, '1280:720'), { width: 720, height: 1280 });
  assert.deepEqual(targetVideoSize(321, 179, '1280:720'), { width: 1292, height: 720 });
  assert.deepEqual(targetVideoSize(321, 179, ''), { width: 322, height: 180 });
  assert.equal(targetVideoSize(0, 0, ''), null);
});

test('quality levels map to monotonic bitrates that scale with frame size', () => {
  const levels = ['very-low', 'low', 'medium', 'high', 'very-high'];
  const rates = levels.map((level) => estimateVideoBitrate('avc', 1920, 1080, level));
  assert.deepEqual([...rates].sort((a, b) => a - b), rates);
  assert.ok(rates[3] > 5_000_000 && rates[3] < 7_000_000, `1080p high ≈ 6 Mbps, got ${rates[3]}`);
  assert.ok(estimateVideoBitrate('avc', 1280, 720, 'high') < rates[3]);
  assert.equal(normalizeVideoQuality('bogus'), DEFAULT_VIDEO_QUALITY);
});

test('FFmpeg fallback only uses LGPL/BSD video encoders with explicit rate control', () => {
  for (const format of ['mp4', 'mov', 'm4v', 'mkv']) {
    const args = ffmpegVideoEncoderArgs(format, { quality: 'high', width: 1280, height: 720 });
    assert.equal(args[args.indexOf('-c:v') + 1], 'libopenh264');
    assert.ok(Number(args[args.indexOf('-b:v') + 1]) > 0);
    assert.ok(!args.includes('-crf'), 'openh264 has no CRF mode');
  }
  assert.deepEqual(ffmpegVideoEncoderArgs('webm', { quality: 'high' }), ['-c:v', 'libvpx-vp9', '-crf', '28', '-b:v', '0']);
  assert.deepEqual(ffmpegVideoEncoderArgs('ogv', { quality: 'high' }), ['-c:v', 'libtheora', '-q:v', '8']);
  assert.deepEqual(ffmpegVideoEncoderArgs('avi', { quality: 'high' }), ['-c:v', 'mpeg4', '-q:v', '5']);
  const everything = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'ogv', 'avi']
    .flatMap((format) => ffmpegVideoEncoderArgs(format, { quality: 'very-high' }))
    .join(' ');
  assert.doesNotMatch(everything, /x264|x265/);
});

test('WebCodecs targets never ask for proprietary encoders beyond H.264/VP8/VP9', () => {
  for (const target of Object.values(WEBCODECS_VIDEO_TARGETS)) {
    for (const codec of target.videoCodecs) assert.ok(['avc', 'vp9', 'vp8'].includes(codec));
  }
  assert.deepEqual(WEBCODECS_VIDEO_TARGETS.mp4.audioCodecs, ['aac', 'opus']);
});

test('scale filters keep portrait videos portrait and H.264 sizes even', () => {
  assert.equal(ffmpegScaleFilter('1280:720'), "scale='if(gte(iw,ih),-2,720)':'if(gte(iw,ih),720,-2)'");
  assert.equal(ffmpegScaleFilter('', { requireEven: true }), 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
  assert.equal(ffmpegScaleFilter(''), '');
});

test('reads the source frame size from ffmpeg stream info, honouring rotation', () => {
  const log = '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 64x64 [SAR 1:1 DAR 1:1], 14 kb/s, 10 fps';
  assert.deepEqual(parseFfmpegVideoSize(log), { width: 64, height: 64 });
  const rotated = [
    '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, bt709), 1920x1080, 17000 kb/s, 30 fps',
    '      displaymatrix: rotation of -90.00 degrees',
  ].join('\n');
  assert.deepEqual(parseFfmpegVideoSize(rotated), { width: 1080, height: 1920 });
  assert.equal(parseFfmpegVideoSize('  Stream #0:0: Audio: aac, 44100 Hz'), null);
});
