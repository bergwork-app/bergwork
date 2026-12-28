// Opt-in, Windows-host A/B audit. Runs the existing first-drag Playwright cases
// against the old and candidate servers in alternating order. No PDFs, browser
// traces, or private paths are checked in. Usage is documented in the round audit.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import net from 'node:net';
import path from 'node:path';

const candidateRoot = process.cwd();
const baselineRoot = process.env.FERNWORK_AB_BASE_ROOT || '';
// One identical dev-server implementation serves each checkout's CWD.
const serverScriptPath = path.join(candidateRoot, 'serve.py');
const serverScriptSha256 = createHash('sha256').update(readFileSync(serverScriptPath)).digest('hex');
const performanceSpecPath = path.join(candidateRoot, 'test/e2e/pdf-drag-composition-performance.spec.ts');
const performanceSpecLines = readFileSync(performanceSpecPath, 'utf8').split(/\r?\n/);
const allowedTimingLines = new Set(performanceSpecLines.flatMap((line, index) =>
  /expect\.soft\((?:result|report)\.(?:coldFrameP95Ms|frameP95Ms)\)\.toBeLessThanOrEqual\(20\)/u.test(line)
    ? [index + 1] : []));
const baselineEquivalenceLines = new Set(performanceSpecLines.flatMap((line, index) =>
  /expect\.soft\(report\.(?:selectedMemberCount|paintedMemberCount|movedMemberCount)\)\.toBe\(50\)/u.test(line)
    ? [index + 1] : []));
const plan = process.env.FERNWORK_PLAN_PDF || '';
const bounds = process.env.FERNWORK_PLAN_IMAGE_BOUNDS || '';
const floorBytes = 1536 * 1024 * 1024;
const expectedBuilds = {
  base: { ui: 'ba614a47955aab289d15449ef3e3d5f67633f702d7cca52630258c9d2cfd3d8d',
    worker: 'def9d2ec204cde664bb58fc4502e91e7f7ebcf36744d6926b9835e926bfdbc41' },
  candidate: { ui: '032ece07b6a4bb9f83e1095acc665c246514693140a29536347abe5a87784d89',
    worker: '898718839374d4f157698cf4cf44ffa2c9fcf4c1e4924af919d1cc911361adbd' },
};
const targetPairs = 5;
const maxPairs = 8;
const memoryWaitMs = 180_000;
// The four cases declare 180 + 120 + 300 + 300 seconds; leave one minute for
// startup and cleanup, then stop only this block's owned Playwright tree.
const blockTimeoutMs = (180 + 120 + 300 + 300 + 60) * 1000;
const cases = [
  ['text-over-raster', 'text-over-raster.json'],
  ['multi-50-comments', 'multi-50-comments.json'],
  ['plan-dpr1', 'cad-plan.json'],
  ['plan-dpr2', 'cad-plan-dpr2.json'],
];
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outRoot = path.resolve('test/artifacts/drag-performance-ab', stamp);
const allRuns = [];
const servers = [];

if (!plan || !existsSync(plan)) throw new Error('Set FERNWORK_PLAN_PDF to a private site plan.');
if (bounds.split(',').length !== 4 || bounds.split(',').some(value => !Number.isFinite(Number(value)))) {
  throw new Error('Set FERNWORK_PLAN_IMAGE_BOUNDS to the four pinned viewport numbers.');
}
if (!baselineRoot || !existsSync(path.join(baselineRoot, 'serve.py'))) {
  throw new Error('Set FERNWORK_AB_BASE_ROOT to the baseline worktree containing serve.py.');
}
mkdirSync(outRoot, { recursive: true });

function persist(status, extra = {}) {
  writeFileSync(path.join(outRoot, 'summary.json'), JSON.stringify({
    status, runDate: new Date().toISOString(), targetPairs, maxPairs,
    floorBytes, memoryWaitMs, blockTimeoutMs, expectedBuilds,
    serverScriptPath, serverScriptSha256,
    baselineRoot, candidateRoot, planBasename: path.basename(plan), bounds,
    runs: allRuns, ...extra,
  }, null, 2) + '\n');
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForHttp(url) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* Server is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Server did not become ready at ' + url);
}

async function startServer(root, label) {
  const port = await freePort();
  const reportDir = path.join(outRoot, 'server-reports-' + label);
  mkdirSync(reportDir, { recursive: true });
  const child = spawn(process.platform === 'win32' ? 'python' : 'python3',
    [serverScriptPath, String(port)], {
      cwd: root, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, FERNWORK_REPORT_DIR: reportDir },
    });
  servers.push(child);
  const url = 'http://127.0.0.1:' + port;
  await waitForHttp(url);
  return { child, url, port, assetRoot: root, reportDir,
    serverScriptPath, serverScriptSha256 };
}

