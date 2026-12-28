const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const COMPOUND_FILE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function startsWith(bytes, signature) {
  if (!bytes || bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

export function officeSignatureError(extension, bytes) {
  const ext = String(extension || '').toLowerCase().replace(/^\./, '');
  if (['xlsx', 'ods'].includes(ext) && !startsWith(bytes, ZIP_SIGNATURE)) {
    return `This .${ext} file is not a valid Office package.`;
  }
  if (ext === 'xls' && !startsWith(bytes, COMPOUND_FILE_SIGNATURE)) {
    return 'This .xls file is not a valid Excel workbook.';
  }
  return '';
}

export async function assertOfficeFileSignature(file, extension) {
  const prefix = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const error = officeSignatureError(extension, prefix);
  if (error) throw new Error(error);
}
