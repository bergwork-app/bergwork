// The host side of web/src/blocks.js for tests: what packages/host-tauri/src/transfer.rs does, and nothing larger than a block.
import assert from 'node:assert/strict';

export const BLOCK = 1024 * 1024;

export function blockHost() {
  const open = new Map();
  let next = 1;
  const offer = data => { open.set(next, new Uint8Array(data)); return next++; };
  return {
    open,
    offer,
    /** The contents a command names in its header; complete, as Rust checks it. */
    contents(options) {
      const [id, size] = options.headers['x-bergwork-transfer'].split(' ').map(Number);
      if (open.get(id)?.length !== size) throw 'The file did not arrive completely.';
      return open.get(id);
    },
    /** undefined: not a command of the transfer. */
    async invoke(command, args, options) {
      switch (command) {
        case 'begin_transfer': return offer([]);
        case 'send_block': {
          const [id, offset] = options.headers['x-bergwork-transfer'].split(' ').map(Number);
          assert.ok(args instanceof Uint8Array && args.length <= BLOCK, 'one block at most');
          assert.equal(args.byteLength, args.buffer.byteLength, 'the message carries nothing but the block');
          assert.equal(offset, open.get(id).length);
          open.set(id, new Uint8Array(await new Blob([open.get(id), args]).arrayBuffer()));
          return null;
        }
        case 'receive_block': {
          const block = open.get(args.transfer).slice(0, BLOCK);
          open.set(args.transfer, open.get(args.transfer).slice(BLOCK));
          return block.buffer;
        }
        case 'end_transfer': open.delete(args.transfer); return null;
        case 'transfer_busy': return false;
        default: return undefined;
      }
    },
  };
}