async function waitForMemory(deadline) {
  while (freemem() < floorBytes && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 15_000));
  }
  return freemem();
}

function classifyPlaywrightResults(reportPath, exitCode, label) {
  if (!existsSync(reportPath)) return { valid: false, reason: 'missing-playwright-json', errors: [] };
  let report;
  try { report = JSON.parse(readFileSync(reportPath, 'utf8')); }
  catch (error) { return { valid: false, reason: 'invalid-playwright-json', errors: [String(error)] }; }
  const specs = [];
  const visit = suite => {
    specs.push(...(suite.specs || []));
    for (const child of suite.suites || []) visit(child);
  };
  for (const suite of report.suites || []) visit(suite);
  const errors = [];
  for (const spec of specs) for (const test of spec.tests || []) {
    for (const result of test.results || []) for (const error of result.errors || []) {
      // Playwright JSON can retain terminal colors around the expected value.
      // Normalize presentation only; keep the exact source-line allowlist.
      const message = String(error.message || '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '');
      const stackLine = message.match(/pdf-drag-composition-performance\.spec\.ts:(\d+):\d+/u);
      const lines = [error.location?.line, result.errorLocation?.line, stackLine?.[1]]
        .map(Number).filter(Number.isFinite);
      const line = lines.find(value => allowedTimingLines.has(value)) || lines[0] || null;
      const timingOnly = lines.some(value => allowedTimingLines.has(value)) &&
        /Expected:\s*<=\s*20\b/u.test(message);
      const baselineEquivalenceOnly = label === 'base' && spec.title.startsWith('50 imported comments:') &&
        lines.some(value => baselineEquivalenceLines.has(value)) &&
        /Expected:\s*50\b/u.test(message);
      errors.push({ title: spec.title, line, timingOnly, baselineEquivalenceOnly,
        message: message.slice(0, 500) });
    }
  }
  const globalErrors = report.errors || [];
  const unexpected = Number(report.stats?.unexpected || 0);
  const valid = globalErrors.length === 0 &&
    (exitCode === 0 ? unexpected === 0 : unexpected > 0 && errors.length > 0 &&
      errors.every(error => error.timingOnly || error.baselineEquivalenceOnly));
  return { valid, reason: valid ? '' : 'non-timing-playwright-failure',
    unexpected, globalErrors: globalErrors.map(error => String(error.message || error).slice(0, 500)), errors };
}

async function runBlock(label, round, server) {
  const name = label + '-round-' + String(round).padStart(2, '0');
  const artifactDir = path.join(outRoot, name);
  const reportDir = path.resolve('test/artifacts/drag-composition-performance', 'ab-' + stamp + '-' + name);
  mkdirSync(artifactDir, { recursive: true });
  // Playwright clears --output at startup. Keep the log outside that directory.
  const logPath = path.join(outRoot, name + '.log');
  const playwrightJsonPath = path.join(outRoot, name + '.playwright.json');
  const log = createWriteStream(logPath);
  const memoryBeforeLaunch = freemem();
  const env = {
    ...process.env,
    FERNWORK_DRAG_COMPOSITION_PERF: '1',
    FERNWORK_PLAN_PDF: plan,
    FERNWORK_PLAN_IMAGE_BOUNDS: bounds,
    FERNWORK_DRAG_PERF_LABEL: path.basename(reportDir),
    FERNWORK_DRAG_PERF_CPU_PROFILE: '0',
    FERNWORK_DRAG_PERF_TRACE: '0',
    PW_BASE_URL: server.url,
    PW_PORT: String(server.port),
    PW_CHANNEL: process.env.PW_CHANNEL || 'msedge',
    PLAYWRIGHT_JSON_OUTPUT_FILE: playwrightJsonPath,
  };
  const args = [
    'node_modules/@playwright/test/cli.js', 'test',
    'test/e2e/pdf-drag-composition-performance.spec.ts',
    '--project=chromium', '--workers=1', '--reporter=line,json',
    '--grep', 'text over raster|50 imported comments|CAD plan: rAF|dual tile-slot',
    '--output=' + artifactDir,
  ];
  let timedOut = false;
  let minimumFreeBytes = memoryBeforeLaunch;
  let memorySampleCount = 1;
  const sampleMemory = () => {
    minimumFreeBytes = Math.min(minimumFreeBytes, freemem());
    memorySampleCount += 1;
  };
  const memoryTimer = setInterval(sampleMemory, 500);
  let exitCode;
  try {
    exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: candidateRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === 'win32' && Number.isSafeInteger(child.pid)) {
          // Only terminate the process tree spawned for this one Playwright block.
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore' });
        } else child.kill('SIGKILL');
      }, blockTimeoutMs);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => { clearTimeout(timer); resolve(code); });
    });
  } finally {
    clearInterval(memoryTimer);
    sampleMemory();
  }
  await new Promise(resolve => log.end(resolve));
  const playwrightOutcome = classifyPlaywrightResults(playwrightJsonPath, exitCode, label);
  const results = {};
  for (const [caseName, filename] of cases) {
    const file = path.join(reportDir, filename);
    if (!existsSync(file)) {
      results[caseName] = { valid: false, reason: 'missing-report' };
      continue;
    }
    try {
      const report = JSON.parse(readFileSync(file, 'utf8'));
      const freeBytes = Number(report.machineMemory?.before?.freeBytes);
      const build = report.build?.sha256 || null;
      const exactBuild = build?.ui === expectedBuilds[label].ui &&
        build?.worker === expectedBuilds[label].worker;
      const previewKind = report.preview?.previewKind || null;
      const functionalFailures = [];
      if (report.renderPostsDuringMove !== 0) functionalFailures.push('per-move-composition-rpc');
      if (report.harnessInvalidity) functionalFailures.push('invalid-gesture-harness');
      if (caseName === 'multi-50-comments') {
        if (report.selectedMemberCount !== 50 || report.paintedMemberCount !== 50 ||
            report.movedMemberCount !== 50) functionalFailures.push('fewer-than-50-live-painted-moving-comments');
      } else if (label === 'candidate') {
        if (report.hasCompositionAPI !== true || !['raster', 'outline'].includes(previewKind) ||
            report.coldStopReason === 'timeout') functionalFailures.push('composition-not-ready');
        if (previewKind === 'outline' && !report.preview?.reason) {
          functionalFailures.push('outline-without-reason');
        }
        if (previewKind === 'raster') {
          const rawBytes = report.preview?.timing?.rawBytes;
          const retainedAndTransfer = report.totalRetainedAndTransferBytes;
          if (report.overlayDuringMove !== true || typeof report.overlayDisplay !== 'string' ||
              report.overlayDisplay === 'none') functionalFailures.push('raster-overlay-not-visible');
          if (typeof rawBytes !== 'number' || !Number.isFinite(rawBytes) || rawBytes < 0 ||
              rawBytes > 48 * 1024 * 1024 ||
              typeof retainedAndTransfer !== 'number' || !Number.isFinite(retainedAndTransfer) ||
              retainedAndTransfer < 0 || retainedAndTransfer > 48 * 1024 * 1024) {
            functionalFailures.push('preview-memory-budget');
          }
        }
      }
      // The opt-in spec writes each report before its absolute cold-frame
      // soft assertions, so a completed block may exit 1 and still supply a
      // valid relative A/B sample. Missing required timings never count.
      const requiredTiming = [report.firstMovedFrameMs, report.frameP95Ms, report.releaseHandlerMs,
        report.releaseToJointSwitchOrFullSharpMs].every(value =>
        typeof value === 'number' && Number.isFinite(value) && value >= 0);
      const baselineNonEquivalent = label === 'base' && caseName === 'multi-50-comments' &&
        functionalFailures.includes('fewer-than-50-live-painted-moving-comments');
      const valid = playwrightOutcome.valid && !timedOut && minimumFreeBytes >= floorBytes &&
        Number.isFinite(freeBytes) && freeBytes >= floorBytes && exactBuild &&
        report.readyStatus === 'ready' && report.sourceAndDestinationVisible === true &&
        Number(report.observedVisualMovePx) > 5 && requiredTiming &&
        functionalFailures.length === 0;
      results[caseName] = {
        valid, reason: valid ? '' : minimumFreeBytes < floorBytes ? 'block-below-1.5-GiB-floor'
          : timedOut ? 'playwright-block-timed-out'
          : !playwrightOutcome.valid ? playwrightOutcome.reason
          : freeBytes < floorBytes ? 'below-1.5-GiB-floor'
          : !exactBuild ? 'unexpected-served-build'
          : baselineNonEquivalent ? 'baseline-non-equivalent'
          : functionalFailures.length ? 'functional-gate-failed'
          : !requiredTiming ? 'missing-required-timing' : 'incomplete-or-invalid-gesture',
        functionalFailures, freeBytes, blockMinFreeBytes: minimumFreeBytes,
        blockMemorySampleCount: memorySampleCount, build,
        firstMovedFrameMs: report.firstMovedFrameMs,
        coldFrameCount: report.coldFrameCount,
        coldFrameP95Ms: report.coldFrameP95Ms,
        coldFrameMaxMs: report.coldFrameMaxMs,
        warmP95Ms: report.frameP95Ms,
        pointerupMs: report.releaseHandlerMs,
        releaseToSharpMs: report.releaseToJointSwitchOrFullSharpMs,
        longTaskCount: report.gestureLongTaskCount,
        longTaskTotalMs: report.gestureLongTaskTotalMs,
        longTaskMaxMs: report.gestureLongTaskMaxMs,
        selectedMemberCount: report.selectedMemberCount ?? null,
        paintedMemberCount: report.paintedMemberCount ?? null,
        movedMemberCount: report.movedMemberCount ?? null,
        preview: report.preview?.previewKind || null,
        previewReason: report.preview?.reason || '',
        report: path.relative(candidateRoot, file),
      };
    } catch (error) {
      results[caseName] = { valid: false, reason: 'report-parse-error', error: String(error) };
    }
  }
  const run = { round, label, exitCode, timedOut, memoryBeforeLaunch,
    minimumFreeBytes, memorySampleCount, playwrightOutcome, results,
    playwrightJson: path.relative(candidateRoot, playwrightJsonPath),
    log: path.relative(candidateRoot, logPath) };
  allRuns.push(run);
  persist('running');
  process.stdout.write(JSON.stringify({
    round, label, memoryBeforeLaunch, exitCode,
    valid: Object.fromEntries(Object.entries(results).map(([key, value]) => [key, value.valid])),
  }) + '\n');
  return run;
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1] : null;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function pairedResults() {
  const result = {};
  for (const [caseName] of cases) {
    const pairs = [];
    for (let round = 1; round <= maxPairs; round += 1) {
      const base = allRuns.find(run => run.round === round && run.label === 'base')?.results?.[caseName];
      const candidate = allRuns.find(run => run.round === round && run.label === 'candidate')?.results?.[caseName];
      if (base?.valid && candidate?.valid) pairs.push({ round, base, candidate });
    }
    result[caseName] = pairs;
  }
  return result;
}

