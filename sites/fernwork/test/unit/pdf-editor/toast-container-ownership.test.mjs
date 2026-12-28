import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/web-kit/src/toast.js', import.meta.url), 'utf8');
function environment() {
  const elements = [];
  const timers = new Map();
  let nextTimer = 0;
  let observers = 0;
  const makeNode = () => {
    const classes = new Set();
    const listeners = new Map();
    return {
    children: [], isConnected: false, className: '', id: '',
    classList: { add(name) { classes.add(name); }, contains(name) { return classes.has(name); } },
    setAttribute() {},
    addEventListener(type, callback) { listeners.set(type, callback); },
    removeEventListener(type) { listeners.delete(type); },
    dispatch(type, target = this) { listeners.get(type)?.({ target, stopPropagation() {} }); },
    appendChild(node) { node.isConnected = this.isConnected; node.parent = this; this.children.push(node); },
    remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); },
    getBoundingClientRect() { return { height: 40 }; },
  }; };
  const body = makeNode();
  body.isConnected = true;
  body.style = { setProperty() {} };
  const document = {
    body,
    createElement() { const node = makeNode(); elements.push(node); return node; },
    getElementById(id) { return elements.find(node => node.isConnected && node.id === id) || null; },
  };
  const Observer = class { constructor() { observers += 1; } observe() {} };
  const loadModule = () => new Function('document', 'ResizeObserver', 'setTimeout', 'clearTimeout',
    `${source.replaceAll('export function ', 'function ')}; return showToast;`)(
    document, Observer, (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; }, id => timers.delete(id),
  );
  return { document, loadModule, observerCount: () => observers,
    containers: () => elements.filter(node => node.isConnected && node.id === 'toast-container'),
    timers,
    runNextTimer: () => { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.callback(); },
  };
}

test('bundled PDF and shared-site toast modules use one observable stack', () => {
  const env = environment();
  const bundled = env.loadModule();
  const sharedSite = env.loadModule();
  bundled('PDF opened', 'success');
  sharedSite('File copied', 'info');
  assert.equal(env.containers().length, 1);
  assert.equal(env.containers()[0].children.length, 2);
  assert.equal(env.observerCount(), 1);
});

test('identical success notices coalesce across module instances and refresh one expiry', () => {
  const env = environment();
  const bundled = env.loadModule();
  const shared = env.loadModule();
  bundled('Download started.', 'success', 1000);
  shared('Download started.', 'success', 2500);
  bundled('Download started.', 'success', 2000);
  const stack = env.containers()[0];
  assert.equal(stack.children.length, 1);
  assert.equal(stack.children[0].children[0].textContent, 'Download started.');
  assert.equal(stack.children[0].children[1].textContent, '×3');
  assert.equal(env.timers.size, 1);
  assert.equal([...env.timers.values()][0].delay, 2000);
  env.runNextTimer();
  env.runNextTimer();
  assert.equal(stack.children.length, 0);
});

test('distinct notices and every warning/error remain independently visible', () => {
  const env = environment();
  const notify = env.loadModule();
  for (const type of ['warning', 'error', 'success', 'info']) {
    notify('Same message', type);
    notify('Same message', type);
  }
  notify('Different message', 'success');
  assert.equal(env.containers()[0].children.length, 7);
});

test('new notices never revive an old card whose removal has started', () => {
  const env = environment();
  const notify = env.loadModule();
  notify('Saved', 'success');
  const old = env.containers()[0].children[0];
  env.runNextTimer();
  notify('Saved', 'success');
  assert.equal(env.containers()[0].children.length, 2);
  env.runNextTimer();
  assert.equal(env.containers()[0].children.length, 1);
  assert.notEqual(env.containers()[0].children[0], old);
});

test('a cached disconnected container cannot swallow subsequent notifications', () => {
  const env = environment();
  const notify = env.loadModule();
  notify('Before route replacement');
  const old = env.containers()[0];
  old.isConnected = false;
  notify('After route replacement');
  assert.equal(env.containers().length, 1);
  assert.notEqual(env.containers()[0], old);
  assert.equal(env.containers()[0].children.length, 1);
});

test('expired toasts are removed even when motion is disabled and no animationend fires', () => {
  const env = environment();
  env.loadModule()('Reduced motion notice');
  const stack = env.containers()[0];
  env.runNextTimer();
  assert.equal(stack.children.length, 1);
  assert.equal([...env.timers.values()][0].delay, 500);
  env.runNextTimer();
  assert.equal(stack.children.length, 0);
  assert.equal(env.timers.size, 0);
});

test('only the toast own animation ends removal and repeated dismissal creates no extra timers', () => {
  for (const event of ['animationend', 'animationcancel']) {
    const env = environment();
    env.loadModule()('Notice');
    const stack = env.containers()[0];
    const toast = stack.children[0];
    toast.dispatch('click');
    toast.dispatch('click');
    assert.equal(env.timers.size, 1);
    toast.dispatch(event, toast.children[0]);
    assert.equal(stack.children.length, 1);
    toast.dispatch(event);
    assert.equal(stack.children.length, 0);
    assert.equal(env.timers.size, 0);
  }
});

test('a persistent failure stays until its close button dismisses it and repeats count up', () => {
  const env = environment();
  const notify = env.loadModule();
  notify('This edit was not applied.', 'error', 0);
  notify('This edit was not applied.', 'error', 0);
  notify('This edit was not applied.', 'error');
  const stack = env.containers()[0];
  assert.equal(stack.children.length, 2);
  const [persistent] = stack.children;
  assert.equal(persistent.classList.contains('toast-persistent'), true);
  // Only the transient twin schedules an expiry.
  assert.equal(env.timers.size, 1);
  env.runNextTimer();
  env.runNextTimer();
  assert.equal(stack.children.length, 1);
  assert.equal(stack.children[0], persistent);
  const close = persistent.children.find(node => node.className === 'toast-close');
  const badge = persistent.children.find(node => node.textContent === '×2');
  assert.ok(badge);
  close.dispatch('click');
  persistent.dispatch('animationend');
  assert.equal(stack.children.length, 0);
});

test('a persistent retry action runs once and dismisses its notice', () => {
  const env = environment();
  let retries = 0;
  env.loadModule()('The page is not ready yet.', 'warning', 0, {
    action: { label: 'Retry', onClick: () => { retries += 1; } },
  });
  const toast = env.containers()[0].children[0];
  const action = toast.children.find(node => node.className === 'toast-action');
  assert.equal(action.textContent, 'Retry');
  action.dispatch('click');
  assert.equal(retries, 1);
  toast.dispatch('animationend');
  assert.equal(env.containers()[0].children.length, 0);
});
