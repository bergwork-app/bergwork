// AcroForm authoring operates on a native document checkpoint. The caller
// commits the returned PDF and its widget projection as one undoable change.
import { roundedPdfNumber } from './pdf-number.js';
import { updateFieldAppearancesMasked } from './form-field-appearance.js';

export function normalizeFormDesignerWidgets(value) {
  return Array.isArray(value) ? value.filter(item => item?.pageId && item?.annotation?.fieldName) : null;
}

// PDFium's DISTINCT page duplication preserves byte-string field names. Some
// producers encode /T as UTF-16 while PDF.js and pdf-lib expose the appended
// native suffix with slightly different separator/replacement characters.
// Exact names remain authoritative; this key is only a unique fallback for
// locating that same field across the two decoders.
export function formFieldNameIdentity(value) {
  return String(value || '').normalize('NFKC').replace(/[\s\uFFFD]/gu, '');
}

export function formFieldNamesCompatible(left, right) {
  if (left === right) return true;
  if (!/[\u2028\uFFFD]/u.test(`${left}${right}`)) return false;
  return formFieldNameIdentity(left) === formFieldNameIdentity(right);
}

// The fonts a field can use (PDF-XChange offers the standard faces for new and existing fields): /DA resource name and
// the standard font it names in the form's /DR (formular3).
export const FORM_FIELD_FONTS = Object.freeze([
  { key: 'Helv', label: 'Helvetica', standard: 'Helvetica' },
  { key: 'HeBo', label: 'Helvetica Bold', standard: 'HelveticaBold' },
  { key: 'TiRo', label: 'Times', standard: 'TimesRoman' },
  { key: 'TiBo', label: 'Times Bold', standard: 'TimesRomanBold' },
  { key: 'Cour', label: 'Courier', standard: 'Courier' },
  { key: 'CoBo', label: 'Courier Bold', standard: 'CourierBold' },
]);
export const FORM_BORDER_STYLES = Object.freeze({ solid: 'S', dashed: 'D', beveled: 'B', inset: 'I', underline: 'U' });
// /F of a widget for PDF-XChange's „Form field is“ choice.
export const FORM_FIELD_VISIBILITY = Object.freeze({ visible: 4, hidden: 2, noprint: 0, hiddenprint: 32 | 4 });

function hexColorComponents(hex) {
  const match = /^#?([0-9a-f]{6})$/iu.exec(String(hex || ''));
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(byte => Math.round(byte / 255 * 1000) / 1000);
}

/**
 * A field's look and options as PDF-XChange's field properties set them (formular3, Rückmeldung 2026-12-10:
 * Eigenschaften von Formularfeldern fehlten ganz, z. B. die Schriftfarbe): /DA (font, size, auto = 0, colour) on the
 * field and its widgets with the font in /DR, /Q, /MK colours, /BS width and style, /F visibility, /Ff read-only,
 * multiline and comb, /MaxLen, /DV. Returns whether the widgets need a new appearance.
 */
