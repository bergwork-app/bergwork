import { validateNativeEnvelopeIndexMap } from './native-envelope-bindings.js';

const MAX_SELECTED_OBJECTS = 4096;
const MAX_REPLACEMENT_UTF16_UNITS = 4096;

export class NativeEnvelopeApplyError extends Error {
  constructor(message, mutationUncertain) {
    super(message);
    this.name = 'NativeEnvelopeApplyError';
    this.mutationUncertain = mutationUncertain === true;
  }
}

function requireRuntime(runtime) {
  const names = ['_malloc', '_free', 'getValue', 'setValue'];
  if (!runtime || names.some(name => typeof runtime[name] !== 'function')) {
    throw new TypeError('A complete wasm32 runtime is required.');
  }
}

function exactWasmHandle(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
    throw new TypeError(`${label} must be an exact nonzero wasm32 handle.`);
  }
  return value;
}

function hasValidReplacementUtf16(text) {
  if (text.includes('\0') || /[\r\n]/u.test(text)) return false;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

function normalizedInputs(options) {
  const { documentHandle, pageHandle, pageIndex, selected, replacement } = options || {};
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex > 0x7fffffff) {
    throw new TypeError('Exact live document, page, and page index are required.');
  }
  const exactDocumentHandle = exactWasmHandle(documentHandle, 'documentHandle');
  const exactPageHandle = exactWasmHandle(pageHandle, 'pageHandle');
  if (!Array.isArray(selected) || selected.length < 1 || selected.length > MAX_SELECTED_OBJECTS) {
    throw new TypeError('A bounded non-empty selected-object array is required.');
  }
  const normalizedSelected = selected.map((item, index) => {
    if (!item || typeof item !== 'object' || !Number.isSafeInteger(item.objectIndex) || item.objectIndex < 0) {
      throw new TypeError(`selected[${index}] is not an exact native object.`);
    }
    if (index && item.objectIndex !== selected[index - 1].objectIndex + 1) {
      throw new TypeError('Selected native object indexes must be sorted and contiguous.');
    }
    return Object.freeze({ objectHandle: exactWasmHandle(item.objectHandle, `selected[${index}].objectHandle`), objectIndex: item.objectIndex });
  });
  if (typeof replacement !== 'string' || replacement.length < 1 || replacement.length > MAX_REPLACEMENT_UTF16_UNITS) {
    throw new TypeError('Replacement must contain 1 to 4096 UTF-16 code units.');
  }
  if (!hasValidReplacementUtf16(replacement)) throw new TypeError('Replacement must be paired, single-line, non-NUL UTF-16.');
  return { documentHandle: exactDocumentHandle, pageHandle: exactPageHandle, pageIndex, selected: normalizedSelected, replacement };
}

function allocate(runtime, allocations, bytes) {
  const pointer = runtime._malloc(bytes);
  if (!pointer) throw new RangeError('Native envelope bridge allocation failed.');
  allocations.push(pointer);
  return pointer;
}

function allocateInputs(runtime, inputs, allocations) {
  const selectedPtr = allocate(runtime, allocations, inputs.selected.length * 4);
  inputs.selected.forEach((item, index) => runtime.setValue(selectedPtr + index * 4, item.objectHandle, 'i32'));
  const replacementPtr = allocate(runtime, allocations, (inputs.replacement.length + 1) * 2);
  for (let index = 0; index < inputs.replacement.length; index += 1) {
    runtime.setValue(replacementPtr + index * 2, inputs.replacement.charCodeAt(index), 'i16');
  }
  runtime.setValue(replacementPtr + inputs.replacement.length * 2, 0, 'i16');
  return { selectedPtr, replacementPtr };
}

function release(runtime, allocations) {
  for (let index = allocations.length - 1; index >= 0; index -= 1) runtime._free(allocations[index]);
}

export function prepareNativeEnvelopeTextReplacement(runtime, options) {
  requireRuntime(runtime);
  if (typeof runtime.PDFiumExt_PrepareOwnedTextEnvelopeReplacement !== 'function') {
    throw new TypeError('Native envelope prepare API is unavailable.');
  }
  const inputs = normalizedInputs(options);
  const allocations = [];
  try {
    const { selectedPtr, replacementPtr } = allocateInputs(runtime, inputs, allocations);
    const oldCountPtr = allocate(runtime, allocations, 4);
    runtime.setValue(oldCountPtr, 0, 'i32');
    const admitted = runtime.PDFiumExt_PrepareOwnedTextEnvelopeReplacement(
      inputs.documentHandle, inputs.pageHandle, inputs.pageIndex,
      selectedPtr, inputs.selected.length, replacementPtr, inputs.replacement.length, oldCountPtr,
    );
    if (!admitted) return null;
    const oldCount = runtime.getValue(oldCountPtr, 'i32') >>> 0;
    if (!oldCount || oldCount > 100_000 || inputs.selected.at(-1).objectIndex >= oldCount) {
      throw new TypeError('Native envelope prepare returned an invalid page-object count.');
    }
    return Object.freeze({ oldCount });
  } finally {
    release(runtime, allocations);
  }
}

