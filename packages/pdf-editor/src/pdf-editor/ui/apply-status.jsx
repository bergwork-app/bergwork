import { t as tr } from '../i18n.js';
import { useEffect, useLayoutEffect, useState } from 'react';

// "Applying change", and after it "Updating page" for as long as a page in view still shows the picture from before the
// last change. A change counts as done when it can be seen: after Undo and Redo the note went away with the native step,
// and the old picture stayed for up to 1.5 s more, as if the key had done nothing (picture-late-after-undo).
// A component of its own, so that a late picture does not render the whole editor twice.

/** Whether a page in the viewport shows an older revision than `revision` (-1: not drawn by PDFium, never late). */
function showsOlderPicture(viewport, revision) {
  const view = viewport.getBoundingClientRect();
  return [...viewport.querySelectorAll('.oo-pdf-page-surface[data-shown-revision]')].some(surface => {
    const shown = Number(surface.dataset.shownRevision);
    if (!(shown >= 0) || shown >= revision) return false;
    const box = surface.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom && box.right > view.left && box.left < view.right;
  });
}

// A page that cannot be drawn reports its own error; the note does not stay for it.
const LATE_LIMIT_MS = 15_000;

function usePictureLate(viewportRef, revision) {
  const [late, setLate] = useState(false);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !(revision > 0) || !showsOlderPicture(viewport, revision)) {
      setLate(false);
      return undefined;
    }
    setLate(true);
    const stop = () => { observer.disconnect(); clearTimeout(timer); setLate(false); };
    const observer = new MutationObserver(() => { if (!showsOlderPicture(viewport, revision)) stop(); });
    observer.observe(viewport, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-shown-revision'] });
    const timer = setTimeout(stop, LATE_LIMIT_MS);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [viewportRef, revision]);
  return late;
}

/**
 * `label`: what the editor is doing (null: nothing). `step`: a ref that is true from an Undo or Redo on; its note comes
 * at once when the picture is late, the one of other changes, whose new look is on screen already, only after a while.
 */
export function ApplyStatus({ label, live, step, revision, viewportRef, rootRef }) {
  const late = usePictureLate(viewportRef, revision);
  const shown = Boolean(label) || late;
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (late) root.dataset.picturePending = 'true';
    else delete root.dataset.picturePending;
  }, [late, rootRef]);
  useEffect(() => { if (!shown) step.current = false; }, [shown, step]);
  if (!shown) return null;
  return (
    <div className={`oo-pdf-apply-status ${live || !label ? 'is-live-update' : ''} ${step.current ? 'is-history-step' : ''}`}
      role="status" aria-live="polite">
      <span className="oo-pdf-spinner" aria-hidden="true" />
      <span>{label || tr("Updating page")}</span>
    </div>
  );
}
