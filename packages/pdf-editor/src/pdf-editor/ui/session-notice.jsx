import { t as tr } from '../i18n.js';
import React, { useState } from 'react';
import { Button } from './button.jsx';
import { cx } from './icon.jsx';

/**
 * A lasting notice about the open document, above the page: what is the case (`title`), one short sentence (`children`)
 * and its action. `row` puts the action beside the text: one line less of the page on a phone. Tones: warning (default)
 * and info.
 */
export function SessionNotice({ title, tone = 'warning', row = false, actions, children, className, ...rest }) {
  return <div role="status" {...rest}
    className={cx('oo-pdf-session-notice', 'is-actionable', tone === 'info' && 'is-info', row && 'is-row', className)}>
    <div className="oo-pdf-session-notice-text">
      <strong>{title}</strong>
      {children && <span>{children}</span>}
    </div>
    {actions && <div className="oo-pdf-session-notice-actions">{actions}</div>}
  </div>;
}

/** The document is being edited in another tab (document-handover.js): `phase` is waiting | busy, or nothing. */
export function editedElsewhereText({ phase, unsaved } = {}) {
  if (phase === 'waiting') return tr("The other tab is finishing its last changes.");
  if (phase === 'busy') return tr("The other tab is still busy. Try again in a moment.");
  if (unsaved) return tr("Changes only this tab has are kept as a copy.");
  return tr("You can only read it here.");
}

export function RecoveryChoice({ choice, readOnly }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await choice.saveCopy();
    } catch {
      setError(tr("The copy could not be saved. Your original draft is still here."));
    } finally { setSaving(false); }
  };
  const later = choice.count - 1;
  const title = tr("Some changes could not be restored");
  return (
    <SessionNotice className="is-recovery-choice" role="alert" title={title} aria-label={title} actions={<>
      <Button disabled={saving} onClick={choice.retry}>{tr("Retry recovery")}</Button>
      <Button variant="primary" busy={saving} onClick={save}>{tr("Save a copy")}</Button>
      {choice.tryLegacy && <Button disabled={saving} onClick={choice.tryLegacy}>{tr("Restore all")}</Button>}
      <Button variant={readOnly ? 'secondary' : 'danger'} disabled={saving} onClick={choice.accept}>
        {readOnly ? tr("View earlier changes") : tr("Discard {v1} {v2} and continue", { v1: choice.count, v2: choice.count === 1 ? tr("change") : tr("changes") })}
      </Button>
    </>}>
      <span>{choice.description}{later ? tr.plural(" and {n} later change", " and {n} later changes", later) : ''}</span>
      <span>{tr("You can save a copy with all earlier changes. Your original draft is still saved.")}</span>
      {choice.tryLegacy && <span>{tr("If you restore all changes, check this line before saving. Only part of it may have changed.")}</span>}
      {error && <span>{error}</span>}
    </SessionNotice>
  );
}
