/**
 * The berg:work Image window for the web: title bar (mark, wordmark, product, document, appearance) above the
 * editor. The editor follows the page's html[data-theme], which useAppearance sets, so the title bar's appearance
 * menu switches both. Desktop builds add the window buttons through their own host later. On the web the mark and
 * wordmark link back to bergwork.app, and the start screen offers a sample image (also opened by `?sample`).
 */
import '@bergwork/ui/styles.css';
// Schliff, die Gestaltung von berg:work Projects (Etappe e der UI-Core); main.tsx setzt html[data-look] vorher.
import '@bergwork/ui/schliff/look.css';
// Tinte (Studie 8, Rückmeldung 18.12.2026) und die OpenMoji, wie berg:work PDF.
import '@bergwork/ui/schliff/tinte.css';
import '@bergwork/ui/emoji/openmoji.css';
import './shell.css';
import './bergwork-image.css';
import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { TITLE_BAR_DE, TITLE_BAR_EN, TitleBar, TooltipLayer, resolvedTheme, useAppearance } from '@bergwork/ui';
import { EnterpriseButton } from '@bergwork/ui/schliff/enterprise/Enterprise';
import type { DocumentInfoV2, EditorHandleV2 } from '../../../packages/image-editor/contracts-v2';
import sampleUrl from '../../../packages/image-editor/src/app/sample/backpack.png?url';
import { HomeLink } from './homeLink';

const locale: 'de' | 'en' = navigator.language.startsWith('de') ? 'de' : 'en';
// The page is the app, so its language follows the UI (screen readers, hyphenation), as in the desktop frontend.
document.documentElement.lang = locale;
/** Desktop builds use src-tauri/frontend/ instead of this shell; the check keeps the web-only parts out regardless. */
const inDesktopApp = '__TAURI__' in globalThis;

/** Help › For enterprise… and the legal pages (MountEditorOptionsV2.legal), opened in a new tab or the mail program. */
const legal = {
  platform: 'Web',
  commit: __BERGWORK_COMMIT__,
  surface: 'web',
  openUrl(url: string) {
    if (url.startsWith('mailto:')) location.href = url;
    else window.open(url, '_blank', 'noopener');
  },
};

/** A product photo for trying background removal: offered on the start screen and opened by `?sample`. */
const sample = {
  name: 'backpack.png',
  async load(): Promise<Blob> {
    const response = await fetch(sampleUrl);
    if (!response.ok) throw new Error(`The sample image could not be loaded (HTTP ${response.status}).`);
    return response.blob();
  },
};

/** True when the address asks for the sample (bergwork.app links to /app/image/?sample); drops `?sample` for reloads. */
function takeSampleRequest(): boolean {
  const url = new URL(location.href);
  if (!url.searchParams.has('sample')) return false;
  url.searchParams.delete('sample');
  history.replaceState(history.state, '', url);
  return true;
}

/**
 * The document in the title bar: its name, then quieter its size. Unsaved changes are the title bar's own words next to
 * it (TitleBar `unsaved`, BW-UI-12: „Ungespeicherte Änderungen“ only while that is so), as in berg:work PDF.
 */
function documentLabel(info: DocumentInfoV2 | null): ReactNode {
  if (!info) return '';
  const size = info.width && info.height ? `${info.width.toLocaleString(locale)} × ${info.height.toLocaleString(locale)} px` : '';
  return <><strong>{info.title}</strong>{size ? <span className="bw-titlebar-document-facts">{` · ${size}`}</span> : null}</>;
}

function Shell() {
  const [appearance, setAppearance] = useAppearance();
  const [info, setInfo] = useState<DocumentInfoV2 | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorHandleV2 | null>(null);
  const window = useRef<HTMLDivElement>(null);
  const theme = resolvedTheme(appearance.theme);

  useEffect(() => {
    let handle: EditorHandleV2 | null = null, stop: (() => void) | undefined, cancelled = false;
    void (async () => {
      const [{ mountEditor }, { createBrowserHost }] = await Promise.all([import('../../../packages/image-editor/src/index'), import('../../../packages/image-editor/src/platform/browserHost')]);
      if (cancelled || !host.current) return;
      handle = await mountEditor(host.current, { host: createBrowserHost({ locale }), profile: 'lite', locale, theme, legal,
        ...(inDesktopApp ? {} : { sample }) });
      if (cancelled) { handle.destroy(); return; }
      editor.current = handle;
      stop = handle.subscribeDocument?.(setInfo);
      if (!inDesktopApp && takeSampleRequest()) void handle.openSample?.();
    })();
    return () => { cancelled = true; stop?.(); handle?.destroy(); };
    // The editor mounts once; later theme changes reach it through html[data-theme].
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const label = documentLabel(info);
  useEffect(() => { document.title = info?.width ? `${info.title} — berg:work Image` : 'berg:work Image'; }, [info]);
  return (
    <div ref={window} className="bw-window">
      <TitleBar product="Image"
        document={label} unsaved={Boolean(info?.modified)} appearance={appearance} onAppearance={setAppearance} strings={locale === 'de' ? TITLE_BAR_DE : TITLE_BAR_EN}
        actions={<EnterpriseButton locale={locale} onClick={() => editor.current?.showEnterprise?.()} />} />
      {inDesktopApp ? null : <HomeLink root={window} />}
      <div ref={host} className="bw-stage" />
      <TooltipLayer />
    </div>
  );
}

export function renderShell(root: HTMLElement): void {
  createRoot(root).render(<StrictMode><Shell /></StrictMode>);
}
