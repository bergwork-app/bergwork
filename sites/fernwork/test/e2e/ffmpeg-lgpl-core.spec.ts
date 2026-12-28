import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Smoke test for the self-built LGPL ffmpeg.wasm core in vendor/ffmpeg-lgpl/
// (see scripts/build-ffmpeg-lgpl.sh). Loads it with the real
// @ffmpeg/ffmpeg@0.12.10 wrapper — exactly like tools/js/converters.js does —
// and runs the argument shapes Fernwork uses. Inputs are generated inside the
// core via the lavfi device, so no fixtures are needed.

const WRAPPER_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm';
const CORE_DIR = fileURLToPath(new URL('../../vendor/ffmpeg-lgpl/', import.meta.url));

type Job = { name: string; args: string[]; output: string; expect: string[] };

const JOBS: Job[] = [
  // Inputs (lavfi + libopenh264 encode)
  {
    name: 'make input.mp4 (lavfi → libopenh264 + aac)',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libopenh264', '-b:v', '1M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'input.mp4'],
    output: 'input.mp4', expect: ['Video: h264', 'Audio: aac'],
  },
  {
    name: 'make input.wav (lavfi sine)',
    args: ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '2', 'input.wav'],
    output: 'input.wav', expect: ['Audio: pcm_s16le'],
  },
  // Video
  { name: 'mp4(h264) → mp4 libopenh264 -b:v 2M',
    args: ['-i', 'input.mp4', '-c:v', 'libopenh264', '-b:v', '2M', '-y', 'out-h264.mp4'],
    output: 'out-h264.mp4', expect: ['Video: h264', 'Audio: aac'] },
  { name: 'mp4 → mkv libopenh264 + scale + -r',
    args: ['-i', 'input.mp4', '-vf', 'scale=160:-2', '-r', '10', '-c:v', 'libopenh264', '-b:v', '800k', '-y', 'out-h264.mkv'],
    output: 'out-h264.mkv', expect: ['Video: h264', '160x120'] },
  { name: 'mp4 → webm (default libvpx-vp9 + libopus, -crf)',
    args: ['-i', 'input.mp4', '-crf', '35', '-y', 'out.webm'],
    output: 'out.webm', expect: ['Video: vp9', 'Audio: opus'] },
  { name: 'mp4 → webm libvpx (vp8)',
    args: ['-i', 'input.mp4', '-c:v', 'libvpx', '-b:v', '500k', '-an', '-y', 'out-vp8.webm'],
    output: 'out-vp8.webm', expect: ['Video: vp8'] },
  { name: 'mp4 → ogv (libtheora + libvorbis)',
    args: ['-i', 'input.mp4', '-y', 'out.ogv'],
    output: 'out.ogv', expect: ['Video: theora', 'Audio: vorbis'] },
  { name: 'mp4 → avi (default encoders)',
    args: ['-i', 'input.mp4', '-y', 'out.avi'],
    output: 'out.avi', expect: ['Video: mpeg4', 'Audio: mp3'] },
  { name: 'mp4 → gif (scale, fps, -loop 0)',
    args: ['-i', 'input.mp4', '-vf', 'scale=160:-1,fps=10', '-loop', '0', '-y', 'out.gif'],
    output: 'out.gif', expect: ['Video: gif'] },
  { name: 'mp4 → gif (palettegen/paletteuse)',
    args: ['-i', 'input.mp4', '-vf', 'fps=10,scale=160:-1,split[a][b];[a]palettegen[p];[b][p]paletteuse', '-loop', '0', '-y', 'out-pal.gif'],
    output: 'out-pal.gif', expect: ['Video: gif'] },
  { name: 'trim + -c copy remux',
    args: ['-ss', '0.5', '-i', 'input.mp4', '-t', '1', '-c', 'copy', '-y', 'out-copy.mov'],
    output: 'out-copy.mov', expect: ['Video: h264', 'Audio: aac'] },
  { name: 'mp4 → mp3 (-vn, libmp3lame)',
    args: ['-i', 'input.mp4', '-vn', '-b:a', '128k', '-y', 'out-from-video.mp3'],
    output: 'out-from-video.mp3', expect: ['Audio: mp3'] },
  // Audio
  { name: 'wav → mp3 (libmp3lame)', args: ['-i', 'input.wav', '-b:a', '192k', '-y', 'out.mp3'],
    output: 'out.mp3', expect: ['Audio: mp3'] },
  { name: 'wav → ogg (libvorbis)', args: ['-i', 'input.wav', '-b:a', '128k', '-y', 'out.ogg'],
    output: 'out.ogg', expect: ['Audio: vorbis'] },
  { name: 'wav → opus (libopus)', args: ['-i', 'input.wav', '-b:a', '96k', '-y', 'out.opus'],
    output: 'out.opus', expect: ['Audio: opus'] },
  { name: 'wav → webm audio (libopus)', args: ['-i', 'input.wav', '-y', 'out-audio.webm'],
    output: 'out-audio.webm', expect: ['Audio: opus'] },
  { name: 'wav → m4a (aac)', args: ['-i', 'input.wav', '-c:a', 'aac', '-b:a', '128k', '-y', 'out.m4a'],
    output: 'out.m4a', expect: ['Audio: aac'] },
  { name: 'wav → flac', args: ['-i', 'input.wav', '-c:a', 'flac', '-y', 'out.flac'],
    output: 'out.flac', expect: ['Audio: flac'] },
  { name: 'wav → alac', args: ['-i', 'input.wav', '-c:a', 'alac', '-y', 'out-alac.m4a'],
    output: 'out-alac.m4a', expect: ['Audio: alac'] },
  { name: 'wav → ac3', args: ['-i', 'input.wav', '-c:a', 'ac3', '-b:a', '192k', '-y', 'out.ac3'],
    output: 'out.ac3', expect: ['Audio: ac3'] },
  { name: 'wav → aiff', args: ['-i', 'input.wav', '-c:a', 'pcm_s16be', '-y', 'out.aiff'],
    output: 'out.aiff', expect: ['Audio: pcm_s16be'] },
  { name: 'wav → mp3 -af loudnorm + -ar/-ac', args: ['-i', 'input.wav', '-ar', '44100', '-ac', '1', '-af', 'loudnorm', '-y', 'out-loudnorm.mp3'],
    output: 'out-loudnorm.mp3', expect: ['Audio: mp3', '44100 Hz', 'mono'] },
];

