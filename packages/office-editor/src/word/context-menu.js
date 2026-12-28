/**
 * The context menu of the page: clipboard, table rows and columns (when the caret is in a table), comment, link.
 * Items are plain menu items for the building block `Menu`; `command(id, params)` is the view's command runner.
 */
const run = (command, id, params) => () => { command(id, params); };

export function contextItems({ state, command, hasObject }) {
  const hasSelection = Boolean(state?.text);
  const inTable = state?.focus?.story === 'body' && (state?.focus?.path?.length || 0) > 1;
  const items = [
    { id: 'cut', label: 'Cut', icon: 'scissors', disabled: !hasSelection, onSelect: run(command, 'edit.cut') },
    { id: 'copy', label: 'Copy', icon: 'copy', disabled: !hasSelection, onSelect: run(command, 'edit.copy') },
    { id: 'paste', label: 'Paste', icon: 'clipboard', onSelect: run(command, 'edit.paste') },
    { id: 'paste-text', label: 'Paste as plain text', icon: 'clipboard', onSelect: async () => {
      try { const text = await navigator.clipboard.readText(); command('edit.pasteText', { text }); } catch { command('edit.pasteText'); }
    } },
  ];
  if (inTable) {
    items.push('separator',
      { id: 'row-above', label: 'Insert row above', icon: 'plus', onSelect: run(command, 'table.insertRowAbove') },
      { id: 'row-below', label: 'Insert row below', icon: 'plus', onSelect: run(command, 'table.insertRowBelow') },
      { id: 'col-left', label: 'Insert column left', icon: 'plus', onSelect: run(command, 'table.insertColumnLeft') },
      { id: 'col-right', label: 'Insert column right', icon: 'plus', onSelect: run(command, 'table.insertColumnRight') },
      { id: 'del-row', label: 'Delete row', icon: 'trash-2', danger: true, onSelect: run(command, 'table.deleteRow') },
      { id: 'del-col', label: 'Delete column', icon: 'trash-2', danger: true, onSelect: run(command, 'table.deleteColumn') },
      { id: 'del-table', label: 'Delete table', icon: 'trash-2', danger: true, onSelect: run(command, 'table.deleteTable') });
  }
  if (hasObject) {
    items.push('separator',
      { id: 'front', label: 'Bring forward', icon: 'layers', onSelect: run(command, 'arrange.bringForward') },
      { id: 'back', label: 'Send backward', icon: 'layers', onSelect: run(command, 'arrange.sendBackward') });
  }
  items.push('separator',
    { id: 'link', label: 'Link…', icon: 'link', onSelect: run(command, 'insert.link') },
    { id: 'comment', label: 'New comment…', icon: 'message-square', onSelect: run(command, 'review.newComment') });
  return items;
}
