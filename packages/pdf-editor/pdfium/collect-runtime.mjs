// Collect matching generated bindings and glue into an isolated candidate directory.
import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { transform } from 'esbuild';
const [source,dest]=process.argv.slice(2);
if(!source||!dest)throw Error('source and destination required');
await mkdir(dest,{recursive:true});
for(const file of ['pdfium.wasm','pdfium.js','pdfium.cjs','functions.ts','runtime-methods.ts'])await copyFile(`${source}/${file}`,`${dest}/${file}`);
await copyFile(new URL('./runtime/index.js', import.meta.url),`${dest}/index.js`);
await writeFile(`${dest}/functions.js`,(await transform(await readFile(`${source}/functions.ts`,'utf8'),{loader:'ts',format:'esm',target:'es2020'})).code);
await writeFile(`${dest}/package.json`,JSON.stringify({type:'module'})+'\n');
