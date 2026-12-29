// Umbau U5b3: why a locked object opens no editor, and the request to read a page's text again. Moved verbatim out of
// pdf-tools-shell.jsx.
import { t as tr } from '../i18n.js';
import { showToast } from '../model/live-commit-runtime.js';

// F2 (U1d4): "Load again" on a row locked because its page's text lines could not be read: every such page.
export const PDF_RETRY_TEXT_LINES_EVENT = 'oo-pdf-retry-text-lines';

// Load again on a hint or a page's notice: every page whose text failed is read once more (PDF_RETRY_TEXT_LINES_EVENT).
export function requestTextLinesRetry() {
  window.dispatchEvent(new CustomEvent(PDF_RETRY_TEXT_LINES_EVENT));
}

// Session U1d4 finding B (rest): a Load again hint is about a page of the document it was shown in; another document
// takes it away (it stayed until closed, also over a document whose text was read). Its close button removes it.
export function dismissLoadAgainHints() {
  for (const toast of document.querySelectorAll('.toast.toast-persistent')) {
    if (toast.classList.contains('removing')) continue;
    if ([...toast.querySelectorAll('.toast-action')].some(action => action.textContent === 'Load again')) {
      toast.querySelector('.toast-close')?.click();
    }
  }
}

// A double click on a locked object opens no editor; this says why (PDF-F5).
export function showLockedObjectHint(reason = '', retryPageId = '') {
  // U1b: a text whose PDF object is not certain (identityLocked) says why instead of pointing to Layers.
  if (retryPageId) {
    // F2 (U1d4): a row locked because its page's text could not be read offers to read it again (every page whose
    // text failed: hints of two pages are one notice, review U1d4 finding 1).
    showToast(reason, 'info', 10_000, { action: { label: tr("Load again"), onClick: requestTextLinesRetry } });
    return;
  }
  showToast(reason || tr("This object is locked. Unlock it in Layers to edit it."), 'info');
}
