import { t as tr } from '../i18n.js';
import React from 'react';
import { Note, ObjectHeader, PanelSection, Skeleton, ValueRow } from '../ui/index.js';

const MM_PER_PT = 25.4 / 72;
const NAMED_SIZES = [
  ['A0', 841, 1189], ['A1', 594, 841], ['A2', 420, 594], ['A3', 297, 420], ['A4', 210, 297], ['A5', 148, 210],
  ['A6', 105, 148], ['B4', 250, 353], ['B5', 176, 250], ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6],
];

// "A4 portrait" for a page that matches a named size within a millimetre and a half; empty for anything else.
export function pageFormatName(widthPt, heightPt) {
  const w = widthPt * MM_PER_PT;
  const h = heightPt * MM_PER_PT;
  const [short, long] = w <= h ? [w, h] : [h, w];
  const named = NAMED_SIZES.find(([, a, b]) => Math.abs(a - short) <= 1.5 && Math.abs(b - long) <= 1.5);
  if (!named) return '';
  return `${named[0]} ${Math.abs(w - h) <= 1.5 ? 'square' : w < h ? 'portrait' : 'landscape'}`;
}

const mm = value => String(Math.round(value * MM_PER_PT * 10) / 10);

/**
 * Properties with nothing selected: the page itself (format, size, rotation, scale) and how to select, so the panel is
 * never empty. `page` is { width, height, rotation } as the editor shows it (rotation already applied to the sizes).
 */
export function PageProperties({ page, pageNumber, scale = '', calibration = '' }) {
  if (!page) return null;
  const format = pageFormatName(page.width, page.height);
  const size = `${mm(page.width)} × ${mm(page.height)} mm`;
  return <div className="oo-pdf-page-properties">
    <ObjectHeader icon="file" title={tr("Page {pageNumber}", { pageNumber })} subtitle={format ? `${format} · ${size}` : size} />
    <PanelSection title={tr("Page")}>
      {format && <ValueRow label={tr("Format")}>{format}</ValueRow>}
      <ValueRow label={tr("Size")}>{size}</ValueRow>
      <ValueRow label={tr("Rotation")}>{`${((page.rotation || 0) % 360 + 360) % 360}°`}</ValueRow>
      {scale && <ValueRow label={tr("Scale")}>{scale}{calibration ? ` · ${calibration}` : ''}</ValueRow>}
    </PanelSection>
    <Note icon="mouse-pointer-2" className="oo-pdf-page-hint" title={tr("Shift+click adds more objects. Alt+click picks the object underneath when several lie on top of each other.")}>
      {tr("Select an object on the page.")}
    </Note>
  </div>;
}

/** The shape of the panel while an object's properties are still being read: rows at their final height, nothing jumps. */
export function PropertiesSkeleton() {
  return <div className="oo-pdf-properties-skeleton" role="status" aria-busy="true" aria-label={tr("Reading the object's properties")}>
    <div className="oo-ui-object">
      <Skeleton shape="box" width="32px" />
      <span className="oo-ui-object-text"><Skeleton width="70%" /><Skeleton width="40%" height="10px" /></span>
    </div>
    {[tr("Text"), tr("Font"), tr("Position & size")].map((title, index) => <PanelSection key={title} title={title}>
      <Skeleton shape="box" height={index === 0 ? '64px' : undefined} />
      <div className="oo-ui-field-row"><Skeleton shape="box" /><Skeleton shape="box" /></div>
    </PanelSection>)}
  </div>;
}
