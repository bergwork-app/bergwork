/**
 * The berg:work PDF window: the design base's title bar (mark, wordmark, product, document, about, appearance and,
 * in the desktop app, the window buttons) above the editor. The editor follows html[data-theme], which
 * useAppearance sets, so the appearance menu switches both. Same window as berg:work Image (apps/bergwork-image/src/app/shell.tsx).
 */
import { choice, chooseLanguage, onLanguageChange, useLanguage } from './language';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Bot, Bug, Building2, Info, RefreshCw, ScrollText, Share2 } from 'lucide-react';
import { EnterpriseButton, EnterpriseDialog, legalLinks } from '@bergwork/ui/schliff/enterprise/Enterprise';
import { REPORT_TEXT, ReportDialog, editorLogLines } from '@bergwork/ui/schliff/agents/ReportDialog';
import { CONNECT_TEXT, ConnectDialog, type ConnectHost, type ConnectTarget } from '@bergwork/ui/schliff/agents/ConnectDialog';
import { MenuButton, TITLE_BAR_DE, TITLE_BAR_EN, TitleBar, TitleBarUpdate, TooltipLayer, useAppearance, type MenuEntry } from '@bergwork/ui';
import { DesktopOverlays, desktop, installDesktopDocuments, macPrint, openDialogDescription, reopenWindows, reportDownloadError, shouldClaimOrphans } from './desktopDocuments';
import { appVersion, desktopInvoke, desktopWindow, macWindow, openExternal, platformName, setWindowFullscreen, setWindowTitle, windowCall, wireDesktopWindow } from './desktopWindow';
import { mountEditor } from './editor';
import { HomeLink } from './homeLink';
import { SAMPLE_LABEL, openSample, takeSampleRequest } from './sample';
import { installLaunchQueue, openSharedFiles } from './launch-files';
import { UpdateDialog } from './updateDialog';
import { androidDownload, androidPrint, androidShare, installAndroidFiles, startIncoming } from './android-files';
import { androidBack } from './android-back';
import { followSystemBars } from './android-system-bars';
import { androidApp, inDesktopApp } from './platform';
import { checkForUpdates, openUpdateDialog, startUpdates, updateStrings, updatesAvailable, useUpdates } from './updates';
// @ts-expect-error plain ES module without types
import { showLicences } from './licenses-view.js';
// @ts-expect-error plain ES module without types
import { editorReady, installNativeFiles, openDocumentsFromSystem, saveDownload } from './native-files.js';

const APP_NAME = 'berg:work PDF';
/** The apps (desktop, Android) keep a plain logo and offer no sample; the web app at /app/pdf/ links back to the site. */
const inApp = inDesktopApp || androidApp;
const aboutText = (locale: 'de' | 'en') => locale === 'de' ? { about: 'Über berg:work PDF', licences: 'Lizenzen…', enterprise: 'Für Firmen…', share: 'Teilen' } : { about: 'About berg:work PDF', licences: 'Licences…', enterprise: 'For enterprise…', share: 'Share' };

/** „KI-Assistent verbinden“ (desktop app only): crates/agent-mcp/src/connect.rs writes this program with --mcp-stdio. */
const connectHost: ConnectHost = {
  list: () => desktopInvoke<ConnectTarget[]>('agent_targets'),
  connect: (assistant) => desktopInvoke<ConnectTarget[]>('agent_connect', { assistant }),
  disconnect: (assistant) => desktopInvoke<ConnectTarget[]>('agent_disconnect', { assistant }),
};

