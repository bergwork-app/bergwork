import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Re-editing a text frame from a reopened export needs the full shipped font
// (tools/vendor/pdf-tools/fallback-fonts/**), fetched by the PDFium worker.
// An installed PWA must keep serving a font it fetched once when offline.
const swSource = readFileSync(new URL('../../../sw.js', import.meta.url), 'utf8');

function serviceWorker(origin) {
  const listeners = new Map();
  const stores = new Map();
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    return {
      put: async (request, response) => { entries.set(String(request.url ?? request), response); },
      match: async request => entries.get(String(request.url ?? request))?.clone(),
      add: async () => {},
    };
  };
  const caches = {
    open: async name => cacheFor(name),
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    match: async request => {
      for (const name of stores.keys()) {
        const hit = await cacheFor(name).match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const network = { online: true, requests: 0 };
  const fetch = async request => {
    network.requests += 1;
    if (!network.online) throw new TypeError('Failed to fetch');
    return new Response(new Uint8Array([0, 1, 0, 0, 7]), { status: 200 });
  };
  const self = {
    location: new URL('/sw.js', origin),
    addEventListener: (type, listener) => listeners.set(type, listener),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  new Function('self', 'caches', 'fetch', swSource)(self, caches, fetch);
  const request = url => ({
    url, method: 'GET', mode: 'cors', headers: new Headers({ Accept: '*/*' }),
  });
  const dispatch = url => {
    let responded = null;
    listeners.get('fetch')({ request: request(url), respondWith: value => { responded = Promise.resolve(value); } });
    return responded;
  };
  return { dispatch, network };
}

test('the service worker serves shipped fallback fonts cache-first, also offline', async () => {
  const { dispatch, network } = serviceWorker('https://fernwork.net');
  for (const path of ['latin/Carlito-Regular.ttf', 'NotoSansSC-Regular.ttf']) {
    const url = `https://fernwork.net/tools/vendor/pdf-tools/fallback-fonts/${path}`;
    const first = await dispatch(url);
    assert.ok(first, `${path} is handled by the service worker`);
    assert.equal(first.status, 200);
    const fetched = network.requests;
    network.online = false;
    const offline = await dispatch(url);
    assert.equal(offline?.status, 200, `${path} is served from the runtime cache offline`);
    assert.deepEqual([...new Uint8Array(await offline.arrayBuffer())], [0, 1, 0, 0, 7]);
    assert.equal(network.requests, fetched, 'cache-first: no network request once cached');
    network.online = true;
  }
});
