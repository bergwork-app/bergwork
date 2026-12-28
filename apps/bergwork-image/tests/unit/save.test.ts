import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTauriHost, nativeProjectBlob } from '../../src-tauri/frontend/host';

function native(fail?: string) {
  const invoke = vi.fn(async (command: string, _args?: unknown): Promise<unknown> => {
    if (command === fail) throw 'No space left on device';
    if (command === 'begin_save') return 42;
  });
  vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
  const host = createTauriHost();
  return { host, invoke, commands: () => invoke.mock.calls.map(([command]) => command) };
}
const target = { name: 'project.fwimg', path: '/test/project.fwimg' };

describe('native save transactions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads and saves private streams without releasing a finished reader', async () => {
    const { host, invoke } = native();
    invoke.mockImplementation(async command => {
      if (command === 'file_size') return 2;
      if (command === 'read_file_chunk') return Uint8Array.of(7, 9).buffer;
      if (command === 'begin_save') return 42;
    });
    const release = vi.spyOn(ReadableStreamDefaultReader.prototype, 'releaseLock');
    try {
      const file = await nativeProjectBlob(target.path);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(Uint8Array.of(7, 9));
      await host.capabilities!.files!.writeFile(target, file);
      expect(invoke).toHaveBeenLastCalledWith('finish_save', { id: 42 });
      expect(release).not.toHaveBeenCalled();
    } finally { release.mockRestore(); }
  });

  it('stops an unfinished export stream without hiding the write failure', async () => {
    const { host } = native('save_file_chunk');
    const cancel = vi.fn(async () => { throw new Error('Cancel failed'); });
    const file = new Blob();
    vi.spyOn(file, 'stream').mockReturnValue(new ReadableStream({
      pull(controller) { controller.enqueue(Uint8Array.of(7)); },
      cancel,
    }));
    await expect(host.capabilities!.files!.writeFile(target, file)).rejects.toThrow(/No space/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('aborts a partially written project once and cannot publish it later', async () => {
    const { host, invoke, commands } = native();
    const sink = (await host.openFileSink!(target))!;
    await sink.write(Uint8Array.of(1));
    await sink.abort();
    await sink.abort();
    expect(commands()).toEqual(['begin_save', 'save_file_chunk', 'abort_save']);
    expect(invoke).toHaveBeenLastCalledWith('abort_save', { id: 42 });
    await expect(sink.close()).rejects.toThrow();
    await expect(sink.write(Uint8Array.of(2))).rejects.toThrow();
  });

  it('reads slices from the uncommitted transaction, never from the destination', async () => {
    const { host, invoke, commands } = native();
    invoke.mockImplementation(async (command) => {
      if (command === 'begin_save') return 42;
      if (command === 'staged_size') return 123;
      if (command === 'read_staged_chunk') return Uint8Array.of(7, 9).buffer;
    });
    const sink = (await host.openFileSink!(target))!;
    await sink.write(new Uint8Array(123));
    const blob = await sink.readPending!();
    expect(blob.size).toBe(123);
    expect(new Uint8Array(await blob.slice(11, 42).slice(3, 5).arrayBuffer())).toEqual(Uint8Array.of(7, 9));
    expect(invoke).toHaveBeenLastCalledWith('read_staged_chunk', { id: 42, offset: 14, length: 2 });
    await sink.abort();
    expect(commands()).toEqual(['begin_save', 'save_file_chunk', 'staged_size', 'read_staged_chunk', 'abort_save']);
  });

  it('sends bounded binary chunks with the same id and commits only on close', async () => {
    const { host, invoke, commands } = native();
    const sink = (await host.openFileSink!(target))!;
    await sink.write(new Uint8Array(256 * 1024 + 1).fill(7));
    expect(commands()).toEqual(['begin_save', 'save_file_chunk', 'save_file_chunk']);
    expect(invoke.mock.calls[2]![1]).toEqual(Uint8Array.of(42, 0, 0, 0, 7));
    await sink.close();
    expect(invoke).toHaveBeenLastCalledWith('finish_save', { id: 42 });
  });

  it.each(['save_file_chunk', 'finish_save'])('aborts Blob exports on %s failure and preserves the cause', async (failure) => {
    const { host, invoke } = native(failure);
    await expect(host.capabilities!.files!.writeFile(target, new Blob(['image']))).rejects.toThrow(/No space/);
    expect(invoke).toHaveBeenLastCalledWith('abort_save', { id: 42 });
  });

  it('cancels a Blob export between the last chunk and publication', async () => {
    const { host, invoke, commands } = native();
    const cancel = new AbortController();
    invoke.mockImplementation(async (command) => {
      if (command === 'begin_save') return 42;
      if (command === 'save_file_chunk') cancel.abort();
    });
    await expect(host.capabilities!.files!.writeFile(target, new Blob(['image']), cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(commands()).toEqual(['begin_save', 'save_file_chunk', 'abort_save']);
  });

  it('forwards cancellation during a pending native flush', async () => {
    const { host, invoke, commands } = native();
    const cancel = new AbortController();
    invoke.mockImplementation(async (command) => {
      if (command === 'begin_save') return 42;
      if (command === 'finish_save') {
        cancel.abort();
        expect(commands().at(-1)).toBe('abort_save');
        throw new Error('Interrupted');
      }
    });
    await expect(host.capabilities!.files!.writeFile(target, new Blob(['image']), cancel.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(commands()).toEqual(['begin_save', 'save_file_chunk', 'finish_save', 'abort_save']);
  });
});
