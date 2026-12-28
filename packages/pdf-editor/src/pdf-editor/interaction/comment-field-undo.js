// @ts-check
// Ctrl+Z and Ctrl+Y in a comment's field: they belong to the text typed there as long as it has something to take back or to
// bring again, otherwise to the document. The field kept every one of them, so after a comment Undo and Redo stood still
// until the user clicked somewhere else (comment-field-keeps-undo).

/** @typedef {HTMLTextAreaElement & { pdfTyping?: { start: string, top: string, undone: boolean } }} CommentField */

/** The field got the focus: nothing typed yet. */
export function beginCommentTyping(/** @type {CommentField} */ field) {
  field.pdfTyping = { start: field.value, top: field.value, undone: false };
}

/** A change of the field: typing, or the browser's own undo and redo of it. */
export function noteCommentTyping(/** @type {CommentField} */ field, /** @type {string | undefined} */ inputType) {
  const typing = field.pdfTyping;
  if (!typing) return;
  if (inputType === 'historyUndo') typing.undone = true;
  else if (inputType === 'historyRedo') typing.undone = field.value !== typing.top;
  else { typing.top = field.value; typing.undone = false; }
}

/** Whether this Undo or Redo is the field's own. */
export function commentFieldUndoes(/** @type {CommentField} */ field, /** @type {'undo' | 'redo'} */ direction) {
  const typing = field.pdfTyping;
  if (!typing) return false;
  return direction === 'undo' ? field.value !== typing.start : typing.undone;
}
