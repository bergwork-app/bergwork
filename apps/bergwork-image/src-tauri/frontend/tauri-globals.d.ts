interface TauriDialogFilter {
  name: string;
  extensions: string[];
}

interface TauriGlobals {
  core: {
    invoke<T>(command: string, args?: Record<string, unknown> | Uint8Array | ArrayBuffer, options?: { headers: Record<string, string> }): Promise<T>;
    Channel: new <T>() => { onmessage: (message: T) => void };
  };
  dialog: {
    open(options: { title?: string; multiple: boolean; directory: boolean; defaultPath?: string; filters: TauriDialogFilter[] }): Promise<string | string[] | null>;
    save(options: { title?: string; defaultPath?: string; filters: TauriDialogFilter[] }): Promise<string | null>;
    ask(message: string, options: { title?: string; kind?: 'info' | 'warning' | 'error'; okLabel?: string; cancelLabel?: string }): Promise<boolean>;
    /** The label of the button pressed; 'Cancel' for Esc or the close button. */
    message(message: string, options: { title?: string; kind?: 'info' | 'warning' | 'error'; buttons?: { ok: string; cancel: string } }): Promise<string>;
  };
  fs: {
    readFile(path: string): Promise<Uint8Array>;
    writeFile(path: string, data: Uint8Array): Promise<void>;
  };
  app?: { getVersion(): Promise<string> };
  window: {
    getAllWindows(): Promise<{ label: string }[]>;
    getCurrentWindow(): {
      label: string;
      setTheme?(theme: 'light' | 'dark' | null): Promise<void>;
      onCloseRequested(handler: (event: { preventDefault(): void }) => Promise<void>): Promise<() => void>;
    };
  };
  event: {
    listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void>;
    emit(event: string, payload: unknown): Promise<void>;
  };
}

interface Window {
  __TAURI__: TauriGlobals;
}
declare const __BERGWORK_COMMIT__: string;
