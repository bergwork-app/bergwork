/** A modal dialog: title, Properties-style rows, buttons with the main action last at the right (§8c). */
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Dialog(props: {
  readonly title: string;
  readonly children: ReactNode;
  readonly buttons: ReactNode;
  readonly onCancel: () => void;
  readonly onSubmit?: () => void;
  /** Text of any length: it scrolls by itself, while title, `footer` and buttons stay in sight. */
  readonly scrolling?: boolean;
  readonly footer?: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const { onCancel } = props;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  return createPortal(
    <div className="bw-dialog-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <form ref={ref} className={`bw-dialog${props.scrolling ? ' is-scrolling' : ''}`} role="dialog" aria-modal aria-label={props.title}
        onSubmit={(event) => { event.preventDefault(); props.onSubmit?.(); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); onCancel(); }
          if (!props.scrolling || event.key !== 'Tab') return;
          const stops = event.currentTarget.querySelectorAll<HTMLElement>('[tabindex="0"], button:enabled');
          const first = stops[0], last = stops[stops.length - 1];
          if (first && last && event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus({ preventScroll: true });
          }
        }}>
        <h2 className="bw-dialog-title">{props.title}</h2>
        <div className="bw-dialog-body" {...(props.scrolling ? { tabIndex: 0, role: 'group', 'aria-label': props.title } : {})}>{props.children}</div>
        {props.footer ? <div className="bw-dialog-footer">{props.footer}</div> : null}
        <div className="bw-dialog-buttons">{props.buttons}</div>
      </form>
    </div>,
    document.body,
  );
}
