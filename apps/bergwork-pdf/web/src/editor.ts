/**
 * Loads and mounts the PDF editor. Its files sit below the page at tools/vendor/ (scripts/build-frontend.mjs): the
 * PDF.js and pdf-lib runtimes the editor expects as globals, its stylesheet and the editor bundle (packages/pdf-editor).
 * The bundle takes its vendor root from globalThis.__pdfEditorVendor (packages/pdf-editor/build.mjs), so the app runs at
 * any path: the root of the desktop app or /app/pdf/ on bergwork.app.
 */
import type { BackHost } from './android-back';

export interface EditorShell {
  readonly language: () => 'de' | 'en';
  readonly onLanguageChange: (listener: () => void) => () => void;
  /** The active document for the window title; empty when none is open. */
  readonly setTitle: (title: string, options?: { readonly dirty?: boolean }) => void;
  /** A sample document the empty state offers next to the file picker (the web app only). */
  readonly sample?: { readonly label: string; readonly open: () => void };
  /** The desktop app's windows and files; see desktopDocuments.tsx. */
  readonly desktop?: object;
  /** Whether the first page of a run should look for the windows of the last run. */
  readonly claimOrphans?: () => Promise<boolean>;
  readonly setFullscreen?: (fullscreen: boolean) => Promise<void>;
  /** The Android app: the Back key goes to the editor; see android-back.ts. */
  readonly back?: BackHost;
  readonly download?: (blob: Blob, name: string) => Promise<boolean>;
  /** The apps: opens a link of the PDF in the system's browser or mail program (a web view's window.open may do nothing). */
  readonly openExternal?: (url: string) => Promise<void>;
  readonly share?: {
    connect(handler: () => Promise<unknown>): () => void;
    send(name: string, pdf: Blob): Promise<void>;
  };
  /** The Android and the Mac app: the system's print dialog with the finished PDF (the web view's print() does nothing). */
  readonly print?: {
    send(name: string, pdf: Uint8Array): Promise<void>;
  };
}

interface EditorBundle {
  mount(element: HTMLElement, options: { locale: string; host: { capabilities: Record<string, unknown> } }): { setLocale(locale: string): void };
  claimDesktopWorkspaces(signal: AbortSignal): Promise<string[]>;
}

declare global {
  // eslint-disable-next-line no-var
  var __pdfEditorVendor: string | undefined;
}

/** A slow or blocked IndexedDB must not keep the window closed. Null: the other windows of the last run stay saved for the next start.
 * This window's own documents are read by the editor itself, with a longer limit (loadPdfWorkspace). */
export async function scanDesktopWindows(claim: EditorShell['claimOrphans'], bundle: Pick<EditorBundle, 'claimDesktopWorkspaces'>) {
  if (!claim) return [];
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => await claim() && !signal.aborted ? bundle.claimDesktopWorkspaces(signal) : [])(),
      new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 5_000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The editor stylesheet goes first in <head>, so the berg:work stylesheets win the cascade. */
function loadStylesheet(href: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => reject(new Error(`Could not load ${href}`));
    document.head.prepend(link);
  });
}

/** Mounts the editor; resolves to the windows of the last run that are still to be opened. */
export async function mountEditor(element: HTMLElement, shell: EditorShell): Promise<readonly string[]> {
  const vendor = new URL('./tools/vendor/', document.baseURI).href;
  globalThis.__pdfEditorVendor = vendor;
  const [pdfLib, pdfjs] = await Promise.all([
    import(/* @vite-ignore */ `${vendor}pdf-runtime/pdf-lib.esm.min.js`),
    import(/* @vite-ignore */ `${vendor}pdf-runtime/pdf.min.mjs`),
    loadStylesheet(`${vendor}pdf-tools/oo-pdf-tools.css`),
  ]);
  Object.assign(globalThis, { PDFLib: pdfLib, pdfjsLib: pdfjs });
  pdfjs.GlobalWorkerOptions.workerSrc = `${vendor}pdf-runtime/pdf.worker.min.mjs`;
  const bundle = await import(/* @vite-ignore */ `${vendor}pdf-tools/oo-pdf-tools.js`) as EditorBundle;
  const orphans = await scanDesktopWindows(shell.claimOrphans, bundle);
  // 'islands': the chrome laid out as berg:work Image's (top: document and tools | file and panels; bottom: status).
  // 'manual': Properties opens on request only; formatting is in the mini toolbar at the object.
  const editor = bundle.mount(element, { locale: shell.language(), host: { capabilities: { shell: {
    // 'bergwork': berg:work's names, the marks it writes into PDFs and its settings keys (packages/pdf-editor brand.js).
    // Ctrl/⌘+K opens the command palette; no site command bar owns it here.
    version: 1, product: 'bergwork', commandPaletteKey: 'mod+k',
    chrome: 'islands', inspector: 'manual', setTitle: shell.setTitle, sample: shell.sample,
    desktop: shell.desktop,
    download: shell.download, openExternal: shell.openExternal, setFullscreen: shell.setFullscreen, back: shell.back, share: shell.share, print: shell.print,
  } } } });
  shell.onLanguageChange(() => editor.setLocale(shell.language()));
  return orphans ?? [];
}
