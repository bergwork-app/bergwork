import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import styles from './editor.module.css';
import { droppedFiles } from './dropFiles';
import type { EditorController } from './controller';
import { useSessionSelector, useWorkspaceSelector } from './hooks';
import { CanvasView } from './canvas/CanvasView';
import { NewCanvasSheet } from './Dialogs';
import { Icon } from './icons';
import type { LayerLockBlocker } from '../core/locks';
import { isProjectFile } from './projectFiles';
import { markUiRender } from './performance';

/** Hosts the canvas view; shows the New Canvas welcome when the tab has no document; accepts file drops. */
export function CanvasPane({ controller }: { controller: EditorController }) {
  markUiRender('CanvasPane');
  const host = useRef<HTMLDivElement>(null);
  useWorkspaceSelector(controller, (workspace) => workspace.selectedId);
  const session = controller.session;
  useSessionSelector(session, (current) => !!current.document);
  const opening = useSessionSelector(session, current => !current.document && current.isProjectBusy);
  const [dropping, setDropping] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const view = new CanvasView(controller);
    host.current!.append(view.element);
    controller.canvasView = view;
    for (const setup of controller.canvasSetups) setup(view);
    void view.start().then(() => {
      if (view.failure) setFailure(view.failure);
      controller.attachCanvas(view);
    });
    return () => {
      controller.attachCanvas(null);
      controller.canvasView = null;
      view.destroy();
    };
  }, [controller]);
  return (
    <div ref={host} className={`${styles.canvasPane} ${dropping ? styles.dropTarget : ''}`} data-testid="canvas-pane"
      onDragOver={(event) => {
        if (![...event.dataTransfer.types].includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDropping(false);
        const rect = host.current!.getBoundingClientRect();
        const destination = controller.workspace.current;
        const doc = destination.session.document;
        const point = doc ? controller.session.viewport.documentPoint({ x: event.clientX - rect.left, y: event.clientY - rect.top }, doc) : null;
        const altKey = event.altKey;
        void droppedFiles(event.dataTransfer).then(async ({ files, folders }) => {
          if (altKey && controller.placeContentFiles) { void controller.placeContentFiles(files, point); return; }
          const archives = files.filter((f) => isProjectFile(f.name));
          const images = files.filter((f) => !isProjectFile(f.name));
          // Opening an archive can replace an empty destination or select another tab.
          if (images.length) await controller.importFiles(images, destination, folders ? null : point);
          for (const archive of archives) void controller.openArchive(archive, archive.name).catch((error) => controller.reportError('open-failed', error));
        }).catch((error) => controller.reportError('import-failed', error));
      }}>
      {opening ? <ProjectOpening key={`opening-${controller.workspace.selectedId}`} controller={controller} />
        : !session.document ? <NewCanvasSheet controller={controller} welcome /> : null}
      {failure ? <div className={styles.canvasMessage} role="alert">{failure}</div> : null}
      <LockNotice key={controller.workspace.selectedId} controller={controller} />
      <EightBitNotice controller={controller} />
      <SaveNotice controller={controller} />
      <SaveProgress controller={controller} />
    </div>
  );
}

function ProjectOpening({ controller }: { controller: EditorController }) {
  const preview = useSessionSelector(controller.session, current => current.projectPreview);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!preview || !image.current) return;
    const url = URL.createObjectURL(preview);
    image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [preview]);
  return (
    <div className={styles.projectOpening} role="status" data-testid="project-opening">
      {preview ? <img ref={image} alt="" data-testid="project-preview" onError={event => { event.currentTarget.hidden = true; }} /> : null}
      <span>{controller.t('Opening…')}</span>
    </div>
  );
}

const LOCK_MESSAGES: Record<LayerLockBlocker['code'], string> = {
  'layer-lock-all': 'is locked.',
  'layer-lock-pixels': 'has locked pixels.',
  'layer-lock-position': 'has a locked position.',
  'layer-clear-not-pixels': 'is not a pixel layer.',
  'layer-lock-transparency': 'has locked transparency.',
  'clone-on-mask': 'has a mask selected. Select the image to clone pixels.',
  'layer-not-pixels': 'is not a pixel layer. Paint on a new layer instead.',
};

/**
 * Says why an edit did nothing when a layer lock refused it (Photoshop: "Could not complete your request because the layer
 * is locked"). Not modal: it fades after a few seconds, so a refused brush stroke does not need a click to dismiss.
 */
