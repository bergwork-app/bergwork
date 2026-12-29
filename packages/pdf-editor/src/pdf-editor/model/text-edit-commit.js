// Umbau U5a4: the commit core of updateTextEdit, moved out of pdf-tools-shell.jsx: the entry guard, the edit that
// meets the object, the coalescer for transforms, the optimistic step (rollback context, store step, projected state)
// and the queued native commit with its font retry in the same queue entry. The font hints and the reopened editor
// stay in the shell and come in as four callbacks (`noteLibrarySubstitute`, `afterTextCommit`,
// `showTextFontFailure`, `keepRefusedTextEdit`). `createTextEditUpdater(deps)` returns the former `updateTextEdit`.
import { t as tr } from '../i18n.js';
import { uid } from '../../../../web-kit/src/utils.js';
import { acceptSourceCommitEntry, sourceCommitEntryState } from '../engine/source-commit-entry.js';
import { fetchLibraryFontFile, libraryFace, libraryFontUnavailableError, missingLibraryFacesNotice, resolveLibraryFontSubstitution } from '../interaction/bundled-font-library.js';
import { layerPresentationFor } from './layer-presentation.js';
import {
  beginOptimisticUiChange, cancelSeededUiDraft, captureSourceUiState, enqueueLiveNativeCommit, livePageIdFromSourceId,
  kernelUiTransition, liveRuntimeSafetyState, optimisticKernelUiBaseline, optimisticKernelUiTransition, rejectOptimisticUiCommit,
  releaseOptimisticTargets, retainOptimisticTargets, seedConfirmedUiStateForDraft, showToast, sourceEditLayerKey,
  styleTraceOf, textObjectStores, traceStyleStep,
} from './live-commit-runtime.js';
import { isTypedTextCommit, resolveLiveStableId } from './live-source-committer.js';
import { lineSubstitute, registerFontSupplement, supplementSubstitute } from './text-font-supplement.js';
import { GestureKind } from './source-edit-commands.js';
import { expectedGrownFrame } from './text-frame-geometry.js';
import { textMarkupPlanIds } from './text-markup-binding.js';
import { carriesTypedText, forgetFailedChange } from './refused-changes.js';
import { userFacingError } from './user-facing-error.js';

