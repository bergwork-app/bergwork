// @ts-check
import { MAX_DOCUMENT_BYTES } from '../engine/protocol.js';

const megabytes = bytes => Math.ceil(bytes / (1024 * 1024));

/**
 * Why a PDF can only be viewed, or '' when it can be edited. Said before the engine gets the file: it would refuse it after
 * taking the memory for it.
 */
export function tooLargeToEdit(byteLength, { limit = MAX_DOCUMENT_BYTES, german = false } = {}) {
  if (!(byteLength > limit)) return '';
  const size = megabytes(byteLength), most = megabytes(limit);
  return german
    ? `Diese PDF ist zu groß zum Bearbeiten (${size} MB, höchstens ${most} MB). Du kannst sie ansehen, aber nicht ändern.`
    : `This PDF is too large to edit (${size} MB, the limit is ${most} MB). You can view it, but changes are not possible.`;
}
