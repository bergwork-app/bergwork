import assert from 'node:assert/strict';
import test from 'node:test';
import { createPdfCommand, CommandType } from '../../../../../packages/pdf-editor/src/pdf-editor/model/commands.js';
import { validateCustomFreeTextAppearanceReplacement } from '../../../../../packages/pdf-editor/src/pdf-editor/model/freetext-appearance-policy.js';

const payload={replaceCustomAppearance:true,subtypeName:'freetext',contents:'Explicit replacement',
  bounds:{left:10,bottom:20,right:210,top:70},fontFamily:8,replacementFontName:'Times-Roman',fontSize:12,
  fontColor:'#112233',backgroundColor:'#ffffff',borderColor:'#ff0000',borderWidth:1,opacity:0.4};

test('explicit custom FreeText replacement binds the named Base14 face to its native enum',()=>{
  assert.deepEqual(validateCustomFreeTextAppearanceReplacement(payload),{fontName:'Times-Roman',fontFamily:8});
  const command=createPdfCommand({commandId:'replace',type:CommandType.ANNOTATION_SET,targetId:'annotation',payload});
  assert.equal(command.payload.replaceCustomAppearance,true);assert.equal(command.payload.replacementFontName,'Times-Roman');
});

test('custom FreeText replacement is fail-closed without every explicit field or with a mismatched face',()=>{
  for(const mutation of [
    {replaceCustomAppearance:false},{replacementFontName:'Arial'},{fontFamily:4},{contents:''},{opacity:2},
    {fontColor:'black'},{backgroundColor:undefined},{borderColor:undefined},{borderWidth:-1},
    {bounds:{left:10,bottom:20,right:10,top:70}},
  ]) assert.throws(()=>createPdfCommand({commandId:'bad',type:CommandType.ANNOTATION_SET,targetId:'annotation',
    payload:{...payload,...mutation}}));
  assert.equal(validateCustomFreeTextAppearanceReplacement({...payload,replaceCustomAppearance:undefined}),null);
});