function Shell() {
  const locale = useLanguage();
  const ABOUT = aboutText(locale);
  const [appearance, setAppearance] = useAppearance();
  const [share] = useState(() => androidApp ? androidShare() : undefined);
  const [print] = useState(() => androidApp ? androidPrint() : macWindow ? macPrint : undefined);
  const [document, setDocument] = useState<{ readonly title: string; readonly dirty: boolean }>({ title: '', dirty: false });
  const [version, setVersion] = useState<string>();
  const [enterprise, setEnterprise] = useState(false);
  const [report, setReport] = useState(false);
  const [connect, setConnect] = useState(false);
  const updates = useUpdates();
  const stage = useRef<HTMLDivElement>(null);
  const window = useRef<HTMLDivElement>(null);

  const mounted = useRef(false);
  useEffect(() => {
    // The editor has no unmount, so it mounts once per page; StrictMode's second effect run finds it mounted.
    if (mounted.current) return;
    mounted.current = true;
    installNativeFiles({ openDialogDescription, reportDownloadError, fileActionsBlocked: desktop?.fileActionsBlocked });
    installAndroidFiles();
    if (androidApp) followSystemBars(window.current!);
    void appVersion().then(setVersion);
    void startUpdates();
    const sample = inApp ? undefined : { label: SAMPLE_LABEL, open: () => void openSample() };
    void mountEditor(stage.current!, {
      language: () => globalThis.document.documentElement.lang === 'de' ? 'de' : 'en', onLanguageChange,
      setTitle: (title, { dirty = false } = {}) => setDocument({ title, dirty }), sample, desktop, share, print,
      download: androidApp ? androidDownload : inDesktopApp ? (blob, name) => saveDownload(blob, name, reportDownloadError) : undefined,
      openExternal: inApp ? openExternal : undefined,
      claimOrphans: shouldClaimOrphans, setFullscreen: setWindowFullscreen, back: androidApp ? androidBack() : undefined,
    })
      .then((orphans) => {
        installDesktopDocuments();
        void openDocumentsFromSystem();
        void reopenWindows(orphans);
        // bergwork.app links to /app/pdf/?sample: the sample opens once the editor has restored its workspace.
        if (sample && takeSampleRequest()) void editorReady().then(openSample);
        // The installed web app: "Open with" and "Share" (see launch-files.ts).
        if (!inApp) void editorReady().then(() => { installLaunchQueue(); void openSharedFiles(); });
        // The Android app: "Open with" and "Share to berg:work PDF" (android-files.ts)
        if (androidApp) void editorReady().then(() => startIncoming((file) => new Promise((opened) => {
          globalThis.document.dispatchEvent(new CustomEvent('oo-open-file-pdf', { detail: { file, opened } }));
        })));
      });
  }, []);

  useEffect(() => {
    const titleBar = window.current?.querySelector<HTMLElement>('.bw-titlebar');
    return titleBar ? wireDesktopWindow(titleBar) : undefined;
  }, []);

  useEffect(() => {
    setWindowTitle(document.title ? `${document.dirty ? '• ' : ''}${document.title} — ${APP_NAME}` : APP_NAME);
  }, [document]);

  // Desktop app only: "Check for updates…" in the about menu (or why there are none here), and the title bar button
  // once an update is downloaded or right after one (see updates.ts).
  const checking = updates.phase === 'checking' || updates.phase === 'downloading';
  const updateEntries: MenuEntry[] = !updatesAvailable ? [] : updates.supported ? [{
    label: updates.phase === 'ready' ? updateStrings.ready : checking ? updateStrings.checking : updateStrings.check,
    icon: <RefreshCw size={16} strokeWidth={1.7} />, disabled: checking || updates.phase === 'installing',
    tip: updates.currentVersion ? updateStrings.versionChannel(updates.currentVersion, updates.channel) : undefined,
    onSelect: () => (updates.phase === 'ready' ? openUpdateDialog('ready') : void checkForUpdates()),
  }] : updates.reason ? [{ label: updateStrings.reason[updates.reason] ?? updates.reason, icon: <RefreshCw size={16} strokeWidth={1.7} />, disabled: true }] : [];
  const updateButton = (updates.phase === 'ready' || updates.phase === 'installing') && updates.info
    ? <TitleBarUpdate label={updates.phase === 'installing' ? updateStrings.installing : updateStrings.ready}
      tip={updateStrings.readyTip(updates.info.version)} busy={updates.phase === 'installing'} onClick={() => openUpdateDialog('ready')} />
    : updates.notice ? <TitleBarUpdate label={updateStrings.updated(updates.notice.to)} onClick={() => openUpdateDialog('notice')} /> : null;
  return (
    <div ref={window} className="bw-window">
      <TitleBar product="PDF"
        document={document.title} unsaved={document.dirty}
        appearance={appearance} onAppearance={setAppearance} strings={locale === 'de' ? TITLE_BAR_DE : TITLE_BAR_EN}
        actions={(<>
          {updateButton}
          {androidApp && document.title ? (
            <button type="button" className="bw-titlebar-button" aria-label={ABOUT.share} data-tip={ABOUT.share} onClick={() => void share?.request()}>
              <Share2 size={15} strokeWidth={1.7} />
            </button>
          ) : null}
          <EnterpriseButton locale={locale} onClick={() => setEnterprise(true)} />
          <MenuButton className="bw-titlebar-button" label={ABOUT.about} tip={ABOUT.about} entries={[
            { label: version ? `${APP_NAME} ${version}` : APP_NAME, disabled: true },
            ...updateEntries,
            { label: locale === 'de' ? 'Sprache' : 'Language', submenu: (['system', 'de', 'en'] as const).map(value => ({
              label: { system: 'System', de: 'Deutsch', en: 'English' }[value],
              checked: choice === value, onSelect: () => chooseLanguage(value),
            })) },
            { type: 'divider' },
            { label: ABOUT.licences, icon: <ScrollText size={16} strokeWidth={1.7} />, onSelect: () => void showLicences(inApp ? openExternal : undefined) },
            { label: ABOUT.enterprise, icon: <Building2 size={16} strokeWidth={1.7} />, onSelect: () => setEnterprise(true) },
            // Issue-Text und Link aufs Issue-Formular (schliff/agents): Version, Commit, System, Ereignisse ohne Texte
            { label: REPORT_TEXT[locale].menu, icon: <Bug size={16} strokeWidth={1.7} />, onSelect: () => setReport(true) },
            // AI assistants (Claude Code, Codex, Claude Desktop, VS Code) use this app through MCP – desktop app only
            ...(inDesktopApp ? [{ label: CONNECT_TEXT[locale].button, icon: <Bot size={16} strokeWidth={1.7} />, onSelect: () => setConnect(true) }] : []),
            { type: 'divider' },
            // Licence, terms, privacy and legal notice on bergwork.app (legalLinks in the design base), in the system browser.
            ...legalLinks(locale).map((link) => ({ label: link.label, onSelect: () => void openExternal(link.url) })),
          ]}>
            <Info size={15} strokeWidth={1.7} />
          </MenuButton>
        </>)}
        windowControls={desktopWindow && !macWindow ? {
          onMinimize: () => windowCall('minimize'), onMaximize: () => windowCall('toggleMaximize'), onClose: () => windowCall('close'),
        } : undefined} />
      {inApp ? null : <HomeLink root={window} />}
      <div ref={stage} id="pdf-workbench-root" className="bw-stage" />
      {inDesktopApp ? <DesktopOverlays /> : null}
      {inDesktopApp ? <UpdateDialog /> : null}
      {enterprise ? (
        <EnterpriseDialog locale={locale} request={{ product: 'PDF', version, platform: platformName() }}
          onClose={() => setEnterprise(false)} openUrl={openExternal} />
      ) : null}
      {connect ? <ConnectDialog locale={locale} host={connectHost} onClose={() => setConnect(false)} /> : null}
      {report ? (
        <ReportDialog locale={locale} onClose={() => setReport(false)} openUrl={openExternal}
          info={{ product: 'PDF', version, commit: __BERGWORK_COMMIT__, platform: platformName(), surface: inDesktopApp ? 'desktop' : 'web', locale,
            settings: { theme: appearance.theme, viewport: `${globalThis.innerWidth}x${globalThis.innerHeight}@${globalThis.devicePixelRatio}` }, logs: editorLogLines() }} />
      ) : null}
      <TooltipLayer />
    </div>
  );
}

export function renderShell(root: HTMLElement): void {
  createRoot(root).render(<StrictMode><Shell /></StrictMode>);
}