function LockNotice({ controller }: { controller: EditorController }) {
  markUiRender('LockNotice');
  const session = controller.session;
  const blocker = useSessionSelector(session, current => current.lastEditBlocker);
  const initial = useRef(blocker);
  const t = controller.t;
  const [shown, setShown] = useState<LayerLockBlocker | null>(null);
  useEffect(() => {
    if (!blocker || blocker === initial.current) return;
    setShown(blocker);
    const timer = setTimeout(() => setShown(null), 3500);
    return () => clearTimeout(timer);
  }, [blocker]);
  if (!shown) return null;
  const source = session.layer(shown.sourceLayerId);
  const layer = session.layer(shown.layerId);
  if (!layer) return null;
  const name = source?.name.trim() || layer.name.trim() || t(layer.kind === 'text' ? 'Text layer' : 'Layer');
  const inherited = shown.sourceLayerId !== shown.layerId && source?.kind === 'group';
  const quoted = controller.locale === 'de' ? `„${name}“` : `“${name}”`;
  return (
    <div className={styles.lockNotice} role="status" data-testid="lock-notice" data-code={shown.code}>
      {shown.code === 'clone-on-mask' || shown.code === 'layer-not-pixels' || shown.code === 'layer-clear-not-pixels' ? null : <Icon name="lock" size={14} />}
      <span>{inherited ? `${t('Folder')} ${quoted} ${t(LOCK_MESSAGES[shown.code])}` : `${quoted} ${t(LOCK_MESSAGES[shown.code])}`}</span>
    </div>
  );
}

function SaveProgress({ controller }: { controller: EditorController }) {
  const { session } = controller;
  const visible = useSessionSelector(session, current => current.isSaving);
  const progress = useSyncExternalStore(session.subscribeSaveProgress, () => visible ? session.saveProgress : null);
  if (!progress) return null;
  return (
    <div className={`${styles.lockNotice} ${styles.saveProgress}`} data-testid="save-progress">
      <span role="status">{controller.t(progress.phase)}{progress.mb ? ` ${progress.mb} MB` : ''}</span>
      {progress.cancel ? <button type="button" className={styles.iconButton} onClick={progress.cancel}>{controller.t('Cancel')}</button> : null}
    </div>
  );
}

const SAVE_NOTICE_MS = 15_000;
/** After a save that is complete but will not open whole again. Stays longer than the others: it asks to keep a file. */
function SaveNotice({ controller }: { controller: EditorController }) {
  const session = controller.session, t = controller.t;
  useSessionSelector(session, (current) => current.saveNotice);
  const notice = session.saveNotice;
  const [, redraw] = useState(0);
  const left = notice ? notice.at + SAVE_NOTICE_MS - Date.now() : 0;
  useEffect(() => {
    if (!notice || left <= 0) return;
    const timer = setTimeout(() => redraw((count) => count + 1), left);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice || left <= 0) return null;
  const names = notice.layers.slice(0, 3).map((name) => (controller.locale === 'de' ? `„${name}“` : `“${name}”`)).join(', ')
    + (notice.layers.length > 3 ? ' …' : '');
  return (
    <div className={styles.lockNotice} role="status" data-testid="save-notice">
      <span>{t('Saved. Parts may be missing when you open the project again')}{names ? `: ${names}` : ''}.{notice.photoshop ? ` ${t('Keep the Photoshop file.')}` : ''}</span>
    </div>
  );
}

const EIGHT_BIT_NOTICE_MS = 5000;

/** Merge or Copy Merged of 16-bit layers gives 8 bits per channel: said once per document, in the same quiet way. */
function EightBitNotice({ controller }: { controller: EditorController }) {
  const session = controller.session;
  useSessionSelector(session, (current) => current.eightBitNotice);
  const notice = session.eightBitNotice;
  const [, redraw] = useState(0);
  const left = notice ? notice.at + EIGHT_BIT_NOTICE_MS - Date.now() : 0;
  useEffect(() => {
    if (!notice || left <= 0) return;
    const timer = setTimeout(() => redraw((count) => count + 1), left);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice || left <= 0 || session.document?.id !== notice.documentId) return null;
  return (
    <div className={styles.lockNotice} role="status" data-testid="eight-bit-notice">
      <span>{controller.t('The result has 8 bits per channel.')}</span>
    </div>
  );
}