function statistics(pairs) {
  const metrics = ['firstMovedFrameMs', 'warmP95Ms', 'pointerupMs',
    'releaseToSharpMs', 'longTaskTotalMs', 'longTaskMaxMs', 'coldFrameP95Ms',
    'coldFrameMaxMs', 'coldFrameCount'];
  const sides = {};
  for (const side of ['base', 'candidate']) {
    sides[side] = {};
    for (const metric of metrics) {
      const values = pairs.map(pair => pair[side][metric])
        .filter(value => typeof value === 'number' && Number.isFinite(value));
      sides[side][metric] = {
        count: values.length, median: median(values), p95: percentile(values, 0.95),
        max: values.length ? Math.max(...values) : null, raw: values,
      };
    }
    const memory = pairs.map(pair => pair[side].freeBytes / (1024 * 1024));
    sides[side].freeMiB = { min: memory.length ? Math.min(...memory) : null,
      median: median(memory) };
  }
  const gates = {};
  for (const metric of ['firstMovedFrameMs', 'warmP95Ms', 'pointerupMs', 'releaseToSharpMs']) {
    const base = sides.base[metric];
    const candidate = sides.candidate[metric];
    gates[metric] = Object.fromEntries(['median', 'p95'].map(stat => {
      if (pairs.length < targetPairs || base.count < targetPairs ||
          candidate.count < targetPairs || base[stat] === null || candidate[stat] === null) {
        return [stat, { base: base[stat], candidate: candidate[stat],
          allowance: null, pass: null, reason: 'fewer-than-five-valid-metric-pairs' }];
      }
      const allowance = base[stat] + Math.max(base[stat] * 0.1, 5);
      return [stat, { base: base[stat], candidate: candidate[stat],
        allowance, pass: candidate[stat] <= allowance }];
    }));
  }
  return { count: pairs.length, rounds: pairs.map(pair => pair.round), sides, gates,
    p95Interpretation: 'With five paired runs the across-run p95 is the maximum. Per-gesture cold-frame p95 with fewer than 20 frames is also near-max; use first-moved-frame repeats and stated maxima.' };
}

