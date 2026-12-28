// Match the web window's cascade in ../../src/shell.tsx, except for its home link.
import '@bergwork/ui/styles.css';
import '@bergwork/ui/schliff/look.css';
import '@bergwork/ui/schliff/tinte.css';
import '@bergwork/ui/emoji/openmoji.css';
import '../../src/bergwork-image.css';
import { createElement } from 'react';
import { BrandLine } from '../../src/brandLine';
import { mountEditor } from '../../../../packages/image-editor/src';
import type { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { createTauriHost, nativeProjectBlob } from './host';
import { startAppearance } from './appearance';
import { startUpdates } from './updates';
import { guardDocuments } from './guardDocuments';

function dispatchNativeShortcut(key: 'n' | 'w'): void {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  window.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true,
    metaKey: mac, ctrlKey: !mac,
  }));
}

async function main(): Promise<void> {
  const root = document.getElementById('root');
  if (!root) throw new Error('Missing application root');
  if (import.meta.env.VITE_FERNWORK_MEASUREMENT === '1' && new URLSearchParams(location.search).has('webview-matrix')) {
    const { startMatrixPage } = await import('../../../../packages/image-editor/tests/webview/matrix');
    const result = await startMatrixPage(root);
    await window.__TAURI__.core.invoke('write_matrix_result', { result: JSON.stringify(result, null, 2) });
    return;
  }
  if (import.meta.env.VITE_FERNWORK_MEASUREMENT === '1' && new URLSearchParams(location.search).has('a4c-acceptance')) {
    const { runLargeDocumentAcceptance } = await import('../../../../packages/image-editor/src/platform/largeDocumentAcceptance');
    document.body.style.cssText = 'margin:0;width:100vw;height:100vh;overflow:hidden';
    const archivePath = await window.__TAURI__.core.invoke<string>('a4c_archive_path');
    let controller!: EditorController;
    let markReady!: (value: EditorController) => void;
    const ready = new Promise<EditorController>((resolve) => { markReady = resolve; });
    const host = createTauriHost({ acceptanceArchivePath: archivePath,
      controllerReady(value) { controller = value; markReady(value); },
      reportError(error) { throw new Error(`${error.code}: ${error.message}`); } });
    await mountEditor(root, { host, locale: 'en', theme: 'dark' });
    await ready;
    const result = await runLargeDocumentAcceptance(controller, {
      async stage(snapshot) {
        await window.__TAURI__.core.invoke('a4d_write_progress', { progress: JSON.stringify(snapshot) });
      },
      async save() {
        await controller.save(true);
        const archive = await nativeProjectBlob(archivePath);
        return { archive, bytes: archive.size };
      },
      async closeAndReopen(archive) {
        controller.workspace.removeTab(controller.workspace.current.id);
        await controller.openArchive(archive, 'A4c 200 MP');
      },
    });
    await window.__TAURI__.core.invoke('write_matrix_result', {
      result: JSON.stringify({ runtime: 'tauri-linux', ...result }, null, 2),
    });
    return;
  }
  document.body.style.cssText = 'margin:0;width:100vw;height:100vh;overflow:hidden';
  // The editor fills its host element (as .bw-stage does in the web window); without a height here it rendered 0 px
  // tall and the window stayed empty (found by the release start test, 21.12.2026).
  root.style.cssText = 'width:100%;height:100%';
  document.documentElement.dataset['look'] = 'schliff';
  const appearance = startAppearance(window.__TAURI__);
  const locale = navigator.language.startsWith('de') ? 'de' : 'en';
  // The standalone app owns the page, so the document language follows the UI (screen readers, hyphenation).
  document.documentElement.lang = locale;
  const host = createTauriHost({ locale });
  const tauri = window.__TAURI__;
  const version = await tauri.app?.getVersion().catch(() => undefined);
  const platform = /Windows/.test(navigator.userAgent) ? 'Windows' : /Mac OS X|Macintosh/.test(navigator.userAgent) ? 'macOS' : 'Linux';
  const editor = await mountEditor(root, {
    host,
    profile: 'pro',
    locale,
    theme: document.documentElement.dataset['theme'] === 'light' ? 'light' : 'dark',
    appearance,
    brand: () => createElement(BrandLine),
    // Help › For enterprise… and the legal pages (packages/ui-bergwork/schliff/enterprise), opened by the opener plugin.
    // Help › Connect AI assistant: this program with --mcp-stdio in the assistants' configuration (crates/agent-mcp)
    agents: {
      list: () => tauri.core.invoke<unknown[]>('agent_targets'),
      connect: (assistant) => tauri.core.invoke<unknown[]>('agent_connect', { assistant }),
      disconnect: (assistant) => tauri.core.invoke<unknown[]>('agent_disconnect', { assistant }),
    },
    legal: { version, platform, commit: __BERGWORK_COMMIT__, surface: 'desktop', openUrl: (url) => tauri.core.invoke<void>('plugin:opener|open_url', { url }) },
  });
  const hasUnsavedChanges = await guardDocuments(tauri, editor);
  void startUpdates(tauri, hasUnsavedChanges, editor);
  await window.__TAURI__.event.listen('fernwork-menu-new', () => dispatchNativeShortcut('n'));
  await window.__TAURI__.event.listen('fernwork-menu-close', () => dispatchNativeShortcut('w'));
}

const started = main();
const measurementPage = import.meta.env.VITE_FERNWORK_MEASUREMENT === '1'
  && ['webview-matrix', 'a4c-acceptance'].some((name) => new URLSearchParams(location.search).has(name));
if (measurementPage) {
  void started.catch(async (error: unknown) => {
    const message = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
    console.error(message);
    try { await window.__TAURI__.core.invoke('write_matrix_result', { result: JSON.stringify({ fatalError: message }, null, 2) }); }
    catch { /* The original error is the useful one. */ }
  });
} else {
  void started;
}
