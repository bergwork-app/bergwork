import { t as tr } from '../i18n.js';
import {
  BUNDLED_FONT_LIBRARY,
  libraryFace,
  libraryFaceUrl,
  libraryFontOptionValue,
} from './bundled-font-library.js';
import { twinOfStandardFace } from '../text/letters-outside-standard-faces.js';

export const PDF_STANDARD_FONT_OPTIONS = Object.freeze([
  { id: 'helvetica', label: 'Helvetica', family: 'Arial, Helvetica, sans-serif', pdf: 'helvetica' },
  { id: 'helveticaBold', label: 'Helvetica Bold', family: 'Arial, Helvetica, sans-serif', pdf: 'helveticaBold' },
  { id: 'helveticaItalic', label: 'Helvetica Italic', family: 'Arial, Helvetica, sans-serif', pdf: 'helveticaItalic' },
  { id: 'helveticaBoldItalic', label: 'Helvetica Bold Italic', family: 'Arial, Helvetica, sans-serif', pdf: 'helveticaBoldItalic' },
  { id: 'times', label: 'Times', family: '"Times New Roman", Times, serif', pdf: 'timesRoman' },
  { id: 'timesBold', label: 'Times Bold', family: '"Times New Roman", Times, serif', pdf: 'timesBold' },
  { id: 'timesItalic', label: 'Times Italic', family: '"Times New Roman", Times, serif', pdf: 'timesItalic' },
  { id: 'timesBoldItalic', label: 'Times Bold Italic', family: '"Times New Roman", Times, serif', pdf: 'timesBoldItalic' },
  { id: 'courier', label: 'Courier', family: '"Courier New", Courier, monospace', pdf: 'courier' },
  { id: 'courierBold', label: 'Courier Bold', family: '"Courier New", Courier, monospace', pdf: 'courierBold' },
  { id: 'courierItalic', label: 'Courier Italic', family: '"Courier New", Courier, monospace', pdf: 'courierItalic' },
  { id: 'courierBoldItalic', label: 'Courier Bold Italic', family: '"Courier New", Courier, monospace', pdf: 'courierBoldItalic' },
  { id: 'impact', get label() { return tr("Headline (Helvetica Bold)"); }, family: 'Arial, Helvetica, sans-serif', pdf: 'helveticaBold' },
  { id: 'script', get label() { return tr("Signature (Times Italic)"); }, family: '"Times New Roman", Times, serif', pdf: 'timesItalic' },
]);

// A native frame cannot mix embedded and standard fonts. For part of an embedded
// frame use the same bundled twins as the fallback for letters outside WinAnsi.
// Family choices keep the word's bold/italic traits, named cuts set them.
export function embeddedStandardChoice(id) {
  const option = PDF_STANDARD_FONT_OPTIONS.find(item => item.id === id);
  if (!option) return null;
  const { entry, face } = twinOfStandardFace(option.pdf);
  return { entry, face: ['times', 'courier', 'helvetica'].includes(id) ? null : face };
}

// Both the whole-text and range-aware inspectors consume this builder. The
// callers only adapt document-resource values and standard-face values to the
// kind of edit they perform; the four groups and bundled catalogue stay one
// canonical list.
export function buildPdfFontOptionGroups({
  documentOptions = [],
  standardValue = option => option.id,
  allowLibrary = false,
} = {}) {
  const groups = [{ label: tr("This PDF"), options: documentOptions }];
  groups.push({
    label: tr("Standard PDF fonts"),
    options: PDF_STANDARD_FONT_OPTIONS.map(option => ({
      value: standardValue(option),
      label: option.label,
      fontFamily: option.family,
    })),
  });
  if (!allowLibrary) return groups;
  groups.push({
    label: tr("Fits Office fonts"),
    options: BUNDLED_FONT_LIBRARY.filter(entry => entry.fits?.length).map(entry => {
      const face = libraryFace(entry);
      return {
        value: libraryFontOptionValue(entry.id),
        label: entry.label,
        tag: `fits ${entry.fits.map(rule => rule.label).join(', ')}`,
        preview: { url: libraryFaceUrl(face), weight: face.weight, style: face.style },
      };
    }),
  });
  groups.push({
    label: tr("Library"),
    options: BUNDLED_FONT_LIBRARY.filter(entry => !entry.fits?.length).map(entry => {
      const face = libraryFace(entry);
      const like = entry.like?.map(rule => rule.label).join(', ');
      return {
        value: libraryFontOptionValue(entry.id),
        label: entry.label,
        tag: like ? `like ${like}` : ['mono', 'display', 'handwriting'].includes(entry.category) ? entry.category : '',
        preview: { url: libraryFaceUrl(face), weight: face.weight, style: face.style },
      };
    }),
  });
  return groups;
}