let status = 'resource-blocked';
try {
  // One total three-minute admission window: later blocks fail fast if host
  // RAM falls below the floor. Per-block renewal would cherry-pick recovery
  // periods and could turn eight rounds into hours of waiting.
  const deadline = Date.now() + memoryWaitMs;
  const initialFree = await waitForMemory(deadline);
  if (initialFree < floorBytes) {
    persist(status, { reason: 'host-remained-below-1.5-GiB-floor', initialFree });
    process.stderr.write('Resource block: free RAM remained below 1.5 GiB; no browser run started.\n');
    process.exitCode = 2;
  } else {
    const base = await startServer(baselineRoot, 'base');
    const candidate = await startServer(candidateRoot, 'candidate');
    for (let round = 1; round <= maxPairs; round += 1) {
      const order = round % 2 ? [['base', base], ['candidate', candidate]]
        : [['candidate', candidate], ['base', base]];
      for (const [label, server] of order) {
        const free = await waitForMemory(deadline);
        if (free < floorBytes) {
          persist('resource-blocked', { reason: 'host-dropped-below-1.5-GiB-floor',
            round, label, freeBytes: free });
          process.stderr.write('Resource block: free RAM below 1.5 GiB before next block.\n');
          process.exitCode = 2;
          status = 'resource-blocked';
          break;
        }
        const run = await runBlock(label, round, server);
        if (run.minimumFreeBytes < floorBytes) {
          status = 'resource-blocked';
          persist(status, { reason: 'block-dropped-below-1.5-GiB-floor', round, label,
            minimumFreeBytes: run.minimumFreeBytes });
          process.stderr.write('A/B stopped because free RAM fell below 1.5 GiB during a Playwright block.\n');
          process.exitCode = 2;
          break;
        }
        if (run.timedOut) {
          status = 'incomplete-block-timeout';
          persist(status, { reason: 'playwright-block-watchdog', round, label });
          process.stderr.write('A/B stopped after one Playwright block watchdog timeout.\n');
          process.exitCode = 2;
          break;
        }
        if (!run.playwrightOutcome.valid) {
          status = 'playwright-functional-or-harness-failure';
          persist(status, { round, label, playwrightOutcome: run.playwrightOutcome });
          process.stderr.write('A/B stopped after a Playwright failure outside the declared 20 ms cold/warm timing assertions.\n');
          process.exitCode = 1;
          break;
        }
        const failedFunctionalCases = Object.entries(run.results)
          .filter(([, result]) => result.reason === 'functional-gate-failed')
          .map(([caseName, result]) => ({ caseName, failures: result.functionalFailures }));
        if (failedFunctionalCases.length) {
          status = 'functional-gate-failed';
          persist(status, { round, label, failedFunctionalCases });
          process.stderr.write('A/B stopped after a functional gesture/composition gate failure.\n');
          process.exitCode = 1;
          break;
        }
      }
      if (process.exitCode === 1 || process.exitCode === 2) break;
      const pairs = pairedResults();
      if (cases.every(([name]) => pairs[name].length >= targetPairs)) {
        status = 'enough-valid-pairs-pending-gates';
        break;
      }
    }
    const pairs = pairedResults();
    const stats = Object.fromEntries(cases.map(([name]) => [name, statistics(pairs[name])]));
    if (status === 'enough-valid-pairs-pending-gates') {
      const decisions = Object.values(stats).flatMap(entry => Object.values(entry.gates)
        .flatMap(metric => Object.values(metric).map(gate => gate.pass)));
      status = decisions.some(decision => decision === null) ? 'insufficient-metrics'
        : decisions.every(Boolean) ? 'parity-within-threshold' : 'measured-regression';
      process.exitCode = status === 'parity-within-threshold' ? 0 : status === 'measured-regression' ? 1 : 2;
    } else if (status !== 'functional-gate-failed' &&
        status !== 'playwright-functional-or-harness-failure' && process.exitCode !== 2) {
      const memoryRejected = allRuns.some(run => run.minimumFreeBytes < floorBytes || Object.values(run.results)
        .some(result => result.reason === 'below-1.5-GiB-floor' ||
          result.reason === 'block-below-1.5-GiB-floor'));
      const baselineNonEquivalent = allRuns.some(run => run.label === 'base' &&
        run.results?.['multi-50-comments']?.reason === 'baseline-non-equivalent');
      status = memoryRejected ? 'resource-blocked'
        : baselineNonEquivalent ? 'baseline-non-equivalent' : 'insufficient-valid-pairs';
      process.exitCode = 2;
    }
    persist(status, { statistics: stats });
    process.stdout.write('A/B report: ' + path.join(outRoot, 'summary.json') + '\n');
  }
} catch (error) {
  persist('runner-error', { error: String(error) });
  process.stderr.write('A/B runner error: ' + String(error) + '\n');
  process.exitCode = 2;
} finally {
  for (const server of servers) server.kill();
}
