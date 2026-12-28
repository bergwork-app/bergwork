#!/usr/bin/env node
// Checks a take at its clicks: pulls the frame of every press and release out of the MP4 (ffmpeg only) and crops it
// around the target the script aimed at, with the target's box (cyan) and its point (a cross with an open centre, where
// the arrow's tip has to be) drawn in. The capture scripts write the marks next to the take (`.<name>-marks.json`).
//
//   node sites/bergwork/media/pointer-frames.mjs <take.mp4> <marks.json> <out-dir> [--whole]
//
// --whole also keeps the whole frame of every mark.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [mp4, marksFile, out] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
if (!mp4 || !marksFile || !out) throw new Error('usage: pointer-frames.mjs <take.mp4> <marks.json> <out-dir> [--whole]');
const whole = process.argv.includes('--whole');
const { clip, width, marks } = JSON.parse(readFileSync(marksFile, 'utf8'));
const [vw, vh] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', mp4], { encoding: 'utf8' })
  .trim().split(',').map(Number);
const k = (width || vw) / clip.width; // video pixels per CSS pixel
mkdirSync(out, { recursive: true });
const even = (n) => Math.max(0, Math.round(n / 2) * 2);
for (const [index, mark] of marks.entries()) {
  const px = (mark.x - clip.x) * k;
  const py = (mark.y - clip.y) * k;
  const cw = Math.min(vw, even(420 * k / 1.5));
  const ch = Math.min(vh, even(260 * k / 1.5));
  const cx = Math.min(vw - cw, Math.max(0, even(px - cw / 2)));
  const cy = Math.min(vh - ch, Math.max(0, even(py - ch / 2)));
  const t = Math.round(px - cx);
  const u = Math.round(py - cy);
  const draw = [];
  if (mark.box) {
    const bx = Math.round((mark.box.x - clip.x) * k - cx), by = Math.round((mark.box.y - clip.y) * k - cy);
    draw.push(`drawbox=x=${bx}:y=${by}:w=${Math.round(mark.box.width * k)}:h=${Math.round(mark.box.height * k)}:color=0x00e5ff@0.9:t=2`);
  }
  // A cross with a 6 px gap at the target point, so the tip stays visible.
  for (const [x, y, w, h] of [[t - 22, u - 1, 16, 2], [t + 7, u - 1, 16, 2], [t - 1, u - 22, 2, 16], [t - 1, u + 7, 2, 16]]) {
    draw.push(`drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=0xff2d55@0.95:t=fill`);
  }
  const name = `${String(index + 1).padStart(2, '0')}-${mark.name}`;
  const file = path.join(out, `${name}.png`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', mark.video.toFixed(3), '-i', mp4, '-frames:v', '1',
    '-vf', [`crop=${cw}:${ch}:${cx}:${cy}`, ...draw].join(','), file]);
  if (whole) execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', mark.video.toFixed(3), '-i', mp4, '-frames:v', '1', path.join(out, `${name}-whole.png`)]);
  console.log(`${name}: ${mark.video.toFixed(2)} s, target ${Math.round(mark.x)},${Math.round(mark.y)} CSS px`);
}
