import type { EditorHandleV2 } from '../../../../packages/image-editor/contracts-v2';

type Tauri = Window['__TAURI__'];
type DocumentGuard = Pick<EditorHandleV2, 'hasUnsavedChanges' | 'requestClose'>;
type Reply = { request: string; label: string; unsaved: boolean };

/** A window close concerns its own tabs. An update restarts the entire process. */
export async function guardDocuments(tauri: Tauri, editor: DocumentGuard): Promise<() => Promise<boolean>> {
  const current = tauri.window.getCurrentWindow();
  let closing = false;
  const unsaved = () => closing || (editor.hasUnsavedChanges?.() ?? true);
  await current.onCloseRequested(async (event) => {
    if (closing) { event.preventDefault(); return; }
    closing = true;
    try {
      if (!await editor.requestClose?.() || editor.hasUnsavedChanges?.()) event.preventDefault();
    } catch { event.preventDefault(); }
    finally { closing = false; }
  });

  // Ask the other editors live rather than caching the state of a formerly selected tab.
  await tauri.event.listen<string>('image-check-documents', ({ payload }) => {
    void tauri.event.emit('image-document-state', { request: payload, label: current.label, unsaved: unsaved() });
  });
  return async () => {
    if (unsaved()) return true;
    try {
      const pending = new Set((await tauri.window.getAllWindows()).map((win) => win.label));
      pending.delete(current.label);
      if (!pending.size) return unsaved();
      const request = crypto.randomUUID();
      let resolve!: (blocked: boolean) => void;
      const result = new Promise<boolean>((done) => { resolve = done; });
      const off = await tauri.event.listen<Reply>('image-document-state', ({ payload }) => {
        if (payload.request !== request || !pending.delete(payload.label)) return;
        if (payload.unsaved || !pending.size) resolve(payload.unsaved);
      });
      // A window that has not finished starting or is unresponsive cannot consent.
      const timeout = setTimeout(() => resolve(true), 3000);
      try {
        await tauri.event.emit('image-check-documents', request);
        return (await result) || unsaved();
      } finally { clearTimeout(timeout); off(); }
    } catch { return true; }
  };
}
