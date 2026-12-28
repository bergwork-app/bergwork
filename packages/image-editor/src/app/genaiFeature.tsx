/** Local Remove and Upscale UI (PRODUCT-PLAN 6.3/6.4, A6 and E6). Model resolution is cache-only until a click. */
import { useEffect, useMemo, useState } from 'react';
import styles from '../ui/editor.module.css';
import type { EditorController } from '../ui/controller';
import { useDialogCancel } from '../ui/Dialogs';
import { upscaleEstimate } from '../ui/upscaleEstimate';
import { useSession } from '../ui/hooks';
import type { EditorSession } from '../core/session';
import { Raster } from '../core/raster';
import {
  applyContentAwareFill, beginContentAwareFill, canContentAwareFill, cancelContentAwareFill, contentFillState,
} from '../core/contentFill';
import { AI_MAX_PIXELS, cachedGenAiModel, downloadGenAiModel, GENAI_MODELS, type GenAiModelId } from '../core/genai/models';
import { coversOnlyPart } from '../core/genai/clear';
import { upscaleTiles } from '../core/genai/tiling';
import { effectiveVisibleIds } from '../core/document';
import { genAiInference } from '../workers/genAiClient';
import type { GenAiStage } from '../workers/genAiProtocol';
import { profileHasFeature } from './profiles';

type ModelPhase = 'unknown' | 'checking' | 'absent' | 'downloading' | 'ready' | 'error';
interface ModelState {
  phase: ModelPhase;
  loaded: number;
  url: string | null;
  abort: AbortController | null;
  error: string | null;
}

const modelStores = new WeakMap<EditorController, Map<GenAiModelId, ModelState>>();
function modelState(controller: EditorController, id: GenAiModelId): ModelState {
  let store = modelStores.get(controller);
  if (!store) { store = new Map(); modelStores.set(controller, store); }
  let state = store.get(id);
  if (!state) { state = { phase: 'unknown', loaded: 0, url: null, abort: null, error: null }; store.set(id, state); }
  return state;
}

function adopt(state: ModelState, bytes: Uint8Array): void {
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  state.phase = 'ready'; state.error = null;
}

/** Public for unit tests: this path cannot fetch because the request has no URL and is not user initiated. */
export async function checkCachedGenAiModel(controller: EditorController, id: GenAiModelId): Promise<void> {
  const state = modelState(controller, id), host = controller.capabilities.models;
  if (state.phase !== 'unknown') return;
  if (!host) { state.phase = 'absent'; return; }
  state.phase = 'checking';
  try {
    const value = await cachedGenAiModel(host, id);
    if (state.phase === 'checking') { if (value) adopt(state, value.bytes); else state.phase = 'absent'; }
  } catch { if (state.phase === 'checking') state.phase = 'absent'; }
  controller.session.notify('ui');
}

/** Public for unit tests: the only path with userInitiated=true and a remote URL. */
export async function requestGenAiModel(controller: EditorController, id: GenAiModelId): Promise<boolean> {
  const state = modelState(controller, id), host = controller.capabilities.models;
  if (!host || state.phase === 'downloading') return false;
  if (state.phase === 'ready') return true;
  const abort = state.abort = new AbortController();
  Object.assign(state, { phase: 'downloading', loaded: 0, error: null }); controller.session.notify('ui');
  try {
    const value = await downloadGenAiModel(host, id, (loaded) => { if (state.abort === abort) { state.loaded = loaded; controller.session.notify('ui'); } }, abort.signal);
    if (state.abort !== abort) return false;
    adopt(state, value.bytes); return true;
  } catch (error) {
    if (state.abort === abort) {
      const cancelled = abort.signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
      Object.assign(state, cancelled ? { phase: 'absent', error: null } : {
        phase: 'error', error: error instanceof Error ? controller.t(error.message) : String(error),
      });
    }
    return false;
  } finally {
    if (state.abort === abort) state.abort = null;
    controller.session.notify('ui');
  }
}

