import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import {
  base14RichResourceForFace, base14RichResources, base14RichResourcesForFamily, canonicalBase14RichFrameMetadata, validateBase14RichFontDictionary,
} from '../../../../../packages/pdf-editor/src/pdf-editor/text/base14-rich-frame.js';

test('canonical Base14 resources preserve italic versus oblique face identity', () => {
  assert.deepEqual(base14RichResourceForFace('Helvetica-Oblique'), {
    resourceId:'base14:Helvetica-Oblique', kind:'base14', family:'Helvetica', weight:'400', style:'oblique',
  });
  assert.deepEqual(base14RichResourceForFace('Times-BoldItalic'), {
    resourceId:'base14:Times-BoldItalic', kind:'base14', family:'Times', weight:'700', style:'italic',
  });
});

test('Base14 availability is exactly the four faces of one canonical family', () => {
  assert.deepEqual(base14RichResourcesForFamily('Helvetica').map(resource => resource.resourceId), [
    'base14:Helvetica', 'base14:Helvetica-Bold', 'base14:Helvetica-Oblique', 'base14:Helvetica-BoldOblique',
  ]);
  assert.equal(base14RichResourcesForFamily('Helvetica').some(resource => resource.family !== 'Helvetica'), false);
  assert.deepEqual(base14RichResourcesForFamily('Liberation Sans'), []);
});

test('explicit Base14 availability is the exact canonical twelve-face catalog', () => {
  const resources=base14RichResources();
  assert.equal(resources.length,12);
  assert.deepEqual([...new Set(resources.map(resource=>resource.family))],['Courier','Helvetica','Times']);
  assert.equal(new Set(resources.map(resource=>resource.resourceId)).size,12);
  assert.ok(Object.isFrozen(resources));
});

const regular = { resourceId:'base14:Helvetica', kind:'base14', family:'Helvetica', weight:'400', style:'normal' };
const bold = { resourceId:'base14:Helvetica-Bold', kind:'base14', family:'Helvetica', weight:'700', style:'normal' };
const paragraph = { alignment:'start', lineHeight:1.2, spaceBefore:0, spaceAfter:0,
  indentStart:0, indentEnd:0, firstLineIndent:0, list:null };
const style = (resource, fontSize, color) => ({ resourceId:resource.resourceId, family:resource.family,
  fontSize, weight:resource.weight, style:resource.style, color });

function metadata() {
  return {
    version:1, frameResourceId:'1'.repeat(32), glyphMatrix:{a:1,b:0,c:0,d:1},
    fontResources:[{...regular,baseFont:'Helvetica',encoding:'WinAnsiEncoding'},
      {...bold,baseFont:'Helvetica-Bold',encoding:'WinAnsiEncoding'}],
    richTextDocument:{ version:1, text:'ABCD', fontResources:[regular,bold],
      defaultCharacterStyle:style(regular,18,'#000000ff'), defaultParagraphStyle:paragraph,
      runs:[{start:0,end:1,style:style(regular,18,'#000000ff')},
        {start:1,end:3,style:style(bold,24,'#cc0000ff')},
        {start:3,end:4,style:style(regular,18,'#000000ff')}],
      paragraphs:[{start:0,end:4,style:paragraph}] },
    block:{width:160,height:42,contentHeight:42,fontSize:24,lineHeight:1.2,align:'left',verticalAlign:'top',overflow:'visible'},
  };
}

test('canonical Base14 rich metadata binds exact faces, ranges, styles and frame block', () => {
  const canonical=canonicalBase14RichFrameMetadata(metadata());
  assert.ok(Object.isFrozen(canonical)&&Object.isFrozen(canonical.fontResources)&&Object.isFrozen(canonical.richTextDocument));
  assert.deepEqual(canonical.richTextDocument.runs.map(run=>[run.start,run.end,run.style.resourceId,run.style.fontSize,run.style.color]),
    [[0,1,'base14:Helvetica',18,'#000000ff'],[1,3,'base14:Helvetica-Bold',24,'#cc0000ff'],[3,4,'base14:Helvetica',18,'#000000ff']]);
  assert.equal(canonical.block.autoWidth, false);
  const autoWidth = metadata(); autoWidth.block.autoWidth = true;
  assert.equal(canonicalBase14RichFrameMetadata(autoWidth).block.autoWidth, true);
  for (const change of [
    value=>{value.frameResourceId='bad';}, value=>{value.fontResources[1].baseFont='Helvetica';},
    value=>{value.fontResources[0].encoding='Differences';}, value=>{value.block.width=0;},
    value=>{value.richTextDocument.runs[1].start=2;}, value=>{value.layoutWidthAllowance=-0.01;},
    value=>{value.layoutWidthAllowance=Infinity;}, value=>{value.layoutWidthAllowance=100001;},
  ]) { const value=structuredClone(metadata()); change(value); assert.throws(()=>canonicalBase14RichFrameMetadata(value)); }
});

test('actual PDF Base14 dictionaries pass only without custom metrics or descriptors', async () => {
  const document=await PDFDocument.create(); const page=document.addPage([200,100]);
  const font=await document.embedFont(StandardFonts.Helvetica);
  page.node.set(PDFName.of('Resources'),document.context.obj({Font:{F0:font.ref}}));
  const bytes=await document.save({useObjectStreams:false}); const reopened=await PDFDocument.load(bytes);
  const dictionary=reopened.getPage(0).node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of('F0'));
  const evidence=()=>({subtype:String(dictionary.get(PDFName.of('Subtype'))),baseFont:String(dictionary.get(PDFName.of('BaseFont'))),
    encoding:dictionary.has(PDFName.of('Encoding'))?String(dictionary.get(PDFName.of('Encoding'))):null,
    fontDescriptorPresent:dictionary.has(PDFName.of('FontDescriptor')),widthsPresent:dictionary.has(PDFName.of('Widths')),
    firstCharPresent:dictionary.has(PDFName.of('FirstChar')),lastCharPresent:dictionary.has(PDFName.of('LastChar')),
    toUnicodePresent:dictionary.has(PDFName.of('ToUnicode'))});
  const expected={baseFont:'Helvetica',encoding:String(dictionary.get(PDFName.of('Encoding'))).replace(/^\//u,'')};
  assert.equal(validateBase14RichFontDictionary(evidence(),expected),true);
  dictionary.set(PDFName.of('Widths'),reopened.context.obj([600]));
  assert.equal(validateBase14RichFontDictionary(evidence(),expected),false);
  dictionary.delete(PDFName.of('Widths')); dictionary.set(PDFName.of('FontDescriptor'),reopened.context.obj({Type:'FontDescriptor'}));
  assert.equal(validateBase14RichFontDictionary(evidence(),expected),false);
});
