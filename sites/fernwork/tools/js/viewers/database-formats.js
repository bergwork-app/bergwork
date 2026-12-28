const ARROW_MAGIC = [0x41, 0x52, 0x52, 0x4f, 0x57, 0x31];
const APACHE_ARROW_URL = new URL('../../vendor/apache-arrow/apache-arrow-13.0.0.esm.js', import.meta.url).href;

export function isArrowFileContainer(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < ARROW_MAGIC.length * 2) return false;
  return ARROW_MAGIC.every((value, index) => bytes[index] === value) &&
    ARROW_MAGIC.every((value, index) => bytes[bytes.length - ARROW_MAGIC.length + index] === value);
}

export async function insertArrowIpc(connection, buffer, tableName) {
  if (typeof connection?.insertArrowFromIPCStream !== 'function') {
    throw new Error('This DuckDB build cannot import Arrow IPC files.');
  }
  let bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // DuckDB-WASM accepts IPC streams only. Most files with an .arrow suffix
  // use the seekable IPC file container (ARROW1 magic + footer), so convert
  // that container to an equivalent stream locally before insertion.
  if (isArrowFileContainer(bytes)) {
    const arrow = await import(APACHE_ARROW_URL);
    bytes = arrow.tableToIPC(arrow.tableFromIPC(bytes), 'stream');
  }
  await connection.insertArrowFromIPCStream(bytes, {
    name: tableName,
    create: true,
  });
}