function cancelModel(controller: EditorController, id: GenAiModelId): void {
  const state = modelState(controller, id);
  state.abort?.abort(); state.abort = null; state.phase = 'absent'; state.loaded = 0; state.error = null;
  controller.session.notify('ui');
}

function beginRemove(controller: EditorController): boolean {
  const session = controller.session;
  return !!beginContentAwareFill(session, { async readVisible(document, width, height, view, scale) {
    const renderer = await controller.exportRenderer();
    return session.runHydrated('export', () => renderer.readView(document, width, height, view, scale));
  } });
}

function RemovePanel({ controller, close }: { controller: EditorController; close: () => void }) {
  const session = useSession(controller.session), t = controller.t;
  const fill = contentFillState(session), phase = fill?.phase ?? 'cancelled';
  const cancel = () => { cancelContentAwareFill(session); session.notify('document'); close(); };
  useDialogCancel(controller, cancel);
  const status = phase === 'preparing' ? t('Filling the selection locally…')
    : phase === 'ready' ? t('Preview shown on the canvas.') : phase === 'error' ? t(fill?.error ?? '') : phase === 'applying' ? t('Applying…') : '';
  return (
    <div className={styles.dialog} role="dialog" aria-modal aria-label={t('Remove…')} data-testid="remove-panel">
      <h2 className={styles.dialogTitle}>{t('Remove')}</h2>
      <p className={styles.dialogMessage}>{status}</p>
      <div className={styles.dialogButtons}>
        <button type="button" className={styles.pill} onClick={cancel}>{t('Cancel')}</button>
        <button type="button" className={`${styles.pill} ${styles.pillPrimary}`} disabled={phase !== 'ready'} data-testid="remove-apply"
          onClick={() => void applyContentAwareFill(session, { newLayer: true }).then((done) => { if (done) close(); session.notify('document'); })}>{t('Apply')}</button>
      </div>
    </div>
  );
}

/** From this many pieces on, the dialog warns before the start: one took 33 s on a Windows computer without a graphics card. */
const MANY_TILES = 30;

interface UpscaleState {
  remaining?: string;
  phase: 'idle' | 'running' | 'error'; stage: GenAiStage | null; progress: number; backend: 'webgpu' | 'wasm' | null;
  abort: AbortController | null; error: string | null; inferenceMs: number | null;
}
const upscales = new WeakMap<EditorSession, UpscaleState>();
function upscaleState(session: EditorSession): UpscaleState {
  let state = upscales.get(session);
  if (!state) { state = { phase: 'idle', stage: null, progress: 0, backend: null, abort: null, error: null, inferenceMs: null }; upscales.set(session, state); }
  return state;
}

