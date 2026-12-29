import { t as tr } from '../i18n.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { commitStepLater, dropWaitingStep } from './geometry-properties.jsx';
import { InspectorSelect, PropSection } from './inspector-controls.jsx';
import { ColorWell, FieldRow, Input, Note, TextArea, ToggleGroup, useFontSizeShortcut, useLiveValueGather } from '../ui/index.js';
import { FONT_SIZE_PRESETS, stepNumber, stepPreset } from '../ui/contracts.js';
import {
  applyCharacterFormatting,
  applyCharacterRgbFormatting,
  characterColorWithRgb,
  createRichTextDocument,
  rebaseRichTextEdit,
  replaceRichText,
  resolveTypingStyle,
} from '../model/rich-text-document.js';
import {
  graphemeSelection,
  matchingFontFace,
  selectedCharacterState,
  textareaReplacement,
} from './rich-text-inspector-state.js';
import {
  libraryFontById,
  libraryFace,
  libraryFontIdFromOption,
} from './bundled-font-library.js';
import { FAMILY_FETCH_DELAY_MS, familiesToComplete, familyFetchFailed, familyFetchStarted, missingFaceHint } from './frame-font-faces.js';
import {
  buildPdfFontOptionGroups, embeddedStandardChoice,
  PDF_STANDARD_FONT_OPTIONS,
} from './font-selector-options.js';
import { base14RichResources } from '../text/base14-rich-frame.js';
import { rangeOnSpacedText } from '../model/text-items-from-inspection.js';

const selectionFrom = (node, text) => graphemeSelection(
  text, node?.selectionStart ?? 0, node?.selectionEnd ?? 0,
);

const documentContentIdentity = document => JSON.stringify({
  text: document?.text,
  runs: document?.runs,
  paragraphs: document?.paragraphs,
  defaultCharacterStyle: document?.defaultCharacterStyle,
  defaultParagraphStyle: document?.defaultParagraphStyle,
});

const LOCAL_HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const LOCAL_HISTORY_MAX_ENTRIES = 100;
const snapshotBytes = snapshot => JSON.stringify(snapshot).length * 2;

// Sizes keep float precision internally; show at most two decimals.
function displaySize(value) {
  const number = Number(value);
  return Number.isFinite(number) ? String(Math.round(number * 100) / 100) : '';
}

function standardRichResource(option) {
  const face = String(option?.pdf || '').toLowerCase();
  const family = face.includes('times') ? 'Times' : face.includes('courier') ? 'Courier' : 'Helvetica';
  const weight = face.includes('bold') ? '700' : '400';
  const style = face.includes('italic') ? 'italic' : face.includes('oblique') ? 'oblique' : 'normal';
  return base14RichResources().find(resource => resource.family === family &&
    resource.weight === weight && resource.style === style) || null;
}

function richStandardOptionValue(option) {
  return `standard:${option.id}`;
}

