import { t as tr } from '../i18n.js';
import React, { useState } from 'react';
import { IconButton, Input, stepNumberText } from '../ui/index.js';
import { pagePositionGap } from './page-selection.js';

function MoveToPosition({ selectedPages, pageCount, disabled, onMove }) {
  const [draft, setDraft] = useState(null);
  const position = draft ?? String((selectedPages[0] ?? 0) + 1);
  const valid = /^-?\d+$/u.test(position);
  return (
    <form className="oo-pdf-page-position" onSubmit={event => {
      event.preventDefault();
      if (disabled || !valid) return;
      setDraft(null);
      event.currentTarget.querySelector('input')?.blur();
      onMove(pagePositionGap(selectedPages, pageCount, Number(position)));
    }}>
      <Input label={tr("Move to")} prefix={tr("Move to")} numeric inputMode="numeric" enterKeyHint="go"
        disabled={disabled} value={position} invalid={!valid && Boolean(position)}
        onFocus={event => event.target.select()} onChange={event => setDraft(event.target.value.trim())}
        onStep={(direction, modifiers) => setDraft(stepNumberText(position, direction, {
          ...modifiers, min: 1, max: pageCount - selectedPages.length + 1, integer: true, fallback: 1,
        }))}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setDraft(null);
            event.target.blur();
          }
        }} />
      <IconButton type="submit" label={tr("Move to position")} icon="check" disabled={disabled || !valid} />
    </form>
  );
}

export function PageActions({ pageCount, selectedPages, structureBusy, rotationBusy, onMovePage, onMoveTo,
  onDuplicatePage, onDeletePage, onRotateAll }) {
  const several = selectedPages.length > 1;
  const keepsNoPage = selectedPages.length >= pageCount;
  const disabled = !pageCount || structureBusy;
  return (
    <div className="oo-pdf-page-actions" role="toolbar" aria-label={tr("Page actions")}>
      <div className="oo-pdf-page-actions-row">
        <IconButton label={tr("Move up")} icon="arrow-up" title={several ? tr("Move the selected pages up") : tr("Move page up")}
          disabled={disabled || selectedPages[0] <= 0} onClick={() => onMovePage(-1)} />
        <IconButton label={tr("Move down")} icon="arrow-down" title={several ? tr("Move the selected pages down") : tr("Move page down")}
          disabled={disabled || selectedPages.at(-1) >= pageCount - 1} onClick={() => onMovePage(1)} />
        <MoveToPosition key={selectedPages.join(',')} selectedPages={selectedPages} pageCount={pageCount}
          disabled={disabled || keepsNoPage} onMove={onMoveTo} />
      </div>
      <div className="oo-pdf-page-actions-row">
        <IconButton label={tr("Duplicate")} icon="copy" disabled={disabled} title={several ? tr("Duplicate the selected pages") : tr("Duplicate page")}
          onClick={onDuplicatePage} />
        <IconButton data-pdf-action="Delete page" label={tr("Delete page")} icon="trash-2" disabled={disabled || keepsNoPage} onClick={onDeletePage}
          title={keepsNoPage ? tr("A PDF must keep at least one page.") : several ? tr("Delete the selected pages") : tr("Delete page")} />
        <span>{tr("All")}</span>
        <IconButton label={tr("Rotate all left")} icon="rotate-ccw-square" disabled={!pageCount || rotationBusy} onClick={() => onRotateAll(-90)} />
        <IconButton label={tr("Rotate all right")} icon="rotate-cw-square" disabled={!pageCount || rotationBusy} onClick={() => onRotateAll(90)} />
      </div>
    </div>
  );
}
