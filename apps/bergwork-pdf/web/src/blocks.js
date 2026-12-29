// Files between the page and the host, in blocks (packages/host-tauri/src/transfer.rs). WebView2 keeps several copies of
// every message: a large file in one call took all memory and never got an answer.

export const BLOCK = 1024 * 1024;
// How long the host may take for one block, and how often it is asked whether it still writes.
const BLOCK_LIMIT = 60_000;
const ASK_EVERY = 20_000;
// After sleep every timer is due at once, the answer only a moment later.
const AFTER_WAKING = 5_000;

const say = (de, en) => ((globalThis.document?.documentElement?.lang || navigator.language).startsWith('de') ? de : en);

/** No answer must never look like endless work. */
async function answered(work) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      const late = () => reject(new Error(say('Die App antwortet nicht.', 'The app does not answer.')));
      timer = setTimeout(() => { timer = setTimeout(late, AFTER_WAKING); }, BLOCK_LIMIT);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function end(invoke, transfer) {
  Promise.resolve(invoke('end_transfer', { transfer })).catch(error => console.warn('[bergwork] ending a transfer', error));
}

/** A slow drive may take its time, but only while the host says that it is still at work. */
async function whileBusy(invoke, transfer, work) {
  let timer;
  let done = false;
  const watch = async () => {
    // Twice in a row: the first time the answer may just be on its way.
    for (let quiet = 0; quiet < 2;) {
      await new Promise(resolve => { timer = setTimeout(resolve, ASK_EVERY); });
      if (done) return undefined;
      quiet = await answered(invoke('transfer_busy', { transfer })) ? 0 : quiet + 1;
    }
    throw new Error(say('Es kam keine Bestätigung, dass die Datei geschrieben ist. Bitte prüfe sie.',
      'There was no confirmation that the file was written. Please check it.'));
  };
  try {
    return await Promise.race([work, watch()]);
  } finally {
    done = true;
    clearTimeout(timer);
  }
}

/**
 * Sends a Blob and calls `use(run)`. `run(command, headers)` runs a command that takes the contents, as often as needed:
 * a save that has to ask first does not send them again.
 */
export async function withSentFile(invoke, contents, use) {
  const transfer = await answered(invoke('begin_transfer'));
  try {
    for (let offset = 0; offset < contents.size; offset += BLOCK) {
      await answered(contents.slice(offset, offset + BLOCK).arrayBuffer().then(block =>
        invoke('send_block', new Uint8Array(block), { headers: { 'x-bergwork-transfer': `${transfer} ${offset}` } })));
    }
    return await use((command, headers) => whileBusy(invoke, transfer, invoke(command, {}, {
      headers: { ...headers, 'x-bergwork-transfer': `${transfer} ${contents.size}` },
    })));
  } finally {
    end(invoke, transfer);
  }
}

/** Fetches a file the host offers. Each block becomes a Blob at once: they need not lie in the memory of the page. */
export async function receiveFile(invoke, transfer) {
  const blocks = [];
  try {
    for (;;) {
      const block = await answered(invoke('receive_block', { transfer }));
      if (!block.byteLength) return blocks;
      blocks.push(new Blob([block]));
    }
  } finally {
    end(invoke, transfer);
  }
}
