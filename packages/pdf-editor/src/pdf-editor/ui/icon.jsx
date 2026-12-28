import React, { useMemo } from 'react';
import { icon as iconMarkup } from '../../../../web-kit/src/icons.js';

/** An icon by name from the shared set (packages/web-kit/src/icons.js), or any React node. Always decorative. */
export function UiIcon({ name, className = '' }) {
  // The markup object is kept per name: React 19 sets innerHTML again for a new object on every render, which replaced the
  // icon under the pointer between mouse down and mouse up, so the click never arrived (the first click in a panel).
  const html = useMemo(() => (typeof name === 'string' ? { __html: iconMarkup(name) } : null), [name]);
  if (name == null || name === false) return null;
  if (!html) return <span className={`oo-ui-icon ${className}`.trim()} aria-hidden="true">{name}</span>;
  return <span className={`oo-ui-icon ${className}`.trim()} aria-hidden="true" dangerouslySetInnerHTML={html} />;
}

/** Joins class names, skipping empty ones. */
export function cx(...names) {
  return names.filter(Boolean).join(' ');
}

/** Spinner for busy states (Button, ProgressBanner). */
export function UiSpinner() {
  return <span className="oo-ui-spinner" aria-hidden="true" />;
}
