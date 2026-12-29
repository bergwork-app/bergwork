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
      <Input label="Move to" prefix="Move to" numeric inputMode="numeric" enterKeyHint="go"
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
      <IconButton type="submit" label="Move to position" icon="check" disabled={disabled || !valid} />
    </form>
  );
}

export function PageActions({ pageCount, selectedPages, structureBusy, rotationBusy, onMovePage, onMoveTo,
  onDuplicatePage, onDeletePage, onRotateAll }) {
  const several = selectedPages.length > 1;
  const keepsNoPage = selectedPages.length >= pageCount;
  const disabled = !pageCount || structureBusy;
  return (
    <div className="oo-pdf-page-actions" role="toolbar" aria-label="Page actions">
      <div className="oo-pdf-page-actions-row">
        <IconButton label="Move up" icon="arrow-up" title={several ? 'Move the selected pages up' : 'Move page up'}
          disabled={disabled || selectedPages[0] <= 0} onClick={() => onMovePage(-1)} />
        <IconButton label="Move down" icon="arrow-down" title={several ? 'Move the selected pages down' : 'Move page down'}
          disabled={disabled || selectedPages.at(-1) >= pageCount - 1} onClick={() => onMovePage(1)} />
        <MoveToPosition key={selectedPages.join(',')} selectedPages={selectedPages} pageCount={pageCount}
          disabled={disabled || keepsNoPage} onMove={onMoveTo} />
      </div>
      <div className="oo-pdf-page-actions-row">
        <IconButton label="Duplicate" icon="copy" disabled={disabled} title={several ? 'Duplicate the selected pages' : 'Duplicate page'}
          onClick={onDuplicatePage} />
        <IconButton label="Delete page" icon="trash-2" disabled={disabled || keepsNoPage} onClick={onDeletePage}
          title={keepsNoPage ? 'A PDF must keep at least one page.' : several ? 'Delete the selected pages' : 'Delete page'} />
        <span>All</span>
        <IconButton label="Rotate all left" icon="rotate-ccw-square" disabled={!pageCount || rotationBusy} onClick={() => onRotateAll(-90)} />
        <IconButton label="Rotate all right" icon="rotate-cw-square" disabled={!pageCount || rotationBusy} onClick={() => onRotateAll(90)} />
      </div>
    </div>
  );
}
