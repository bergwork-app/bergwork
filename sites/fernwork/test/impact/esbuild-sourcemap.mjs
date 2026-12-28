// esbuild with source maps for the impact map's coverage run (see sourcemap-hook.mjs). Same options otherwise.
const real = await import(new URL(import.meta.url).searchParams.get('real'));
const esbuild = real.default ?? real;

const build = options => esbuild.build({ ...options, sourcemap: 'linked', sourcesContent: false });
export default { ...esbuild, build };
export { build };