function UpscalePanel({ controller, close }: { controller: EditorController; close: () => void }) {
  const session = useSession(controller.session), state = upscaleState(session), t = controller.t;
  const [scale, setScale] = useState<2 | 4>(2), [strength, setStrength] = useState(75);
  const id: GenAiModelId = scale === 2 ? 'realesrgan-x2plus' : 'realesrgan-x4plus', model = modelState(controller, id);
  const layer = session.activeLayer, raster = layer?.raster, outputPixels = raster ? raster.width * scale * raster.height * scale : 0;
  const valid = !!raster && raster.channels === 4 && raster.width * raster.height <= AI_MAX_PIXELS
    && outputPixels <= controller.limits.maxPixels && raster.width * scale <= controller.limits.maxSide && raster.height * scale <= controller.limits.maxSide;
  const layers = session.document?.layers;
  // "Remove" leaves its small result active: say that the photo below would stay as it is.
  const onlyPatch = useMemo(() => {
    if (!layer || !raster || !layers || !coversOnlyPart(raster)) return false;
    const visible = effectiveVisibleIds(layers);
    return layers.slice(0, layers.indexOf(layer)).some((below) => visible.has(below.id) && !!below.raster);
  }, [layers, layer, raster]);
  const slow = useMemo(() => !!raster && valid && upscaleTiles(raster.width, raster.height, scale).length >= MANY_TILES, [raster, valid, scale]);
  useEffect(() => { void checkCachedGenAiModel(controller, id); }, [controller, id]);
  const cancel = () => {
    if (model.phase === 'downloading') cancelModel(controller, id);
    else if (state.phase === 'running') state.abort?.abort();
    else close();
  };
  useDialogCancel(controller, cancel);
  const run = async () => {
    const source = session.activeLayer, sourceRaster = source?.raster;
    if (!valid || !source || !sourceRaster) return;
    if (model.phase !== 'ready' && !(await requestGenAiModel(controller, id))) return;
    const ready = modelState(controller, id); if (!ready.url) return;
    const abort = state.abort = new AbortController();
    const estimate = upscaleEstimate(t);
    Object.assign(state, { phase: 'running', remaining: '', stage: 'loading-model', progress: 0, backend: null, error: null, inferenceMs: null });
    session.notify('ui');
    let busy = false;
    try {
      await controller.prepareLocalAi(session, outputPixels);
      if (abort.signal.aborted || session.layer(source.id)?.raster !== sourceRaster) return;
      session.isProjectBusy = busy = true; session.notify('ui');
      const input = await session.runHydrated([sourceRaster], () => sourceRaster.toPixels());
      if (abort.signal.aborted || session.layer(source.id)?.raster !== sourceRaster) return;
      const result = await genAiInference.upscale(ready.url, input, sourceRaster.width, sourceRaster.height,
        scale, strength / 100, (stage, progress, backend) => {
          if (state.abort === abort) { Object.assign(state, { stage, progress, backend, remaining: estimate(stage, progress) }); session.notify('ui'); }
        }, abort.signal);
      state.inferenceMs = result.inferenceMs; state.backend = result.backend;
      if (state.abort !== abort || abort.signal.aborted || session.layer(source.id)?.raster !== sourceRaster) return;
      const pixels = sourceRaster.format === 'rgba16' ? Uint16Array.from(result.rgba, (value) => value * 257) : result.rgba;
      session.replaceLayerPixels(source.id, Raster.fromPixels(result.width, result.height, 4, pixels,
        { format: sourceRaster.format }), `AI Upscale ${scale}×`, source.transform);
      close();
    } catch (error) {
      if (!abort.signal.aborted) { state.phase = 'error'; state.error = error instanceof Error ? t(error.message) : String(error); }
    } finally {
      if (state.abort === abort) state.abort = null;
      if (state.phase === 'running') state.phase = 'idle';
      if (busy) session.isProjectBusy = false;
      session.notify('document');
    }
  };
  return (
    <div className={styles.dialog} role="dialog" aria-modal aria-label={t('Upscale…')} data-testid="upscale-panel">
      <h2 className={styles.dialogTitle}>{t('Upscale')}</h2>
      <div className={styles.segmented} role="radiogroup" aria-label={t('Scale')}>
        {([2, 4] as const).map((value) => <button key={value} type="button" role="radio" aria-checked={scale === value}
          className={`${styles.segment} ${scale === value ? styles.segmentOn : ''}`} disabled={state.phase === 'running'}
          onClick={() => setScale(value)}>{value}×</button>)}
      </div>
      {layer ? <p className={styles.dialogMessage} data-testid="upscale-layer">{t('Layer: {name}').replace('{name}', () => layer.name)}</p> : null}
      {onlyPatch ? <p className={styles.warning} data-testid="upscale-only-layer">{t('Only this layer is upscaled. For the whole photo, choose the picture layer first.')}</p> : null}
      <label className={styles.field}><span>{t('Denoise strength')}</span><input type="range" className={styles.slider} min="0" max="100" value={strength}
        data-testid="upscale-strength" disabled={state.phase === 'running'} onChange={(event) => setStrength(Number(event.target.value))} /><span>{strength}%</span></label>
      <p className={valid ? styles.secondary : styles.warning}>{raster
        ? valid ? `${raster.width} × ${raster.height} → ${raster.width * scale} × ${raster.height * scale}. ${t('The picture keeps its size on the canvas and gains detail. For a larger file, choose {scale}x under “Size” when you export.').replace('{scale}', String(scale))}`
          : raster.width * raster.height > AI_MAX_PIXELS ? t('AI Upscale works up to 13 megapixels. This picture is larger.')
            : t('The result would be too large. Choose a smaller scale.') : t('Select a pixel layer first.')}</p>
      {slow ? <p className={styles.warning} data-testid="upscale-slow">{t('Upscaling a picture this size can take hours. You can cancel at any time.')}</p> : null}
      {model.phase === 'downloading' ? <ModelProgress controller={controller} id={id} testId="upscale-model-progress" /> : null}
      {state.phase === 'running' ? <p role="status" data-testid="upscale-status">{stageText(t, state.stage, state.progress)}{state.remaining && ` · ${state.remaining}`}</p> : null}
      {model.error || state.error ? <span className={styles.panelError} role="alert">{model.error ?? state.error}</span> : null}
      <div className={styles.dialogButtons}>
        <button type="button" className={styles.pill} onClick={cancel}>{t('Cancel')}</button>
        <button type="button" className={`${styles.pill} ${styles.pillPrimary}`} data-testid="upscale-run" disabled={!valid || state.phase === 'running' || model.phase === 'checking' || model.phase === 'downloading'}
          onClick={() => void run()}>{model.phase === 'ready' ? t('Upscale') : `${t('Download and Upscale')} (${megabytes(GENAI_MODELS[id].byteLength)})`}</button>
      </div>
    </div>
  );
}