export function RichTextInspectorEditor({ document, availableFontResources = [], onCommit, onUploadFont,
  onRequestFontFamily, onFontFamilyFailed = null, cataloguedFamilies = [], onRequestHistory, nativeTextFrame = false,
  externalWholeTextControls = false, disabled = false, textExtras = null, fontExtras = null,
  textSectionTitle = tr("Text"), fontSectionTitle = tr("Font"), preserveStandardTraits = true,
  // Mini toolbar: only the character-formatting row, every change committed at once, and the range a
  // canvas text editor has selected ({ text, start, end } in UTF-16 offsets) as the target instead of this editor's
  // own textarea. `compactExtras` follow the row (paragraph alignment).
  compact = false, externalSelection = null, compactExtras = null, onBeforeCompactCommit = null, compactPart = '',
  // Umbau U3a: the mini toolbar's own markup for a range in the frame (the same bar as for the whole text and the
  // line, TextMiniBar); called with this editor's controls and handlers.
  renderCompactBar = null,
  // Umbau U2c0: a style change of the whole text (B, I, U, S, size, colour) is first offered to the owner, who takes it
  // (returns true) while a change of this object runs or waits, and queues it in the object's row; it is then computed
  // from the object as the previous change left it, not from this editor's draft. `styleQueueOpen`: such a press is
  // taken now, so the style controls stay pressable while `disabled` (a running commit) holds the rest.
  // Nachtrag N1: `waitingSize`/`waitingColor`, the whole-text size/colour the owner's row will set (it waits or runs):
  // the fields show it and step from it, so setting one back to the text's old value is a change that replaces it.
  onWholeTextStyle = null, styleQueueOpen = false, waitingSize = undefined, waitingColor = undefined,
  // frame-text-in-properties-blocked-during-commit: while the owner's row queues (`styleQueueOpen`, a change of the
  // object runs), the text box stays editable. Leaving it hands the commit to the row (`onQueueText(commit)`, true
  // when taken); the row calls `commit` after that change, and the draft is committed on the object as it left it.
  onQueueText = null }) {
  const showsOwnFontControls = !externalWholeTextControls;
  const [draft, setDraft] = useState(document);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [typingPatch, setTypingPatch] = useState({});
  const [compositionText, setCompositionText] = useState(null);
  const [sizeDraft, setSizeDraft] = useState(null);
  const [commitPending, setCommitPending] = useState(false);
  const [fontLoading, setFontLoading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [historyNotice, setHistoryNotice] = useState('');
  const [textSelectionActive, setTextSelectionActive] = useState(false);
  const textareaRef = useRef(null);
  const baselineRef = useRef(document);
  const draftRef = useRef(document);
  const selectionRef = useRef(selection);
  const beforeInputRef = useRef(null);
  const focusedRef = useRef(false);
  const textSelectionActiveRef = useRef(false);
  const cancelledRef = useRef(false);
  const composingRef = useRef(false);
  const pendingCompositionBlurRef = useRef(false);
  const compositionTextRef = useRef(null);
  const sizeDraftRef = useRef(null);
  const sizeStepTimerRef = useRef(0);
  const fontPickerOpenRef = useRef(false);
  const finishSizeRef = useRef(null);
  useEffect(() => () => dropWaitingStep(sizeStepTimerRef), []);
  const commitPendingRef = useRef(false);
  const fontLoadingRef = useRef(false);
  const uploadEpochRef = useRef(0);
  const uploadEquivalentIdentityRef = useRef(null);
  const undoRef = useRef([]);
  const redoRef = useRef([]);
  const lastTextMutationRef = useRef(null);
  const historySequenceRef = useRef(0);
  const expectedInputSelectionRef = useRef(null);
  const textQueueOpen = !compact && styleQueueOpen && typeof onQueueText === 'function';
  const textQueueRef = useRef(null);
  textQueueRef.current = { open: textQueueOpen, disabled, onQueueText };
  const finishRef = useRef(null);

  useEffect(() => () => { uploadEpochRef.current += 1; }, []);

  useEffect(() => {
    const incomingIdentity = documentContentIdentity(document);
    const baselineIdentity = documentContentIdentity(baselineRef.current);
    if (incomingIdentity === baselineIdentity) {
      if (uploadEquivalentIdentityRef.current && uploadEquivalentIdentityRef.current !== incomingIdentity) {
        uploadEquivalentIdentityRef.current = null;
      }
      return;
    }
    // Registering a font updates the parent catalogue before the rich-text
    // commit advances this editor's baseline. Ignore that equivalent pre-upload
    // document until the parent supplies the accepted committed document.
    if (incomingIdentity === uploadEquivalentIdentityRef.current) return;
    uploadEquivalentIdentityRef.current = null;
    // Text typed while a change of this object landed (the text box stays editable then): the draft is moved onto the
    // object as that change left it, so the typing is neither lost nor undoes the change. No single answer (a range
    // formatted meanwhile, or the change rewrote the text: Undo, an edit on the page): the landed text is shown.
    const typedMeanwhile = documentContentIdentity(draftRef.current) !== baselineIdentity
      ? rebaseRichTextEdit(baselineRef.current, draftRef.current, document) : null;
    if (typedMeanwhile) {
      baselineRef.current = document;
      draftRef.current = typedMeanwhile;
      setDraft(typedMeanwhile);
      undoRef.current = [];
      redoRef.current = [];
      lastTextMutationRef.current = null;
      return;
    }
    uploadEpochRef.current += 1;
    baselineRef.current = document;
    draftRef.current = document;
    setDraft(document);
    setTypingPatch({});
    fontLoadingRef.current = false;
    setFontLoading(false);
    setUploadError('');
    textSelectionActiveRef.current = false;
    setTextSelectionActive(false);
    undoRef.current = [];
    redoRef.current = [];
    lastTextMutationRef.current = null;
    setHistoryNotice('');
    const end = document.text.length;
    selectionRef.current = { start: end, end };
    setSelection(selectionRef.current);
  }, [document]);

  // A range selected in the canvas editor is the formatting target while its text is the committed text; typed but
  // uncommitted text has no rich-text offsets yet, so it formats the whole frame only after the edit is applied.
  const externalRangeKey = externalSelection
    ? `${externalSelection.start}:${externalSelection.end}:${externalSelection.text}` : '';
  // The on-page editor shows a line without the space it begins or ends with ("da " as Word writes it); that is no typed text, and
  // the bar stayed grey for it.
  const isTextOnPage = (text, mark = externalSelection) => [text.trimEnd(), text.trim()].includes(mark.text.trimEnd());
  const externalSelectionStale = Boolean(externalSelection) && !isTextOnPage(draft.text);
  // The font list and the size field take the focus: the on-page editor closes and its mark is gone before the font is chosen, and
  // the whole text box changed for one marked word. The mark is kept as long as the user is in the bar.
  const keptMarkRef = useRef(null);
  const inBarRef = useRef(false);
  const [markDropped, setMarkDropped] = useState(0);
  useEffect(() => {
    if (!compact) return undefined;
    const follow = event => {
      // Escape in the open list closes the list; the next one leaves the mark.
      const escape = event.type === 'keydown';
      if (escape && (event.key !== 'Escape' || event.target?.closest?.('[role="listbox"]') || fontPickerOpenRef.current)) return;
      inBarRef.current = !escape && Boolean(event.target?.closest?.('.oo-pdf-mini-toolbar, [role="listbox"], [role="menu"], [role="dialog"], .oo-pdf-color-pop'));
      if (!inBarRef.current && event.type !== 'focusin' && keptMarkRef.current) {
        keptMarkRef.current = null;
        setMarkDropped(count => count + 1);
      }
    };
    window.addEventListener('pointerdown', follow, true);
    window.addEventListener('focusin', follow, true);
    window.addEventListener('keydown', follow, true);
    return () => {
      window.removeEventListener('keydown', follow, true);
      window.removeEventListener('pointerdown', follow, true);
      window.removeEventListener('focusin', follow, true);
    };
  }, [compact]);
  useEffect(() => {
    if (!compact) return;
    if (externalSelection) keptMarkRef.current = externalSelection;
    else if (!inBarRef.current) keptMarkRef.current = null;
    const mark = externalSelection || keptMarkRef.current;
    const usable = mark && isTextOnPage(draftRef.current.text, mark) && mark.end > mark.start;
    textSelectionActiveRef.current = Boolean(usable);
    setTextSelectionActive(Boolean(usable));
    const range = usable ? rangeOnSpacedText(mark, draftRef.current.text) : null;
    selectionRef.current = usable
      ? graphemeSelection(draftRef.current.text, range.start, range.end)
      : { start: 0, end: draftRef.current.text.length };
    setSelection(selectionRef.current);
    // externalRangeKey stands for the selection and its text.
  }, [compact, externalRangeKey, draft.text, document, markDropped]); // eslint-disable-line react-hooks/exhaustive-deps

  const typingStyle = useMemo(
    () => resolveTypingStyle(draft, selection, typingPatch),
    [draft, selection, typingPatch],
  );
  const formattingSelection = textSelectionActive
    ? selection
    : { start: 0, end: draft.text.length };
  const state = selectedCharacterState(draft, formattingSelection, typingStyle);
  // What the whole-text fields show: a size or colour waiting in the owner's row, else the text's (Nachtrag N1).
  const shownFontSize = Number.isFinite(waitingSize) && (compact || !textSelectionActive) ? waitingSize : state.fontSize;
  const shownColor = (typeof waitingColor === 'string' && waitingColor && (compact || !textSelectionActive)
    ? waitingColor : (state.color || typingStyle.color || '#000000ff')).slice(0, 7);
  const displayText = compositionText ?? draft.text;
  const fontResourcePool = useMemo(() => {
    const resources = new Map();
    for (const resource of [...draft.fontResources, ...availableFontResources]) {
      if (resource?.resourceId && resource?.family && !resources.has(resource.resourceId)) resources.set(resource.resourceId, resource);
    }
    return [...resources.values()];
  }, [draft.fontResources, availableFontResources]);
  const documentFamilies = [...new Set(fontResourcePool
    .filter(resource => resource.kind !== 'base14')
    .map(resource => resource.family))];
  // Only a whole-frame change replaces the default face. A partial change would leave
  // embedded and Base-14 faces together, which the native text writer cannot encode.
  const wholeFrame = formattingSelection.start === 0 && formattingSelection.end === draft.text.length;
  const embedStandard = nativeTextFrame && !wholeFrame && draft.fontResources.some(face => face.kind === 'embedded');
  const fontOptionGroups = buildPdfFontOptionGroups({
    allowLibrary: true,
    documentOptions: documentFamilies.map(family => ({ value: family, label: family })),
    standardValue: richStandardOptionValue,
  });
  const selectedStandardOption = PDF_STANDARD_FONT_OPTIONS.find(option =>
    standardRichResource(option)?.resourceId === state.resourceId);
  const fontPickerValue = selectedStandardOption
    ? richStandardOptionValue(selectedStandardOption)
    : state.family ?? '';

  const rememberSelection = node => {
    const next = selectionFrom(node, draftRef.current.text);
    if (node && (node.selectionStart !== next.start || node.selectionEnd !== next.end)) {
      node.setSelectionRange(next.start, next.end);
    }
    const previous = selectionRef.current;
    const expected = expectedInputSelectionRef.current;
    const followsInput = expected && next.start === expected.start && next.end === expected.end;
    expectedInputSelectionRef.current = null;
    if (next.start !== previous.start || next.end !== previous.end) {
      setTypingPatch({});
      if (!followsInput) lastTextMutationRef.current = null;
    }
    selectionRef.current = next;
    setSelection(next);
  };
  const restoreSelection = () => requestAnimationFrame(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(selectionRef.current.start, selectionRef.current.end);
  });
  const currentSnapshot = () => ({
    document: draftRef.current,
    selection: { ...selectionRef.current },
    typingPatch: { ...typingPatch },
  });
  const pushBounded = (stack, snapshot) => {
    const bytesForEntry = snapshotBytes(snapshot);
    if (bytesForEntry > LOCAL_HISTORY_MAX_BYTES) {
      setHistoryNotice(tr("Local rich-text undo is unavailable for this unusually large text frame. Apply or cancel the edit before using document Undo."));
      return false;
    }
    const entry = { ...snapshot, bytes: bytesForEntry, sequence: historySequenceRef.current += 1 };
    stack.push(entry);
    const totalEntries = () => undoRef.current.length + redoRef.current.length;
    const totalBytes = () => [...undoRef.current, ...redoRef.current]
      .reduce((total, item) => total + item.bytes, 0);
    while (totalEntries() > LOCAL_HISTORY_MAX_ENTRIES || totalBytes() > LOCAL_HISTORY_MAX_BYTES) {
      const oldestUndo = undoRef.current[0];
      const oldestRedo = redoRef.current[0];
      if (!oldestRedo || (oldestUndo && oldestUndo.sequence < oldestRedo.sequence)) undoRef.current.shift();
      else redoRef.current.shift();
    }
    return true;
  };
  const recordLocalMutation = (kind, group = false, groupStart = null) => {
    const now = Date.now();
    const last = lastTextMutationRef.current;
    redoRef.current = [];
    if (!(group && last?.kind === kind && last.afterCaret === groupStart && now - last.time < 750)) {
      pushBounded(undoRef.current, currentSnapshot());
    }
    lastTextMutationRef.current = { kind, time: now, afterCaret: null };
  };
  const restoreSnapshot = entry => {
    draftRef.current = entry.document;
    selectionRef.current = graphemeSelection(
      entry.document.text, entry.selection.start, entry.selection.end,
    );
    setDraft(entry.document);
    setSelection(selectionRef.current);
    setTypingPatch(entry.typingPatch || {});
    compositionTextRef.current = null;
    setCompositionText(null);
    restoreSelection();
  };
  const localHistory = direction => {
    const source = direction === 'undo' ? undoRef.current : redoRef.current;
    if (!source.length) return false;
    const destination = direction === 'undo' ? redoRef.current : undoRef.current;
    const entry = source.pop();
    pushBounded(destination, currentSnapshot());
    restoreSnapshot(entry);
    lastTextMutationRef.current = null;
    return true;
  };
  const applyPatch = (patch, options = {}) => {
    const range = textSelectionActiveRef.current
      ? selectionRef.current
      : { start: 0, end: draftRef.current.text.length };
    recordLocalMutation('format');
    if (range.start === range.end) {
      setTypingPatch(current => ({ ...current, ...patch }));
    } else {
      const next = applyCharacterFormatting(draftRef.current, range, patch);
      draftRef.current = next;
      setDraft(next);
    }
    if (compact || !textSelectionActiveRef.current) void finish();
    else if (options.restoreSelection !== false) restoreSelection();
  };
  // Every caller hands one value per drag of the picker (fix farbzug: `onChoose`, `useLiveValueGather`, the quick
  // colours), so the value is final here and a frame's row commits it at once.
  const applyRgb = rgb => {
    if (handOver({ kind: 'property', name: 'color', value: rgb })) return;
    const range = textSelectionActiveRef.current
      ? selectionRef.current
      : { start: 0, end: draftRef.current.text.length };
    recordLocalMutation('format');
    if (range.start === range.end) {
      setTypingPatch(current => ({
        ...current,
        color: characterColorWithRgb(typingStyle.color, rgb),
      }));
    } else {
      const next = applyCharacterRgbFormatting(draftRef.current, range, rgb);
      draftRef.current = next;
      setDraft(next);
    }
    if (compact || !textSelectionActiveRef.current) void finish();
    else restoreSelection();
  };
  // The compact bar's own colour field: one value per drag of the system picker.
  const colorPick = useLiveValueGather(applyRgb);
  const finish = async (fromQueue = false) => {
    if (cancelledRef.current || commitPendingRef.current) return;
    focusedRef.current = false;
    // Compare content, not identity: while a commit is pending the parent hands the accepted document back as a new
    // object, so draft and baseline can be equal documents in different objects. Committing that again gave the kernel
    // a no-op ("did not produce a native PDF change") and left the frame in a state the next edit corrupted.
    if (draftRef.current !== baselineRef.current &&
        documentContentIdentity(draftRef.current) !== documentContentIdentity(baselineRef.current)) {
      // A change of the object lands: the row commits this draft after it (`finishRef`: with that render's
      // `onCommit`). A later run finds the draft committed and does nothing: the typing is one step, applied once.
      const queue = textQueueRef.current;
      if (queue.open && queue.disabled) {
        if (!fromQueue) queue.onQueueText(() => finishRef.current?.(true));
        return;
      }
      const committed = draftRef.current;
      const baseline = baselineRef.current;
      commitPendingRef.current = true;
      setCommitPending(true);
      try {
        // A range picked in the on-page editor is formatted once that editor has closed, so the frame
        // is not committed underneath an open editing session.
        if (compact && onBeforeCompactCommit) await onBeforeCompactCommit();
        const accepted = await onCommit?.(committed, baseline);
        if (accepted === false) throw new Error('Rich-text commit was rejected.');
        baselineRef.current = committed;
        undoRef.current = [];
        redoRef.current = [];
        lastTextMutationRef.current = null;
      } catch {
        draftRef.current = baseline;
        const caret = Math.min(selectionRef.current.start, baseline.text.length);
        selectionRef.current = graphemeSelection(baseline.text, caret, caret);
        setDraft(baseline);
        setSelection(selectionRef.current);
        setTypingPatch({});
        undoRef.current = [];
        redoRef.current = [];
        lastTextMutationRef.current = null;
      } finally {
        commitPendingRef.current = false;
        setCommitPending(false);
      }
    }
  };
  finishRef.current = finish;
  const acceptTextareaValue = (value, range) => {
    const change = textareaReplacement(draftRef.current.text, value, range);
    const inputType = String(range?.inputType || 'insertText');
    recordLocalMutation(inputType, /^(?:insertText|deleteContentBackward|deleteContentForward)$/u.test(inputType), range.start);
    const style = range.start === range.end ? typingStyle : null;
    const next = replaceRichText(draftRef.current, change.selection, change.replacement, style);
    const caret = change.selection.start + change.replacement.length;
    draftRef.current = next;
    selectionRef.current = { start: caret, end: caret };
    expectedInputSelectionRef.current = { ...selectionRef.current };
    if (lastTextMutationRef.current) lastTextMutationRef.current.afterCaret = caret;
    setDraft(next);
    setSelection(selectionRef.current);
    setCompositionText(null);
  };
  const faceForPatch = (resources, current, patch, fallbackEntry = null) => {
    const exact = matchingFontFace(resources, current, patch);
    if (exact || !fallbackEntry || patch.family !== fallbackEntry.family) return exact;
    const fallback = libraryFace(
      fallbackEntry,
      patch.weight ?? current.weight,
      patch.style ?? current.style,
    );
    return resources.find(resource => resource.family === fallbackEntry.family &&
      resource.weight === fallback.weight && resource.style === fallback.style) || null;
  };
  const chooseFace = (patch, resources = fontResourcePool, fallbackEntry = null) => {
    const current = state.resourceId
      ? draftRef.current.fontResources.find(resource => resource.resourceId === state.resourceId)
      : typingStyle;
    const face = faceForPatch(resources, current || typingStyle, patch, fallbackEntry);
    if (!face) return;
    if (!draftRef.current.fontResources.some(resource => resource.resourceId === face.resourceId)) {
      const next = createRichTextDocument({
        ...draftRef.current,
        fontResources: [...draftRef.current.fontResources, face],
      });
      draftRef.current = next;
      setDraft(next);
    }
    applyPatch({ resourceId: face.resourceId, family: face.family, weight: face.weight, style: face.style });
  };
  const selectedStyles = formattingSelection.start === formattingSelection.end
    ? [typingStyle]
    : draft.runs.filter(run => run.start < formattingSelection.end && run.end > formattingSelection.start).map(run => run.style);
  const facePlan = patch => selectedStyles.map(style => matchingFontFace(fontResourcePool, style, patch));
  const applyFacePlan = (patch, resources = fontResourcePool, fallbackEntry = null) => {
    const range = textSelectionActiveRef.current
      ? selectionRef.current
      : { start: 0, end: draftRef.current.text.length };
    if (range.start === range.end) { chooseFace(patch, resources, fallbackEntry); return; }
    let current = draftRef.current;
    const currentSelectedStyles = current.runs
      .filter(run => run.start < range.end && run.end > range.start)
      .map(run => run.style);
    const requiredFaces = currentSelectedStyles.map(style => faceForPatch(resources, style, patch, fallbackEntry));
    if (requiredFaces.some(face => !face)) return;
    // The default style can differ from every painted run (e.g. all words turned bold).
    // Register its new face too before the whole-frame edit references it.
    const defaultFace = range.start === 0 && range.end === current.text.length
      ? faceForPatch(resources, current.defaultCharacterStyle, patch, fallbackEntry) : null;
    if (defaultFace) requiredFaces.push(defaultFace);
    const existingIds = new Set(current.fontResources.map(resource => resource.resourceId));
    const additions = requiredFaces.filter(face => {
      if (existingIds.has(face.resourceId)) return false;
      existingIds.add(face.resourceId);
      return true;
    });
    if (additions.length) {
      current = createRichTextDocument({ ...current, fontResources: [...current.fontResources, ...additions] });
    }
    let next = current;
    for (const run of current.runs.filter(item => item.start < range.end && item.end > range.start)) {
      const face = faceForPatch(resources, run.style, patch, fallbackEntry);
      if (!face) return;
      next = applyCharacterFormatting(next, {
        start: Math.max(run.start, range.start),
        end: Math.min(run.end, range.end),
      }, { resourceId: face.resourceId, family: face.family, weight: face.weight, style: face.style });
    }
    if (defaultFace) {
      const defaultCharacterStyle = { ...next.defaultCharacterStyle,
        resourceId: defaultFace.resourceId, family: defaultFace.family,
        weight: defaultFace.weight, style: defaultFace.style };
      const usedIds = new Set([
        defaultCharacterStyle.resourceId,
        ...next.runs.map(run => run.style.resourceId),
      ]);
      const usedResources = next.fontResources.filter(resource => usedIds.has(resource.resourceId));
      const replacesBase14Catalog = usedResources.length > 0 &&
        usedResources.every(resource => resource.kind === 'embedded');
      next = createRichTextDocument({
        ...next,
        defaultCharacterStyle,
        fontResources: replacesBase14Catalog
          ? next.fontResources.filter(resource => resource.kind === 'embedded')
          : next.fontResources,
      });
    }
    recordLocalMutation('format');
    draftRef.current = next;
    setDraft(next);
    if (compact || !textSelectionActiveRef.current) void finish();
    else restoreSelection();
  };
  const chooseFontOption = async value => {
    setUploadError('');
    const requestEpoch = uploadEpochRef.current;
    const baselineIdentity = documentContentIdentity(baselineRef.current);
    let resources = fontResourcePool;
    let patch = null;
    let fallbackEntry = null;
    const libraryId = libraryFontIdFromOption(value);
    try {
      const twin = embedStandard && String(value).startsWith('standard:')
        ? embeddedStandardChoice(value.slice('standard:'.length)) : null;
      if (libraryId || twin) {
        const entry = twin?.entry || libraryFontById(libraryId);
        if (!entry) throw new Error('That bundled font family is unavailable.');
        patch = { family: entry.family, ...(twin?.face ? { weight: twin.face.weight, style: twin.face.style } : {}) };
        if (twin && selectedStyles.every(style => style.family === entry.family &&
            (!twin.face || (style.weight === twin.face.weight && style.style === twin.face.style)))) return;
        const registered = resources.filter(resource => resource.family === entry.family);
        const hasEveryFace = entry.faces.every(face => registered.some(resource =>
          resource.weight === face.weight && resource.style === face.style));
        if (!hasEveryFace) {
          if (typeof onRequestFontFamily !== 'function') {
            throw new Error('This editor cannot register a bundled font family.');
          }
          setFontLoading(true);
          const additions = await onRequestFontFamily(entry);
          if (requestEpoch !== uploadEpochRef.current ||
              baselineIdentity !== documentContentIdentity(baselineRef.current)) return;
          resources = [...new Map([...resources, ...(additions || [])]
            .filter(resource => resource?.resourceId)
            .map(resource => [resource.resourceId, resource])).values()];
        }
        fallbackEntry = entry;
      } else if (String(value).startsWith('standard:')) {
        const option = PDF_STANDARD_FONT_OPTIONS.find(item => `standard:${item.id}` === value);
        const resource = standardRichResource(option);
        if (!resource) throw new Error('That standard PDF font face is unavailable.');
        if (preserveStandardTraits && ['helvetica', 'times', 'courier'].includes(option.id)) {
          patch = { family: resource.family };
        } else {
          resources = [...new Map([...resources, resource].map(item => [item.resourceId, item])).values()];
          patch = { resourceId: resource.resourceId, family: resource.family, weight: resource.weight, style: resource.style };
        }
      } else {
        patch = { family: value };
      }
      applyFacePlan(patch, resources, fallbackEntry);
    } catch (error) {
      if (requestEpoch === uploadEpochRef.current &&
          baselineIdentity === documentContentIdentity(baselineRef.current)) {
        setUploadError(String(error?.message || tr("Font selection failed.")));
        restoreSelection();
      }
    } finally {
      if (requestEpoch === uploadEpochRef.current) setFontLoading(false);
    }
  };
  const preserveButtonSelection = event => event.preventDefault();
  const boldPatch = { weight: state.weight === '700' ? '400' : '700' };
  const boldFaces = facePlan(boldPatch);
  const allSelectedSlanted = selectedStyles.length > 0 && selectedStyles.every(style => ['italic', 'oblique'].includes(style.style));
  const italicTarget = allSelectedSlanted ? 'normal' : 'italic';
  let italicPatch = { style: italicTarget };
  let italicFaces = facePlan(italicPatch);
  if (italicTarget === 'italic' && italicFaces.some(face => !face)) {
    italicPatch = { style: 'oblique' };
    italicFaces = facePlan(italicPatch);
  }
  // The bold and italic faces of a frame in a file opened again (frame-font-faces.js). No step, and nothing in the file yet.
  const faceMissing = [...boldFaces, ...italicFaces].some(face => !face);
  const familiesToFetch = disabled || !faceMissing || typeof onRequestFontFamily !== 'function' ? ''
    : familiesToComplete(fontResourcePool, selectedStyles, cataloguedFamilies);
  const requestFontFamilyRef = useRef(onRequestFontFamily);
  requestFontFamilyRef.current = onRequestFontFamily;
  useEffect(() => {
    if (!familiesToFetch) return undefined;
    const timer = window.setTimeout(() => {
      for (const id of familiesToFetch.split(' ')) {
        familyFetchStarted(id);
        Promise.resolve().then(() => requestFontFamilyRef.current(libraryFontById(id)))
          .catch(() => { familyFetchFailed(id); onFontFamilyFailed?.(); });
      }
    }, FAMILY_FETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [familiesToFetch]);
  const missingHint = fallback => missingFaceHint(fontResourcePool, selectedStyles, fallback, cataloguedFamilies);
  // The owner's row takes a whole-text style change while one of this object runs or waits (see the props).
  // In the mini toolbar it also takes the styles of the characters marked on the page: it knows the range.
  const handOver = action => (compact || !textSelectionActiveRef.current) && typeof onWholeTextStyle === 'function' &&
    onWholeTextStyle(action) === true;
  const underlinePatch = { decoration: { underline: state.decoration.underline !== true } };
  const strikePatch = { decoration: { strike: state.decoration.strike !== true } };

  const finishSize = () => {
    dropWaitingStep(sizeStepTimerRef);
    const value = Number(sizeDraftRef.current);
    // An unchanged (rounded) display value is not a size change.
    if (shownFontSize != null && sizeDraftRef.current === displaySize(shownFontSize)) {
      sizeDraftRef.current = null;
      setSizeDraft(null);
      return;
    }
    if (sizeDraftRef.current && Number.isFinite(value) && value > 0 &&
        Number.isFinite(Math.fround(value)) && Math.fround(value) > 0) {
      if (!handOver({ kind: 'property', name: 'size', value })) applyPatch({ fontSize: value }, { restoreSelection: false });
    }
    sizeDraftRef.current = null;
    setSizeDraft(null);
  };
  finishSizeRef.current = finishSize;
  const leaveEditor = event => {
    // Text-layout controls are rendered in this component so they can share
    // the Text disclosure, but they are not part of the rich-text editing
    // session. Treat their focus boundary like the former sibling controls:
    // entering them finishes a pending text edit, while leaving them must not
    // replay the editor draft after their own native layout commit.
    // React portals bubble their synthetic blur through this component even
    // though the listbox is not a DOM descendant. It belongs to the external
    // combobox that opened it, so it must not finish the rich-text draft.
    if (!event.currentTarget.contains(event.target)) return;
    const leftExternalControls = event.target?.closest?.('[data-rich-text-external-controls]');
    if (leftExternalControls) return;
    const enteredExternalControls = event.relatedTarget?.closest?.('[data-rich-text-external-controls]');
    if (event.currentTarget.contains(event.relatedTarget) && !enteredExternalControls) return;
    if (fontPickerOpenRef.current || fontLoadingRef.current) return;
    if (composingRef.current) { pendingCompositionBlurRef.current = true; return; }
    textSelectionActiveRef.current = false;
    setTextSelectionActive(false);
    finish();
  };

  // A canvas edit with typed, unapplied text has no matching rich-text offsets: format after it is applied.
  const controlsDisabled = disabled || commitPending || fontLoading || (compact && externalSelectionStale);
  // While the owner queues whole-text style changes, B/I/U/S and colour stay pressable (in Properties not for a range). The size
  // field of the mini toolbar is not: kept enabled it kept the focus through the commit, and Escape there no longer
  // ended the selection. In Properties it is (BW-UI-5): disabled, a size typed while a change landed was lost; a
  // finished value goes to the owner's row like a style press.
  const styleControlsDisabled = styleQueueOpen && typeof onWholeTextStyle === 'function' && !fontLoading &&
    (compact || !textSelectionActive) && !(compact && externalSelectionStale) ? false : controlsDisabled;
  // The editor as a whole is reported disabled only when its style controls are too (Nachtrag M3): with B/I/U/S and
  // colour pressable while the owner queues, `aria-disabled` on the container marked them disabled for assistive
  // technology although they look and act enabled. The other controls carry their own `disabled`.
  const editorAriaDisabled = (controlsDisabled && styleControlsDisabled) || undefined;
  // A native select loses focus when it becomes disabled. Keep the family
  // selector focused while its async face registration runs so equivalent
  // parent renders cannot end the editor session and invalidate the request.
  const fontSelectDisabled = disabled || commitPending || (compact && externalSelectionStale);
  const uploadFontFromPicker = file => {
    if (!onUploadFont) return;
    focusedRef.current = true;
    cancelledRef.current = false;
    setUploadError('');
    fontLoadingRef.current = true;
    setFontLoading(true);
    const uploadEpoch = uploadEpochRef.current;
    const baselineIdentity = documentContentIdentity(baselineRef.current);
    uploadEquivalentIdentityRef.current = documentContentIdentity(document);
    return Promise.resolve().then(() => onUploadFont(file)).then(resource => {
      if (uploadEpoch !== uploadEpochRef.current ||
          baselineIdentity !== documentContentIdentity(baselineRef.current) || !resource) return;
      const resources = [...new Map([
        ...draftRef.current.fontResources,
        resource,
      ]
        .filter(item => item?.resourceId).map(item => [item.resourceId, item])).values()];
      // The picker has one upload action, so it preserves the former primary
      // inspector behavior: register the exact face and apply it to the active
      // range (or the whole frame when no text range is active).
      const facePatch = {
        resourceId: resource.resourceId,
        family: resource.family,
        weight: resource.weight,
        style: resource.style,
      };
      const range = textSelectionActiveRef.current
        ? selectionRef.current
        : { start: 0, end: draftRef.current.text.length };
      recordLocalMutation('font-resource');
      let next = createRichTextDocument({ ...draftRef.current, fontResources: resources });
      if (range.start === range.end) {
        setTypingPatch(current => ({ ...current, ...facePatch }));
      } else {
        next = applyCharacterFormatting(next, range, facePatch);
        if (range.start === 0 && range.end === next.text.length) {
          const defaultCharacterStyle = { ...next.defaultCharacterStyle, ...facePatch };
          const usedIds = new Set([defaultCharacterStyle.resourceId, ...next.runs.map(run => run.style.resourceId)]);
          const usedResources = next.fontResources.filter(item => usedIds.has(item.resourceId));
          next = createRichTextDocument({
            ...next,
            defaultCharacterStyle,
            fontResources: usedResources.length > 0 && usedResources.every(item => item.kind === 'embedded')
              ? next.fontResources.filter(item => item.kind === 'embedded')
              : next.fontResources,
          });
        }
      }
      draftRef.current = next;
      setDraft(next);
      if (compact || !textSelectionActiveRef.current) {
        // Font registration can cause an equivalent parent render. Let that
        // render reconcile against the old baseline before advancing the
        // accepted baseline, otherwise the stale equivalent prop can look like
        // a document replacement and discard the just-applied face.
        return new Promise(resolve => requestAnimationFrame(() => {
          void finish().finally(resolve);
        }));
      }
      restoreSelection();
    }).catch(error => {
      if (uploadEpoch === uploadEpochRef.current &&
          baselineIdentity === documentContentIdentity(baselineRef.current)) {
        uploadEquivalentIdentityRef.current = null;
        setUploadError(String(error?.message || tr("Font upload failed.")));
      }
    }).finally(() => {
      if (uploadEpoch === uploadEpochRef.current) {
        fontLoadingRef.current = false;
        setFontLoading(false);
      }
    });
  };
  const textSummary = String(displayText || '').replace(/\s+/gu, ' ').trim();
  const fontTraits = [
    state.weight === '700' ? 'B' : '',
    ['italic', 'oblique'].includes(state.style) ? 'I' : '',
    state.decoration.underline === true ? 'U' : '',
    state.decoration.strike === true ? 'S' : '',
  ].filter(Boolean).join(' ');
  const fontSummary = `${state.family || tr("Mixed")}${state.fontSize == null ? '' : ` · ${displaySize(state.fontSize)} pt`}${fontTraits ? ` · ${fontTraits}` : ''}`;
  const stepSize = (direction, modifiers = {}) => {
    const typed = Number(sizeDraftRef.current ?? displaySize(shownFontSize));
    const next = Math.max(0.01, stepNumber(Number.isFinite(typed) ? typed : (shownFontSize ?? 12), direction, modifiers));
    sizeDraftRef.current = String(Math.round(next * 100) / 100);
    setSizeDraft(sizeDraftRef.current);
    commitStepLater(sizeStepTimerRef, () => finishSizeRef.current?.());
  };
  const sizeField = <Input label={compact && renderCompactBar ? tr("Size") : tr("Rich text size")} unit={compact ? undefined : 'pt'} numeric inputMode="decimal" disabled={compact && !textSelectionActive ? controlsDisabled : styleControlsDisabled} onStep={stepSize}
    presets={FONT_SIZE_PRESETS} onPreset={size => { sizeDraftRef.current = String(size); setSizeDraft(String(size)); finishSize(); }}
    value={sizeDraft ?? displaySize(shownFontSize)} placeholder={shownFontSize == null ? tr("Mixed") : ''}
    onFocus={event => { sizeDraftRef.current = shownFontSize == null ? '' : displaySize(shownFontSize); setSizeDraft(sizeDraftRef.current); event.target.select(); }}
    onChange={event => {
      sizeDraftRef.current = event.target.value;
      setSizeDraft(event.target.value);
    }} onBlur={finishSize}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); finishSize(); }
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        sizeDraftRef.current = null; setSizeDraft(null);
      }
    }} />;
  // Ctrl+Shift+> / < make the selected characters (or the text typed next) one size of the list larger or smaller.
  useFontSizeShortcut(direction => {
    sizeDraftRef.current = String(stepPreset(Number.isFinite(shownFontSize) ? shownFontSize : 12, direction));
    setSizeDraft(sizeDraftRef.current);
    finishSize();
  }, !controlsDisabled && compactPart !== 'font');
  const compactFontPicker = <InspectorSelect data-pdf-action="Font" label={tr("Font")} disabled={fontSelectDisabled} value={fontPickerValue}
      dataValue={state.family ?? ''} shortField
      groups={state.family == null
        ? [{ label: '', options: [{ value: '', label: tr("Mixed") }] }, ...fontOptionGroups]
        : fontOptionGroups}
      onChange={value => { void chooseFontOption(value); }} searchable searchLabel={tr("Search fonts")}
      emptyText={tr("No fonts match")} fontPreview onUploadFile={onUploadFont ? uploadFontFromPicker : null}
      uploadDisabled={controlsDisabled} onOpenChange={value => { fontPickerOpenRef.current = value; }} />;
  // The mini toolbar at the object keeps its own compact markup (the selection bar owns its look).
  const compactRow = (
  <div className={`oo-rich-text-toolbar ${externalWholeTextControls ? 'has-external-whole-text-controls' : ''}`} role="toolbar" aria-label={tr("Character formatting")}>
    {showsOwnFontControls && compactFontPicker}
    <div className="oo-rich-text-face-toggles">
      {showsOwnFontControls && <>
        <button type="button" data-pdf-action="Bold" aria-label={tr("Bold")} title={boldFaces.some(face => !face) ? missingHint(tr("Upload the matching regular or bold font face to change this style.")) : tr("Bold for selected characters or text typed next")} onMouseDown={preserveButtonSelection} disabled={styleControlsDisabled || boldFaces.some(face => !face)} aria-pressed={state.weight == null ? 'mixed' : state.weight === '700'}
          onClick={() => { if (!handOver({ kind: 'fontStyle', trait: 'bold' })) applyFacePlan(boldPatch); }}>B</button>
        <button type="button" data-pdf-action="Italic" aria-label={tr("Italic")} title={italicFaces.some(face => !face) ? missingHint(tr("Upload the matching upright or italic font face to change this style.")) : tr("Italic for selected characters or text typed next")} onMouseDown={preserveButtonSelection} disabled={styleControlsDisabled || italicFaces.some(face => !face)} aria-pressed={allSelectedSlanted ? 'true' : state.style == null ? 'mixed' : 'false'}
          onClick={() => { if (!handOver({ kind: 'fontStyle', trait: 'italic' })) applyFacePlan(italicPatch); }}>I</button>
      </>}
      <button type="button" data-pdf-action="Underline" aria-label={tr("Underline")} title={tr("Underline for selected characters or text typed next (Ctrl/⌘+U)")} onMouseDown={preserveButtonSelection} disabled={styleControlsDisabled}
        aria-pressed={state.decoration.underline == null ? 'mixed' : state.decoration.underline}
        onClick={() => { if (!handOver({ kind: 'decoration', key: 'underline' })) applyPatch(underlinePatch); }}>U</button>
      <button type="button" data-pdf-action="Strikethrough" aria-label={tr("Strikethrough")} title={tr("Strikethrough for selected characters or text typed next")} onMouseDown={preserveButtonSelection} disabled={styleControlsDisabled}
        aria-pressed={state.decoration.strike == null ? 'mixed' : state.decoration.strike}
        onClick={() => { if (!handOver({ kind: 'decoration', key: 'strike' })) applyPatch(strikePatch); }}>S</button>
    </div>
    {showsOwnFontControls && <>
      <label className="oo-rich-text-size">{tr("Size")} {sizeField}</label>
      <label>{tr("Color")} <input ref={colorPick.inputRef} aria-label={tr("Rich text color")} type="color" disabled={styleControlsDisabled}
        value={colorPick.draft ?? shownColor}
        onChange={event => colorPick.input(event.target.value)} /></label>
    </>}
  </div>
  );
  const boldBlocked = boldFaces.some(face => !face);
  const italicBlocked = italicFaces.some(face => !face);
  const styleOptions = [
    ...(externalWholeTextControls ? [] : [
      { value: 'bold', label: tr("Bold"), icon: 'bold', iconOnly: true, disabled: boldBlocked, mixed: state.weight == null,
        title: boldBlocked ? missingHint(tr("Upload the matching regular or bold font face to change this style.")) : tr("Bold for selected characters or text typed next") },
      { value: 'italic', label: tr("Italic"), icon: 'italic', iconOnly: true, disabled: italicBlocked,
        mixed: !allSelectedSlanted && state.style == null,
        title: italicBlocked ? missingHint(tr("Upload the matching upright or italic font face to change this style.")) : tr("Italic for selected characters or text typed next") },
    ]),
    { value: 'underline', label: tr("Underline"), icon: 'underline', iconOnly: true, mixed: state.decoration.underline == null,
      title: tr("Underline for selected characters or text typed next (Ctrl/⌘+U)") },
    { value: 'strike', label: tr("Strikethrough"), icon: 'strikethrough', iconOnly: true, mixed: state.decoration.strike == null,
      title: tr("Strikethrough for selected characters or text typed next") },
  ];
  const styleValue = [
    state.weight === '700' && 'bold', allSelectedSlanted && 'italic',
    state.decoration.underline === true && 'underline', state.decoration.strike === true && 'strike',
  ].filter(Boolean);
  const styleToggled = next => {
    const changed = [...new Set([...next, ...styleValue])].find(value => next.includes(value) !== styleValue.includes(value));
    const owner = { bold: { kind: 'fontStyle', trait: 'bold' }, italic: { kind: 'fontStyle', trait: 'italic' },
      underline: { kind: 'decoration', key: 'underline' }, strike: { kind: 'decoration', key: 'strike' } }[changed];
    if (owner && handOver(owner)) return;
    if (changed === 'bold') applyFacePlan(boldPatch);
    else if (changed === 'italic') applyFacePlan(italicPatch);
    else if (changed === 'underline') applyPatch(underlinePatch);
    else if (changed === 'strike') applyPatch(strikePatch);
  };
  const formattingRow = compact ? compactRow : (
    <div className={`oo-rich-text-toolbar ${externalWholeTextControls ? 'has-external-whole-text-controls' : ''}`} role="toolbar" aria-label={tr("Character formatting")}>
      {showsOwnFontControls && <InspectorSelect data-pdf-action="Font" label={tr("Font")} disabled={fontSelectDisabled} value={fontPickerValue}
        dataValue={state.family ?? ''}
        groups={state.family == null
          ? [{ label: '', options: [{ value: '', label: tr("Mixed") }] }, ...fontOptionGroups]
          : fontOptionGroups}
        onChange={value => { void chooseFontOption(value); }} searchable searchLabel={tr("Search fonts")}
        emptyText={tr("No fonts match")} fontPreview onUploadFile={onUploadFont ? uploadFontFromPicker : null}
        uploadDisabled={controlsDisabled} onOpenChange={value => { fontPickerOpenRef.current = value; }} />}
      <FieldRow className="oo-rich-text-style-row">
        {showsOwnFontControls && sizeField}
        <ToggleGroup label={tr("Character style")} className="oo-rich-text-face-toggles" value={styleValue} options={styleOptions}
          disabled={styleControlsDisabled} onMouseDown={preserveButtonSelection} onChange={styleToggled} />
      </FieldRow>
      {showsOwnFontControls && <ColorWell label={tr("Rich text color")} showValue disabled={styleControlsDisabled}
        className="oo-rich-text-color" value={shownColor}
        onChoose={applyRgb} />}
    </div>
  );
  // Umbau U3a: a frame's whole-text bar (TextMiniBar) takes only the font picker from here; B, I, U, S, size and colour
  // are the bar's own controls, the same nodes as on the line.
  if (compact && compactPart === 'font') {
    return <div className="oo-rich-text-inspector is-compact is-font-only" data-font-resource-count={fontResourcePool.length}
      aria-busy={commitPending || fontLoading || undefined}>
      {compactFontPicker}
      {uploadError && <span className="oo-rich-text-error" role="alert">{uploadError}</span>}
    </div>;
  }
  if (compact && renderCompactBar && showsOwnFontControls) {
    const boldTitle = boldFaces.some(face => !face) ? missingHint(tr("Upload the matching regular or bold font face to change this style.")) : tr("Bold for selected characters or text typed next");
    const italicTitle = italicFaces.some(face => !face) ? missingHint(tr("Upload the matching upright or italic font face to change this style.")) : tr("Italic for selected characters or text typed next");
    return <div className="oo-rich-text-inspector is-compact" data-font-resource-count={fontResourcePool.length}
      aria-disabled={editorAriaDisabled} aria-busy={commitPending || fontLoading || undefined}
      title={externalSelectionStale ? tr("Apply the typed text first (click outside the text), then format it.") : undefined}>
      {renderCompactBar({
        font: compactFontPicker,
        styles: {
          bold: { pressed: state.weight === '700', disabled: styleControlsDisabled || boldFaces.some(face => !face), title: boldTitle,
            onClick: () => { if (!handOver({ kind: 'fontStyle', trait: 'bold' })) applyFacePlan(boldPatch); } },
          italic: { pressed: allSelectedSlanted, disabled: styleControlsDisabled || italicFaces.some(face => !face), title: italicTitle,
            onClick: () => { if (!handOver({ kind: 'fontStyle', trait: 'italic' })) applyFacePlan(italicPatch); } },
          underline: { pressed: state.decoration.underline === true, disabled: styleControlsDisabled,
            title: tr("Underline for selected characters or text typed next (Ctrl/⌘+U)"),
            onClick: () => { if (!handOver({ kind: 'decoration', key: 'underline' })) applyPatch(underlinePatch); } },
          strike: { pressed: state.decoration.strike === true, disabled: styleControlsDisabled,
            title: tr("Strikethrough for selected characters or text typed next"),
            onClick: () => { if (!handOver({ kind: 'decoration', key: 'strike' })) applyPatch(strikePatch); } },
        },
        size: sizeField,
        color: { value: shownColor, onChange: applyRgb, disabled: styleControlsDisabled },
        extras: compactExtras,
      })}
      {uploadError && <span className="oo-rich-text-error" role="alert">{uploadError}</span>}
    </div>;
  }
  if (compact) {
    return <div className="oo-rich-text-inspector is-compact" data-font-resource-count={fontResourcePool.length}
      aria-disabled={editorAriaDisabled} aria-busy={commitPending || fontLoading || undefined}
      title={externalSelectionStale ? tr("Apply the typed text first (click outside the text), then format it.") : undefined}>
      {formattingRow}
      {compactExtras}
      {uploadError && <span className="oo-rich-text-error" role="alert">{uploadError}</span>}
    </div>;
  }
  return <div className="oo-rich-text-inspector" data-font-resource-count={fontResourcePool.length}
    aria-disabled={editorAriaDisabled} aria-busy={commitPending || fontLoading || undefined}
    onFocusCapture={event => {
      if (event.target?.closest?.('[data-rich-text-external-controls]')) return;
      focusedRef.current = true;
      cancelledRef.current = false;
    }} onBlur={leaveEditor}>
    <PropSection sectionKey={textSectionTitle === 'Content' ? 'content' : 'text'} title={textSectionTitle}
      summary={textSummary.length > 30 ? `${textSummary.slice(0, 30)}…` : textSummary}>
    <TextArea ref={textareaRef} data-pdf-action="Rich text" label={tr("Rich text")} rows={3} value={displayText}
      disabled={textQueueOpen ? commitPending || fontLoading : controlsDisabled}
      onFocus={event => {
        focusedRef.current = true;
        cancelledRef.current = false;
        textSelectionActiveRef.current = true;
        setTextSelectionActive(true);
        rememberSelection(event.currentTarget);
      }}
      onBlur={event => rememberSelection(event.currentTarget)}
      onSelect={event => {
        // Chromium may emit a final collapsed selection event while focus is
        // already moving into a toolbar control. Keep the last user selection
        // as the formatting target in that case.
        if (globalThis.document?.activeElement === event.currentTarget) rememberSelection(event.currentTarget);
      }}
      onBeforeInput={event => {
        const inputType = event.nativeEvent.inputType;
        if (inputType === 'historyUndo' || inputType === 'historyRedo') {
          event.preventDefault();
          localHistory(inputType === 'historyUndo' ? 'undo' : 'redo');
          return;
        }
        beforeInputRef.current = { ...selectionFrom(event.currentTarget, draftRef.current.text), inputType };
      }}
      onCompositionStart={event => {
        composingRef.current = true;
        beforeInputRef.current = { ...selectionFrom(event.currentTarget, draftRef.current.text), inputType: 'insertCompositionText' };
        compositionTextRef.current = event.currentTarget.value;
        setCompositionText(compositionTextRef.current);
      }}
      onCompositionEnd={event => {
        composingRef.current = false;
        const value = compositionTextRef.current ?? event.currentTarget.value;
        compositionTextRef.current = null;
        acceptTextareaValue(value, beforeInputRef.current || selectionRef.current);
        beforeInputRef.current = null;
        if (pendingCompositionBlurRef.current) {
          pendingCompositionBlurRef.current = false;
          finish();
        }
      }}
      onInput={event => {
        if (!composingRef.current) return;
        compositionTextRef.current = event.currentTarget.value;
        setCompositionText(compositionTextRef.current);
      }}
      onChange={event => {
        if (composingRef.current) {
          compositionTextRef.current = event.currentTarget.value;
          setCompositionText(compositionTextRef.current);
          return;
        }
        acceptTextareaValue(event.currentTarget.value, beforeInputRef.current || selectionRef.current);
        beforeInputRef.current = null;
      }}
      onKeyDown={event => {
        const commandKey = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        if (commandKey && key === 'a' && !composingRef.current) {
          // Updating the whole-text/range toolbar on focus can rerender this
          // controlled textarea between the browser's select-all command and
          // the following beforeinput event. Own the command synchronously so
          // replacement typing always receives the complete range.
          event.preventDefault();
          event.currentTarget.setSelectionRange(0, draftRef.current.text.length);
          rememberSelection(event.currentTarget);
          return;
        }
        if (event.key === 'Backspace' || event.key === 'Delete') {
          beforeInputRef.current = {
            ...selectionFrom(event.currentTarget, draftRef.current.text),
            inputType: event.key === 'Backspace' ? 'deleteContentBackward' : 'deleteContentForward',
          };
        }
        if (commandKey && (key === 'z' || key === 'y') && composingRef.current) {
          event.stopPropagation();
        } else if (commandKey && (key === 'z' || key === 'y')) {
          const direction = key === 'y' || (key === 'z' && event.shiftKey) ? 'redo' : 'undo';
          event.preventDefault();
          if (localHistory(direction)) event.stopPropagation();
          else if (onRequestHistory?.(direction) === true) event.stopPropagation();
        } else if (commandKey && (key === 'b' || key === 'i' || key === 'u') && !composingRef.current) {
          event.preventDefault();
          event.stopPropagation();
          if (key === 'b' && !boldFaces.some(face => !face)) applyFacePlan(boldPatch);
          if (key === 'i' && !italicFaces.some(face => !face)) applyFacePlan(italicPatch);
          if (key === 'u') applyPatch(underlinePatch);
        } else if (event.key === 'Escape' && !composingRef.current) {
          event.preventDefault();
          event.stopPropagation();
          cancelledRef.current = true;
          draftRef.current = baselineRef.current;
          setDraft(baselineRef.current);
          compositionTextRef.current = null;
          setCompositionText(null);
          undoRef.current = [];
          redoRef.current = [];
          lastTextMutationRef.current = null;
          focusedRef.current = false;
          event.currentTarget.blur();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !composingRef.current) {
          event.preventDefault();
          finish();
          event.currentTarget.blur();
        }
      }} />
    {state.mixed && <Note icon={null} className="oo-rich-text-mixed">{tr("Mixed character styles")}</Note>}
    {historyNotice && <Note tone="warning" role="status" className="oo-rich-text-error">{historyNotice}</Note>}
    {textExtras && <div className="oo-rich-text-external-controls" data-rich-text-external-controls="true">{textExtras}</div>}
    </PropSection>
    <PropSection sectionKey={fontSectionTitle === 'Appearance' ? 'appearance' : 'font'} title={fontSectionTitle} summary={fontSummary}>
      {formattingRow}
      {showsOwnFontControls && (boldFaces.some(face => !face) || italicFaces.some(face => !face)) && <Note icon={null} className="oo-rich-text-hint is-face-hint">{missingHint(tr("Bold or italic needs the matching font file; upload that face. Existing characters keep their exact font."))}</Note>}
      {uploadError && <Note tone="danger" className="oo-rich-text-error">{uploadError}</Note>}
      {fontExtras}
    </PropSection>
  </div>;
}

export default RichTextInspectorEditor;
