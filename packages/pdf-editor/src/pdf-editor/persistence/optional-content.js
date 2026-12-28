// Layers (optional content) of pages that travel into another file outside PDFium: qpdf's merge and the pdf-lib export
// copy the pages but not the document's list of layers (/OCProperties), and a layer that stands in no list counts as
// visible. Content somebody switched off then showed on screen and in print. PDFium's own page import does the same as
// this module (pdfium/patches/imported-page-layers.patch).

const LAYER_WORDS = ['/OCProperties', '/ObjStm'].map(word => [...word].map(char => char.charCodeAt(0)));

/** Whether the bytes may hold layers: they name /OCProperties, or have object streams, where the name is compressed. */
export function bytesMayHaveLayers(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  for (let index = view.indexOf(0x2f); index >= 0; index = view.indexOf(0x2f, index + 1)) {
    if (LAYER_WORDS.some(word => word.every((code, offset) => view[index + offset] === code))) return true;
  }
  return false;
}

export function documentHasLayers(PDFLib, pdf) {
  const layers = layerProperties(PDFLib, pdf)?.lookup(PDFLib.PDFName.of('OCGs'));
  return layers instanceof PDFLib.PDFArray && layers.size() > 0;
}

function layerProperties(PDFLib, pdf) {
  const properties = pdf.catalog.lookup(PDFLib.PDFName.of('OCProperties'));
  return properties instanceof PDFLib.PDFDict ? properties : null;
}

// Entries that never lead to a layer of the page, or lead out of it.
const NOT_FOLLOWED = new Set(['Parent', 'P', 'Font', 'ColorSpace', 'Contents', 'Dest', 'A', 'AA', 'Popup', 'IRT', 'Metadata']
  .map(key => `/${key}`));

/**
 * Lists the layers of copied pages in `out`, with the visibility, lock, tree, radio groups and usage rules they had.
 * `pages`: `[{ source, sourcePage, page }]`, the loaded source document, its page and the copy in `out`. Copies of one
 * layer become one again, so switching it works on all pages. Returns how many layers were added.
 */
