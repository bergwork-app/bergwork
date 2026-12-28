import { afterEach, expect, it, vi } from 'vitest';
import { guardDocuments } from '../../src-tauri/frontend/guardDocuments';

afterEach(() => { vi.useRealTimers(); });

function windows() {
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
  const event = {
    async listen(name: string, handler: (event: { payload: unknown }) => void) {
      const registrations = listeners.get(name) ?? new Set();
      registrations.add(handler);
      listeners.set(name, registrations);
      return () => registrations.delete(handler);
    },
    async emit(name: string, payload: unknown) {
      for (const listener of listeners.get(name) ?? []) listener({ payload });
    },
  };
  return async (label: string) => {
    let close!: (event: { preventDefault(): void }) => Promise<void>;
    let unsaved = false;
    const tauri = { event, window: {
      getAllWindows: async () => [{ label: 'main' }, { label: 'second' }],
      getCurrentWindow: () => ({ label, onCloseRequested(handler: typeof close) { close = handler; } }),
    } } as unknown as Window['__TAURI__'];
    const editor = { hasUnsavedChanges: () => unsaved, requestClose: vi.fn(async () => !unsaved) };
    const check = await guardDocuments(tauri, editor);
    return { check, close, edit(value: boolean) { unsaved = value; } };
  };
}

it('asks every window and routes native close requests to the affected editor', async () => {
  const mount = windows();
  const first = await mount('main'), second = await mount('second');
  expect(await first.check()).toBe(false);
  second.edit(true);
  expect(await first.check()).toBe(true);
  const preventDefault = vi.fn();
  await second.close({ preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  second.edit(false);
  expect(await first.check()).toBe(false);
  await second.close({ preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});

it('does not restart when another window has not answered', async () => {
  vi.useFakeTimers();
  const first = await windows()('main');
  const blocked = first.check();
  await vi.runAllTimersAsync();
  expect(await blocked).toBe(true);
});
