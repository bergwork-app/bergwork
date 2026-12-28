/**
 * The design base (packages/ui-bergwork) the editor's panels and controls use, for every Vite build that mounts the
 * editor. This package is not an npm workspace (its own lockfile), so the design base is aliased to its sources;
 * React is deduplicated so the design base, the editor and the product's window share one copy.
 */
import { fileURLToPath } from 'node:url';

const ui = (path: string) => fileURLToPath(new URL(`../../packages/ui-bergwork/src/${path}`, import.meta.url));
const schliff = fileURLToPath(new URL('../../packages/ui-bergwork/schliff', import.meta.url));

export const bergworkResolve = {
  alias: [
    { find: /^@bergwork\/ui\/styles\.css$/, replacement: ui('css/index.css') },
    { find: /^@bergwork\/ui$/, replacement: ui('index.ts') },
    // berg:work's "For enterprise" window (schliff/enterprise), lazy in Help › For enterprise….
    { find: /^@bergwork\/ui\/schliff\/(.*)$/, replacement: `${schliff}/$1` },
  ],
  dedupe: ['react', 'react-dom'],
};

/** The repository root: the dev server must serve packages/ui-bergwork and its fonts from node_modules. */
export const bergworkRoot = fileURLToPath(new URL('../..', import.meta.url));
