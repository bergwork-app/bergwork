import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const { TARGET, FULL, GITHUB_OUTPUT } = process.env;
const ref = /^[a-f0-9]{40}$/.test(TARGET) ? TARGET : 'refs/remotes/origin/' + TARGET;
if (ref !== TARGET) git('check-ref-format', ref);
const sha = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
const branches = git('for-each-ref', '--format=%(refname)', '--contains', sha,
  'refs/remotes/origin/main', 'refs/remotes/origin/ci/*');
if (!branches) throw Error('Target must belong to main or a reviewed ci branch');
if (git('rev-parse', 'HEAD') !== sha) git('checkout', '--detach', sha);
const base = git('merge-base', 'origin/main', sha);
const parent = git('rev-list', '--parents', '-1', sha).split(' ')[1];
const from = base === sha ? parent : base;
const changed = from ? git('diff', '--name-only', from, sha).split('\n') : [];
const all = FULL === 'true' || !from;
const touches = re => all || changed.some(file => re.test(file));
const jobs = [];
function add(kind, count = 1, extra = {}) {
  for (let i = 1; i <= count; i++) jobs.push({ name: kind + '-' + i, kind, shard: i + '/' + count, ...extra });
}

const harness = touches(/^(scripts\/ci\/|\.github\/workflows\/tests\.yml)/);
const shared = touches(/^(package(-lock)?\.json|packages\/(ui-bergwork|hardware-profile|web-kit|test-tempo)\/)/);
const image = shared || changed.some(file => ['apps/bergwork-image/', 'packages/image-editor/'].some(dir => file.startsWith(dir)));
const projects = shared || touches(/^apps\/bergwork-projects\//);
const site = shared || image || touches(/^(sites\/|apps\/bergwork-pdf\/|packages\/(pdf-editor|office-editor|ocr-tesseract)\/)/);
if (site || harness || touches(/^packages\/desktop-release\//)) add('packages');
if (image) {
  add('image-unit');
  add('image', 2);
  if (all) { add('image-firefox', 3); add('image-webkit', 5); }
}
if (projects) { add('projects-unit', 2); add('projects', 4, { all }); }
else add('projects-critical');
for (const app of ['pdf', 'image', 'projects']) {
  if ((harness && app === 'pdf') || touches(/^(crates\/|Cargo\.|packages\/host-tauri\/)/) || changed.some(f => f.startsWith('apps/bergwork-' + app + '/src-tauri/')))
    add('rust-' + app);
}
// The full suite includes the critical tests. Preserve the one-worker sets in both modes.
if (all) {
  add('site-unit');
  add('site', 10);
  add('serial', 4);
} else {
  add('critical', 2);
  add('critical-serial');
  if (site) {
    const lines = execFileSync(process.execPath, ['sites/fernwork/scripts/test-affected.mjs',
      '--json', '--head', sha, '--base', from], { encoding: 'utf8' }).trim().split('\n');
    const { specs, single, units, warnings, notRun } = JSON.parse(lines.pop());
    console.log({ warnings, notRun });
    if (units.length) add('site-unit', 1, { units });
    const files = [...new Set([...specs, ...single.map(([file]) => file)])];
    if (files.length) add('affected', Math.min(4, files.length), { files });
  }
}
console.log(sha, from, jobs.map(job => job.name));
appendFileSync(GITHUB_OUTPUT, 'sha=' + sha + '\njobs=' + JSON.stringify(jobs) + '\n');
