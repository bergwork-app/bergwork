// What a catch-up run of the time guards runs (scripts/test-nachholen.mjs), as plain functions.

/** File of an entry's test ("<file> › describe › title [project]", test/support/tempo.ts) and its project. */
export const specOf = test => test.split(' › ')[0];
export const projectOf = test => test.slice(test.lastIndexOf(' [') + 2, -1);

/**
 * Playwright's file arguments for the open entries, and those it leaves out:
 *   args     `test/e2e/<file>:<line>` when the file is unchanged since the entry (`unchanged(commit, file)`), else the file
 *   gone     the file does not exist any more
 *   elsewhere  another project than chromium: the Oracle set runs only that one
 * By line and not by name: the export to Oracle replaces confidential words, so a test may have another name there.
 */
export function selection(entries, { exists, unchanged }) {
  const whole = new Set();
  const lines = new Set();
  const gone = [];
  const elsewhere = [];
  for (const entry of entries) {
    const file = specOf(entry.test);
    if (!exists(file)) gone.push(entry);
    else if (projectOf(entry.test) !== 'chromium') elsewhere.push(entry);
    else if (Number.isInteger(entry.zeile) && unchanged(entry.commit, file)) lines.add(`${file}:${entry.zeile}`);
    else whole.add(file);
  }
  return {
    args: [...[...whole].sort(), ...[...lines].filter(line => !whole.has(line.slice(0, line.lastIndexOf(':')))).sort()].map(arg => `test/e2e/${arg}`),
    gone, elsewhere,
  };
}

/** Every test of a Playwright JSON report, named as on the catch-up list. */
export function testsIn(report) {
  const names = new Set();
  const walk = (suite, titles) => {
    const here = suite.title && !/\.(spec|test)\.[cm]?[tj]sx?$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
      names.add(`${[spec.file ?? suite.file, ...here, spec.title].join(' › ')} [${test.projectName}]`);
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  return names;
}

/**
 * Results measured under another name for the same test (this machine has the real names, the list may hold those of the
 * export): for each open entry without a result of its own, the one result of the same file and line, renamed to the entry.
 */
export function renamed(entries, results) {
  const named = new Set(results.map(result => result.test));
  return entries.filter(entry => !named.has(entry.test) && Number.isInteger(entry.zeile)).flatMap(entry => {
    const same = results.filter(result => specOf(result.test) === specOf(entry.test) && result.zeile === entry.zeile
      && projectOf(result.test) === projectOf(entry.test));
    return same.length === 1 ? [{ ...same[0], test: entry.test }] : [];
  });
}
