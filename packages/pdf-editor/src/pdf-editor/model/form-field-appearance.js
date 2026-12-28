// Appearances that pdf-lib writes for text fields (export of form values, form designer). pdf-lib draws a password
// field's value as plain text; a reader shows that picture, so the secret would be readable in the saved file (form
// acceptance run 2026-12-15, finding 3: 10 of 19 after the leave question). PDFium's own writer masks; this one must too.

/** The text a field's picture shows: one asterisk per character for a password field. */
export function shownFieldText(text, password) {
  const value = String(text ?? '');
  return password ? '*'.repeat([...value].length) : value;
}

// pdf-lib selects by label, drops /I for a single row and paints from row zero even in a scrolled list.
// The stored values and row numbers follow /Opt order. The appearance shows the labels starting at /TI.
export function selectListRows(PDFLib, field, values) {
  const wanted = new Set(values);
  const options = field.acroField.getOptions();
  const indices = [];
  for (const [index, option] of options.entries()) {
    if (wanted.delete(option.value.decodeText())) indices.push(index);
  }
  if (wanted.size) return false;
  field.acroField.setValues(indices.map(index => options[index].value));
  if (indices.length) field.acroField.dict.set(PDFLib.PDFName.of('I'), field.doc.context.obj(indices));
  return true;
}

function updateListAppearances(PDFLib, field, font) {
  const { dict } = field.acroField;
  const topKey = PDFLib.PDFName.of('TI');
  const labels = field.getOptions();
  const selected = new Set(field.getSelected());
  const rows = field.acroField.getOptions().flatMap((option, i) => selected.has(option.value.decodeText()) ? [i] : []);
  let top = Math.max(0, dict.lookupMaybe(topKey, PDFLib.PDFNumber)?.asNumber() || 0);
  if (rows.length) {
    // Same padding and line advance as pdf-lib's option list provider. Keep all selected rows in
    // view when they fit. Widgets sharing the field share its first visible row too.
    for (const widget of field.acroField.getWidgets()) {
      const rect = widget.getRectangle();
      const rotation = widget.getAppearanceCharacteristics()?.getRotation() || 0;
      const height = rotation % 180 ? rect.width : rect.height;
      const inset = (widget.getBorderStyle()?.getWidth() || 0) + 1;
      const appearance = widget.getDefaultAppearance() || field.acroField.getDefaultAppearance() || '';
      const size = Number([...appearance.matchAll(/([\d.]+)\s+Tf\b/gu)].at(-1)?.[1]);
      const count = size > 0 ? Math.max(1, Math.floor((height - 2 * inset) / (font.heightAtSize(size) * 1.2))) : 1;
      top = Math.min(rows[0], Math.max(top, rows.at(-1) - count + 1));
    }
    dict.set(topKey, PDFLib.PDFNumber.of(top));
  }
  const shown = Object.create(field);
  shown.getOptions = () => labels.slice(top);
  shown.getSelected = () => rows.map(index => labels[index]);
  shown.isSorted = () => false;
  field.updateAppearances(font, (_field, widget, face) => PDFLib.defaultOptionListAppearanceProvider(shown, widget, face));
}

/**
 * `field.updateAppearances(font)` for text fields, dropdowns and option lists, with a password field drawn masked
 * and a dropdown with distinct `[export, display]` option pairs drawn with its display label while keeping `/V`
 * as the export value. When the masked provider is not available the field's widgets lose their appearance, so a
 * reader redraws (and masks) it. Returns false in that case, so the caller can set NeedAppearances.
 */
export function updateFieldAppearancesMasked(PDFLib, field, font) {
  const password = field instanceof PDFLib.PDFTextField && field.isPassword?.();
  if (!password) {
    if (field instanceof PDFLib.PDFOptionList) {
      updateListAppearances(PDFLib, field, font);
      return true;
    }
    if (field instanceof PDFLib.PDFDropdown && typeof PDFLib.defaultDropdownAppearanceProvider === 'function') {
      const selected = field.getSelected?.() || [];
      const raw = selected[0];
      if (raw !== undefined) {
        const options = field.acroField.getOptions?.() || [];
        const match = options.find(option => option.value?.decodeText?.() === raw);
        const display = match ? (match.display || match.value).decodeText() : raw;
        if (display !== raw) {
          const shown = Object.create(field);
          shown.getSelected = () => [display];
          field.updateAppearances(font, (_field, widget, widgetFont) =>
            PDFLib.defaultDropdownAppearanceProvider(shown, widget, widgetFont));
          return true;
        }
      }
    }
    field.updateAppearances(font);
    return true;
  }
  const provider = PDFLib.defaultTextFieldAppearanceProvider;
  if (typeof provider !== 'function') {
    for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFLib.PDFName.of('AP'));
    return false;
  }
  const masked = Object.create(field);
  masked.getText = () => shownFieldText(field.getText(), true);
  field.updateAppearances(font, (_field, widget, widgetFont) => provider(masked, widget, widgetFont));
  return true;
}
