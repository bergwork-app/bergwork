import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTauriHost } from '../../src-tauri/frontend/host';

describe('Tauri file I/O', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps multi-image selection lazy and reads only the requested file in bounded binary chunks', async () => {
    const contents = new Map([
      ['/photos/one.png', Uint8Array.from({ length: 1_500_000 }, (_, index) => index & 255)],
      ['/photos/two.jpg', new Uint8Array([9, 8, 7, 6])],
    ]);
    const readFile = vi.fn(async () => { throw new Error('eager fs.readFile must not be used'); });
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      const path = String(args?.path ?? '');
      const bytes = contents.get(path);
      if (command === 'file_size') return bytes?.byteLength ?? 0;
      if (command === 'read_file_chunk') {
        const offset = Number(args?.offset), length = Number(args?.length);
        return bytes!.slice(offset, offset + length).buffer;
      }
      throw new Error(`Unexpected command ${command}`);
    });
    vi.stubGlobal('window', { __TAURI__: {
      core: { invoke },
      dialog: { open: async () => [...contents.keys()], save: async () => null },
      fs: { readFile, writeFile: vi.fn() }, event: { listen: async () => () => {} },
    } });

    const host = createTauriHost();
    const files = await host.chooseImages();
    expect(files.map((file) => [file.name, file.size])).toEqual([['one.png', 1_500_000], ['two.jpg', 4]]);
    expect(files.map((file) => file.type)).toEqual(['image/png', 'image/jpeg']);
    expect(readFile).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([command]) => command === 'read_file_chunk')).toHaveLength(0);

    const restored = new Uint8Array(await files[0]!.arrayBuffer());
    expect(restored).toEqual(contents.get('/photos/one.png'));
    expect(readFile).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([command]) => command === 'read_file_chunk')).toHaveLength(2);

    const codecs = (host as unknown as { capabilities: { codecs: { decodeRaw(bytes: Uint8Array, options: object): Promise<unknown> } } }).capabilities.codecs;
    expect(await codecs.decodeRaw(new Uint8Array(4_000_000), {})).toBeNull();
    expect(invoke.mock.calls.some(([command]) => command === 'decode_raw_binary')).toBe(false);
  });
});

