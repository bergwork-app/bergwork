/** Form values of a curated command form (see curation/word.js `forms`) and the engine params they make. */
export function initialValues(form) {
  const values = {};
  for (const field of form.fields) if (field.default !== undefined) values[field.name] = field.default;
  return values;
}

/** Form values → engine params (empty optional fields omitted); `missing` names the required fields without a value. */
export function formParams(form, values) {
  const params = {};
  const missing = [];
  for (const field of form.fields) {
    let value = values[field.name];
    // A list of 'true' and 'false' choices is a boolean for the engine.
    if (field.type === 'select' && (value === 'true' || value === 'false')) value = value === 'true';
    const empty = value === undefined || value === null || value === '' || (field.type === 'number' && !Number.isFinite(value));
    if (empty) { if (field.required) missing.push(field.name); continue; }
    if (field.type === 'bool' && !value && !field.required) continue;
    params[field.name] = value;
  }
  return { params, missing };
}

