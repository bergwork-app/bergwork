// Umbau U5b3: the warning that a text line runs into its neighbours or off the page. Moved verbatim out of
// pdf-tools-shell.jsx.
import { MIN_FIT_SCALE } from '../text/line-overflow.js';

export function TextOverflowWarning({ warning, fitting, onFit, onKeep }) {
  const percent = Math.round(warning.fitScale * 100);
  const where = warning.collisions ? 'into neighbouring content' : 'past the page edge';
  return (
    <div
      className="oo-pdf-text-overflow-warning"
      role="status"
      onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
      onDoubleClick={event => event.stopPropagation()}
    >
      <span>
        {fitting
          ? `Will be condensed to ${percent} % so it ends at its original right edge.`
          : `This line now runs ${Math.max(1, Math.round(warning.overflow))} pt past its original width ${where}.`}
      </span>
      {!warning.canFit && (
        <span>It does not fit: it would need {percent} % width (the minimum is {Math.round(MIN_FIT_SCALE * 100)} %). Shorten the text or keep it.</span>
      )}
      <div className="oo-pdf-text-overflow-actions">
        {warning.canFit && (
          <button type="button" className={fitting ? 'oo-pdf-ghost-button' : 'oo-pdf-primary'} onClick={onFit}>
            {fitting ? 'Use natural width' : 'Fit to original width'}
          </button>
        )}
        <button type="button" className="oo-pdf-ghost-button" onClick={onKeep}>Keep</button>
      </div>
    </div>
  );
}
