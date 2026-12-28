// @ts-check

/**
 * Which file a document belongs to and what of it is saved, only a save (or opening) says. A change that began before a save and
 * ended after it brings the whole document from before: the app then took its own file for one changed by another program and
 * offered to reload it. `doc` is the document now, `changed` what the change made of it.
 *
 * Returns `changed` itself when it is of the present file. Else the change is not in that file, so the document counts as unsaved.
 * @template {Record<string, any>} T
 * @param {Record<string, any>} doc
 * @param {T} changed
 * @param {(next: T) => T} [apply] what else is done with the document, e.g. its history
 */
export function keepingItsFile(doc, changed, apply = next => next) {
  if (changed.nativeFile === doc.nativeFile) return apply(changed);
  const { nativeFile, unconfirmedFile, name, savedEditVersion, savedStateKey, lastDownloadedEditVersion } = doc;
  const result = apply({ ...changed, nativeFile, unconfirmedFile, name, savedEditVersion, savedStateKey, lastDownloadedEditVersion });
  const newest = Math.max(Number(doc.editVersion || 0), Number(savedEditVersion || 0)) + 1;
  return { ...result, editVersion: Math.max(Number(result.editVersion || 0), newest) };
}
