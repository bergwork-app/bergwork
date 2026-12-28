// Waiting in unit tests without a clock (docs/testing/STRATEGY.md): a full machine makes every fixed "5 ms later" or
// "within 200 ms" wrong, the order of events stays the same.

/** Lets `count` timer turns of the event loop pass: a chain of n zero-delay timers is through after n turns, at any load. */
export async function turns(count = 20) {
  for (let turn = 0; turn < count; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
}

/** Waits for a state. The deadline only ends a test that hangs; it says nothing about speed. */
export async function until(check, label, hangMs = 60_000) {
  const end = performance.now() + hangMs;
  while (!await check()) {
    if (performance.now() > end) throw new Error(`Still waiting for ${label}.`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}
