import assert from 'node:assert/strict';
import test from 'node:test';

// Session U1d4 A (dense-page-banners-cover-page-notice): a PDF-editor notice whose action repairs a state
// ("Load again", "Retry") stays until it is used or closed; an "Undo" offer and a plain hint still fade.
function fakeDocument() {
  const node = () => ({
    children: [], isConnected: false, className: '', id: '', style: { setProperty() {} },
    classList: { add() {}, contains() { return false; } },
    setAttribute(key, value) { this[key] = value; }, addEventListener() {}, removeEventListener() {},
    appendChild(child) { child.isConnected = this.isConnected; this.children.push(child); },
    remove() { this.isConnected = false; },
  });
  const body = node();
  body.isConnected = true;
  const all = [];
  return {
    body,
    createElement() { const created = node(); all.push(created); return created; },
    getElementById(id) { return all.find(item => item.isConnected && item.id === id) || null; },
  };
}

test('notices with Load again or Retry stay; Undo and plain hints fade', async () => {
  globalThis.document = fakeDocument();
  const { showToast } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js');
  const action = label => ({ action: { label, onClick() {} } });
  showToast('The text of this page could not be read.', 'info', 10_000, action('Load again'));
  showToast('This page is not ready yet.', 'warning', 8_000, action('Retry'));
  showToast('2 pages deleted.', 'info', 8_000, action('Undo'));
  showToast('Saved.', 'success', 3_000);
  const toasts = document.getElementById('toast-container').children;
  const kept = Object.fromEntries(toasts.map(toast => [toast.__fernworkToast.message, toast.__fernworkToast.persistent]));
  for (const toast of toasts) clearTimeout(toast.__fernworkToast.timer);
  document.getElementById('toast-container').remove();
  assert.deepEqual(kept, {
    'The text of this page could not be read.': true,
    'This page is not ready yet.': true,
    '2 pages deleted.': false,
    'Saved.': false,
  });
});

test('a refused edit and its export warning stay with their PDF until dismissal or close', async () => {
  globalThis.document = fakeDocument();
  const { setToastScopes } = await import('../../../../../packages/web-kit/src/toast.js');
  const { showToast } = await import('../../../../../packages/pdf-editor/src/pdf-editor/model/live-commit-runtime.js');
  const docs = new Set(['a', 'b']);
  const stack = () => document.getElementById('toast-container');
  setToastScopes('a', docs);
  const visible = () => stack().children.filter(n => n.isConnected && n.style.display !== 'none')
    .map(n => n.__fernworkToast.message);
  showToast('Font unavailable', 'error', 0, { scope: 'a' });
  showToast('One change missing', 'error', 0, { scope: 'a' });
  showToast('Recovery unavailable', 'error');
  setToastScopes('b', docs);
  assert.deepEqual(visible(), ['Recovery unavailable']);
  showToast('Font unavailable', 'error', 0, { scope: 'b' });
  showToast('Late failure', 'error', 0, { scope: 'a' });
  assert.deepEqual(visible(), ['Recovery unavailable', 'Font unavailable']);
  setToastScopes('a', docs);
  assert.deepEqual(visible(), ['Font unavailable', 'One change missing', 'Recovery unavailable', 'Late failure']);
  setToastScopes('b', new Set(['b']));
  showToast('Late failure after close', 'error', 0, { scope: 'a' });
  assert.equal(stack().children.filter(n => n.isConnected).length, 2);
  stack().remove();
});

test('a translated reload action stays attached to its original command', async () => {
  globalThis.document = fakeDocument();
  const { setLocale, t } = await import('../../../../../packages/pdf-editor/src/pdf-editor/i18n.js');
  const { showLockedObjectHint } = await import('../../../../../packages/pdf-editor/src/pdf-editor/interaction/locked-object-hint.js');
  setLocale('de');
  try {
    showLockedObjectHint('PDF', 'p1');
    const stack = document.getElementById('toast-container');
    const hint = stack.children.at(-1);
    const action = hint.children.find(node => node.className === 'toast-action');
    assert.equal(hint.__fernworkToast.persistent, true);
    assert.equal(action.textContent, t('Load again'));
    assert.notEqual(action.textContent, 'Load again');
    assert.equal(action['data-toast-action'], 'load-again');
    stack.remove();
  } finally { setLocale('en'); }
});