export function applyFormFieldAppearance(PDFLib, pdf, form, field, appearance = null) {
  if (!appearance) return false;
  const { PDFName, PDFDict, PDFString, PDFHexString, PDFNumber } = PDFLib;
  const name = key => PDFName.of(key);
  const acro = field.acroField;
  const widgets = acro.getWidgets();
  const isText = field instanceof PDFLib.PDFTextField;
  const isChoice = field instanceof PDFLib.PDFDropdown || field instanceof PDFLib.PDFOptionList;
  if (appearance.font != null || appearance.fontSize != null || appearance.textColor != null) {
    // A check box or radio button draws its mark in ZapfDingbats (its /MK /CA character), whatever the list says.
    const font = isText || isChoice
      ? FORM_FIELD_FONTS.find(item => item.key === appearance.font)
        // The document's own font (kept when only size or colour change): its /DR entry stays as it is.
        || (/^[A-Za-z0-9_+-]{1,64}$/u.test(String(appearance.font || '')) ? { key: appearance.font, standard: null } : FORM_FIELD_FONTS[0])
      : { key: 'ZaDb', standard: 'ZapfDingbats' };
    const size = Math.max(0, Math.min(300, Number(appearance.fontSize) || 0));
    const color = hexColorComponents(appearance.textColor) || [0, 0, 0];
    const da = `/${font.key} ${roundedPdfNumber(size, 2)} Tf ${color.join(' ')} rg`;
    const acroForm = form.acroForm.dict;
    let resources = acroForm.lookupMaybe(name('DR'), PDFDict);
    if (!resources) { resources = pdf.context.obj({}); acroForm.set(name('DR'), resources); }
    let fonts = resources.lookupMaybe(name('Font'), PDFDict);
    if (!fonts) { fonts = pdf.context.obj({}); resources.set(name('Font'), fonts); }
    if (font.standard && !fonts.has(name(font.key))) {
      fonts.set(name(font.key), pdf.embedStandardFont(PDFLib.StandardFonts[font.standard]).ref);
    }
    acro.dict.set(name('DA'), PDFString.of(da));
    for (const widget of widgets) widget.dict.set(name('DA'), PDFString.of(da));
  }
  if (appearance.align != null && (isText || isChoice)) {
    const q = { left: 0, center: 1, right: 2 }[appearance.align] ?? 0;
    acro.dict.set(name('Q'), PDFNumber.of(q));
    for (const widget of widgets) if (widget.dict !== acro.dict) widget.dict.delete(name('Q'));
  }
  for (const widget of widgets) {
    if (appearance.borderColor !== undefined || appearance.fillColor !== undefined) {
      let mk = widget.dict.lookupMaybe(name('MK'), PDFDict);
      if (!mk) { mk = pdf.context.obj({}); widget.dict.set(name('MK'), mk); }
      for (const [key, value] of [['BC', appearance.borderColor], ['BG', appearance.fillColor]]) {
        if (value === undefined) continue;
        const rgb = hexColorComponents(value);
        if (rgb) mk.set(name(key), pdf.context.obj(rgb)); else mk.delete(name(key));
      }
    }
    if (appearance.borderWidth != null || appearance.borderStyle != null) {
      const style = FORM_BORDER_STYLES[appearance.borderStyle] || 'S';
      const width = Math.max(0, Math.min(12, Number(appearance.borderWidth ?? 1)));
      widget.dict.set(name('BS'), pdf.context.obj({ Type: 'Border', W: width, S: style, ...(style === 'D' ? { D: [3] } : {}) }));
      widget.dict.delete(name('Border'));
    }
    if (appearance.visibility != null && Object.hasOwn(FORM_FIELD_VISIBILITY, appearance.visibility)) {
      widget.dict.set(name('F'), PDFNumber.of(FORM_FIELD_VISIBILITY[appearance.visibility]));
    }
  }
  if (appearance.readOnly != null) { if (appearance.readOnly) field.enableReadOnly(); else field.disableReadOnly(); }
  if (isText) {
    if (appearance.maxLength != null) {
      const maxLength = Math.max(0, Math.round(Number(appearance.maxLength) || 0));
      if (maxLength && String(field.getText() || '').length > maxLength) {
        throw new Error(`The field's value is longer than ${maxLength} characters. Shorten it or allow more characters.`);
      }
      if (!maxLength && field.isCombed()) field.disableCombing();
      if (maxLength) field.setMaxLength(maxLength); else field.removeMaxLength();
    }
    if (appearance.comb != null) {
      if (appearance.comb && field.getMaxLength()) {
        field.disableMultiline(); field.disablePassword(); field.disableFileSelection(); field.disableScrolling();
        field.disableRichFormatting(); field.enableCombing();
      } else if (!appearance.comb) field.disableCombing();
    }
    if (appearance.defaultValue != null) {
      const value = String(appearance.defaultValue);
      if (value) acro.dict.set(name('DV'), PDFHexString.fromText(value)); else acro.dict.delete(name('DV'));
    }
  }
  return true;
}