describe('Tauri binary transfers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('bounds model transfers, reads all blocks from cache and commits only complete writes', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024 + 19).fill(83);
    bytes[bytes.length - 1] = 41;
    const { createHash } = await import('node:crypto');
    const req = { id: 'large', sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length, userInitiated: true, urls: ['https://example.test/model'] };
    let stored = false, offset = 0, reads = 0, writes = 0;
    const invoke = vi.fn(async (cmd: string, args: any) => {
      if (cmd === 'read_cached_model') {
        if (!stored) return new ArrayBuffer(0);
        reads++;
        expect(args.length).toBeLessThanOrEqual(2 * 1024 * 1024);
        return bytes.slice(args.offset, args.offset + args.length).buffer;
      }
      if (cmd === 'begin_model_save') return 42;
      if (cmd === 'save_file_chunk') {
        writes++;
        expect(args.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024 + 4);
        expect(new DataView(args.buffer).getUint32(0, true)).toBe(42);
        expect(Buffer.compare(args.subarray(4), bytes.subarray(offset, offset + args.length - 4))).toBe(0);
        offset += args.length - 4;
      } else if (cmd === 'finish_save') stored = offset === bytes.length;
      else throw new Error('Unexpected command ' + cmd);
    });
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
    const models = createTauriHost().capabilities!.models!;
    expect((await models.resolveModel(req))?.cacheHit).toBe(false);
    expect(stored).toBe(true);
    expect(writes).toBeGreaterThan(2);
    expect((await models.resolveModel({ ...req, userInitiated: false }))?.cacheHit).toBe(true);
    expect(reads).toBeGreaterThan(2);
    expect(fetch).toHaveBeenCalledOnce();
  });

  for (const cancel of [true, false]) it(cancel ? 'aborts an interrupted model write' : 'keeps verified models usable when the cache is unwritable', async () => {
    const ac = new AbortController();
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'read_cached_model') return new ArrayBuffer(0);
      if (cmd === 'begin_model_save') return 17;
      if (cmd === 'save_file_chunk') {
        if (cancel) ac.abort();
        else throw new Error('Disk full');
      }
    });
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')));
    const models = createTauriHost().capabilities!.models!;
    const req = { id: 'unwritable', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      userInitiated: true, byteLength: 3, urls: ['https://example.test/model'] };
    const pending = models.resolveModel(req, undefined, ac.signal);
    if (cancel) await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    else {
      const result = await pending;
      expect(new TextDecoder().decode(result!.bytes)).toBe('abc');
      structuredClone(result!.bytes, { transfer: [result!.bytes.buffer] });
      const again = await models.resolveModel({ ...req, userInitiated: false });
      expect(new TextDecoder().decode(again!.bytes)).toBe('abc');
    }
    expect(invoke).toHaveBeenCalledWith('abort_save', { id: 17 });
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('finish_save');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('sends and reads the model as bytes without expanding it into a JSON number array', async () => {
    const bytes = new TextEncoder().encode('abc');
    const invoke = vi.fn().mockResolvedValueOnce(new ArrayBuffer(0)).mockResolvedValueOnce(7)
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(bytes.buffer);
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
    const models = createTauriHost().capabilities!.models!;
    const request = { id: 'realesrgan-x2plus', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      userInitiated: true, byteLength: 3, urls: ['https://example.test/model'] };
    expect(await models.resolveModel(request)).toEqual({ bytes, cacheHit: false });
    expect(invoke).toHaveBeenCalledWith('begin_model_save', { id: request.id, sha256: request.sha256, byteLength: 3 });
    expect(invoke).toHaveBeenCalledWith('save_file_chunk', Uint8Array.of(7, 0, 0, 0, ...bytes));
    expect(invoke).toHaveBeenCalledWith('finish_save', { id: 7 });
    expect(await models.resolveModel({ ...request, userInitiated: false })).toEqual({ bytes, cacheHit: true });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('ignores a corrupt cache entry and only saves the verified fallback file', async () => {
    const bytes = new TextEncoder().encode('abc');
    const invoke = vi.fn().mockResolvedValueOnce(Uint8Array.of(1, 2, 3).buffer).mockResolvedValueOnce(3);
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('xyz')).mockResolvedValueOnce(new Response(bytes)));
    const models = createTauriHost().capabilities!.models!;
    const request = { id: 'test', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      userInitiated: true, byteLength: 3, urls: ['https://first.test/model', 'https://second.test/model'] };
    expect(await models.resolveModel(request)).toEqual({ bytes, cacheHit: false });
    expect(vi.mocked(fetch).mock.calls.map(args => args[0])).toEqual(request.urls);
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(invoke).toHaveBeenCalledWith('save_file_chunk', Uint8Array.of(3, 0, 0, 0, ...bytes));
    expect(invoke).toHaveBeenLastCalledWith('finish_save', { id: 3 });
  });

  it('reports a model piece by piece while it is loading, and stops at once', async () => {
    const abc = new TextEncoder().encode('abc'), invoke = vi.fn(async (command: string) => command === 'read_cached_model' ? new ArrayBuffer(0) : undefined);
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { feed = controller; } }), { headers: { 'content-length': '3' } })));
    const models = createTauriHost().capabilities!.models!, progress = vi.fn();
    const request = { id: 'realesrgan-x2plus', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', userInitiated: true, byteLength: 3, urls: ['https://example.test/model'] };
    const loading = models.resolveModel(request, progress);
    await vi.waitFor(() => expect(feed).toBeDefined());
    feed.enqueue(abc.slice(0, 1));
    await vi.waitFor(() => expect(progress.mock.calls).toEqual([[1, 3]]));
    feed.enqueue(abc.slice(1)); feed.close();
    expect(await loading).toEqual({ bytes: abc, cacheHit: false });
    expect(progress.mock.calls).toEqual([[1, 3], [3, 3]]);

    invoke.mockClear();
    const abort = new AbortController(), stopped = models.resolveModel(request, progress, abort.signal);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    abort.abort(); // The server sends nothing more: only the abort can end this.
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['read_cached_model']);
  });

  it('loads binary fonts and passes native checksum input as raw bytes', async () => {
    const bytes = new Uint8Array([0, 128, 255]);
    const invoke = vi.fn().mockResolvedValueOnce(bytes.buffer).mockResolvedValueOnce({ bytes: [97] });
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
    const caps = createTauriHost().capabilities!;
    expect(await caps.fonts!.loadSystemFont('font')).toEqual(bytes);
    expect((await caps.compute!.run('checksum-sha256', bytes))?.bytes).toEqual(Uint8Array.of(97));
    expect(invoke).toHaveBeenCalledWith('run_compute_job', bytes, { headers: { 'x-compute-job': 'checksum-sha256' } });
  });
});
