// Exercise exceptional states without damaging a document or causing a real save failure.
// Build a separate, in-memory entry for the browser test. No test hooks in the shipped editor.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const src = new URL('../../../../packages/pdf-editor/src/', import.meta.url);
const { build } = createRequire(src.href + 'pdf-tools-shell.jsx')('esbuild');
let built;
async function bundle() {
  const shell = await readFile(new URL('pdf-tools-shell.jsx', src), 'utf8');
  function block(start, end) {
    const first = shell.indexOf(start), last = shell.indexOf(end, first);
    assert.ok(first > 0 && last > first, 'Missing dialog ' + start);
    return shell.slice(first + start.length, last);
  }
  const contents = shell + `
    import { CalloutTextDialog } from './pdf-editor/interaction/measure-layer.jsx';
    setProduct('bergwork');
    setLocale('de');
    const noop = () => {};
    const activeDoc = {name: 'Beispiel.pdf', id: 1}, docs = [activeDoc];
    const closingDocId = 1, activeSafety = {}, activeSessionOpening = false;
    const visibleLoadProgress = {fileName: activeDoc.name, fileIndex: 1, fileCount: 3, value: 0.6};
    const confirmDownloadedDocumentClose = noop;
    function Closing({closeDownloadVersion, closeAction = null}) {
      const closeSaving = Boolean(closeAction), keepWorking = noop;
      return (${block('{closingDocId && ', '\n      </div>}')}</div>);
    }
    const samples = {
      unsaved: (${block('{backLeaveAsk && (', '\n      )}')}),
      loading: (${block('{visibleLoadProgress && (', '\n      )}')}),
      close: <Closing />, writing: <Closing closeAction="writing" />, download: <Closing closeDownloadVersion />,
      recover: <ReopenPausedDialog ask={{...activeDoc,canReload:true}} keptText="Entwurf" onClose={noop} onOpenOriginal={noop}/>,
      original: <ReopenPausedDialog ask={activeDoc} keptText="Entwurf" onClose={noop} onOpenOriginal={noop}/>,
      password: <ProtectedPdfDialog prompt={{file:activeDoc}} onClose={noop} onSubmit={noop}/>,
      protect: <PasswordSaveDialog name={activeDoc.name} onChoose={noop}/>,
      pending: <WaitingMarksDialog prompt={{...activeDoc,marks:2,inPlace:true}} onChoose={noop}/>,
      contents: <CarriedContentDialog prompt={{...activeDoc,attachments:[{key:'a',name:'Anhang.txt'}],
        properties:[{key:'b',label:'Title',value:'Beispiel'}],bookmarks:[{id:1,title:'Kapitel 1'}]}} onChoose={noop}/>,
      redact: <RedactSearchDialog open onClose={noop} onFind={noop} onMark={noop}/>,
      signature: <SignatureDialog open onClose={noop} onSave={noop}/>,
      callout: <CalloutTextDialog anchor={{x:innerWidth/2-120,y:innerHeight/2-100}} onCancel={noop} onApply={noop}/>,
    };
    const host = document.createElement('div');
    document.querySelector('.oo-pdf-shell').append(host);
    const fixture = createRoot(host);
    window.showDialogSample = key => flushSync(() => fixture.render(<React.Fragment key={key}>{samples[key]}</React.Fragment>));
    window.dialogSampleNames = Object.keys(samples);
  `;
  const result = await build({
    stdin:{contents, loader:'jsx', resolveDir:fileURLToPath(src)}, bundle:true, write:false,
    platform:'browser', jsx:'automatic', format:'esm', external:['node:*'], minify:true,
    loader:{'.js':'jsx'}, define:{'process.env.NODE_ENV':'"production"',global:'globalThis'},
    plugins:[{name:'dialog-fixture',setup(builder) {
      builder.onLoad({filter:/measure-layer\.jsx$/}, async ({path}) => ({
        contents:await readFile(path,'utf8') + '\nexport { CalloutTextDialog };', loader:'jsx',
      }));
    }}],
  });
  return result.outputFiles[0].text;
}

export async function inspectDialogs(page, capture) {
  const builtCode = await (built ??= bundle());
  await page.route('**/dialog-fixtures.js', route => route.fulfill({ contentType:'text/javascript', body:builtCode }));
  await page.evaluate(() => import('/dialog-fixtures.js').then(() => undefined));
  for (const key of await page.evaluate(() => window.dialogSampleNames)) {
    await page.evaluate(key => window.showDialogSample(key), key);
    await page.locator('dialog[open], [role=dialog]').filter({visible:true}).first().waitFor();
    await capture('dialog-' + key);
  }
}
