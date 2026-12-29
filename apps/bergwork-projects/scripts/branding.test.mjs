import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
const app=new URL('../',import.meta.url);
const schliff=new URL('../../packages/ui-bergwork/schliff/',app);
// „berg:work“ in League Spartan 800 und die Kachel von Projects aus @bergwork/schliff/brand (Rückmeldung 27.12.2026: jedes Programm
// sein eigenes Zeichen). App-Icon, Favicon, Rückkehrseite der Anmeldung und Installerbilder: Werkzeichen von Projects.
test('the brand is League Spartan with its license and Projects shows its own mark everywhere',async()=>{
 const [font,license,fonts,css,brand,shell,redirect,installer]=await Promise.all([
  readFile(new URL('fonts/LeagueSpartan-800.woff2',schliff)),
  readFile(new URL('fonts/LeagueSpartan-OFL.txt',schliff),'utf8'),
  readFile(new URL('fonts.css',schliff),'utf8'),
  readFile(new URL('brand/brand.css',schliff),'utf8'),
  readFile(new URL('brand/Brand.tsx',schliff),'utf8'),
  readFile(new URL('src/shell/Brand.tsx',app),'utf8'),
  readFile(new URL('src-tauri/src/auth/redirect.rs',app),'utf8'),
  readFile(new URL('scripts/installer-art.mjs',app),'utf8'),
 ]);
 assert.equal(font.subarray(0,4).toString('latin1'),'wOF2');
 assert.match(license,/SIL Open Font License/i);
 assert.match(license,/The League Spartan Project Authors/);
 assert.match(fonts,/font-family:\s*"League Spartan"/);
 assert.match(css,/\.bw-name\s*\{[^}]*font-family:\s*"League Spartan"/);
 assert.match(shell,/@bergwork\/schliff\/brand\/Brand/);
 assert.match(shell,/<Brand product="Projects"/);
 assert.match(brand,/Projects: <path d="M72 92H160M100 128H184M72 164H140" \/>,[\s\S]*?fill="#f4f3f0"/);
 assert.match(redirect,/ICON_SVG: &str = include_str!\("\.\.\/\.\.\/icons\/icon\.svg"\)/);
 assert.match(installer,/src-tauri\/icons\/icon\.svg/);
 // Logo A ist das Zeichen der Dachmarke (Webseite), in keinem Programm
 for(const source of [brand,redirect,installer])assert.doesNotMatch(source,/bergwork-mark|M128 160 188 220H68Z/);
});
test('app icon and favicon stay the Projects Werkzeichen from the brand masters',async()=>{
 const [tile,tileMaster,favicon,tauri,bare,bareMaster]=await Promise.all([
  readFile(new URL('src/assets/projects-mark.svg',app)),
  readFile(new URL('../../branding/bergwork/logos/werkzeichen/projects.svg',app)),
  readFile(new URL('public/projects-mark.svg',app)),
  readFile(new URL('src-tauri/icons/icon.svg',app)),
  readFile(new URL('src/assets/projects-mark-bare.svg',app),'utf8'),
  readFile(new URL('../../branding/bergwork/logos/werkzeichen/projects-bare.svg',app),'utf8'),
 ]);
 assert.deepEqual(tile,tileMaster);
 assert.deepEqual(favicon,tileMaster);
 assert.deepEqual(tauri,tileMaster);
 // Das freie Zeichen ist der Master in 20 px.
 assert.equal(bare.replace(/width="20" height="20"/,''),bareMaster.replace(/width="256" height="256"/,''));
});
// Die APK nimmt ihr Symbol aus gen/android, `tauri icon` schreibt nach icons/android: beide müssen gleich sein (27.12.2026, im
// Android-Paket stand noch das alte Zeichen).
test('the Android app has the icon of the Tauri icon set',async()=>{
 const icons=new URL('src-tauri/icons/android/',app), android=new URL('src-tauri/gen/android/app/src/main/res/',app);
 const files=(await readdir(icons,{recursive:true,withFileTypes:true})).filter((e)=>e.isFile()).map((e)=>`${e.parentPath}/${e.name}`.replace(icons.pathname,'').replace(/^\//,''));
 assert.ok(files.filter((f)=>f.endsWith('.png')).length>=15);
 for(const file of files)assert.deepEqual(await readFile(new URL(file,android)),await readFile(new URL(file,icons)),file);
});
// Das Benachrichtigungssymbol ist einfarbig gezeichnet: dieselben Striche wie im App-Symbol, um 48 nach links oben (29.12.2026, dort
// standen noch die alten Balken).
test('the Android notification icon draws the strokes of the app icon',async()=>{
 const [svg,xml]=await Promise.all([readFile(new URL('src-tauri/icons/icon.svg',app),'utf8'),readFile(new URL('src-tauri/gen/android/app/src/main/res/drawable/ic_stat_bergwork.xml',app),'utf8')]);
 const strokes=(d)=>[...d.matchAll(/M(\d+)[ ,](\d+)H(\d+)/g)].map((m)=>m.slice(1).map(Number));
 const icon=strokes(/ d="([^"]+)"/.exec(svg)[1]);
 assert.equal(icon.length,3);
 assert.deepEqual(strokes(/android:pathData="([^"]+)"/.exec(xml)[1]),icon.map((s)=>s.map((v)=>v-48)));
 assert.equal(/ stroke-width="(\d+)" stroke-linecap/.exec(svg)[1],/android:strokeWidth="(\d+)"/.exec(xml)[1]);
});
