import React from 'react';
import { IconButton, ToggleButton } from '../../../pdf-editor/src/pdf-editor/ui/index.js';

/**
 * Placeholder for the ribbon (M1): undo, redo, bold, italic, underline from the Fernwork building blocks. The command
 * UI (src/commands, src/ui: buildCommandModel, <OfficeRibbon model state onRun />) replaces this component; the
 * contract is `format` = result of format.state and `onRun(id, params)`.
 */
export function OfficeToolbar({ format, onRun, disabled = false }) {
  const f = format || {};
  return <div className="oo-office-toolbar" role="toolbar" aria-label="Formatting">
    <IconButton icon="undo-2" label="Undo" shortcut="Ctrl+Z" disabled={disabled} onClick={() => onRun('edit.undo', {})} />
    <IconButton icon="redo-2" label="Redo" shortcut="Ctrl+Y" disabled={disabled} onClick={() => onRun('edit.redo', {})} />
    <span className="oo-office-toolbar-sep" aria-hidden="true" />
    <ToggleButton icon="bold" label="Bold" shortcut="Ctrl+B" pressed={Boolean(f.bold)} disabled={disabled}
      onPressedChange={(value) => onRun('format.bold', { value })} />
    <ToggleButton icon="italic" label="Italic" shortcut="Ctrl+I" pressed={Boolean(f.italic)} disabled={disabled}
      onPressedChange={(value) => onRun('format.italic', { value })} />
    <ToggleButton icon="underline" label="Underline" shortcut="Ctrl+U" pressed={Boolean(f.underline && f.underline !== 'none')} disabled={disabled}
      onPressedChange={(value) => onRun('format.underline', { value })} />
  </div>;
}
