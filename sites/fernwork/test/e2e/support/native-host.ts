import { readFileSync } from 'node:fs';
import path from 'node:path';

const APP = path.resolve('../../apps/bergwork-pdf/web/src');

/** The app's own file code (native-files.js with blocks.js) as the start of one inline module. */
export const nativeFilesSource = () => ['blocks.js', 'native-files.js']
  .map(name => readFileSync(path.join(APP, name), 'utf8').replace(/^import .*$/gmu, '')).join('\n');

/** For a page's own `invoke`: files reach the page in blocks (packages/host-tauri/src/transfer.rs). Runs before the page. */
export function offerFiles() {
  const open: Uint8Array[] = [];
  (window as any).__offerFile = (data: ArrayLike<number>) => open.push(Uint8Array.from(data)) - 1;
  (window as any).__nextBlock = (transfer: number) => {
    const block = open[transfer]!.slice(0, 1024 * 1024);
    open[transfer] = open[transfer]!.slice(block.length);
    return block.buffer;
  };
}
