import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join, relative } from 'node:path';
import { NICHT_GEMESSEN } from '../../../../packages/test-tempo/liste.mjs';
import { UNGEEICHT } from '../../../../packages/test-tempo/tempo.mjs';
import { loadKnownFailures, summarizeKnown, testNameFromTitlePath } from '../support/known-failures.mjs';

// Test history (docs/testing/STRATEGY.md): every Playwright run appends one JSON line per test result to
// ~/Workspace/fw-test-history/runs/<month>/<run>.jsonl (FW_TEST_HISTORY_DIR; FW_TEST_HISTORY=off switches it off), with
// a header line naming the machine, commit, worktree and kind of run (FW_TEST_KIND: agent, affected, critical, weekly
// …). scripts/test-history.mjs reads it: wobble rate, duration, "was it ever red on main". At the end the reporter says
// which red tests are new, i.e. not listed in test/known-failures.json (known reds and quarantined wobblers), and which
// listed `kind: red` tests passed again (the entry can go), and which time guards found the machine too full to measure
// (`nicht-gemessen`, test/support/tempo.ts): neither red nor green, on the catch-up list.

type Known = { file: string; name?: string; namePrefix?: string; project?: string; todo: string; kind?: string; expires?: string; timeoutMs?: number };

const git = (cwd: string, ...args: string[]) => {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};

export default class HistoryReporter implements Reporter {
  private file = '';
  private run = '';
  private rootDir = '';
  private site = '';
  private started = Date.now();
  private readonly counts: Record<string, number> = {};
  private readonly red: { file: string; name: string; project: string }[] = [];
  private readonly passed: { file: string; name: string; project: string }[] = [];
  private readonly notMeasured: { file: string; name: string; project: string; text: string }[] = [];
  private known: Known[] = [];

  onBegin(config: FullConfig, suite: Suite): void {
    this.rootDir = config.rootDir;
    this.site = config.configFile ? join(config.configFile, '..') : config.rootDir;
    this.known = loadKnownFailures(this.site);
    if (process.env.FW_TEST_HISTORY === 'off') return;
    const dir = process.env.FW_TEST_HISTORY_DIR || join(homedir(), 'Workspace', 'fw-test-history');
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    this.run = `${stamp}-${hostname()}-${process.pid}`;
    const month = join(dir, 'runs', now.toISOString().slice(0, 7));
    try { mkdirSync(month, { recursive: true }); } catch { return; }
    this.file = join(month, `${this.run}.jsonl`);
    const top = git(this.site, 'rev-parse', '--show-toplevel');
    this.write({
      type: 'run', run: this.run, startedAt: now.toISOString(), host: hostname(),
      // A copy without .git (the laptop launcher's rsync copies) gets them from the launcher.
      commit: git(this.site, 'rev-parse', 'HEAD') || process.env.FW_COMMIT || '',
      branch: git(this.site, 'rev-parse', '--abbrev-ref', 'HEAD') || process.env.FW_BRANCH || '',
      dirty: top ? git(this.site, 'status', '--porcelain', '--untracked-files=no') !== '' : process.env.FW_DIRTY === '1',
      worktree: top, agent: process.env.FW_AGENT || basename(top || this.site), kind: process.env.FW_TEST_KIND || 'agent',
      workers: config.workers, tests: suite.allTests().length, argv: process.argv.slice(2).join(' ').slice(0, 500),
      trace: process.env.PW_TRACE ?? 'retain-on-failure', specSet: process.env.PW_SPEC_SET ?? 'all',
    });
  }

  private write(record: object) {
    if (!this.file) return;
    try { appendFileSync(this.file, `${JSON.stringify(record)}\n`); } catch { this.file = ''; }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name ?? '';
    const file = relative(this.rootDir, test.location.file).split('\\').join('/');
    // The title path without the root, project and file suites: "describe › title".
    const name = testNameFromTitlePath(test.titlePath());
    const final = result.retry >= test.retries || result.status === 'passed' || result.status === 'skipped';
    // The status stays Playwright's `skipped` in the history, so no reader counts it as a green result.
    const notMeasured = result.status !== 'skipped' ? undefined
      : [...test.annotations, ...(result.annotations ?? [])].find(annotation => annotation.type === NICHT_GEMESSEN)?.description;
    if (notMeasured !== undefined) this.notMeasured.push({ file, name, project, text: notMeasured });
    const counted = notMeasured === undefined ? result.status : NICHT_GEMESSEN;
    this.counts[counted] = (this.counts[counted] ?? 0) + 1;
    const unexpected = result.status !== test.expectedStatus && result.status !== 'skipped';
    if (unexpected && final) this.red.push({ file, name, project });
    else if (result.status === 'passed' && final && !unexpected) this.passed.push({ file, name, project });
    const error = (result.errors[0]?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(l => l.trim()).find(Boolean) ?? '';
    this.write({
      type: 'test', run: this.run, file, line: test.location.line, name, project, status: result.status,
      expected: test.expectedStatus, ok: !unexpected, retry: result.retry, ms: Math.round(result.duration),
      tags: test.tags, ...(notMeasured === undefined ? {} : { nichtGemessen: notMeasured.slice(0, 500) }), ...(error ? { error: error.slice(0, 200) } : {}),
    });
  }

  onEnd(result: FullResult): void {
    this.write({ type: 'end', run: this.run, status: result.status, ms: Date.now() - this.started, counts: this.counts });
    if (this.notMeasured.length) {
      console.log(`\nNot measured: ${this.notMeasured.length} time guard(s), the machine had no capacity for a verdict. Neither red nor green; still to be measured in quiet (npm run test:nachholen -w fernwork):`);
      if (this.notMeasured.some(test => test.text.includes(UNGEEICHT))) console.log(`  ${UNGEEICHT}`);
      for (const test of this.notMeasured.slice(0, 30)) console.log(`  NICHT GEMESSEN  ${test.file.replace(/^test\/e2e\//, '')} › ${test.name} [${test.project}]: ${test.text}`);
    }
    if (!this.red.length && !this.passed.length) return;
    const today = new Date().toISOString().slice(0, 10);
    const { fresh, known, expired, greenAgain } = summarizeKnown(this.known, [
      ...this.red.map(test => ({ ...test, file: `test/e2e/${test.file}`, outcome: 'red' })),
      ...this.passed.map(test => ({ ...test, file: `test/e2e/${test.file}`, outcome: 'passed' })),
    ], today);
    if (this.red.length) {
      console.log(`\nRed means new: ${fresh.length} red test(s) not in test/known-failures.json, ${known.length} known.`);
      for (const red of fresh.slice(0, 30)) console.log(`  NEW  ${red.file.replace(/^test\/e2e\//, '')} › ${red.name} [${red.project}]`);
      for (const entry of expired) console.log(`  EXPIRED known failure (${entry.todo}, ${entry.expires}): ${entry.file} › ${entry.name ?? entry.namePrefix}`);
    }
    // A listed red that passes must not stay quiet: the entry (or its prefix) is out of date.
    for (const { entry, result: green } of greenAgain.slice(0, 30)) {
      console.log(`  GREEN AGAIN  ${green.file.replace(/^test\/e2e\//, '')} › ${green.name} [${green.project}]: listed as red (${entry.todo}), remove it from test/known-failures.json if it holds`);
    }
    if (this.red.length && this.file && existsSync(this.file)) console.log(`History: ${this.file}`);
  }

  printsToStdio(): boolean {
    return false;
  }
}