export function carryLayers(PDFLib, out, pages) {
  const { PDFArray, PDFDict, PDFName, PDFRef, PDFStream, PDFString, PDFHexString } = PDFLib;
  const name = key => PDFName.of(key);
  const bySource = new Map();
  const dictOf = value => (value instanceof PDFStream ? value.dict : value instanceof PDFDict ? value : null);
  const resolve = (pdf, value) => (value instanceof PDFRef ? pdf.context.lookup(value) : value);

  for (const { source, sourcePage, page } of pages) {
    if (!bySource.has(source)) bySource.set(source, documentHasLayers(PDFLib, source) ? new Map() : null);
    const layers = bySource.get(source);
    if (!layers) continue;
    const seen = new Set();
    // Source and copy have the same shape: walk both at once to see which copy belongs to which layer.
    const pairs = [[sourcePage.node.Resources(), page.node.Resources()],
      [sourcePage.node.Annots?.(), page.node.Annots?.()]];
    const follow = (from, to, replace) => {
      const original = resolve(source, from);
      if (from instanceof PDFRef && to instanceof PDFRef) {
        if (original instanceof PDFDict && original.get(name('Type')) === name('OCG')) {
          const known = layers.get(from);
          if (!known) layers.set(from, to);
          else if (known !== to) replace(known);
          return;
        }
        const key = `${from.tag} ${to.tag}`;
        if (seen.has(key)) return;
        seen.add(key);
      }
      pairs.push([original, resolve(out, to)]);
    };
    while (pairs.length) {
      const [from, to] = pairs.pop();
      if (from instanceof PDFArray && to instanceof PDFArray) {
        for (let index = Math.min(from.size(), to.size()) - 1; index >= 0; index -= 1) {
          follow(from.get(index), to.get(index), ref => to.set(index, ref));
        }
        continue;
      }
      const [fromDict, toDict] = [dictOf(from), dictOf(to)];
      if (!fromDict || !toDict) continue;
      const type = fromDict.get(name('Type'));
      if (type === name('Page') || type === name('Pages')) continue;
      for (const [key, value] of fromDict.entries()) {
        const copy = toDict.get(key);
        if (copy && !NOT_FOLLOWED.has(key.asString())) follow(value, copy, ref => toDict.set(key, ref));
      }
    }
  }

  const ensure = (dict, key, type) => {
    const existing = dict.lookup(name(key));
    if (existing instanceof type) return existing;
    const created = type.withContext(out.context);
    dict.set(name(key), created);
    return created;
  };
  const items = (dict, key) => { const list = dict?.lookup(name(key)); return list instanceof PDFArray ? list.asArray() : []; };
  let added = 0;
  for (const [source, layers] of bySource) {
    if (!layers?.size) continue;
    const from = layerProperties(PDFLib, source);
    const listed = items(from, 'OCGs').filter(ref => layers.has(ref));
    if (!listed.length) continue; // Unlisted layers were visible in their own document too.
    const to = ensure(out.catalog, 'OCProperties', PDFDict);
    const copies = refs => refs.filter(ref => listed.includes(ref)).map(ref => layers.get(ref));
    const append = (dict, key, refs) => { if (refs.length) { const list = ensure(dict, key, PDFArray); refs.forEach(ref => list.push(ref)); } };
    append(to, 'OCGs', copies(listed));
    added += listed.length;
    const state = ensure(to, 'D', PDFDict);
    const given = from.lookup(name('D'));
    if (!(given instanceof PDFDict)) continue;
    const baseOff = dict => dict.lookup(name('BaseState')) === name('OFF');
    const [on, off] = [items(given, 'ON'), items(given, 'OFF')];
    const hidden = listed.filter(ref => off.includes(ref) || (baseOff(given) && !on.includes(ref)));
    append(state, 'OFF', copies(hidden));
    if (baseOff(state)) append(state, 'ON', copies(listed.filter(ref => !hidden.includes(ref))));
    append(state, 'Locked', copies(items(given, 'Locked')));
    // The layer panel's tree; the children of a layer that did not come along move up in its place.
    const tree = (entries, depth = 0) => {
      const kept = [];
      let parentMissing = false;
      for (const entry of depth < 32 ? entries : []) {
        const value = resolve(source, entry);
        if (value instanceof PDFArray) {
          const children = tree(value.asArray(), depth + 1);
          if (parentMissing) kept.push(...children);
          else if (children.some(child => child instanceof PDFArray || child instanceof PDFRef)) {
            const group = PDFArray.withContext(out.context);
            children.forEach(child => group.push(child));
            kept.push(group);
          }
          parentMissing = false;
        } else if (value instanceof PDFString || value instanceof PDFHexString) kept.push(value.clone(out.context));
        else {
          parentMissing = !listed.includes(entry);
          if (!parentMissing) kept.push(layers.get(entry));
        }
      }
      return kept;
    };
    append(state, 'Order', tree(items(given, 'Order')));
    for (const entry of items(given, 'RBGroups')) {
      const group = resolve(source, entry);
      const members = group instanceof PDFArray ? copies(group.asArray()) : [];
      if (members.length > 1) append(state, 'RBGroups', [out.context.obj(members)]);
    }
    // /AS decides from a layer's /Usage, for example "do not print".
    for (const entry of items(given, 'AS')) {
      const usage = resolve(source, entry);
      const members = usage instanceof PDFDict ? copies(items(usage, 'OCGs')) : [];
      if (!members.length) continue;
      const rule = out.context.obj({ OCGs: members });
      const event = usage.lookup(name('Event'));
      if (event) rule.set(name('Event'), event);
      const categories = items(usage, 'Category');
      if (categories.length) rule.set(name('Category'), out.context.obj(categories));
      append(state, 'AS', [rule]);
    }
  }
  return added;
}

/**
 * Merged bytes (all pages of `parts`, in order) with the layers of every part listed again. `load` opens bytes with
 * pdf-lib (decrypting where needed). Without layers the merged bytes come back untouched.
 */
export async function mergedBytesWithLayers(PDFLib, merged, parts, load) {
  if (!parts.some(bytesMayHaveLayers)) return merged;
  const sources = [];
  for (const part of parts) sources.push(await load(part));
  if (!sources.some(source => documentHasLayers(PDFLib, source))) return merged;
  const out = await load(merged);
  const copies = out.getPages();
  const pages = sources.flatMap(source => source.getPages().map(sourcePage => ({ source, sourcePage })));
  if (pages.length !== copies.length) throw new Error('The merged PDF does not have the pages of its parts.');
  if (!carryLayers(PDFLib, out, pages.map((entry, index) => ({ ...entry, page: copies[index] })))) return merged;
  return new Uint8Array(await out.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }));
}
