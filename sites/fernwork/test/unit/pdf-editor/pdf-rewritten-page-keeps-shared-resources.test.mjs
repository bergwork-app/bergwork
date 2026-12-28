// A page and a Form XObject (or two pages) may share one dictionary of graphics states, as TeX's pgf writes it. Writing
// the page again removes the entries the page itself does not use; the other user of the dictionary still needs them.
// Seen in real files: OpenOffice Impress (every page inherits the resources of the page tree) and pdfTeX (one dictionary
// named by every page). A change on page 1 took fonts, colours or graphics states from the other pages.
import assert from 'node:assert/strict';
import test from 'node:test';
import { api, name, withDocument, withPage, renderPage, saveAsCopy, sha256, PDFDocument } from '../../native-pdfium/native-todo-helpers.mjs';

const FADED = '/Faded gs 1 0 0 rg 20 20 100 100 re f 0 0 1 rg 70 70 100 100 re f';

async function shared({ whole = false, pages = 1, inherited = false } = {}) {
  // References in front of the shared one, as in real files: they are what hid the dictionary's second user.
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const faded = context.register(context.obj({ ca: 0.4, BM: ['Multiply'] }));
  const states = context.register(context.obj({ Faded: faded }));
  const colours = context.register(context.obj({ Grey: 'DeviceGray' }));
  const resources = context.register(context.obj({ ColorSpace: colours, ExtGState: states }));
  const form = context.register(context.stream(FADED, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200],
    Group: context.register(context.obj({ S: 'Transparency', I: true })), Resources: whole ? resources : { ExtGState: states } }));
  context.lookup(resources).set(name('XObject'), context.obj({ Fm: form }));
  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage([200, 200]);
    if (inherited) page.node.delete(name('Resources'));
    else page.node.set(name('Resources'), whole ? resources : context.obj({ ExtGState: states, XObject: { Fm: form } }));
    page.node.set(name('Contents'), context.register(context.stream(index ? FADED : '/Fm Do 0 0.5 0 rg 150 10 40 20 re f')));
  }
  if (inherited) pdf.catalog.Pages().set(name('Resources'), resources);
  if (pages > 1) {
    // All pages but the first one level deeper in the page tree, as in long documents.
    const root = pdf.catalog.Pages();
    const [first, ...others] = root.Kids().asArray();
    const node = context.register(context.obj({ Type: 'Pages', Kids: others, Count: others.length }));
    context.lookup(node).set(name('Parent'), pdf.catalog.get(name('Pages')));
    for (const page of others) context.lookup(page).set(name('Parent'), node);
    root.set(name('Kids'), context.obj([first, node]));
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

for (const [title, options] of Object.entries({
  'a form that shares the dictionary of graphics states': {},
  'a form that shares all resources of the page': { whole: true },
  'every other page as it was when page 1 changes': { pages: 5 },
  'every other page when all inherit the resources of the page tree': { pages: 5, inherited: true },
})) {
  test(`writing page 1 keeps ${title}`, async () => {
    const pages = options.pages || 1;
    const pictures = document => Promise.all(Array.from({ length: pages },
      (_, index) => withPage(document, index, page => sha256(renderPage(api, page, 200, 200)))));
    let data = await shared(options);
    const before = await withDocument(data, pictures);
    for (let round = 1; round <= 2; round += 1) {
      data = await withDocument(data, async document => {
        await withPage(document, 0, page => {
          api.FPDFPageObj_Transform(api.FPDFPage_GetObject(page, api.FPDFPage_CountObjects(page) - 1), 1, 0, 0, 1, 0, 0);
          assert.ok(api.FPDFPage_GenerateContent(page));
        });
        return saveAsCopy(api, document);
      });
      assert.deepEqual(await withDocument(data, pictures), before, `pictures after write ${round}`);
    }
  });
}
