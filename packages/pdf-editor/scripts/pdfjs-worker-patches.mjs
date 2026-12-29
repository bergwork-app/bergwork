/**
 * Patches applied to PDF.js's minified API and worker (pdfjs-dist/build) when the editor is built. Each
 * patch names the exact text it replaces and fails the build when that text is missing (a new PDF.js version), so a
 * patch is never silently lost. Keep PDF.js and PDFium (packages/pdf-editor/pdfium/patches) reading text alike: the
 * editor matches PDF.js's text rows against PDFium's text objects.
 */

// PDF-F43: a symbolic TrueType without /Encoding and /ToUnicode whose font program declares code page 1252 (Latin 1)
// in its OS/2 table, and not the symbol set, reads as WinAnsi. Ghostscript (PDF24) writes Windows text this way;
// PDF.js reads it as Mac Roman ("Verwaltungsgeb‰ude") unless every name record is a Windows one
// (adjustTrueTypeToUnicode). PDFium's twin: pdfium/patches/truetype-windows-code-page.patch.
const WINDOWS_CODE_PAGE = {
  id: 'truetype-windows-code-page (PDF-F43)',
  version: '4.10.38',
  edits: [
    {
      find: 'function isWinNameRecord(e){',
      replace: 'function fwWindowsLatinCodePage(e){const t=e?.data;if(!(t instanceof Uint8Array)||t.length<86||(t[0]<<8|t[1])<1)return!1;const i=(t[78]<<24|t[79]<<16|t[80]<<8|t[81])>>>0;return 1==(1&i)&&0==(2147483648&i)}function isWinNameRecord(e){',
    },
    {
      find: 'function adjustTrueTypeToUnicode(e,t,i){',
      replace: 'function adjustTrueTypeToUnicode(e,t,i,fwOs2){',
    },
    {
      find: 'if(e.defaultEncoding===li)return;for(const e of i)if(!isWinNameRecord(e))return;',
      replace: 'if(e.defaultEncoding===li)return;if(!fwWindowsLatinCodePage(fwOs2))for(const e of i)if(!isWinNameRecord(e))return;',
    },
    // The font's own OS/2 table, kept before PDF.js replaces an invalid one (Ghostscript's subsets have usWinAscent 0).
    {
      find: 'n["OS/2"]&&function validateOS2Table(e,t){',
      replace: '(i.fwOs2=n["OS/2"])&&function validateOS2Table(e,t){',
    },
    {
      find: '}(i,this.isSymbolicFont,a)}else n.name=',
      replace: '}(i,this.isSymbolicFont,a,i.fwOs2)}else n.name=',
    },
  ],
};

// PDF-A12. For Find and the temporary reading layer, clip complete runs in the caller, not individual glyphs
// in compareWithLastPosition. Pass the option per request so page painting and unrelated extractions stay unchanged.
const WHOLE_RUNS = {
  id: 'whole-text-runs (PDF-A12)',
  version: '4.10.38',
  edits: [
    {
      find: 'pageIndex:a,includeMarkedContent:s,disableNormalization:r}=e;',
      replace: 'pageIndex:a,includeMarkedContent:s,disableNormalization:r,wholeRuns:fwWholeRuns}=e;',
    },
    {
      find: 'extractTextContent({handler:l,task:i,sink:t,includeMarkedContent:s,disableNormalization:r})',
      replace: 'extractTextContent({handler:l,task:i,sink:t,includeMarkedContent:s,disableNormalization:r,wholeRuns:fwWholeRuns})',
    },
    {
      find: 'async extractTextContent({handler:e,task:t,includeMarkedContent:i,disableNormalization:a,sink:s})',
      replace: 'async extractTextContent({handler:e,task:t,includeMarkedContent:i,disableNormalization:a,sink:s,wholeRuns:fwWholeRuns})',
    },
    {
      find: 'viewBox:this.view,lang:c',
      replace: 'viewBox:fwWholeRuns?[-Infinity,-Infinity,Infinity,Infinity]:this.view,lang:c',
    },
  ],
};

// WebKit bug 330031: finishing a for-await loop implicitly releases the reader and can deadlock
// during garbage collection. FlateStream owns this stream, so read to EOF without releasing it.
const FLATE_READER = {
  id: 'flate-reader (WebKit 330031)',
  version: '4.10.38',
  edits: [
    {
      find: 'for await(const e of t){s.push(e);r+=e.byteLength}',
      replace: 'const fwFlateReader=t.getReader();for(;;){const{done,value:e}=await fwFlateReader.read();if(done)break;s.push(e);r+=e.byteLength}',
    },
  ],
};

// PDF.js reports black both for a missing /C and for explicit black. Keep that distinction for
// the display fallback and printing, and leave authored appearances and fills to PDF.js.
const LINK_BORDER = {
  id: 'explicit-link-border',
  version: '4.10.38',
  edits: [{
    find: 'this.data.borderColor||=this.data.color;Catalog.parseDestDictionary({destDict:t,',
    replace: 'if(!t.getArray("IC")?.length&&!t.get("MK")?.size){' +
      'if(t.get("PDFIUM_HasGeneratedAP")===true){this.appearance=null;this.data.hasAppearance=false;}' +
      'this.data.hasLinkBorder=t.has("C")&&!this.data.hasAppearance;}' +
      'this.data.borderColor||=this.data.color;Catalog.parseDestDictionary({destDict:t,',
  }],
};

export const PDFJS_WORKER_PATCHES = [WINDOWS_CODE_PAGE, WHOLE_RUNS, FLATE_READER, LINK_BORDER];

export function patchPdfjsApi(source, version) {
  return patchPdfjsWorker(source, version, [{
    id: 'whole-text-runs API (PDF-A12)',
    version: WHOLE_RUNS.version,
    edits: [
      {
        find: 'streamTextContent({includeMarkedContent:t=!1,disableNormalization:e=!1}={})',
        replace: 'streamTextContent({includeMarkedContent:t=!1,disableNormalization:e=!1,wholeRuns:fwWholeRuns=!1}={})',
      },
      {
        find: '"GetTextContent",{pageIndex:this._pageIndex,includeMarkedContent:!0===t,disableNormalization:!0===e}',
        replace: '"GetTextContent",{pageIndex:this._pageIndex,includeMarkedContent:!0===t,disableNormalization:!0===e,wholeRuns:fwWholeRuns===!0}',
      },
    ],
  }]);
}

/** Applies every patch to the worker source; throws when a patch does not fit this PDF.js build. */
export function patchPdfjsWorker(source, version, patches = PDFJS_WORKER_PATCHES) {
  let code = source;
  for (const patch of patches) {
    if (patch.version !== version) {
      throw new Error(`PDF.js patch ${patch.id} was written for pdfjs-dist ${patch.version}, found ${version}: check and port it.`);
    }
    for (const { find, replace } of patch.edits) {
      const at = code.indexOf(find);
      if (at < 0 || code.indexOf(find, at + 1) >= 0) {
        throw new Error(`PDF.js patch ${patch.id}: expected exactly one ${JSON.stringify(find.slice(0, 60))} in the PDF.js bundle.`);
      }
      code = code.slice(0, at) + replace + code.slice(at + find.length);
    }
  }
  return code;
}
