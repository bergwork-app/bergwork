// Answers chosen changes with a refusal in place of PDFium: `__pdfTransactionFault.remaining` = how many come next.
import type { Page } from '@playwright/test';

export async function installTransactionRejector(page: Page) {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const controls = {
      remaining: 0,
      rejected: 0,
      delayNextApplyMs: 0,
      rejectionDelayMs: 0,
      delayed: 0,
      noSnapshot: false,
      code: 'transaction-rejected',
      message: 'Injected atomic transaction rejection.',
    };
    (window as any).__pdfTransactionFault = controls;

    class RejectingWorker {
      private native: Worker;
      private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      onmessage: ((this: Worker, event: MessageEvent) => any) | null = null;
      onerror: ((this: AbstractWorker, event: ErrorEvent) => any) | null = null;
      onmessageerror: ((this: Worker, event: MessageEvent) => any) | null = null;

      constructor(url: string | URL, options?: WorkerOptions) {
        this.native = new NativeWorker(url, options);
        for (const type of ['message', 'error', 'messageerror']) {
          this.native.addEventListener(type, event => this.dispatch(type, event));
        }
      }

      private dispatch(type: string, event: Event) {
        for (const listener of this.listeners.get(type) || []) {
          if (typeof listener === 'function') listener.call(this, event);
          else listener.handleEvent(event);
        }
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') handler.call(this, event);
      }

      postMessage(message: any, transfer?: Transferable[]) {
        if (message?.type === 'applyTransaction' && controls.delayNextApplyMs > 0) {
          const delay = controls.delayNextApplyMs;
          controls.delayNextApplyMs = 0;
          controls.delayed += 1;
          window.setTimeout(() => this.native.postMessage(message, transfer || []), delay);
          return;
        }
        if (message?.type === 'applyTransaction' && controls.remaining > 0) {
          controls.remaining -= 1;
          controls.rejected += 1;
          const response = {
            protocolVersion: message.protocolVersion,
            requestId: message.requestId,
            type: message.type,
            ok: false,
            sessionId: message.sessionId,
            revision: message.revision,
            transactionId: message.transactionId,
            result: null,
            error: {
              code: controls.code,
              message: controls.message,
            },
          };
          const reject = () => this.dispatch('message', new MessageEvent('message', { data: response }));
          if (controls.rejectionDelayMs > 0) window.setTimeout(reject, controls.rejectionDelayMs);
          else queueMicrotask(reject);
          return;
        }
        // As when the worker holds no saved state of the current revision.
        if (message?.type === 'recoverySnapshot' && controls.noSnapshot) {
          const data = { protocolVersion: message.protocolVersion, requestId: message.requestId, type: message.type, ok: true, sessionId: message.sessionId,
            revision: message.revision, transactionId: null, result: { sessionId: message.sessionId, revision: message.revision, tainted: true, bytes: null }, error: null };
          queueMicrotask(() => this.dispatch('message', new MessageEvent('message', { data })));
          return;
        }
        this.native.postMessage(message, transfer || []);
      }

      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(listener);
      }

      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.listeners.get(type)?.delete(listener);
      }

      dispatchEvent(event: Event) {
        this.dispatch(event.type, event);
        return !event.defaultPrevented;
      }

      terminate() {
        this.native.terminate();
      }
    }

    Object.defineProperty(window, 'Worker', {
      configurable: true,
      writable: true,
      value: RejectingWorker,
    });
  });
}
