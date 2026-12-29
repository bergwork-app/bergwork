import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { textFrameDragPreviewAppearance, textFrameDragPreviewForTranslation, textFrameDragPreviewKey, validateTextFrameDragPreview } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-drag-preview.js';

const expected = Object.freeze({ sessionId:'s', revision:3, pageEpoch:5, pageIndex:0, stableId:'frame',
  rotation:1, scale:2, hiddenNativeStableIds:['a','z'], hiddenAnnotationObjectNumbers:[2,9] });
const result = () => ({ stableId:'frame', revision:3, pageEpoch:5, pageIndex:0, rotation:1, scale:2,
  hiddenNativeStableIds:['a','z'], hiddenAnnotationObjectNumbers:[2,9],
  coordinateSpace:'page-display-aabb',previewKind:'raster',format:'RGBA',width:2,height:3,stride:8,
  bounds:{x:10,y:20,width:1,height:1.5},paintOrder:{valid:true,aaPadding:1,pageBounds:{x:0,y:0,width:100,height:100},obstacles:[]},
  foregroundPixels:new Uint8Array(24),backgroundPixels:new Uint8Array(24) });

test('preview key binds session revision epoch rotation scale and canonical visibility',()=>{
  const key=textFrameDragPreviewKey(expected);assert.ok(key);
  for(const patch of [{revision:4},{pageEpoch:6},{rotation:2},{scale:3},{stableId:'other'},
    {hiddenNativeStableIds:['z','a']},{hiddenAnnotationObjectNumbers:[9,2]}]) assert.notEqual(textFrameDragPreviewKey({...expected,...patch}),key);
  assert.equal(textFrameDragPreviewKey({...expected,revision:-1}),null);
  assert.equal(textFrameDragPreviewKey({...expected,hiddenAnnotationObjectNumbers:[0,2]}),null);
  assert.notEqual(textFrameDragPreviewKey({...expected,displayRotation:2}),key);
});

test('strict preview validation rejects stale identity, malformed bounds and pixel lengths',()=>{
  const valid=validateTextFrameDragPreview(result(),expected);assert.ok(valid);assert.equal(valid.foreground.byteLength,24);
  for(const patch of [{revision:2},{pageEpoch:4},{rotation:0},{stableId:'x'},{format:'BGRA'},
    {hiddenNativeStableIds:['z']},{hiddenAnnotationObjectNumbers:[2,10]},
    {bounds:{x:0,y:0,width:0,height:2}},{foregroundPixels:new Uint8Array(23)},{stride:9}])
    assert.equal(validateTextFrameDragPreview({...result(),...patch},expected),null);
});

test('appearance places both exact buffers in page display coordinates relative to logical frame',()=>{
  const preview=validateTextFrameDragPreview(result(),expected);
  assert.deepEqual(textFrameDragPreviewAppearance(preview,{x:7,y:11},{foregroundUrl:'fg',backgroundUrl:'bg'}),{
    glyphDataUrl:'fg',sourceCoverDataUrl:'bg',sourceCoverX:10,sourceCoverY:20,sourceCoverW:1,sourceCoverH:1.5,
    snapshotOffsetX:3,snapshotOffsetY:9,snapshotW:1,snapshotH:1.5,nativeTextFrameDragPreview:true,previewKey:preview.key,
    previewKind:'raster',
    paintOrder:preview.paintOrder,
  });
  assert.equal(textFrameDragPreviewAppearance(preview,{x:NaN,y:0},{foregroundUrl:'fg',backgroundUrl:'bg'}),null);
});

test('native raster falls back to buffer-free outline at higher paint and can return to exact raster',()=>{
  const preview=validateTextFrameDragPreview({...result(),paintOrder:{valid:true,aaPadding:0,pageBounds:{x:0,y:0,width:100,height:100},
    obstacles:[{x:20,y:20,width:3,height:4}]}},expected);
  const appearance=textFrameDragPreviewAppearance(preview,{x:7,y:11},{foregroundUrl:'fg',backgroundUrl:'bg'});
  assert.equal(textFrameDragPreviewForTranslation(appearance,0,0),appearance);
  const outline=textFrameDragPreviewForTranslation(appearance,10,0);
  assert.equal(outline.previewKind,'outline');assert.equal(outline.reason,'upper-paint-overlap');
  assert.equal(outline.glyphDataUrl,undefined);assert.equal(outline.sourceCoverDataUrl,undefined);
  assert.equal(outline.previewKey,appearance.previewKey);
  assert.equal(textFrameDragPreviewForTranslation(appearance,-10,0),appearance);
  assert.equal(textFrameDragPreviewForTranslation({...appearance,paintOrder:undefined},0,0).previewKind,'outline');
});

