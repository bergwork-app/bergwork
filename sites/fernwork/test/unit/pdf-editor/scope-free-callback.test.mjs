// Pendel (2026-11-22): older renders of a page were kept alive by long-lived closures. V8 keeps one scope per render
// for all closures of a component, so a memoized callback or an effect's cleanup/listener written inline held its
// whole render (every page-sized list and map of it). interne Notiz pinned-page-renders-heap
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { forwardToRef } from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/scope-free-callback.js';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const measure = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/measure-layer.jsx',
  import.meta.url), 'utf8');

function component(source, name) {
  const start = source.search(new RegExp(`^(export )?function ${name}\\(`, 'mu'));
  assert.ok(start >= 0, `missing ${name}`);
  const next = source.slice(start + 10).search(/^(export )?function |^const [A-Z]\w* = memo\(/mu);
  return source.slice(start, next < 0 ? source.length : start + 10 + next);
}

// The arrow an effect hook is given, through its matching parenthesis.
function effectCallbacks(body) {
  const found = [];
  const re = /\buse(Layout)?Effect\(/gu;
  for (let match = re.exec(body); match; match = re.exec(body)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < body.length; end += 1) {
      if (body[end] === '(') depth += 1;
      else if (body[end] === ')' && --depth === 0) break;
    }
    found.push(body.slice(match.index, end + 1));
  }
  return found;
}

test('forwardToRef calls what the ref holds now, with all arguments and its result', async () => {
  const ref = { current: (a, b) => a + b };
  const call = forwardToRef(ref);
  assert.equal(call(2, 3), 5);
  ref.current = async (...args) => args.length;
  assert.equal(await call(1, 2, 3), 3);
  ref.current = null;
  assert.equal(call(), undefined, 'nothing to call: nothing happens');
});

test('pendel: the page, its tile layer and the measure layer memoize no callback with useCallback', () => {
  for (const [source, name] of [[shell, 'PdfPageContent'], [shell, 'PdfPageTileLayer'], [measure, 'MeasureLayer']]) {
    const body = component(source, name);
    assert.doesNotMatch(body, /\buseCallback\(/u, `${name}: useScopeFreeCallback keeps the identity rule without the render`);
    assert.match(body, /\buseScopeFreeCallback\(/u);
  }
});

test('pendel: no effect of the page or its tile layer leaves an inline closure behind', () => {
  for (const name of ['PdfPageContent', 'PdfPageTileLayer']) {
    for (const effect of effectCallbacks(component(shell, name))) {
      // A cleanup or a listener written inline is a closure of the render; the module function takes only its values.
      const leaves = /=>\s*\(\)\s*=>|return\s*\(\)\s*=>|addEventListener\(|return\s+function\b/u.test(effect);
      assert.equal(leaves, false, `${name}: ${effect.slice(0, 120)}`);
    }
  }
});

test('pendel: what an effect keeps from its run is made outside the render (overview painter, tile flips)', () => {
  // The canvas effect's async work calls the overview helpers; made in the render they kept it alive with its cleanup.
  const page = component(shell, 'PdfPageContent');
  assert.match(page, /=\s*createOverviewPainter\(\{/u);
  assert.doesNotMatch(page, /const (paintOrStagePdfiumOverview|tryStageDirtyPdfiumOverview|recordOverviewDiagnostic) = /u);
  // A tile keeps the cleanup of its registration from its mount on.
  assert.match(component(shell, 'PdfPageTileLayer'), /registerTileFlip\(atomicTileFlipsRef, tileKey, flip\)/u);
});

test('pendel: the Inspector keeps no cleanup of an older render (gesture cancels on refs)', () => {
  const inspector = component(shell, 'Inspector');
  assert.doesNotMatch(inspector, /useEffect\(\(\) => \(\) =>/u);
  assert.doesNotMatch(inspector, /return \(\) => cancelPropertyGestures\(/u);
  assert.match(inspector, /cancelInspectorGesturesEffect\(propertyGestureRef, cancelledPropertyGesturesRef, null\), \[doc\?\.id, open\]/u);
});

test('pendel: useStableCallback hands out a function made by forwardToRef', () => {
  const stable = shell.slice(shell.indexOf('function useStableCallback('), shell.indexOf('function useStableCallback(') + 400);
  assert.match(stable, /useMemo\(\(\) => forwardToRef\(ref\), \[ref\]\)/u);
});