export function applyNativeEnvelopeTextReplacement(runtime, options) {
  requireRuntime(runtime);
  if (typeof runtime.PDFiumExt_ApplyOwnedTextEnvelopeReplacement !== 'function' ||
      typeof runtime.FPDFPage_CountObjects !== 'function' ||
      typeof runtime.FPDFPage_GetObject !== 'function' ||
      typeof runtime.FPDF_ClosePage !== 'function') {
    throw new TypeError('Native envelope apply APIs are unavailable.');
  }
  const inputs = normalizedInputs(options);
  const oldCount = options?.oldCount;
  if (!Number.isSafeInteger(oldCount) || oldCount < 1 || oldCount > 100_000 || inputs.selected.at(-1).objectIndex >= oldCount) {
    throw new TypeError('The exact prepared old page-object count is required.');
  }
  const allocations = [];
  let nativeCallStarted = false;
  let freshPage = 0;
  try {
    const { selectedPtr, replacementPtr } = allocateInputs(runtime, inputs, allocations);
    const mapPtr = allocate(runtime, allocations, oldCount * 4);
    const freshPagePtr = allocate(runtime, allocations, 4);
    const freshTargetPtr = allocate(runtime, allocations, 4);
    const mappingCountPtr = allocate(runtime, allocations, 4);
    runtime.setValue(freshPagePtr, 0, 'i32');
    runtime.setValue(freshTargetPtr, 0, 'i32');
    runtime.setValue(mappingCountPtr, 0, 'i32');
    nativeCallStarted = true;
    const applied = runtime.PDFiumExt_ApplyOwnedTextEnvelopeReplacement(
      inputs.documentHandle, inputs.pageHandle, inputs.pageIndex,
      selectedPtr, inputs.selected.length, replacementPtr, inputs.replacement.length,
      mapPtr, oldCount, freshPagePtr, freshTargetPtr, mappingCountPtr,
    );
    if (!applied) throw new NativeEnvelopeApplyError('Native envelope apply declined after transaction dispatch.', false);
    freshPage = runtime.getValue(freshPagePtr, 'i32') >>> 0;
    const freshTarget = runtime.getValue(freshTargetPtr, 'i32') >>> 0;
    const mappingCount = runtime.getValue(mappingCountPtr, 'i32') >>> 0;
    if (!freshPage || freshPage === inputs.pageHandle || !freshTarget || mappingCount !== oldCount) {
      throw new NativeEnvelopeApplyError('Native envelope apply returned invalid fresh handles or mapping count.', true);
    }
    const oldToNew = Array.from({ length: oldCount }, (_, index) => runtime.getValue(mapPtr + index * 4, 'i32'));
    const newCount = Number(runtime.FPDFPage_CountObjects(freshPage));
    const validatedMap = validateNativeEnvelopeIndexMap({
      oldCount,
      newCount,
      selectedIndices: inputs.selected.map(item => item.objectIndex),
      primaryOldIndex: inputs.selected[0].objectIndex,
      oldToNew,
    });
    const targetIndex = validatedMap.oldToNew[validatedMap.primaryOldIndex];
    if (runtime.FPDFPage_GetObject(freshPage, targetIndex) !== freshTarget) {
      throw new NativeEnvelopeApplyError('Fresh target is not the certified primary page object.', true);
    }
    const result = Object.freeze({ freshPage, freshTarget, targetIndex, indexMap: validatedMap });
    freshPage = 0;
    return result;
  } catch (error) {
    let cleanupError = null;
    if (freshPage && freshPage !== inputs.pageHandle) {
      try {
        runtime.FPDF_ClosePage(freshPage);
      } catch (closeError) {
        cleanupError = closeError;
      }
    }
    const message = `${error?.message || 'Native envelope apply failed.'}${cleanupError
      ? ` Fresh-page cleanup also failed: ${cleanupError?.message || String(cleanupError)}` : ''}`;
    if (error instanceof NativeEnvelopeApplyError && !cleanupError) throw error;
    throw new NativeEnvelopeApplyError(
      message,
      nativeCallStarted || error?.mutationUncertain === true || cleanupError !== null,
    );
  } finally {
    release(runtime, allocations);
  }
}