export function createTextEditUpdater({
  livePdfRuntimeRef, activeDoc, setDocs, updateDoc, commitLiveSourceEdit, queueCoalescedSourceTransform,
  requestSourceEditAutoApply, sourceForLivePdfiumSession, reportLivePdfEditFailure, explicitFontChoiceFailure,
  registerTextFontFile, applySourceUiEdit, textMarkupRunBox, textMarkupRunForEdit, textMarkupFollowPlan,
  withTextMarkupPlan, applySelectionDeletion, noteLibrarySubstitute, noteNoRoomBelow, afterTextCommit, showTextFontFailure, keepRefusedTextEdit,
}) {
  return function updateTextEdit(sourceId, edit, options = {}) {
    if (!activeDoc) {
      return;
    }
    const runtime = livePdfRuntimeRef.current;
    const entry = sourceCommitEntryState({
      nativeRequired: options.uiOnly !== true && options.commitGesture === true &&
        Boolean(sourceForLivePdfiumSession(activeDoc)),
      documentId: activeDoc.id,
      runtime,
      safety: runtime?.documentId === activeDoc.id
        ? liveRuntimeSafetyState(runtime, activeDoc.id)
        : null,
    });
    if (!acceptSourceCommitEntry(entry, {
      cancelDraft: () => cancelSeededUiDraft(runtime, setDocs, activeDoc.id, 'text', sourceId),
      reportFailure: reason => showToast(userFacingError(new Error(reason), tr("The text could not be changed.")), 'error'),
    })) return false;
    if (layerPresentationFor(activeDoc.layerPresentation, sourceEditLayerKey('text', sourceId)).locked) {
      showToast(tr("Unlock this layer in Layers before editing it."), 'warning');
      return false;
    }
    // Umbau U2a: a caller that sends only the changed fields (the Inspector) hands its view of the object as
    // `textSeed`. It fills in an object that has no edit yet; an existing edit is merged with the patch alone.
    const seededTextEdit = options.textSeed && !activeDoc.textEdits?.[sourceId];
    const askedEdit = edit;
    edit = {
      ...(seededTextEdit ? options.textSeed : {}),
      ...edit,
      sourceId,
      pageId: edit.pageId || options.previousForCommit?.pageId || (seededTextEdit ? options.textSeed.pageId : '') ||
        activeDoc.textEdits?.[sourceId]?.pageId || livePageIdFromSourceId(sourceId, 'text'),
    };
    if (typeof edit.text === 'string') edit = { ...edit, currentText: edit.text };
    const previousForCommit = options.previousForCommit || activeDoc.textEdits[sourceId] || {};
    // Umbau U2c4: how many confirmations the base of this step had seen. A caller that read its base earlier (the
    // text editor, when it opened) hands its own number.
    const textStore = textObjectStores.forDoc(activeDoc.id);
    const baseConfirmations = Number.isFinite(options.baseConfirmations)
      ? options.baseConfirmations
      : textStore.confirmations(sourceId);
    const kernelBacked = options.commitGesture === true && Boolean(
      runtime?.kernel && runtime.documentId === activeDoc.id,
    );
    if (kernelBacked && !edit.liveStableId) {
      // A source row can become a native TextFrame as soon as PDFium applies
      // its first resize, before the commit continuation publishes the
      // authoritative binding. Pin the already-resolved target into the
      // optimistic edit so that render-time promotion keeps the same semantic
      // source/selection key throughout that acknowledgement window.
      const liveStableId = resolveLiveStableId(runtime, sourceId, {
        ...previousForCommit,
        ...edit,
        pageId: edit.pageId,
        semanticIdentityText: previousForCommit.currentText ??
          previousForCommit.liveCommitted?.text ??
          previousForCommit.text ??
          edit.sourceText ??
          '',
      }, 'text');
      if (liveStableId) edit = { ...edit, liveStableId };
    }
    const nextForCommit = { ...previousForCommit, ...edit };
    // "Edit as paragraph" (editTextAsParagraph) deletes the paragraph's other lines in this same commit.
    const paragraphLines = kernelBacked && options.paragraphLines?.length ? options.paragraphLines : null;
    const applyTextEdit = (doc, value) => paragraphLines
      ? applySelectionDeletion(applySourceUiEdit(doc, 'text', sourceId, value), paragraphLines, value.pageId)
      : applySourceUiEdit(doc, 'text', sourceId, value);
    const draftOptimisticId = !options.commitGesture && runtime?.kernel && runtime.documentId === activeDoc.id
      ? seedConfirmedUiStateForDraft(runtime, activeDoc, 'text', sourceId)
      : '';
    if (kernelBacked) {
      const coalesced = queueCoalescedSourceTransform('text', sourceId, edit, options);
      if (coalesced !== null) return coalesced;
    }
    // A committed gesture carries the marks on this run along (drafts and
    // UI-only state do not). The marks bound now are the ones that follow.
    const markupFrom = textMarkupRunBox(previousForCommit)
      ? previousForCommit
      : { ...previousForCommit, ...(activeDoc.textEdits?.[sourceId] || {}) };
    const markupRunFor = editValue => (options.commitGesture === true && options.uiOnly !== true
      ? textMarkupRunForEdit(sourceId, markupFrom, editValue, options.gestureKind, activeDoc)
      : null);
    const markupToken = uid();
    const markupPlanIds = textMarkupPlanIds(textMarkupFollowPlan(activeDoc, [markupRunFor(edit)], { token: markupToken }));
    const markupOnlyIds = new Set(markupPlanIds);
    const withFollowingMarkup = (doc, editValue = edit) => (markupPlanIds.length
      ? withTextMarkupPlan(doc, textMarkupFollowPlan(doc, [markupRunFor(editValue)], { token: markupToken, onlyIds: markupOnlyIds }))
      : doc);
    // PDF-D1: made narrower, the frame shows the height it will get; the worker is asked with the one of the grip.
    const grown = options.commitGesture === true && options.gestureKind === GestureKind.RESIZE
      ? expectedGrownFrame(activeDoc.pages?.find(item => item.id === (edit.pageId || previousForCommit.pageId)), previousForCommit,
        { ...previousForCommit, ...edit }) : null;
    const shownEdit = grown ? { ...edit, ...grown } : edit;
    const applyTextUiEdit = doc => withFollowingMarkup(applyTextEdit(doc, shownEdit));
    const rollbackContext = kernelBacked
      ? beginOptimisticUiChange(runtime, activeDoc, [
          { kind: 'text', id: sourceId },
          ...markupPlanIds.map(id => ({ kind: 'annotation', id })),
          ...(paragraphLines || []).map(line => ({ kind: 'text', id: line.sourceId })),
        ])
      : null;
    // Umbau U2c4: the step is open in the store until PDFium confirms or refuses it.
    const ownTarget = rollbackContext?.targets?.find(target => target.key === `text:${sourceId}`);
    if (ownTarget) textStore.openStep(sourceId, ownTarget.generation);
    const projectedState = kernelBacked
      ? captureSourceUiState(applyTextEdit(activeDoc, shownEdit), 'text', sourceId)
      : null;
    // Before updateDoc, only a seeded draft can have changed the captured
    // targets. Otherwise the document itself is the exact pre-edit state.
    // Keep its identity for the durable workspace check and share the same
    // baseline with the journal instead of rolling it back a second time.
    const uiBaseline = !kernelBacked ? null : rollbackContext.draftTransitions.length
      ? optimisticKernelUiBaseline(runtime, activeDoc, rollbackContext)
      : activeDoc;
    const uiTransition = kernelBacked
      ? kernelUiTransition(runtime, uiBaseline, applyTextUiEdit(uiBaseline))
      : null;
    const updated = updateDoc(activeDoc.id, applyTextUiEdit, {
      mergeKey: options.commitGesture ? '' : options.mergeKey || `text:${sourceId}`,
      resetMerge: options.commitGesture === true,
      kernelBacked: kernelBacked || Boolean(draftOptimisticId),
      optimisticId: rollbackContext?.optimisticId || draftOptimisticId,
    });
    if (!updated) return;
    if (rollbackContext) retainOptimisticTargets(runtime, rollbackContext);
    if (options.commitGesture) {
      if (kernelBacked) {
        const commitQueuedTextEdit = async refreshBeforePrepare => {
          try {
            return await commitLiveSourceEdit('text', sourceId, previousForCommit, nextForCommit, {
              ...options,
              baseConfirmations,
              queuedCommitContext: { runtime, doc: activeDoc },
              rollbackContext,
              projectedState,
              uiTransition,
              refreshBeforePrepare,
              queueOwnsCommit: true, noteNoRoomBelow,
            });
          } catch (error) {
            const fontFailure = explicitFontChoiceFailure(error);
            // Letters the line's font lacks come from another face; every other letter stays as it is. Only a line the
            // writer cannot treat that way (a Form's text, a turned page) is written anew in one font below.
            // A chosen face or a style writes the line in one font: letters an earlier edit completed still need theirs.
            const supplement = fontFailure && (nextForCommit.fontOverride !== true || error.details?.shownLetters === true)
              ? await registerFontSupplement(runtime, fontFailure.fontName, fontFailure.fontTraits, registerTextFontFile)
              : null;
            // A font without a known relative falls through to the font choice, whose standard fonts need no download.
            if (supplement?.unavailable && !options.noLibrarySubstitute && resolveLibraryFontSubstitution(fontFailure.fontName)) {
              throw libraryFontUnavailableError(supplement.unavailable);
            }
            if (supplement?.hashes) {
              try {
                const result = await commitLiveSourceEdit('text', sourceId, previousForCommit, { ...nextForCommit, fontSupplement: supplement }, {
                  ...options,
                  queuedCommitContext: { runtime, doc: activeDoc },
                  rollbackContext,
                  projectedState,
                  uiTransition,
                  refreshBeforePrepare: true,
                  queueOwnsCommit: true, noteNoRoomBelow,
                });
                // Another family shows, however close: say so once, quietly.
                const other = result === true ? supplementSubstitute(fontFailure.fontName, fontFailure.fontTraits) : null;
                if (other) noteLibrarySubstitute(other, fontFailure);
                return result;
              } catch (retryError) {
                if (!explicitFontChoiceFailure(retryError)) throw retryError;
              }
            }
            // Offline, a font without a known relative goes to the font choice, whose standard fonts need no download.
            const substitute = fontFailure && !options.noLibrarySubstitute && !supplement?.unavailable
              ? lineSubstitute(fontFailure.fontName, fontFailure.fontTraits)
              : null;
            if (!substitute) throw error;

            // Font substitution is recovery for this same user commit, not a
            // later optimistic edit. Keep it inside the native queue entry so
            // a second edit waits for the replacement font and Save cannot
            // overtake the retry or cancel a valid successor as dependent on a
            // rejected predecessor.
            const substituteWeight = String(previousForCommit.fontWeight) === '700'
              ? '700'
              : substitute.weight;
            const substituteFace = libraryFace(substitute.entry, substituteWeight, substitute.style);
            const file = await fetchLibraryFontFile(substitute.entry, substituteFace);
            const registered = await registerTextFontFile(runtime, file);
            const substitutedEdit = {
              ...nextForCommit,
              fontResourceHash: registered.hash,
              fontResourceHashes: [registered.hash],
              embeddedFontFamily: registered.declaredFamily,
              fontFamily: registered.declaredFamily,
              fontWeight: registered.traits.fontWeight,
              fontStyle: registered.traits.fontStyle,
              fontOverride: true,
              preserveSourceAppearance: false,
            };
            const catalogEntry = {
              hash: registered.hash,
              family: registered.declaredFamily,
              format: registered.extension,
              fontWeight: registered.traits.fontWeight,
              fontStyle: registered.traits.fontStyle,
              ...(registered.face ? {
                richTextFace: {
                  family: registered.face.family,
                  weight: String(registered.face.weight),
                  style: String(registered.face.style),
                },
              } : {}),
            };
            const substitutedBase = {
              ...activeDoc,
              fontCatalog: [
                ...(activeDoc.fontCatalog || []).filter(entry => entry.hash !== registered.hash),
                catalogEntry,
              ],
            };
            updateDoc(activeDoc.id, doc => ({
              ...doc,
              fontCatalog: [
                ...(doc.fontCatalog || []).filter(entry => entry.hash !== registered.hash),
                catalogEntry,
              ],
            }), { resetMerge: true, kernelBacked: false, history: false, internal: true });
            const substitutedDoc = applyTextEdit(substitutedBase, substitutedEdit);
            const substitutedProjectedState = captureSourceUiState(substitutedDoc, 'text', sourceId);
            const substitutedUiTransition = optimisticKernelUiTransition(
              runtime,
              substitutedBase,
              rollbackContext,
              doc => withFollowingMarkup(applyTextEdit(doc, substitutedEdit), substitutedEdit),
            );
            const result = await commitLiveSourceEdit(
              'text',
              sourceId,
              previousForCommit,
              substitutedEdit,
              {
                ...options,
                noLibrarySubstitute: true,
                gestureReason: 'text-font-substitute',
                // Still the same typing: the command's formatting follows the typed text, not the text from before.
                typedText: isTypedTextCommit(options),
                queuedCommitContext: { runtime, doc: substitutedBase },
                rollbackContext,
                projectedState: substitutedProjectedState,
                uiTransition: substitutedUiTransition,
                refreshBeforePrepare: true,
                queueOwnsCommit: true, noteNoRoomBelow,
              },
            ).catch(retryError => {
              // The general face lacks the letter, too (a rune): the person is asked about the font of the text, as before.
              throw substitute.tier === 'general-line' ? error : retryError;
            });
            // Umbau U4 (A19): the line is now a frame in this library face. Its other faces (bold, italic) are registered
            // too, as Underline does before its conversion (registerBundledLibrarySiblingFaces): without them Bold and
            // Italic of the bar found no face for the frame and stayed disabled, a press did nothing. A face that cannot
            // be registered leaves that control with its hint.
            if (result === true) {
              const siblingFaces = substitute.entry.faces.filter(face =>
                face.weight !== substituteFace?.weight || face.style !== substituteFace?.style);
              const siblings = await Promise.all(siblingFaces.map(face => fetchLibraryFontFile(substitute.entry, face)
                .then(siblingFile => registerTextFontFile(runtime, siblingFile))
                .catch(error => {
                  console.warn('A library face for Bold/Italic could not be registered', face, error);
                  return null;
                })));
              // Text-loss fix leftovers (3): the queue waits for these at most fetchLibraryFontFile's limit, and a face
              // that failed, timed out or whose file gives no face identity is named in a notice, not only the console.
              const missingFaces = siblingFaces.filter((face, index) => !siblings[index]?.face);
              if (missingFaces.length) showToast(missingLibraryFacesNotice(substitute.entry, missingFaces), 'warning');
              const siblingEntries = siblings.filter(sibling => sibling?.face).map(sibling => ({
                hash: sibling.hash,
                family: sibling.declaredFamily,
                format: sibling.extension,
                fontWeight: sibling.traits.fontWeight,
                fontStyle: sibling.traits.fontStyle,
                richTextFace: { family: sibling.face.family, weight: String(sibling.face.weight), style: String(sibling.face.style) },
              }));
              if (siblingEntries.length) {
                const siblingHashes = new Set(siblingEntries.map(entry => entry.hash));
                updateDoc(activeDoc.id, doc => ({
                  ...doc,
                  fontCatalog: [
                    ...(doc.fontCatalog || []).filter(entry => !siblingHashes.has(entry.hash)),
                    ...siblingEntries,
                  ],
                }), { resetMerge: true, kernelBacked: false, history: false, internal: true });
              }
            }
            noteLibrarySubstitute(substitute, fontFailure);
            return result;
          }
        };
        traceStyleStep('queued', { sourceId, reason: options.gestureReason, generation: rollbackContext?.targets?.[0]?.generation, previous: styleTraceOf(previousForCommit), next: styleTraceOf(nextForCommit) });
        return enqueueLiveNativeCommit(runtime, commitQueuedTextEdit, uiBaseline, { startNow: true })
          .then(result => afterTextCommit(result, { sourceId, nextForCommit, options }))
          .catch(error => {
            traceStyleStep('rejected', { sourceId, reason: options.gestureReason, code: error?.code || '', message: String(error?.message || error).slice(0, 160) });
            rejectOptimisticUiCommit(runtime, setDocs, activeDoc.id, rollbackContext, error);
            // The letters cannot be drawn in this style in their own font: the caller has another way to it.
            if (error?.details?.code === 'text-own-style-unavailable' && options.onOwnStyleUnavailable) {
              forgetFailedChange(activeDoc.id, error);
              return options.onOwnStyleUnavailable();
            }
            if (typeof window !== 'undefined') {
              window.__fernworkLastTextCommitError = {
                sourceId,
                code: error?.code || '',
                message: error?.message || String(error),
                details: error?.details || null,
              };
            }
            if (paragraphLines) {
              // The font choice banner retries a single line; a paragraph stays as it was and says why.
              showToast(userFacingError(error, tr("The paragraph could not be joined into one text box.")), 'error');
              return false;
            }
            const fontFailure = explicitFontChoiceFailure(error);
            if (fontFailure) {
              // True: the question holds the typed text, and no file is written before it is answered.
              if (showTextFontFailure(fontFailure, { runtime, sourceId, previousForCommit, nextForCommit, options })) forgetFailedChange(activeDoc.id, error);
            } else if (carriesTypedText(askedEdit, previousForCommit)) {
              keepRefusedTextEdit(error, { sourceId, edit: askedEdit, options, previousForCommit });
              forgetFailedChange(activeDoc.id, error);
            } else {
              reportLivePdfEditFailure(runtime, error, 'Live text edit failed.');
            }
            return false;
          })
          .finally(() => {
            releaseOptimisticTargets(runtime, rollbackContext);
          });
      } else {
        requestSourceEditAutoApply(options.gestureReason || 'text-edit');
      }
    }
    if (draftOptimisticId) {
      return () => cancelSeededUiDraft(runtime, setDocs, activeDoc.id, 'text', sourceId);
    }
  };
}