function ModelProgress({ controller, id, testId }: { controller: EditorController; id: GenAiModelId; testId: string }) {
  const state = modelState(controller, id), total = GENAI_MODELS[id].byteLength, t = controller.t;
  return <span role="status" data-testid={testId}>
    <progress max={total} value={state.loaded} aria-label={t('Downloading the model…')} />
    <span className={styles.secondary}>{megabytes(state.loaded)} / {megabytes(total)}</span>
  </span>;
}

function stageText(t: EditorController['t'], stage: GenAiStage | null, progress: number): string {
  const label = stage === 'loading-model' ? t('Loading the model…') : stage === 'assembling' ? t('Blending tiles…') : t('Running local AI…');
  return `${label}${progress > 0 && progress < 1 ? ` ${Math.round(progress * 100)} %` : ''}`;
}
function megabytes(bytes: number): string { return `${Math.round(bytes / 1_048_576)} MB`; }

/** Measurement hook: values are produced by the worker clock and contain no user data or telemetry. */
export function genAiTiming(session: EditorSession) {
  const { backend, inferenceMs } = upscaleState(session);
  return { upscale: { backend, inferenceMs } };
}

export function installGenAi(controller: EditorController): void {
  if (!profileHasFeature(controller.profile, 'local-generative-fill', controller.capabilities)
    && !profileHasFeature(controller.profile, 'upscale', controller.capabilities)) return;
  controller.dialogs.contentFill = (close) => <RemovePanel controller={controller} close={close} />;
  controller.dialogs.upscale = (close) => <UpscalePanel controller={controller} close={close} />;
  if (profileHasFeature(controller.profile, 'local-generative-fill', controller.capabilities)) {
    controller.features.contentAwareFill = {
      enabled: () => canContentAwareFill(controller.session),
      run: () => {
        const session = controller.session;
        if (beginRemove(controller)) controller.showDialog({ kind: 'custom', name: 'contentFill', onDismiss: () => { cancelContentAwareFill(session); } });
      },
    };
  }
  if (profileHasFeature(controller.profile, 'upscale', controller.capabilities)) {
    controller.features.upscale = { enabled: () => !!controller.session.activeLayer?.raster && controller.workspace.canSwitch,
      run: () => { const state = upscaleState(controller.session); controller.showDialog({ kind: 'custom', name: 'upscale', onDismiss: () => state.abort?.abort() }); } };
  }
}
