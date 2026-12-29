import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { CRITICAL_GREP } from '../../sites/fernwork/test/support/critical-plan.mjs';

const { kind, name, shard, files, units, all, serial } = JSON.parse(process.env.PART);
const site = 'sites/fernwork', image = 'packages/image-editor', projects = 'apps/bergwork-projects';
const report = resolve('browser.json');
const stats = { name, failed: [], known: [], local: [] };
const env = { ...process.env, TZ: 'Europe/Berlin', CI_REPORT: report, CARGO_PROFILE_TEST_DEBUG: '0' };
function run(cwd, command, ...args) {
  console.log('::group::' + cwd + ' ' + command + ' ' + args[0]);
  const p = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  const log = stripVTControlCharacters((p.stdout || '') + (p.stderr || ''));
  console.log(log, '\n::endgroup::');
  if (p.status !== 0) {
    const titles = log.split('\n').filter(line => /^\s*(?:FAIL\s|× |✖ |test .* \.\.\. FAILED|[^ ]+\.test\.mjs › )/.test(line));
    if (args.includes('playwright') && existsSync(report) && JSON.parse(readFileSync(report)).failed.length) return false;
    stats.failed.push(...(titles.length ? titles.map(line => line.trim()) : [[cwd, command, ...args.slice(0, 3)].join(' ')]));
    if (p.error) console.error(p.error);
  }
  return p.status === 0;
}
const ci = cwd => run(cwd, 'npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund');
const npm = (cwd, ...tasks) => tasks.forEach(task => run(cwd, 'npm', 'run', task));
function browser(cwd, browsers, ...args) {
  if (!run(cwd, 'npx', '--no-install', 'playwright', 'install', '--with-deps', ...browsers)) return;
  const minutes = ['site', 'serial'].includes(kind) ? 68 : 29;
  run(cwd, 'npx', '--no-install', 'playwright', 'test', '--trace=off', '--retries=1', '--global-timeout=' + minutes * 60000,
    '--shard=' + shard, '--reporter=dot,' + resolve('scripts/ci/report.mjs'), ...args);
  if (!existsSync(report)) return stats.failed.push('No browser report');
  const data = JSON.parse(readFileSync(report));
  Object.assign(stats, { ...data, failed: [...stats.failed, ...data.failed] });
}
function check() {
  if (kind.startsWith('rust-')) {
    if (!run('.', 'sudo', 'apt-get', 'update') || !run('.', 'sudo', 'apt-get', 'install', '-y',
      'libwebkit2gtk-4.1-dev', 'libayatana-appindicator3-dev', 'librsvg2-dev', 'libxdo-dev')) return;
    const cwd = kind === 'rust-pdf' ? '.' : 'apps/bergwork-' + kind.slice(5) + '/src-tauri';
    // PDF embeds its built frontend even in a debug test build (no devUrl).
    if (kind === 'rust-pdf' && (!ci('.') || !run('apps/bergwork-pdf', 'node', 'scripts/build-frontend.mjs'))) return;
    if (kind === 'rust-projects') {
      if (!run(projects, 'node', 'scripts/fetch-pdfium.mjs', 'linux')) return;
      env.BERGWORK_PDFIUM = resolve(cwd, 'pdfium/linux');
    }
    run(cwd, 'cargo', 'test', '--workspace', '--locked');
    return;
  }
  if (!ci('.')) return;
  if (kind.startsWith('projects')) {
    if (!ci(projects)) return;
    if (kind === 'projects-unit') {
      if (name === 'projects-unit-1') {
        run(projects, 'npx', '--no-install', 'tsc', '--noEmit');
        run(projects, 'node', '--test', 'scripts/*.test.mjs');
        npm(projects, 'test:ui-sources');
      }
      run(projects, 'npx', '--no-install', 'vitest', 'run', '--shard=' + shard);
    } else {
      if (all) env.BUERO_TAG = '1';
      browser(projects, ['chromium'], '--workers=2', ...(kind === 'projects-critical' ? ['--grep', '@critical'] : []));
    }
    return;
  }
  if (!ci(image)) return;
  if (kind === 'image-unit') {
    const python = resolve('ci-python');
    if (!run('.', 'python3', '-m', 'pip', 'install', '--only-binary=:all:', '--target', python, 'Pillow==11.3.0')) return;
    env.PYTHONPATH = python;
    for (const cwd of [image, 'apps/bergwork-image']) npm(cwd, 'typecheck', 'test:unit');
  } else if (kind.startsWith('image')) {
    const engine = kind.split('-')[1] ?? 'chromium';
    if (engine !== 'chromium') env.E2E_ALL_BROWSERS = '1';
    browser(image, [engine], '--workers=2', '--project=' + engine);
    if (name === 'image-1') stats.local.push('image/performance.spec.ts (perf-gpu)');
  } else if (kind === 'packages') {
    run('.', 'node', '--test', 'scripts/ci/report.test.mjs');
    npm('.', 'check:boundaries', 'check:ui', 'hardware:quirks:check', 'test:release');
    npm(site, 'prepare:shared', 'typecheck');
    run('apps/bergwork-pdf', 'node', '--test', 'tests/unit/*.test.mjs');
    npm('packages/ui-bergwork', 'typecheck', 'test');
    for (const pkg of ['hardware-profile', 'office-editor', 'pdf-editor', 'test-tempo']) npm('packages/' + pkg, 'test');
  }
  if (kind.startsWith('image') || (kind === 'packages' && !units)) return;
  siteChecks();
}
function siteChecks() {
  if (!run('.', 'bash', 'scripts/ci/pdf-tools.sh')) return;
  if (!run(site, 'node', 'test/fixtures/fetch-mandatory-pdf-corpus.mjs')) return;
  const escaped = file => file.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
  if (units || kind === 'site-unit') {
    npm(site, 'prepare:shared', 'fixtures');
    run(site, 'node', 'scripts/test-known.mjs', ...(units?.map(f => relative(site, f)) ?? ['test/unit/**/*.test.mjs']));
  } else if (files) {
    const list = resolve('affected.txt');
    writeFileSync(list, files.join('\n') + '\n');
    // The critical pass owns the critical cases even if the diff selects their file.
    // The iPhone form test launches WebKit from inside the Chromium project.
    const phone = files.some(entry => entry.split(' › ')[0] === 'pdf-mobile-form-filling.spec.ts');
    browser(site, phone ? ['chromium', 'webkit'] : ['chromium'], '--workers=3',
      '--project=chromium', '--grep-invert', '@weekly|@critical', '--pass-with-no-tests',
      '--test-list=' + list);
  } else {
    const critical = kind.startsWith('critical');
    // A single serial pass covers the selected files and the critical cases without duplicates.
    const grep = [...CRITICAL_GREP];
    if (serial?.length) grep[1] = [grep[1], ...serial.map(test => escaped(test.replaceAll(' › ', ' ')))].join('|');
    env.PW_SPEC_SET = kind.endsWith('serial') ? 'serial' : 'parallel';
    browser(site, critical ? ['chromium'] : ['chromium', 'webkit'],
      '--workers=' + (env.PW_SPEC_SET === 'serial' ? 1 : 3), ...(critical ? ['--project=chromium', ...grep] : []));
  }
}
check();
writeFileSync('part.json', JSON.stringify(stats));
if (stats.failed.length) process.exitCode = 1;
