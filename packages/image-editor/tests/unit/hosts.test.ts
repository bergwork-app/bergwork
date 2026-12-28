import { describe, expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import { readDownload } from '../../src/platform/readDownload';
import { createBrowserHost } from '../../src/platform/browserHost';
import { capabilitiesOf, getCapability, hasCapability, type CapabilityHost } from '../../src/platform/hosts';

function base(): HostAdapter {
  return { async chooseImages() { return []; }, async chooseProject() { return null; }, async saveFile() {}, reportError() {} };
}

describe('versioned host capabilities (PRODUCT-PLAN A0/A6/E6)', () => {
  it('detects only capabilities meeting the requested version', () => {
    const host: CapabilityHost = { ...base(), capabilities: { color: {
      version: 1, async displayProfile() { return { name: 'sRGB', bytes: null, assumed: true }; },
    } } };
    expect(hasCapability(host, 'color', 1)).toBe(true);
    expect(hasCapability(host, 'color', 2)).toBe(false);
    expect(getCapability(host, 'fonts', 1)).toBeNull();
  });

  it('bridges legacy file/decoder hooks once at the registry boundary', () => {
    const host = Object.assign(base(), {
      async chooseSaveTarget(name: string) { return { name }; }, async saveFileTo() {},
      async decodeImage() { return null; },
    });
    const registry = capabilitiesOf(host);
    expect(registry.files?.version).toBe(1);
    expect(registry.codecs?.version).toBe(1);
  });

  it('browser fallback reports sRGB, no system fonts, and performs a real checksum job', async () => {
    const host = createBrowserHost();
    await expect(host.capabilities!.color!.displayProfile()).resolves.toEqual({ name: 'sRGB', bytes: null, assumed: true });
    await expect(host.capabilities!.fonts!.listSystemFonts()).resolves.toEqual([]);
    const result = await host.capabilities!.compute!.run('checksum-sha256', new TextEncoder().encode('abc'));
    expect(new TextDecoder().decode(result!.bytes)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('never starts a model network request without a user action', async () => {
    vi.stubGlobal('fetch', vi.fn());
    try {
      const result = await createBrowserHost().capabilities!.models!.resolveModel({ id: 'test', sha256: '0'.repeat(64),
        urls: ['https://models.invalid/test.onnx'], byteLength: 3, userInitiated: false });
      expect(result).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('readDownload', () => {
  const pieces = (sizes: number[], length?: number | string) => {
    let next = 0;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      for (const size of sizes) controller.enqueue(Uint8Array.from({ length: size }, () => next++ % 251));
      controller.close();
    } }), length === undefined ? {} : { headers: { 'content-length': String(length) } });
  };
  const expected = (size: number) => Uint8Array.from({ length: size }, (_, index) => index % 251);

  it.each([['right', 9], ['too short', 5], ['too short, on a border', 4], ['too long', 400], ['missing', undefined], ['nonsense', 'x'],
    ['zero', 0], ['not to be believed', 9e15]])('reads the whole file whatever length is announced: %s', async (_name, length) => {
    const seen: number[] = [], bytes = await readDownload(pieces([4, 3, 2], length), (loaded) => seen.push(loaded));
    expect(bytes).toEqual(expected(9));
    expect(bytes.buffer.byteLength).toBe(9);
    expect(seen).toEqual([4, 7, 9]);
  });

  it('fills one buffer of the announced size instead of holding the file twice', async () => {
    const set = vi.spyOn(Uint8Array.prototype, 'set');
    try {
      const bytes = await readDownload(pieces([4, 3, 2], 9));
      expect(new Set(set.mock.contexts)).toEqual(new Set([bytes]));
    } finally { set.mockRestore(); }
  });

  it('an abort ends a download that stands still, and one that was over before it began', async () => {
    const abort = new AbortController(), cancelled = vi.fn();
    const standing = readDownload(new Response(new ReadableStream({ cancel: cancelled })), undefined, abort.signal);
    abort.abort();
    await expect(standing).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toHaveBeenCalled();
    await expect(readDownload(pieces([1]), undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('verified model downloads', () => {
  const request = { id: 'test', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    byteLength: 3, urls: ['https://first.invalid/model', 'https://second.invalid/model'], userInitiated: true };
  const host = () => createBrowserHost().capabilities!.models!;
  it.each(['404', 'network', 'wrong hash', 'wrong size'])('tries the second source after %s', async fault => {
    const fetchModel = vi.fn().mockImplementationOnce(async () => {
      if (fault === 'network') throw new TypeError('Offline');
      return fault === '404' ? new Response(null, { status: 404 }) : new Response(fault === 'wrong hash' ? 'xyz' : 'abcdef');
    }).mockResolvedValueOnce(new Response('abc'));
    vi.stubGlobal('fetch', fetchModel);
    try {
      const result = await host().resolveModel(request);
      expect(result?.bytes).toEqual(new TextEncoder().encode('abc'));
      expect(fetchModel.mock.calls.map(args => args[0])).toEqual(request.urls);
    } finally { vi.unstubAllGlobals(); }
  });

  it('rejects all sources with a useful message, even if the hash alone matches', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')));
    try {
      await expect(host().resolveModel({ ...request, byteLength: 4 })).rejects.toThrow('Could not download the model');
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it('does not contact another source after cancellation', async () => {
    const abort = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => { abort.abort(); throw new TypeError('Cancelled'); }));
    try {
      await expect(host().resolveModel(request, undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetch).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });
});
