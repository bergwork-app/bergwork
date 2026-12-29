import { t as tr } from '../i18n.js';
import React, { useEffect, useId, useRef } from 'react';
import { IconButton } from './button.jsx';
import { checkLabel, checkOnClose } from './contracts.js';
import { cx } from './icon.jsx';
import { pushLayer } from './open-layers.js';

/**
 * The inside of a dialog: title row with Close, body, actions at the end. `Dialog` shows it modally; the gallery and
 * panels that embed the same content show it in place.
 */
export function DialogSurface({ title, titleId, description, onClose, closeLabel = tr("Close"), actions, size = 'md',
  className, children, ...rest }) {
  return <div {...rest} className={cx('oo-ui-dialog-surface', `is-${size}`, className)}>
    <div className="oo-ui-dialog-head">
      <h2 className="oo-ui-dialog-title" id={titleId}>{title}</h2>
      {onClose && <IconButton icon="x" label={closeLabel} shortcut="Esc" onClick={() => onClose('button')} />}
    </div>
    {description && <p className="oo-ui-dialog-description">{description}</p>}
    {children != null && <div className="oo-ui-dialog-body">{children}</div>}
    {actions && <div className="oo-ui-dialog-actions">{actions}</div>}
  </div>;
}

const CONTROLS = 'a[href], button, input, select, textarea, [tabindex]';

/** Tab goes round inside the dialog: past its last control the browser left it for the window's own bars. */
function keepFocusInside(event, dialog) {
  if (event.key !== 'Tab' || event.defaultPrevented || !dialog) return;
  const controls = [...dialog.querySelectorAll(CONTROLS)].filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length > 0);
  const [from, to] = event.shiftKey ? [controls[0], controls.at(-1)] : [controls.at(-1), controls[0]];
  if (!to || (document.activeElement !== from && document.activeElement !== dialog)) return;
  event.preventDefault();
  to.focus();
}

/**
 * A modal dialog in the browser's top layer: centred, never larger than the window (the body scrolls), above every
 * island and the fullscreen editor, focus kept inside. Escape, the Close button and a click on the backdrop call
 * `onClose`; `title` and `onClose` are required. Put the buttons in `actions` (primary last).
 */
export function Dialog({ open = true, title, onClose, closeOnBackdrop = true, className, ...rest }) {
  checkLabel('Dialog', title);
  checkOnClose('Dialog', onClose);
  const ref = useRef(null);
  const titleId = `oo-ui-dialog-${useId()}`;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const node = ref.current;
    if (!node || !open) return undefined;
    const opener = document.activeElement;
    if (!node.open) {
      try { node.showModal(); } catch { node.setAttribute('open', ''); }
    }
    const cancel = event => { event.preventDefault(); closeRef.current?.('escape'); };
    node.addEventListener('cancel', cancel);
    const removeLayer = pushLayer({ close: reason => closeRef.current?.(reason) });
    return () => {
      removeLayer();
      node.removeEventListener('cancel', cancel);
      if (node.open) node.close();
      // The browser gives the focus back only to a dialog still in the page; this one is gone by now.
      const focus = document.activeElement;
      if ((!focus || focus === document.body) && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return <dialog ref={ref} className={cx('oo-ui-dialog', className)} aria-labelledby={titleId}
    onKeyDown={event => { event.stopPropagation(); keepFocusInside(event, ref.current); }}
    onPointerDown={event => {
      if (closeOnBackdrop && event.target === ref.current) closeRef.current?.('backdrop');
    }}>
    <DialogSurface {...rest} title={title} titleId={titleId} onClose={reason => closeRef.current?.(reason)} />
  </dialog>;
}