export async function editPdfForm(PDFLib, bytes, change, { applyValues, values = {} } = {}) {
  const { PDFDocument, PDFName, PDFHexString, PDFDict, StandardFonts, rgb } = PDFLib;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const form = pdf.getForm();
  if (form.hasXFA()) throw new Error('XFA forms must be converted to AcroForm before designing fields.');
  const annotationRefs = () => pdf.getPages().map(page => page.node.Annots()?.asArray().map(ref => String(ref)) || []);
  const beforeRefs = annotationRefs();
  applyValues?.(pdf, values);
  const wantedRef = String(change.annotationId || '').replace(/^(\d+)R(\d*)$/u, (_, object, gen) => `${object} ${gen || 0} R`);
  const widgetRef = new Map(pdf.context.enumerateIndirectObjects().map(([ref, object]) => [object, ref.toString()]));
  const fields = form.getFields();
  let regeneratedField = null;
  let matchingFields = change.originalName ? fields.filter(field => field.getName() === change.originalName) : [];
  if (!matchingFields.length && change.originalName) {
    const compatible = fields.filter(field => formFieldNamesCompatible(field.getName(), change.originalName));
    if (compatible.length === 1) matchingFields = compatible;
  }
  const existing = matchingFields.find(field => field.acroField.getWidgets().some(widget => widgetRef.get(widget.dict) === wantedRef))
    || (matchingFields.length === 1 ? matchingFields[0] : null);
  if (change.action !== 'create' && !existing) throw new Error('This field is no longer available. Refresh the field list.');
  if (existing && !(existing instanceof PDFLib.PDFTextField || existing instanceof PDFLib.PDFCheckBox ||
    existing instanceof PDFLib.PDFDropdown || existing instanceof PDFLib.PDFOptionList || existing instanceof PDFLib.PDFRadioGroup)) {
    throw new Error('This field type cannot be changed with the form designer.');
  }
  if (change.action === 'delete') {
    // pdf-lib's removeField resolves a widget through its appearance stream
    // and can leave the actual /Annots reference dangling. Remove the exact
    // widget dictionaries from every page before deleting their objects.
    const dictionaries = new Set(existing.acroField.getWidgets().map(widget => widget.dict));
    dictionaries.add(existing.acroField.dict);
    const refs = new Set(pdf.context.enumerateIndirectObjects()
      .filter(([, object]) => dictionaries.has(object)).map(([ref]) => ref.toString()));
    for (const page of pdf.getPages()) {
      const annots = page.node.Annots();
      for (let index = (annots?.size() || 0) - 1; index >= 0; index -= 1) {
        if (refs.has(String(annots.get(index)))) annots.remove(index);
      }
    }
    form.acroForm.removeField(existing.acroField);
    for (const [ref] of pdf.context.enumerateIndirectObjects()) if (refs.has(ref.toString())) pdf.context.delete(ref);
    form.markFieldAsClean(existing.ref);
  } else {
    const name = String(change.name || '').trim();
    if (!name || name.length > 200 || /[\x00-\x1f]/u.test(name)) throw new Error('Enter a field name of 1–200 characters.');
    const existingName = existing?.getName?.() || change.originalName || '';
    const parent = existingName.includes('.') ? existingName.slice(0, existingName.lastIndexOf('.') + 1) : '';
    if (!name.startsWith(parent) || name.slice(parent.length).includes('.')) throw new Error('Keep the existing field group prefix; the field name itself cannot contain a dot.');
    const duplicate = form.getFieldMaybe(name);
    if (name !== existingName && duplicate) throw new Error('A field with this name already exists.');
    const page = pdf.getPage(change.pageIndex);
    const rect = change.rect;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 2 || rect.height < 2) {
      throw new Error('Use a field width and height of at least 2 pt.');
    }
    const options = [...new Set(String(change.options || '').split('\n').map(value => value.trim()).filter(Boolean))];
    let field = existing;
    let regenerateAppearance = !existing;
    let unchangedWidgetAppearances = [];
    const font = pdf.embedStandardFont(StandardFonts.Helvetica);
    if (!field) {
      const creators = { text: 'createTextField', multiline: 'createTextField', checkbox: 'createCheckBox', dropdown: 'createDropdown', radio: 'createRadioGroup' };
      const creator = creators[change.kind];
      if (!creator) throw new Error('Choose a supported field type.');
      if (['dropdown', 'radio'].includes(change.kind) && options.length < 2) throw new Error('Enter at least two distinct choices, one per line.');
      if (change.kind === 'radio' && options.length > 30) throw new Error('A radio group can contain up to 30 choices.');
      field = form[creator](name);
      if (change.kind === 'multiline') field.enableMultiline();
      if (change.kind === 'dropdown') { field.setOptions(options); field.clear(); }
      const appearance = { ...rect, borderWidth: 1, borderColor: rgb(0.45, 0.48, 0.52), backgroundColor: rgb(1, 1, 1), textColor: rgb(0.1, 0.12, 0.15), font, rotate: page.getRotation() };
      // Explicit rectangles in PDF coordinates avoid pdf-lib's half-border
      // expansion. Radio choices have one independently editable widget each.
      if (change.kind === 'radio') {
        if (change.radioRects?.length !== options.length) throw new Error('The radio choices do not fit on this page.');
        options.forEach((option, index) => {
          field.addOptionToPage(option, page, { ...appearance, ...change.radioRects[index] });
          const widget = field.acroField.getWidgets().at(-1);
          widget.setRectangle(change.radioRects[index]);
          // Use meaningful on-state names as well as /Opt export values.
          // PDF.js exposes the former when filling a radio widget.
          const oldOn = widget.getOnValue();
          for (const state of ['N', 'D', 'R']) {
            const appearance = widget.dict.lookup(PDFName.of('AP'), PDFDict).lookupMaybe(PDFName.of(state), PDFDict);
            if (appearance?.has(oldOn)) {
              appearance.set(PDFName.of(option), appearance.get(oldOn));
              if (oldOn.decodeText() !== option) appearance.delete(oldOn);
            }
          }
        });
      } else {
        field.addToPage(page, appearance);
        field.acroField.getWidgets().at(-1).setRectangle(rect);
      }
    } else {
      if (name !== existingName) field.acroField.setPartialName(name.slice(parent.length));
      const widgets = field.acroField.getWidgets();
      const widget = widgets.find(item => widgetRef.get(item.dict) === wantedRef);
      // A merged terminal field is itself the page widget.
      const target = widget || (widgets.length === 1 ? widgets[0] : null);
      if (!target) throw new Error('Select a specific widget before changing its position.');
      unchangedWidgetAppearances = widgets.filter(widget => widget !== target).map(widget => ({
        widget, appearance: widget.dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.clone(), defaultAppearance: widget.dict.get(PDFName.of('DA')),
      }));
      const oldRect = target.getRectangle();
      regenerateAppearance = Math.abs(oldRect.width - rect.width) > 0.001 || Math.abs(oldRect.height - rect.height) > 0.001;
      target.setRectangle(rect);
      if (field instanceof PDFLib.PDFDropdown || field instanceof PDFLib.PDFOptionList) {
        if (options.length < 2) throw new Error('Enter at least two distinct choices, one per line.');
        // Keep export/display mappings unless the user actually changed them.
        if (change.optionsChanged) {
          regenerateAppearance = true;
          unchangedWidgetAppearances = [];
          const selected = field.getSelected();
          field.setOptions(options);
          const kept = selected.filter(value => options.includes(value));
          if (kept.length) field.select(kept); else field.clear();
        }
      }
    }
    if (change.required) field.enableRequired(); else field.disableRequired();
    const tooltip = String(change.tooltip || '').trim();
    if (tooltip) field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(tooltip));
    else field.acroField.dict.delete(PDFName.of('TU'));
    if (field instanceof PDFLib.PDFTextField) {
      if (change.multiline ?? change.kind === 'multiline') field.enableMultiline(); else field.disableMultiline();
      if (!existing) field.setFontSize(12);
    }
    const restyled = applyFormFieldAppearance(PDFLib, pdf, form, field, change.appearance);
    const textual = field instanceof PDFLib.PDFTextField || field instanceof PDFLib.PDFDropdown || field instanceof PDFLib.PDFOptionList;
    if (restyled && textual) {
      // PDFium draws the new appearance from /DA, /MK and /BS (regenerateFormAppearances): the field's widgets lose
      // theirs here.
      for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'));
      regeneratedField = field;
      regenerateAppearance = false;
      unchangedWidgetAppearances = [];
    } else if (restyled) {
      regenerateAppearance = true;
      unchangedWidgetAppearances = [];
    }
    if (regenerateAppearance) {
      if (field instanceof PDFLib.PDFTextField || field instanceof PDFLib.PDFDropdown || field instanceof PDFLib.PDFOptionList) updateFieldAppearancesMasked(PDFLib, field, font);
      else field.defaultUpdateAppearances();
      for (const { widget, appearance, defaultAppearance } of unchangedWidgetAppearances) {
        if (appearance) widget.dict.set(PDFName.of('AP'), appearance); else widget.dict.delete(PDFName.of('AP'));
        if (defaultAppearance) widget.dict.set(PDFName.of('DA'), defaultAppearance); else widget.dict.delete(PDFName.of('DA'));
      }
    }
    form.markFieldAsClean(field.ref);
  }
  const afterRefs = annotationRefs();
  const objectRefs = new Map(pdf.context.enumerateIndirectObjects().map(([ref, object]) => [object, ref]));
  const regenerate = regeneratedField
    ? regeneratedField.acroField.getWidgets().map(widget => objectRefs.get(widget.dict)?.objectNumber).filter(Number.isSafeInteger)
    : [];
  const annotationIndexMaps = beforeRefs.map((refs, pageIndex) => refs.map(ref => afterRefs[pageIndex].indexOf(ref)));
  return {
    bytes: new Uint8Array(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false })),
    annotationIndexMaps,
    regenerate,
  };
}

export function remapFormSnapshotBindings(bindings, maps) {
  return (bindings || []).flatMap(binding => {
    if (binding.kind !== 'annotation') return [binding];
    const annotationIndex = maps[binding.pageIndex]?.[binding.locator?.annotationIndex];
    return Number.isInteger(annotationIndex) && annotationIndex >= 0
      ? [{ ...binding, locator: { ...binding.locator, annotationIndex } }] : [];
  });
}