test.describe('LGPL ffmpeg.wasm core (vendor/ffmpeg-lgpl)', () => {
  test.skip(!existsSync(`${CORE_DIR}ffmpeg-core.wasm`), 'vendor/ffmpeg-lgpl/ffmpeg-core.wasm not built');

  test('loads with @ffmpeg/ffmpeg 0.12.10 and runs Fernwork conversions', async ({ page }) => {
    test.setTimeout(10 * 60_000);
    page.on('console', (msg) => { if (msg.text().startsWith('[ffmpeg-lgpl]')) console.log(msg.text()); });
    await page.goto('/');

    const report = await page.evaluate(async ({ wrapperBase, jobs }) => {
      const { FFmpeg } = await import(`${wrapperBase}/index.js`);
      const workerSource = `import ${JSON.stringify(`${wrapperBase}/worker.js`)};`;
      const classWorkerURL = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
      const ffmpeg = new FFmpeg();
      let log: string[] = [];
      ffmpeg.on('log', ({ message }: { message: string }) => log.push(message));
      await ffmpeg.load({
        classWorkerURL,
        coreURL: new URL('/vendor/ffmpeg-lgpl/ffmpeg-core.js', location.href).href,
        wasmURL: new URL('/vendor/ffmpeg-lgpl/ffmpeg-core.wasm', location.href).href,
      });

      log = [];
      await ffmpeg.exec(['-hide_banner', '-version']);
      const version = log.join('\n');

      const results: Array<Record<string, any>> = [];
      for (const job of jobs) {
        log = [];
        const started = performance.now();
        // Per-exec timeout (ms) so a crashed/hung job fails instead of hanging the test.
        const code = await ffmpeg.exec(job.args, 120_000);
        const ms = Math.round(performance.now() - started);
        const encodeLog = log.join('\n');
        let size = 0;
        try { size = (await ffmpeg.readFile(job.output)).length; } catch {}
        // Probe the result by decoding it completely.
        log = [];
        const probeCode = size ? await ffmpeg.exec(['-hide_banner', '-i', job.output, '-f', 'null', '-'], 120_000) : -1;
        const probeLog = log.join('\n');
        console.log(`[ffmpeg-lgpl] ${code} ${ms}ms ${job.name}`);
        results.push({ name: job.name, code, probeCode, size, ms, probeLog, encodeTail: encodeLog.slice(-1500) });
      }
      ffmpeg.terminate();
      return { version, results };
    }, { wrapperBase: WRAPPER_BASE, jobs: JOBS });

    expect(report.version).toContain('configuration:');
    expect(report.version).not.toMatch(/--enable-(gpl|nonfree)|libx26[45]/);
    expect(report.version).toContain('--enable-libopenh264');

    for (const [i, r] of report.results.entries()) {
      const job = JOBS[i];
      console.log(`${r.code === 0 && r.probeCode === 0 ? 'ok  ' : 'FAIL'} ${job.name} — ${r.size} B, ${r.ms} ms`);
      expect.soft(r.code, `${job.name}: exit code\n${r.encodeTail}`).toBe(0);
      expect.soft(r.size, `${job.name}: output size`).toBeGreaterThan(0);
      expect.soft(r.probeCode, `${job.name}: decode exit code\n${r.probeLog}`).toBe(0);
      for (const needle of job.expect) {
        expect.soft(r.probeLog, `${job.name}: probe should mention "${needle}"`).toContain(needle);
      }
    }
  });
});
