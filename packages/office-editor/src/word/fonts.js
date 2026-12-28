import { useEffect, useRef, useState } from 'react';

/**
 * Fonts the document names and the engine does not have (OFFICE-P2): after opening, font.missing lists them; the ones
 * with a metric-compatible free font are loaded from the files the site already serves for the PDF editor and handed to
 * the engine (WordDoc.addFont), then the document is laid out again. The rest is drawn with the engine's own fallback,
 * and the status bar says so ("Calibri replaced by Source Sans 3").
 */
export const FONT_BASE = '/tools/vendor/pdf-tools/fallback-fonts/latin/';

const STYLES = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
const face = (family, prefix, ext = 'ttf') => ({ family, files: STYLES.map((style) => `${prefix}-${style}.${ext}`) });

/** Document font (lower case) -> the substitute: the metric-compatible one where there is one, else the closest look. */
export const SUBSTITUTES = {
  calibri: face('Carlito', 'Carlito'),
  cambria: face('Caladea', 'Caladea'),
  arial: face('Liberation Sans', 'LiberationSans'),
  helvetica: face('Liberation Sans', 'LiberationSans'),
  'arial narrow': face('Liberation Sans Narrow', 'LiberationSansNarrow'),
  'times new roman': face('Liberation Serif', 'LiberationSerif'),
  times: face('Liberation Serif', 'LiberationSerif'),
  'courier new': face('Liberation Mono', 'LiberationMono'),
  courier: face('Liberation Mono', 'LiberationMono'),
  georgia: face('Gelasio', 'Gelasio'),
  verdana: face('DejaVu Sans', 'DejaVuSans'),
  garamond: face('EB Garamond', 'EBGaramond'),
  'comic sans ms': face('Comic Neue', 'ComicNeue'),
  'palatino linotype': face('Libertinus Serif', 'LibertinusSerif'),
  'book antiqua': face('Libertinus Serif', 'LibertinusSerif'),
  'century gothic': face('Jost', 'Jost'),
  'segoe ui': face('Noto Sans', 'NotoSans'),
  tahoma: face('Noto Sans', 'NotoSans'),
  'trebuchet ms': face('Fira Sans', 'FiraSans'),
  consolas: face('IBM Plex Mono', 'IBMPlexMono'),
  cambria_math: face('Caladea', 'Caladea'),
  // Families the PDF editor ships under their own name.
  roboto: face('Roboto', 'Roboto'), lato: face('Lato', 'Lato'), 'open sans': face('Open Sans', 'OpenSans'), montserrat: face('Montserrat', 'Montserrat'),
  'noto sans': face('Noto Sans', 'NotoSans'), 'noto serif': face('Noto Serif', 'NotoSerif'), lora: face('Lora', 'Lora'), poppins: face('Poppins', 'Poppins'),
  raleway: face('Raleway', 'Raleway'), 'pt sans': face('PT Sans', 'PTSans'), 'pt serif': face('PT Serif', 'PTSerif'), 'nunito sans': face('Nunito Sans', 'NunitoSans'),
  'playfair display': face('Playfair Display', 'PlayfairDisplay'), 'fira sans': face('Fira Sans', 'FiraSans'), 'libre baskerville': face('Libre Baskerville', 'LibreBaskerville'),
  'crimson pro': face('Crimson Pro', 'CrimsonPro'), 'ibm plex sans': face('IBM Plex Sans', 'IBMPlexSans'), 'ibm plex serif': face('IBM Plex Serif', 'IBMPlexSerif'),
};

const fetched = new Map(); // file -> Promise<Uint8Array | null>
function fetchFont(file) {
  if (!fetched.has(file)) {
    fetched.set(file, fetch(FONT_BASE + file).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)).catch(() => null));
  }
  return fetched.get(file);
}

/**
 * Runs once per opened document. Returns the status bar note ("Calibri replaced by Carlito") or ''.
 * `onLoaded()` is called when fonts were added (the view lays out and renders again).
 */
export function useWordFonts({ client, info, onLoaded, onError }) {
  const [note, setNote] = useState('');
  const done = useRef(false);
  const latest = useRef({});
  latest.current = { onLoaded, onError };
  useEffect(() => {
    if (done.current) return undefined;
    done.current = true;
    let alive = true;
    (async () => {
      try {
        const { missing } = await client.run('font.missing', {});
        const notes = [];
        let added = 0;
        for (const entry of missing || []) {
          const sub = SUBSTITUTES[String(entry.font).toLowerCase()];
          if (!sub) { notes.push(`${entry.font} replaced by ${entry.shownAs?.[0] || 'a default font'}`); continue; }
          const loaded = (await Promise.all(sub.files.map(async (file) => [file, await fetchFont(file)]))).filter(([, bytes]) => bytes);
          for (const [file, bytes] of loaded) { await client.addFont(file, bytes); added += 1; }
          if (loaded.length) notes.push(`${entry.font} replaced by ${sub.family}`);
          else notes.push(`${entry.font} replaced by ${entry.shownAs?.[0] || 'a default font'}`);
        }
        if (!alive) return;
        if (added) {
          // The engine caches the face of a missing font: a new worker (same document) lays out with the new fonts.
          await latest.current.onLoaded?.();
          const after = await client.run('font.missing', {});
          const rest = (after.missing || []).map((e) => `${e.font} replaced by ${e.shownAs?.[0] || 'a default font'}`);
          const shown = notes.filter((n) => !rest.some((r) => r.startsWith(n.split(' replaced')[0])));
          if (alive) setNote([...shown, ...rest].join('; '));
        } else if (alive) setNote(notes.join('; '));
      } catch (error) { if (alive) latest.current.onError?.(error); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);
  return note;
}
