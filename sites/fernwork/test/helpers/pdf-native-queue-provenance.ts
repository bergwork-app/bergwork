/**
 * Test-only, read-only observation of the live native commit queue. Install with
 * `page.evaluate(installNativeQueueProvenance)` after the PDF debug runtime opens.
 * Read `window.__fernworkPdfNativeQueueProvenance.events` from the page.
 */
export function installNativeQueueProvenance() {
  const pageWindow = window as any;
  const runtime = pageWindow.__fernworkPdfDebugRuntime;
  if (!runtime?.pendingObjectEdits || !runtime?.engine) {
    throw new Error('An open PDF debug runtime is required for queue provenance.');
  }
  const pending: Map<string, any> = runtime.pendingObjectEdits;
  const engine = runtime.engine;
  const events: any[] = [];
  const wrappedFlushes: Array<{ entry: any; original: any; wrapped: any }> = [];
  const promiseIds = new WeakMap<object, string>();
  let nextPromiseId = 1;
  let activeFlush: string | null = null;
  const at = () => Math.round(performance.now() * 1000) / 1000;
  const record = (event: string, fields: Record<string, unknown> = {}) => {
    events.push({ event, at: at(), ...fields });
  };
  const promiseId = (value: unknown): string | null => {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return null;
    const promise = value as object;
    let id = promiseIds.get(promise);
    if (!id) {
      id = `tail-${nextPromiseId++}`;
      promiseIds.set(promise, id);
    }
    return id;
  };
  const shortStack = () => String(new Error().stack || '').split('\n').slice(2, 7).join('\n');

  const originalTailDescriptor = Object.getOwnPropertyDescriptor(runtime, 'nativeCommitTail');
  const originalSetDescriptor = Object.getOwnPropertyDescriptor(pending, 'set');
  const originalApplyDescriptor = Object.getOwnPropertyDescriptor(engine, 'applyTransaction');
  if ([originalTailDescriptor, originalSetDescriptor, originalApplyDescriptor]
    .some(descriptor => descriptor && !descriptor.configurable)) {
    throw new Error('Native queue methods cannot be observed without changing their behavior.');
  }
  let tail = runtime.nativeCommitTail || null;
  record('tail:initial', { tailId: promiseId(tail) });
  Object.defineProperty(runtime, 'nativeCommitTail', {
    configurable: true,
    enumerable: originalTailDescriptor?.enumerable ?? true,
    get: () => tail,
    set(next: any) {
      const predecessorId = promiseId(tail);
      const tailId = promiseId(next);
      tail = next;
      record('tail:assign', {
        predecessorId,
        tailId,
        flushKey: activeFlush,
        caller: shortStack(),
      });
      if (next && tailId) {
        next.then(
          (value: unknown) => record('tail:settle', {
            tailId, outcome: 'fulfilled', result: value === false ? false : value === true ? true : 'other',
          }),
          (error: any) => record('tail:settle', {
            tailId, outcome: 'rejected', code: String(error?.code || ''),
            message: String(error?.message || error || ''),
          }),
        );
      }
    },
  });

  const originalSet = pending.set.bind(pending);
  Object.defineProperty(pending, 'set', {
    configurable: true,
    value(key: string, entry: any) {
      record('pending:create', {
        key, atomicId: String(entry?.atomicCommit?.id || ''),
        tailId: promiseId(tail),
      });
      if (typeof entry?.flush === 'function') {
        const originalFlush = entry.flush;
        const wrappedFlush = (options: any = {}) => {
          const precedingFlush = activeFlush;
          activeFlush = key;
          record('pending:flush', {
            key,
            force: options?.force === true,
            tailId: promiseId(tail),
            caller: shortStack(),
          });
          try {
            return originalFlush(options);
          } finally {
            activeFlush = precedingFlush;
          }
        };
        entry.flush = wrappedFlush;
        wrappedFlushes.push({ entry, original: originalFlush, wrapped: wrappedFlush });
      }
      return originalSet(key, entry);
    },
  });

  const originalApply = engine.applyTransaction.bind(engine);
  Object.defineProperty(engine, 'applyTransaction', {
    configurable: true,
    value(transaction: any) {
      const transactionId = String(transaction?.transactionId || '');
      record('engine:apply', {
        transactionId,
        baseRevision: Number(transaction?.baseRevision),
        tailId: promiseId(tail),
        commands: (transaction?.commands || []).map((command: any) => ({
          type: String(command?.type || ''),
          targetId: String(command?.targetId || ''),
          semanticSourceId: String(command?.payload?.semanticSourceId || ''),
        })),
      });
      const result = originalApply(transaction);
      result.then(
        (value: any) => record('engine:settle', {
          transactionId, outcome: 'fulfilled', revision: Number(value?.committedRevision),
        }),
        (error: any) => record('engine:settle', {
          transactionId, outcome: 'rejected', code: String(error?.code || ''),
          message: String(error?.message || error || ''),
        }),
      );
      return result;
    },
  });

  pageWindow.__fernworkPdfNativeQueueProvenance = {
    events,
    stop() {
      if (originalTailDescriptor) {
        Object.defineProperty(runtime, 'nativeCommitTail', {
          ...originalTailDescriptor,
          ...(Object.hasOwn(originalTailDescriptor, 'value') ? { value: tail } : {}),
        });
      } else {
        delete runtime.nativeCommitTail;
        runtime.nativeCommitTail = tail;
      }
      for (const { entry, original, wrapped } of wrappedFlushes) {
        if (entry.flush === wrapped) entry.flush = original;
      }
      if (originalSetDescriptor) Object.defineProperty(pending, 'set', originalSetDescriptor);
      else delete (pending as any).set;
      if (originalApplyDescriptor) Object.defineProperty(engine, 'applyTransaction', originalApplyDescriptor);
      else delete engine.applyTransaction;
      record('observer:stopped');
    },
  };
  return { installed: true, initialTailId: promiseId(tail) };
}

export function readNativeQueueProvenance() {
  return [...((window as any).__fernworkPdfNativeQueueProvenance?.events || [])];
}
