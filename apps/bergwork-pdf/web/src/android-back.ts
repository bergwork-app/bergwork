/**
 * The Back key in the Android app. MainActivity.kt asks the page (`__bergworkBack(until)`): `true` means the page used the
 * press (it closed one layer, or shows the question about unsaved changes), `false` that nothing is open and the app may
 * go to the background. After `until` (the app has decided without an answer) the page does nothing any more. The window's own dialogs (licences, enterprise, bug report) come first, then the editor (`shell.back`,
 * docs/bergwork/PDF-HOST-CONTRACT.md).
 */
export interface BackHost {
  readonly onPress: (handler: () => boolean) => () => void;
  readonly leave: () => void;
}

declare global {
  // eslint-disable-next-line no-var
  var __bergworkBack: ((until: number) => boolean) | undefined;
  // eslint-disable-next-line no-var
  var BergworkActivity: { backReady(): void; leave(): void; setSystemBars(top: number, work: number): void } | undefined;
}

const WINDOW_LAYERS = '.bw-menu, .bw-dialog, .bw-licences, .bw-modal-sheet, .bw-modal-dialog, .oo-pdf-shortcuts-modal';

/** The shortcuts dialog lives in a portal outside the editor's layer stack. Like the window dialogs it closes on Escape. */
function closeWindowLayer(): boolean {
  // The licences stay in the page when closed (hidden by the element around them).
  const layer = [...document.querySelectorAll(WINDOW_LAYERS)].filter((node) => node.getClientRects().length > 0).at(-1);
  layer?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return Boolean(layer);
}

export function androidBack(): BackHost {
  let editor: (() => boolean) | null = null;
  globalThis.__bergworkBack = (until) => Date.now() <= until && (closeWindowLayer() || Boolean(editor?.()));
  return {
    onPress: (handler) => {
      editor = handler;
      globalThis.BergworkActivity?.backReady();
      return () => { if (editor === handler) editor = null; };
    },
    leave: () => globalThis.BergworkActivity?.leave(),
  };
}