test('backdrop-dependent native paint validates as an outline without pixel or cover substitutes',()=>{
  const outline=validateTextFrameDragPreview({
    ...result(), previewKind:'outline', reason:'backdrop-dependent-native-paint', format:undefined,
    foregroundPixels:undefined, backgroundPixels:undefined,
  },expected);
  assert.ok(outline);assert.equal(outline.previewKind,'outline');
  assert.deepEqual(textFrameDragPreviewAppearance(outline,{x:7,y:11},{}),{
    nativeTextFrameDragPreview:true,previewKind:'outline',reason:'backdrop-dependent-native-paint',previewKey:outline.key,
  });
  for(const patch of [
    {previewKind:'outline',reason:'other',format:undefined,foregroundPixels:undefined,backgroundPixels:undefined},
    {previewKind:'outline',reason:'backdrop-dependent-native-paint'},
    {previewKind:'unknown'},
  ]) assert.equal(validateTextFrameDragPreview({...result(),...patch},expected),null);
});

test('TextItem commits a released move once without waiting for preview and cancels stale or unmounted leases',()=>{
  const shell=readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx',import.meta.url),'utf8') + '\n' + readFileSync(
    new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/object-handle-styles.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
    new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/pdf-drag-session.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
    new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
    new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');
  const start=shell.indexOf('function TextItem('),end=shell.indexOf('\nfunction TextEditObject(',start);
  assert.ok(start>=0&&end>start);
  // Umbau U5b2: TextItem's move and resize live in interaction/text-item-drag.js, read with it.
  const textItem=shell.slice(start,end)+'\n'+readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-drag.js', import.meta.url),'utf8');
  assert.match(textItem,/drag\.previewPromise = Promise\.resolve[\s\S]*?dragRef\.current !== drag \|\| drag\.cancelled/u);
  assert.match(textItem,/const moveDrag = \(event\) => \{[\s\S]*?updateTextDrag\(drag, event\);/u);
  assert.match(textItem,/const finishDrag = \(event\) => \{[\s\S]*?completeTextDrag\(drag, event\);/u);
  assert.doesNotMatch(textItem,/previewPending|pendingMove/u);
  assert.match(textItem,/if \(drag\.completed \|\| dragRef\.current !== drag\) return;\s*drag\.completed = true;/u);
  assert.match(textItem,/const dragRef = useRef\(null\);\s*useCancelPdfDragOnUnmount\(dragRef\);/u);
  assert.match(textItem,/\.catch\(\(\) => \{\s*if \(dragRef\.current !== drag \|\| drag\.cancelled\) return;\s*setDragPreviewStatus\(tr\("Exact text preview is unavailable; moving the frame outline instead\."\)\);/u);
  assert.match(textItem,/const outlineOnly = drag\.appearance\?\.previewKind === 'outline';[\s\S]*?dataUrl: drag\.nativeReflow \|\| outlineOnly \? ''/u);
  assert.match(textItem,/event\.type === 'lostpointercapture' && drag\?\.pointerReleased/u);
  assert.match(textItem,/Complex PDF appearance is shown as an outline while moving\./u);
  assert.match(shell,/rotation: 0,\s*displayRotation: Math\.trunc\(normalizedDelta\(page\.rotation/u);
  assert.match(textItem,/nativeRasterDragPreview && previewDataUrl[\s\S]*?oo-pdf-native-text-drag-preview/u);
  assert.match(textItem,/left: \(dragAppearance\.nativeTextFrameReflowPreview \? sourceCoverX : current\.x \+ snapshotOffsetX\) \* zoom[\s\S]*?top: \(dragAppearance\.nativeTextFrameReflowPreview \? sourceCoverY : current\.y \+ snapshotOffsetY\) \* zoom/u);
  assert.match(textItem,/preservePreview && !nativeRasterDragPreview/u);
  assert.match(textItem,/const displayedDragGeometry = dragRef\.current\?\.latest \|\| current;/u);
  // Umbau U4a1: the outline follows the drag geometry (a line frame shows its glyph box in it, textOutlineRect).
  assert.match(textItem,/const outlineGeometry = [\s\S]*?textOutlineRect\(displayedDragGeometry, current\.lineGlyphBox,[\s\S]*?: displayedDragGeometry;/u);
  assert.match(textItem,/left: outlineGeometry\.x \* zoom,[\s\S]*?width: Math\.max\(8, outlineGeometry\.w \* zoom\)/u);
  assert.match(textItem,/textResizeHandleStyle\(displayedDragGeometry, handle, zoom\)/u);
  assert.match(textItem,/const positionNativeRasterPreview = \(next = current, layoutZoom = zoom\)[\s\S]*?Number\(next\.x\) \+ snapshotOffsetX[\s\S]*?Number\(next\.y\) \+ snapshotOffsetY/u);
  assert.match(textItem,/setDragDraft\(drag, nextEdit\);[\s\S]*?interactionDraftRuntime\.updateRect[\s\S]*?positionNativeRasterPreview\(nextEdit, layoutZoom\)/u);
  assert.match(textItem,/nativeRasterPreviewRef\.current = node;[\s\S]*?positionNativeRasterPreview\(dragRef\.current\?\.latest \|\| current\)/u);
});
