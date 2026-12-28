/**
 * window.__fernworkOffice: the handle the e2e specs use (sites/fernwork/test/e2e/office-helpers.ts). It is the app's
 * public test surface; nothing in the product reads it.
 */
export function installTestHooks({ app, client, controllerRef }) {
  const unwrap = (value) => (value && typeof value === 'object' && 'text' in value ? value.text : value);
  const hooks = {
    app,
    client,
    /** Number of page images drawn so far (the typing-latency spec waits on it). */
    paintCount: 0,
    /** Runs an engine command through the open view (UI and engine stay in step). */
    run: (id, params = {}) => (controllerRef.current ? controllerRef.current.run(id, params) : client.run(id, params)),
    /** The document text (command document.text). */
    text: async () => unwrap(await client.run('document.text', {})),
    /** Formatting at the selection (command format.state). */
    state: () => client.run('format.state', {}),
    /** The document as the engine sees it (command document.inspect: blocks, sheets, slides, selection, dirty …). */
    inspect: () => client.run('document.inspect', {}),
    /** Saves in the format of the name's extension and returns the bytes as base64 (nothing is downloaded). */
    save: async (name) => {
      const bytes = await client.save(name);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(binary);
    },
    /** The engine's command metadata (id, label, params …), so a spec can look a command's label up. */
    commands: () => client.commands(),
    info: () => client.info(),
    caret: () => client.caret(),
    timings: () => client.timings.slice(),
    get dirty() { return client.dirty; },
    get recoveries() { return client.recoveries; },
  };
  window.__fernworkOffice = hooks;
  return () => { if (window.__fernworkOffice === hooks) delete window.__fernworkOffice; };
}
