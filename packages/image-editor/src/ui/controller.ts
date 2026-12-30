/**
 * Glue between the host page, the project workspace, the renderer and the React views.
 * Holds no document state of its own: documents live in the core sessions.
 */

import type { HostAdapter, LayerId, ProjectManifestV1 } from '../../contracts';
import type { EditorAgentsV2, EditorAppearanceV2, EditorHandleV2, EditorLegalV2, EditorSampleV2, ProjectManifestV2 } from '../../contracts-v2';
import { documentLimits, type CanvasDocument, type DocumentLimits, type Layer } from '../core/document';
import type { LayerEffect } from '../core/model/types';
import { Raster, alphaBounds, cropRaster } from '../core/raster';
import { folderImages } from './dropFiles';
import type { EditorSession, NewCanvasOptions, RasterCommandKind, SessionServices, Tool } from '../core/session';
import type { ReactNode } from 'react';
import { setShortcutLocale, type FeatureRegistry, type MenuEntry } from './menus';
import type { IconName } from './icons';
import type { CanvasView } from './canvas/CanvasView';
import type { Modifiers, ToolContext, ToolHandler } from './canvas/tools';
import { rectUnion, type Point, type Rect } from '../core/geometry';
import { LayerClipboard, targetsLayers } from '../core/layerClipboard';
import { pixelClipboard, sameClipboardPixels, type ClipboardHooks, type PixelClipboardEntry } from '../core/clipboard';
import { failureMessage, ImportQueue } from '../core/importQueue';
import { imageCopyReason, MAY_BE_ANIMATED, RASTER_FILE, RAW_FILE } from './projectFiles';
import { OpenProjects, type ProjectFile } from './openProjects';
import { ProjectWorkspace, type ProjectTab } from '../core/workspace';
import {
  buildManifest, buildManifestV2, readArchive, reopenLosses, verifyProjectSave, writeArchiveStreaming, ProjectError, type VerifiedProject,
} from '../io/project';
import { readCompPackage, readCompZip, writeCompZip } from '../io/compPackage';
import { unzipSync } from 'fflate';
import { isWebKitGtk, localAiMemoryBytes } from '../platform/runtimeMemory';
import { isQuotaError, RecoveryStore } from '../platform/recovery';
import { decodeImageFile, fileBaseName, ImageImportError } from '../io/imageImport';
import { decodeImageAssetInBackground, decodeImageFileInBackground } from '../workers/imageDecodeClient';
import { DEFAULT_JPEG, type JpegOptions } from '../io/export';
import {
  planExport, type ExportFile, type ExportFormat, type ExportPlanItem, type ExportRenderer, type ExportRequest, type ExportRunOptions,
} from '../io/exportPlan';
import type { ExportSizeEstimate } from '../io/exportPipeline';
import { zipSync } from 'fflate';
import { installPsdColorTransfer, type PsdReadResult, type PsdWriteNotice } from '../io/psd';
import { uuid } from '../core/ids';
import type { GpuCompositor } from '../render/gpuCompositor';
import { capabilitiesOf, namedImageFile, type ImageFile, type FileSaveTarget, type HostCapabilityMap, type HostFileReference } from '../platform/hosts';
import { profileFor, profileHasFeature, type EditorProfile } from '../app/profiles';
import { buildCmykLut, bundledCmykProfile, type CmykProfile, type ProofOptions } from '../core/color/cmyk';
import type { FileTargetHost } from '../platform/browserHost';
import { LITE_TILE_BUDGET, PRO_TILE_BUDGET, type ScratchHostCapability } from '../platform/scratchHost';
import { RasterResidency, TileCache } from '../core/storage';
import { waitForBrushStroke } from '../core/brush';
import { translator, type Locale } from './i18n';
import { DialogQueue } from './dialogQueue';
import { createUiStore, type Dialog, type UiStore } from './store';
import { describeError, isCancellation } from './errors';
import type { RawDecodeOptions } from '../io/dng';

export interface ColorPickRequest {
  readonly title: string;
  readonly initial: { red: number; green: number; blue: number };
  /** Live preview while the picker is open (optional). */
  preview?(color: { red: number; green: number; blue: number }): void;
  commit(color: { red: number; green: number; blue: number }): void;
  cancel?(): void;
}

/** Layer styles (drop shadow, stroke, glow, overlays), provided by the layer-styles module. */
export interface LayerStyleCommands {
  /** Opens the Layer Style dialog on a layer: on an effect kind (added with defaults when absent), an effect index, or the first effect. */
  open(layerId: string, target?: LayerEffect['kind'] | number): void;
  /** Whether the layer can carry a style (pixel, shape, text and embedded layers; not folders or adjustment layers). */
  styleable(layerId: string): boolean;
  /** The effect's name in the UI language. */
  label(kind: LayerEffect['kind']): string;
  /** Effect kinds in Photoshop's list order (top of the stack first). */
  readonly kinds: readonly LayerEffect['kind'][];
  /** The Layer Style submenu for a layer: the effects, then Copy, Paste and Clear Layer Style. */
  menu(layerId: string): MenuEntry[];
}

export interface SecondaryDrag {
  move(dx: number, modifiers: { shift: boolean }): void;
  end(): void;
}

export interface CanvasHost {
  readonly gpu: GpuCompositor | null;
  redraw(): void;
  /** Straight-alpha pixels of a document region composited like the canvas. */
  readRegion(document: CanvasDocument, x: number, y: number, width: number, height: number): Uint8Array;
  /** Export rendering at any scale (`ExportRenderer`); optional for hosts that only read regions. */
  readView?(document: CanvasDocument, width: number, height: number, viewToDoc: import('../core/geometry').Affine, scale: number): Uint8Array;
  readViewFloat?(document: CanvasDocument, width: number, height: number, viewToDoc: import('../core/geometry').Affine, scale: number): Float32Array | null;
}

/** Whether a ZIP holds a macOS Compositor package rather than this port's archive (listing names only). */
function isCompZip(bytes: Uint8Array): boolean {
  const names: string[] = [];
  try { unzipSync(bytes, { filter: (file) => { names.push(file.name); return false; } }); } catch { return false; }
  if (names.some((n) => /(^|\/)[^/]+\.comp\//i.test(n))) return true;
  if (!names.includes('manifest.json')) return false;
  try {
    const manifest = unzipSync(bytes, { filter: (file) => file.name === 'manifest.json' })['manifest.json'];
    return !!manifest && (JSON.parse(new TextDecoder().decode(manifest)) as { format?: string }).format === 'com.compositor.project';
  } catch { return false; }
}

// In WebKitGTK, compressing a small PNG first slows down the streaming deflater
// for the layers. Even stored, the thumbnail fits the archive preview limit.
const previewLevel = () => isWebKitGtk(globalThis.navigator?.userAgent ?? '') ? 0 : 1;

const partialProjects = new WeakSet<EditorSession>();
const copyRequired = new WeakMap<EditorSession, { sourceName: string; reason: string }>();

function technicalErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : String(error ?? fallback);
}

export class EditorController {
  readonly workspace: ProjectWorkspace;
  readonly host: HostAdapter;
  readonly capabilities: HostCapabilityMap;
  readonly profile: EditorProfile;
  readonly t: (text: string) => string;
  readonly locale: Locale;
  readonly ui: UiStore = createUiStore();
  /**
   * The mount option's theme; a host page's `html[data-theme="light|dark"]` overrides it live (EditorRoot watches the
   * attribute), so an embedding app switches the editor with its own theme switch.
   */
  get theme(): 'dark' | 'light' { return this.ui.getState().theme; }
  /** The host's sample image (mount option `sample`); the start screen offers it when set. */
  sample: EditorSampleV2 | null = null;
  /** berg:work's enterprise request and legal pages (MountEditorOptionsV2.legal); null in Fernwork's Image Pro. */
  legal: EditorLegalV2 | null = null;
  /** berg:work desktop: the brand line (MountEditorOptionsV2.brand); null on the web, which has it in the title bar, and in Fernwork. */
  brand: (() => ReactNode) | null = null;
  /** berg:work desktop: Help › Connect AI assistant (MountEditorOptionsV2.agents); null elsewhere. */
  agents: EditorAgentsV2 | null = null;
  /** berg:work desktop: View › Appearance (MountEditorOptionsV2.appearance); null elsewhere. */
  appearance: EditorAppearanceV2 | null = null;
  /** Installed by the RAW UI module; null means the user cancelled RAW files in this import batch. */
  requestRawImportOptions: ((files: readonly ImageFile[], owner?: ProjectTab | null) => Promise<RawDecodeOptions | null>) | null = null;
  private readonly imports: ImportQueue;
  canvas: CanvasHost | null = null;
  /** The mounted canvas view (tools, overlay painters, touch toggles). */
  canvasView: CanvasView | null = null;
  private canvasWaiters: (() => void)[] = [];
  /** Commands provided by feature modules (selection, brushes, adjustments…), keyed by menu command. */
  features: FeatureRegistry;
  /** Tools with a working canvas handler; the rest are shown disabled. */
  availableTools = new Set<Tool>(['move', 'hand', 'zoom', 'idle']);
  /** Startup registry hook: fetches a lazy tool module before selecting it. */
  loadFeatureForTool: ((tool: Tool) => Promise<void>) | null = null;
  /** Fetches the owner of a feature-only key before dispatching it; null means the key has no lazy owner. */
  loadFeatureForKey: ((key: string) => Promise<void> | null) | null = null;
  /** Loads every remaining lazy feature module now (menus list their commands and submenus only once loaded). */
  loadAllFeatures: (() => Promise<void>) | null = null;
  /** Set by the lazy Type tool so commands can finish its transaction before checking availability. */
  textEditor?: { readonly editing: { session: EditorSession } | null; commit(): void };
  contextBars: Partial<Record<Tool, (session: EditorSession) => ReactNode>> = {};
  statusHints: Partial<Record<Tool, (session: EditorSession) => string>> = {};
  toolIcon: ((tool: Tool) => IconName | null) | null = null;
  openColorPicker: ((background: boolean) => void) | null = null;

  /** The palette is usable from the first frame, even before the painting module is installed. */
  async showPalettePicker(background: boolean): Promise<void> {
    const session = this.session;
    if (!this.openColorPicker) {
      try { await this.loadFeatureForTool?.('brush'); }
      catch { return; } // The feature loader reports import failures.
    }
    if (!this.disposed && this.session === session) this.openColorPicker?.(background);
  }
  /** Opens the app's color picker panel for any color (palette, Gradient Map ends…), provided by the painting module. */
  pickColor: ((request: ColorPickRequest) => void) | null = null;
  /** Closes the color picker panel without calling back (its owner finished meanwhile). */
  closeColorPicker: (() => void) | null = null;
  /** Escape outside the panel: cancels an open color picker, which lies in front of everything else. False when none is open. */
  cancelColorPicker: (() => boolean) | null = null;
  /** Layer Style dialog and commands, provided by the layer-styles module. */
  layerStyles: LayerStyleCommands | null = null;
  /** Called once the canvas view exists, so modules can register tools and overlay painters. */
  canvasSetups: ((view: CanvasView) => void)[] = [];
  /** Extra dialogs by kind (Canvas Size, Image Size, adjustment panels…). */
  dialogs: Record<string, (close: () => void) => ReactNode> = {};
  readonly dialogQueue: DialogQueue;
  /** Module key handlers; return true when the key was handled. */
  keyHandlers: ((event: KeyboardEvent) => boolean)[] = [];
  /** Non-modal panels drawn over the canvas (adjustment and filter panels). */
  panels: (() => ReactNode)[] = [];
  /** Canvas input taken over by an open panel (eyedroppers), ahead of the current tool. */
  canvasInterceptors: ((session: EditorSession, modifiers: Modifiers, point: Point | null) => ToolHandler | null)[] = [];
  /** Secondary-button (right) drags on the canvas, e.g. resizing the brush; the first that accepts the press owns it. */
  secondaryDrags: ((session: EditorSession) => SecondaryDrag | null)[] = [];
  /** Number keys for tools with their own opacity (brushes, gradient); true when handled. */
  opacityKey: ((digit: number) => boolean) | null = null;
  clipboardImageSize: (() => Promise<{ width: number; height: number } | null>) | null = null;
  /** Extra thumbnails after a layer row's mask (vector masks), provided by feature modules. */
  layerThumbs: ((session: EditorSession, layer: import('../core/document').Layer) => ReactNode)[] = [];
  /** Rows under a layer's row (live filters), after its effect rows, provided by feature modules. */
  layerSubRows: ((session: EditorSession, entry: import('../core/document').HierarchyEntry) => ReactNode)[] = [];
  /** Extra layer context-menu entries (Apply Smart Filters…), provided by feature modules. */
  layerMenuItems: ((session: EditorSession, layerId: string) => MenuEntry[])[] = [];
  /** Layer › Apply Recipe entries (the saved recipes), provided by the batch/recipes module. */
  recipeMenu: (() => MenuEntry[]) | null = null;
  /** Layer › New Adjustment Layer entries, when a module lists more kinds than the legacy six. */
  adjustmentLayerItems: ((withEllipsis: boolean) => MenuEntry[]) | null = null;
  /** Lazily loaded renderers (text) that must finish shaping before pixels are read for export or merges. */
  renderPreparers: ((session: EditorSession) => Promise<void>)[] = [];
  /** Feature-owned documents (for example Edit Contents tabs) can consume Save without writing a top-level file. */
  saveInterceptors: ((session: EditorSession, saveAs: boolean) => Promise<boolean>)[] = [];
  /** Extra tabs of the side panel after Layers and History (the Colour panel), provided by feature modules. */
  sidePanels: { readonly id: string; readonly label: string; render(): ReactNode }[] = [];
  /** Extra rows inside the colour picker (recent colours, swatches, screen eyedropper), provided by the colour module. */
  colorPickerExtras: ((color: { red: number; green: number; blue: number }, set: (color: { red: number; green: number; blue: number }) => void) => ReactNode) | null = null;
  /** Optional embedded-content drop bridge. Alt-drop places instead of opening/importing. */
  placeContentFiles: ((files: readonly File[], point: Point | null) => Promise<readonly string[]>) | null = null;
  private async prepareRender(): Promise<void> { for (const prepare of this.renderPreparers) await prepare(this.session); }

  /** Tool keys: some keys also switch a tool's mode (E erases, Shift-U switches shapes). */
  selectToolByKey(tool: Tool, key: string, shift: boolean): void {
    const special = this.toolKeyHandlers[key];
    if (special) { special(shift); return; }
    this.session.selectTool(tool);
  }
  /** Settles once the tool chosen last is there; null while none is being loaded. The canvas holds a press until then. */
  toolLoading: Promise<void> | null = null;
  private toolRequests = 0;
  activateTool(tool: Tool, key = '', shift = false): Promise<void> {
    const request = ++this.toolRequests;
    this.toolLoading = (async () => {
      try {
        await this.loadFeatureForTool?.(tool);
        // Key handlers (Shift-V, E, Shift-U…) are registered by feature modules that may still be warming up.
        if (key && !this.toolKeyHandlers[key]) await this.loadAllFeatures?.();
        // Another tool chosen meanwhile wins, even when it was there first.
        if (this.toolRequests === request) this.selectToolByKey(tool, key, shift);
      } catch { /* reported by the loader; the previous tool stays */ }
      if (this.toolRequests === request) this.toolLoading = null;
    })();
    return this.toolLoading;
  }
  toolKeyHandlers: Record<string, (shift: boolean) => void> = {};

  /** Moving selected pixels (Cmd-drag, Cmd-arrows), provided by the selection engine. */
  pixelMove: {
    begin(session: EditorSession, duplicate: boolean): boolean;
    move(session: EditorSession, dx: number, dy: number): void;
    finish(session: EditorSession): void;
    cancel(session: EditorSession): void;
    nudge(session: EditorSession, dx: number, dy: number): void;
  } | null = null;
  /** Object Selection options in the selection header, provided by the object-selection module. */
  objectSelectControls: ((session: EditorSession) => ReactNode) | null = null;
  /** Whether a module draws the selection itself right now (Quick Mask, Refine Edge), so the ants stay hidden. */
  selectionOverlayHidden: ((session: EditorSession) => boolean)[] = [];
  /** Magic Wand options in the selection header, provided by the wand module. */
  wandControls: ((session: EditorSession) => ReactNode) | null = null;
  /** While the Color Picker is open, the Eyedropper samples into it. */
  colorPickerTarget: { get(): { red: number; green: number; blue: number }; set(color: { red: number; green: number; blue: number }): void } | null = null;
  /** Touch alternative for Option-click: the next canvas tap sets the Clone Stamp source. */
  cloneSourceArmed = false;
  lastOpacityDigit: { digit: number; time: number } | null = null;
  /** Spot Healing options in the brush header, provided by the healing module. */
  spotHealingControls: ((session: EditorSession) => ReactNode) | null = null;
  /** Handles a DOM paste event (⌘V); true when it pasted. */
  private assignedPasteEvent: ((event: ClipboardEvent) => boolean) | null = null;
  get pasteEvent(): ((event: ClipboardEvent) => boolean) | null {
    // Files must be captured during the paste event, even before the selection module registers.
    return this.dispatchPasteEvent;
  }
  set pasteEvent(value: ((event: ClipboardEvent) => boolean) | null) { this.assignedPasteEvent = value; }
  /** Mirrors the selection for Flip Canvas. */
  mirrorSelection: ((document: CanvasDocument, horizontally: boolean) => CanvasDocument['selection']) | null = null;
  /** System clipboard bridges for copied pixels (platform work). */
  clipboardHooks: ClipboardHooks = {};
  readonly layerClipboard: LayerClipboard;

  /** A rename requested from a menu; the row picks it up and starts editing. */
  renamingLayerId: string | null = null;
  /** Provided by the selection module: mask from the selection, and Cmd-click thumbnail loading. */
  maskFromSelection: ((revealing: boolean) => void) | null = null;
  loadSelection: ((layerId: string, mask: boolean, event: { shiftKey: boolean; altKey: boolean }) => void) | null = null;

  /** Add Mask (LayerMaskMenu): with a selection, the selection-shaped mask; otherwise a solid one. */
  addMask(revealing: boolean): void {
    if (this.session.selection && this.maskFromSelection) this.maskFromSelection(revealing);
    else this.session.addLayerMask(revealing);
  }
  /** JPEG defaults for `EditorHandle.exportImage`; the Export As dialog keeps its own settings per document. */
  jpegOptions: JpegOptions = { ...DEFAULT_JPEG, quality: storedQuality() };
  readonly residency: RasterResidency | null;
  readonly tileBudgetBytes: number;
  readonly gpuTextureBudgetBytes: number;
  readonly gpuTextureChunkSize: number | undefined;
  readonly limits: DocumentLimits;
  /** Pixels the canvas asked for, loaded in one go so that a layer and its mask are in memory together (null: all tiles). */
  private wantedPixels = new Map<Raster, Rect | null>();
  private loadingPixels: ReadonlyMap<Raster, Rect | null> | null = null;
  private wantedForFrame = false;
  private pixelLoadScheduled = false;
  private unreadableRasters = new WeakSet<Raster>();
  /** Loads since the last complete frame. Three without one end the attempts, so the canvas never draws in circles. */
  private frameLoads = 0;
  private frameGivenUp = false;
  private suppressCompositorHydration = 0;
  private pendingResolutionCount = 0;
  private resolutionWaiters: (() => void)[] = [];
  private pendingContentResolutionCount = 0;
  private contentResolutionWaiters: (() => void)[] = [];
  private readonly saveWithoutCompositorBarrier: boolean;
  private readonly projects: OpenProjects;

  constructor(host: HostAdapter, locale: Locale, theme: 'dark' | 'light',
    profile: EditorProfile = profileFor((host as HostAdapter & Partial<ScratchHostCapability> & { defaultProfile?: 'lite' | 'pro' }).defaultProfile
      ?? (host as HostAdapter & Partial<ScratchHostCapability>).editorProfile ?? 'lite')) {
    this.host = host;
    this.recoveryStartup = new Promise((resolve) => { this.finishRecoveryStartup = resolve; });
    this.capabilities = capabilitiesOf(host);
    this.layerClipboard = new LayerClipboard(this.capabilities.clipboard?.changeCount);
    this.profile = profile;
    this.locale = locale;
    this.ui.setState({ theme });
    this.t = translator(locale);
    setShortcutLocale(locale);
    const scratch = host as HostAdapter & Partial<ScratchHostCapability>;
    this.limits = documentLimits(profile.id);
    this.tileBudgetBytes = scratch.tileBudgetBytes ?? (profile.id === 'pro' ? PRO_TILE_BUDGET : LITE_TILE_BUDGET);
    this.gpuTextureBudgetBytes = scratch.gpuTextureBudgetBytes ?? Math.min(1024 * 1024 * 1024, Math.floor(this.tileBudgetBytes / 4));
    this.gpuTextureChunkSize = scratch.gpuTextureChunkSize;
    this.saveWithoutCompositorBarrier = scratch.saveWithoutCompositorBarrier ?? false;
    this.residency = scratch.scratchHost ? new RasterResidency(new TileCache(scratch.scratchHost, this.tileBudgetBytes)) : null;
    this.features = this.hydratingFeatureRegistry();
    this.canvasSetups.push((view) => this.installHydratingTools(view));
    this.imports = new ImportQueue((bytes, remainingPixels) => this.decodeImage(bytes, remainingPixels));
    const services: SessionServices = {
      flatten: async (document) => this.flatten(document),
      label: (text) => this.t(text),
      bakeLiveMask: async (document, targetId) => this.bakeLiveMask(document, targetId),
      confirmLiveMaskDeletion: async (count) => (await this.confirm(
        this.t(count === 1 ? 'This layer supplies a live mask' : 'These layers supply live masks'),
        this.t('Bake keeps the current masked appearance in the dependent layers’ pixels. Remove Links reveals their pixels. You can undo either choice.'),
        [{ label: this.t('Bake and Delete'), value: 'bake', role: 'default' }, { label: this.t('Cancel'), value: 'cancel', role: 'cancel' },
          { label: this.t('Remove Links and Delete'), value: 'unlink' }])) as 'bake' | 'unlink' | 'cancel',
      ...(this.residency ? { residency: this.residency } : {}),
      limits: this.limits,
    };
    this.workspace = new ProjectWorkspace(services);
    this.dialogQueue = new DialogQueue(this.ui, this.workspace);
    this.projects = new OpenProjects(this.workspace, this.capabilities.files);
    (host as HostAdapter & { controllerReady?(controller: EditorController): void }).controllerReady?.(this);
  }

  /** Uses optional capabilities carried by the mount host without widening contracts.ts. */
  decodeImage(bytes: Uint8Array, remainingPixels: number, raw?: RawDecodeOptions) {
    return decodeImageFileInBackground(bytes, remainingPixels,
      { host: this.capabilities.codecs, maxSide: this.limits.maxSide, raw });
  }

  get session(): EditorSession { return this.workspace.current.session; }

  attachCanvas(canvas: CanvasHost | null): void {
    this.canvas = canvas;
    if (canvas) {
      canvas.gpu?.configureResidency({ textureByteBudget: this.gpuTextureBudgetBytes,
        ...(this.gpuTextureChunkSize === undefined ? {} : { textureChunkSize: this.gpuTextureChunkSize }),
        requestHydration: (raster, rect) => this.requestCanvasPixels([[raster, rect ?? null]], false),
        requestPixels: (rasters) => this.requestCanvasPixels(rasters.map((raster) => [raster, null]), true) });
      for (const waiter of this.canvasWaiters.splice(0)) waiter();
    }
  }

  private commandKind(command: string): RasterCommandKind {
    if (command === 'copyMerged') return 'clipboardMerged';
    if (command === 'copy' || command === 'cut' || command === 'paste' || command === 'layerViaCopy') return 'clipboard';
    if (command.startsWith('fill') || command === 'clearSelection') return 'fill';
    if (['gaussianBlur', 'motionBlur', 'noise', 'lensCorrection', 'removeBackground', 'contentAwareFill', 'vignette', 'bloom',
      'tonalContrast', 'progressiveBlur', 'rgbSplit', 'lastFilter'].includes(command)) return 'filter';
    if (['levels', 'curves', 'hueSaturation', 'exposure', 'gradientMap', 'grain', 'invert', 'editAdjustment'].includes(command)) return 'adjustment';
    if (command === 'transformCommand') return 'transform';
    return 'fill';
  }

  /** All menu feature modules pass through this one async hydration boundary. */
  private hydratingFeatureRegistry(): FeatureRegistry {
    const target: FeatureRegistry = {};
    return new Proxy(target, {
      set: (registry, property, value: FeatureRegistry[string]) => {
        if (typeof property !== 'string' || !value) return Reflect.set(registry, property, value);
        const original = value;
        return Reflect.set(registry, property, { ...original, run: () => {
          // Copying immutable layers needs no tiles. Capture the selection before a
          // deferred tile load could let another tab become the copy or cut target.
          const local = ((property === 'copy' || property === 'cut') && targetsLayers(this.session))
            || (property === 'paste' && this.layerClipboard.available);
          const work = local ? Promise.resolve(original.run()) : this.session.runHydrated(this.commandKind(property), () => original.run());
          void this.trackResolution(work)
            .catch((error) => this.reportError('hydrate-failed', error));
        } });
      },
    });
  }

  private installHydratingTools(view: CanvasView): void {
    const target = view.tools;
    const wrappers = new WeakMap<ToolHandler, ToolHandler>();
    view.tools = new Proxy(target, {
      get: (registry, property, receiver) => {
        const handler = Reflect.get(registry, property, receiver) as ToolHandler | undefined;
        if (!handler || property === 'hand' || property === 'zoom' || property === 'idle') return handler;
        let wrapped = wrappers.get(handler);
        if (!wrapped) {
          // These tools can sample every visible layer, not only the selected ones.
          const kind = property === 'move' ? 'transform' : property === 'eyedropper' || property === 'cloneStamp' ? 'adjustment' : 'brush';
          wrapped = this.hydratingTool(handler, kind);
          wrappers.set(handler, wrapped);
        }
        return wrapped;
      },
    });
  }

  get isFullyResolved(): boolean { return this.pendingResolutionCount === 0; }
  whenFullyResolved(): Promise<void> {
    return this.isFullyResolved ? Promise.resolve() : new Promise((resolve) => this.resolutionWaiters.push(resolve));
  }
  private whenContentResolved(): Promise<void> {
    return this.pendingContentResolutionCount === 0 ? Promise.resolve()
      : new Promise((resolve) => this.contentResolutionWaiters.push(resolve));
  }
  private trackResolution<T>(work: Promise<T>, content = true): Promise<T> {
    this.pendingResolutionCount++;
    if (content) this.pendingContentResolutionCount++;
    return work.finally(() => {
      this.pendingResolutionCount--;
      if (!this.pendingResolutionCount) for (const resolve of this.resolutionWaiters.splice(0)) resolve();
      if (content) {
        this.pendingContentResolutionCount--;
        if (!this.pendingContentResolutionCount) for (const resolve of this.contentResolutionWaiters.splice(0)) resolve();
      }
    });
  }

  /** Pointer samples hydrate and pin only their growing dab/kernel tile regions. */
  private hydratingTool(handler: ToolHandler, kind: RasterCommandKind): ToolHandler {
    let chain = Promise.resolve();
    let pendingDispatches = 0;
    let leases: { release(): void }[] = [];
    let failed = false;
    let previousBounds: import('../core/geometry').Rect | null = null;
    const release = () => { for (const lease of leases.splice(0)) lease.release(); };
    const enqueue = (context: ToolContext, action: () => void | Promise<void>) => {
      if (failed) return;
      const dab = handler.hydrationBounds?.(context);
      const rect = dab && previousBounds ? {
        x: Math.min(dab.x, previousBounds.x), y: Math.min(dab.y, previousBounds.y),
        width: Math.max(dab.x + dab.width, previousBounds.x + previousBounds.width) - Math.min(dab.x, previousBounds.x),
        height: Math.max(dab.y + dab.height, previousBounds.y + previousBounds.height) - Math.min(dab.y, previousBounds.y),
      } : dab;
      if (dab) previousBounds = dab;
      const regions: { raster: Raster; rect?: import('../core/geometry').Rect }[] = rect ? context.session.rasterRegionsForCommand(kind, rect)
        : context.session.rastersForCommand(kind).map((raster) => ({ raster }));
      // A frame may have made these pixels visible, but it can release them before the
      // brush worker reads its next batch. Keep a separate lease through the commit.
      const pinBrush = context.session.tool === 'brush' && this.residency && regions.length > 0;
      if (!pendingDispatches && !pinBrush && !regions.some((item) => item.raster.hasSwappedTilesIn(item.rect))) {
        try {
          const result = action();
          if (result) {
            pendingDispatches++;
            chain = this.trackResolution(Promise.resolve(result)).catch((error) => {
              failed = true; release(); this.reportError('hydrate-failed', error);
            }).finally(() => { pendingDispatches--; });
          }
        } catch (error) { failed = true; release(); this.reportError('hydrate-failed', error); }
        return;
      }
      pendingDispatches++;
      const work = chain.then(async () => {
        if (failed) return;
        const lease = rect && this.residency
          ? await this.residency.ensureResidentRegions(regions, pinBrush ? 'interactive' : 'normal')
          : await context.session.services?.residency?.ensureResident(context.session.rastersForCommand(kind));
        if (lease) leases.push(lease);
        await action();
      });
      chain = this.trackResolution(work).catch((error) => {
        failed = true; release(); this.reportError('hydrate-failed', error);
      }).finally(() => { pendingDispatches--; });
    };
    return {
      down: (context: ToolContext) => {
        failed = false; previousBounds = null;
        let busy = false;
        const timer = setTimeout(() => { busy = true; context.session.isProjectBusy = true; context.session.notify('ui'); }, 150);
        enqueue(context, () => {
          clearTimeout(timer);
          if (busy) { context.session.isProjectBusy = false; context.session.notify('ui'); }
          handler.down(context);
        });
        void chain.finally(() => {
          clearTimeout(timer);
          if (busy && failed) { context.session.isProjectBusy = false; context.session.notify('ui'); }
        });
      },
      move: (context) => enqueue(context, () => handler.move(context)),
      up: (context) => enqueue(context, async () => {
        await handler.up(context);
        // Recorded brush work commits after pointer-up. Serializing the next gesture here avoids
        // starting it against the preceding stroke's stale source raster.
        await waitForBrushStroke(context.session);
        release();
      }),
      cancel: (session) => {
        failed = true;
        void chain.finally(() => { handler.cancel(session); release(); });
      },
      ...(handler.hydrationBounds ? { hydrationBounds: (context: ToolContext) => handler.hydrationBounds!(context) } : {}),
      ...(handler.hover ? { hover: (context: ToolContext) => handler.hover!(context) } : {}),
      ...(handler.overlayOnly ? { overlayOnly: (session: EditorSession) => handler.overlayOnly!(session) } : {}),
      ...(handler.autoscrolls ? { autoscrolls: (session: EditorSession) => handler.autoscrolls!(session) } : {}),
    };
  }

  /** `needed`: the frame on screen is incomplete without these pixels. */
  private requestCanvasPixels(regions: readonly (readonly [Raster, Rect | null])[], needed: boolean): void {
    if (!this.residency) return;
    if (needed && (this.frameLoads >= 3 || regions.some(([raster]) => this.unreadableRasters.has(raster)))) {
      this.giveUpFrame();
      return;
    }
    const wanted = regions.filter(([raster]) => !this.unreadableRasters.has(raster));
    if (wanted.every(([raster, rect]) => covers(this.loadingPixels?.get(raster), rect))) return;
    for (const [raster, rect] of wanted) {
      const before = this.wantedPixels.get(raster);
      this.wantedPixels.set(raster, before === undefined ? rect : before && rect ? rectUnion(before, rect) : null);
    }
    this.wantedForFrame ||= needed;
    if (this.pixelLoadScheduled) return;
    this.pixelLoadScheduled = true;
    // Everything one frame asks for arrives before this runs.
    queueMicrotask(() => { this.pixelLoadScheduled = false; void this.loadCanvasPixels(); });
  }

  private async loadCanvasPixels(): Promise<void> {
    if (!this.residency || this.loadingPixels || !this.wantedPixels.size || this.suppressCompositorHydration) return;
    const batch = this.wantedPixels, needed = this.wantedForFrame;
    this.wantedPixels = new Map(); this.wantedForFrame = false; this.loadingPixels = batch;
    const leases = await this.trackResolution(this.loadRegions(batch), false);
    this.loadingPixels = null;
    if (needed) this.frameLoads++;
    this.canvas?.redraw();
    // The redraw comes first, then the memory may be used for something else.
    const release = () => { for (const lease of leases) lease.release(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(release));
    else setTimeout(release, 32);
    void this.loadCanvasPixels();
  }

  /** One unreadable tile must not keep the other layers from loading, so a failed batch is read layer by layer. */
  private async loadRegions(batch: ReadonlyMap<Raster, Rect | null>): Promise<{ release(): void }[]> {
    const regions = [...batch].map(([raster, rect]) => ({ raster, ...(rect ? { rect } : {}) }));
    try { return [await this.residency!.ensureResidentRegions(regions)]; } catch { /* read one by one below */ }
    const leases: { release(): void }[] = [];
    for (const region of regions) {
      try { leases.push(await this.residency!.ensureResidentRegions([region])); } catch (error) {
        this.unreadableRasters.add(region.raster);
        this.host.reportError({ code: 'hydrate-failed', message: technicalErrorMessage(error, 'Raster hydration failed.') });
      }
    }
    return leases;
  }

  private resumeCanvasPixels(): void {
    this.suppressCompositorHydration--;
    void this.loadCanvasPixels();
  }

  /** The canvas drew every layer, style and filter. */
  canvasFrameComplete(): void { this.frameLoads = 0; this.frameGivenUp = false; }

  /** The canvas shows another project: its attempts count on their own, and unreadable pixels get another try. */
  canvasProjectChanged(): void { this.canvasFrameComplete(); this.unreadableRasters = new WeakSet(); }

  /** A frame could not be drawn at all: loads everything the canvas may read and draws again, at most three times. */
  canvasFrameFailed(error: unknown): void {
    if (this.frameGivenUp) return;
    const rasters = this.residency && this.frameLoads < 3 ? this.session.rastersForCommand('export') : [];
    if (rasters.length) this.requestCanvasPixels(rasters.map((raster) => [raster, null]), true);
    else this.giveUpFrame(error);
  }

  private giveUpFrame(error?: unknown): void {
    if (this.frameGivenUp) return;
    this.frameGivenUp = true;
    this.host.reportError({ code: 'canvas-incomplete', message: technicalErrorMessage(error, 'The canvas could not be drawn completely.') });
    this.alert(this.t('Canvas incomplete'),
      this.t('The canvas could not be drawn completely. Your project is still open. Save a copy and open it again.'));
  }

  private async readyCanvas(): Promise<CanvasHost> {
    if (this.canvas) return this.canvas;
    await new Promise<void>((resolve) => this.canvasWaiters.push(resolve));
    return this.canvas!;
  }

  // MARK: Dialogs

  showDialog(dialog: Dialog | null, owner: ProjectTab | null = this.workspace.current): void {
    if (dialog) this.dialogQueue.show(dialog, owner);
    else this.dialogQueue.dismiss(this.ui.getState().dialog);
  }

  // MARK: Floating chrome

  /** Tab (Photoshop): hides or shows the tools, options bar, panels and status bar. */
  toggleChrome(): void { this.ui.setState((state) => ({ chromeHidden: !state.chromeHidden, openMenu: null })); }

  /** Shift+Tab and the top bar's Layers button: the panel stack on the right (the Layers sheet in compact layouts). */
  togglePanels(open?: boolean): void {
    const state = this.ui.getState();
    if (state.compact) { this.ui.setState({ sheet: (open ?? state.sheet !== 'layers') ? 'layers' : null }); return; }
    const next = open ?? (state.chromeHidden ? true : !state.panelsOpen);
    this.ui.setState({ panelsOpen: next, chromeHidden: false });
    try { globalThis.localStorage?.setItem('compositor.panelsOpen', String(next)); } catch { /* storage blocked */ }
  }

  /** Builds and installs the selected output-device LUT without changing document pixels. */
  async setProofSetup(profile: CmykProfile, options: ProofOptions, session: EditorSession = this.session): Promise<void> {
    if (!profileHasFeature(this.profile, 'softproof', this.capabilities)) throw new Error('CMYK soft-proof is a Pro feature.');
    const lut = await buildCmykLut(profile, options);
    session.proofProfile = profile; session.proofOptions = options; session.proofLut = lut;
    session.notify('view');
  }

  async ensureProofSetup(session: EditorSession = this.session): Promise<void> {
    if (session.proofProfile && session.proofLut) return;
    await this.setProofSetup(await bundledCmykProfile('fogra39-approx'), session.proofOptions, session);
  }

  async toggleProofColors(session: EditorSession = this.session): Promise<void> {
    if (!session.document || !profileHasFeature(this.profile, 'softproof', this.capabilities)) return;
    if (!session.proofColors) await this.ensureProofSetup(session);
    session.proofColors = !session.proofColors;
    if (!session.proofColors) session.gamutWarning = false;
    session.notify('view');
  }

  async toggleGamutWarning(session: EditorSession = this.session): Promise<void> {
    if (!session.document || !profileHasFeature(this.profile, 'softproof', this.capabilities)) return;
    await this.ensureProofSetup(session);
    session.proofColors = true; session.gamutWarning = !session.gamutWarning; session.notify('view');
  }
  alert(title: string, message: string): void { this.showDialog({ kind: 'alert', title, message }, null); }

  /** Origin and licences (the MIT notice of the code base this editor grew from belongs here, not in menus or formats). */
  showAbout(): void {
    this.showDialog({ kind: 'about' }, null);
  }
  showLicenses(): void { this.showDialog({ kind: 'licenses' }, null); }
  showEnterprise(): void { if (this.legal) this.showDialog({ kind: 'enterprise' }, null); }
  /** Help › Create bug report (berg:work only): issue text and a link to the issue form; sends nothing. */
  showBugReport(): void { if (this.legal) this.showDialog({ kind: 'bugReport' }, null); }
  /** Help › Connect AI assistant (berg:work desktop only). */
  showConnect(): void { if (this.agents) this.showDialog({ kind: 'connect' }, null); }
  /** Opens a legal page or mail address through the host (berg:work only). */
  openLegal(url: string): void { if (this.legal) void Promise.resolve(this.legal.openUrl(url)).catch(() => window.open(url, '_blank', 'noopener')); }
  confirm(title: string, message: string, buttons: Extract<Dialog, { kind: 'confirm' }>['buttons'],
    owner: ProjectTab | null = this.workspace.current): Promise<string> {
    return new Promise((resolve) => this.showDialog({ kind: 'confirm', title, message, buttons, resolve }, owner));
  }
  reportError(code: string, error: unknown, title = this.t('Something went wrong')): void {
    // Closing a save or open dialog is not an error.
    if (isCancellation(error)) return;
    this.host.reportError({ code, message: error instanceof Error ? error.message : String(error) });
    const { message, details } = describeError(error, this.t, code);
    this.alert(title, details ? `${message}\n\n${this.t('Technical details')}: ${details}` : message);
  }

  // MARK: Rendering services

  private async flatten(document: CanvasDocument): Promise<Raster> {
    const canvas = await this.readyCanvas();
    await this.prepareRender();
    // Merges and selections read layers that are neither selected nor visible to the command that started them.
    const lease = await this.residency?.ensureResident(documentRasters(document));
    try {
      const pixels = canvas.readRegion(document, 0, 0, document.width, document.height);
      return Raster.fromPixels(document.width, document.height, 4, pixels);
    } finally { lease?.release(); }
  }

  /** LiveMaskBaker: the target's own pixels at its own grid with its live coverage baked into alpha. */
  private async bakeLiveMask(document: CanvasDocument, targetId: string): Promise<Raster | null> {
    const target = document.layers.find((l) => l.id === targetId);
    if (!target?.raster || !target.maskSourceId) return null;
    const canvas = await this.readyCanvas();
    if (!canvas.gpu) throw new Error('Baking a live mask needs WebGL 2.');
    const { bakeLiveMaskGpu } = await import('./bake');
    const lease = await this.residency?.ensureResident(documentRasters(document));
    try { return bakeLiveMaskGpu(canvas.gpu, document, targetId); } finally { lease?.release(); }
  }

  // MARK: Projects

  newCanvasTab(width: number, height: number, options: NewCanvasOptions = {}): void {
    const tab = this.workspace.newCanvas() ?? this.workspace.current;
    tab.session.createNewProject(width, height, undefined, options);
  }

  /**
   * Compositor 1.5: an image pasted on the New Canvas screen becomes the canvas. Opens it as its own project, in this
   * tab when it is still empty, else in a new one. True when the clipboard held an image.
   */
  openPastedImage(event: ClipboardEvent): boolean {
    const data = event.clipboardData;
    const file = [...(data?.files ?? [])].find((f) => f.type.startsWith('image/'))
      ?? [...(data?.items ?? [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    if (!file || !this.workspace.canSwitch) return false;
    const tab = this.session.document ? this.workspace.newCanvas() ?? this.workspace.current : this.workspace.current;
    const named = file.name && file.name !== 'image.png' ? file : new File([file], `${this.t('Pasted Image')}.${file.type.split('/')[1] ?? 'png'}`, { type: file.type });
    void this.importFiles([named], tab);
    return true;
  }

  async importFiles(files: readonly ImageFile[], into: ProjectTab = this.workspace.current, point: { x: number; y: number } | null = null,
    importPsdAsLayers = false): Promise<string[]> {
    const owner = this.workspace.tabs.includes(into) ? into : null;
    const psd = files.filter((file) => /\.ps[db]$/i.test(file.name));
    let images = files.filter((file) => !/\.ps[db]$/i.test(file.name));
    const psdIds: string[] = [];
    for (const file of psd) {
      try {
        const { readPsdDocumentInBackground } = await import('../workers/psdClient');
        let imported = await readPsdDocumentInBackground(new Uint8Array(await file.arrayBuffer()), true, this.limits);
        if (importPsdAsLayers && imported.colorTransferReady) {
          imported = { ...imported, document: installPsdColorTransfer(imported.document,
            await imported.colorTransferReady) };
        }
        if (importPsdAsLayers) psdIds.push(...this.importPsdLayers(imported, into, fileBaseName(file.name)));
        else this.openPsd(imported, file.name, into.session.document ? null : into);
      } catch (error) {
        this.reportError('import-failed', error, this.t('Import couldn’t finish'));
      }
    }
    const rawFiles = images.filter((file) => RAW_FILE.test(file.name));
    const rawOptions = rawFiles.length && this.requestRawImportOptions ? await this.requestRawImportOptions(rawFiles, owner) : undefined;
    if (rawOptions === null) images = images.filter((file) => !rawFiles.includes(file));
    const source = !into.session.document && images.length === 1 ? images[0] : undefined;
    const result = await this.imports.enqueue(into.session, images.map((file) => ({
      name: file.name,
      layerName: fileBaseName(file.name),
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })), { point, decoder: (bytes, remaining) => decodeImageFileInBackground(bytes, remaining,
      { host: this.capabilities.codecs, maxSide: this.limits.maxSide, raw: rawOptions ?? undefined }, true) });
    if (source && result.layerIds.length) {
      const bytes = into.session.document?.layers[0]?.raster?.source?.bytes
        ?? (MAY_BE_ANIMATED.test(source.name) ? new Uint8Array(await source.arrayBuffer()) : undefined);
      const reason = imageCopyReason(source.name, bytes);
      if (reason) copyRequired.set(into.session, { sourceName: source.name, reason });
      // The document is named after its picture; browsers call a pasted one just "image.png".
      if (into.session.projectName === null && source.name !== 'image.png') {
        into.session.projectName = fileBaseName(source.name);
        into.session.notify('document');
      }
    }
    const message = failureMessage(result);
    if (message) this.reportError('import-failed', new Error(message), this.t('Import couldn’t finish'));
    return [...psdIds, ...result.layerIds];
  }

  private psdNotices(imported: PsdReadResult): void {
    const notices = imported.unsupported.filter((feature) => feature.impact !== 'editability-only'
      || feature.code === 'compatibility-preview' || feature.code === 'flattened-composite');
    if (!notices.length) return;
    this.host.reportError({ code: 'psd-import-notice', message: notices.map((notice) =>
      `${notice.layerPath ? `${notice.layerPath}: ` : ''}${notice.message}`).join('\n') });
  }

  private psdWriteNotices(notices: readonly PsdWriteNotice[]): void {
    if (!notices.length) return;
    this.host.reportError({ code: 'psd-write-notice', message: notices.map((notice) =>
      `${notice.layerPath ? `${notice.layerPath}: ` : ''}${notice.message}`).join('\n') });
  }

  private openPsd(imported: PsdReadResult, sourceName: string, target: ProjectTab | null): ProjectTab {
    const name = fileBaseName(sourceName);
    const active = [...imported.document.layers].reverse().find((layer) => layer.visible)?.id ?? null;
    const tab = target ?? this.installLoaded(imported.document, active, name);
    if (target) tab.session.installProject(imported.document, active, name);
    // The writer reconstructs the file in RGB. Even an apparently simple RGB PSD may have
    // unrecognised blocks that the reader never exposes, so absence of warnings is insufficient.
    const reason = imported.source.colorMode !== 3 ? 'Saving in RGB would discard the original colour channels.'
      : imported.source.bitsPerChannel !== 8 ? 'The original Photoshop bit depth and channel data may be lost.'
      : 'Some Photoshop layers and file information cannot be preserved when saving.';
    copyRequired.set(tab.session, { sourceName, reason });
    if (imported.colorTransferReady) void this.trackResolution(imported.colorTransferReady.then((result) => {
      const current = tab.session.document;
      if (!current) return;
      const updated = installPsdColorTransfer(current, result);
      if (updated === current) return;
      // Steps made before the tables arrived get them too, or Undo would show other colors and the file would not match its history.
      tab.session.history.mapDocuments((document) => (document === current ? updated : installPsdColorTransfer(document, result)));
      tab.session.replaceDocument(updated);
      tab.session.notify('document');
    }, (error) => this.host.reportError({ code: 'psd-colour-transfer',
      message: error instanceof Error ? error.message : String(error) })));
    this.psdNotices(imported);
    return tab;
  }

  private importPsdLayers(imported: PsdReadResult, into: ProjectTab, name: string): string[] {
    const session = into.session;
    if (!session.document) {
      const active = [...imported.document.layers].reverse().find((layer) => layer.visible)?.id ?? null;
      session.installProject(imported.document, active, name);
      this.psdNotices(imported);
      return active ? [active] : [];
    }
    const rasterPixels = imported.document.layers.reduce((sum, layer) => sum + (layer.raster
      ? layer.raster.width * layer.raster.height : 0), 0);
    if (rasterPixels > session.remainingPixelBudget()) throw new RangeError('The PSD layers exceed this project’s pixel budget.');
    const idMap = new Map(imported.document.layers.map((layer) => [layer.id, uuid()]));
    const resourceMap = new Map((imported.document.resources ?? []).map((resource) => [resource.id, uuid()]));
    const dx = Math.floor((session.document.width - imported.document.width) / 2);
    const dy = Math.floor((session.document.height - imported.document.height) / 2);
    const shift = (layer: Layer): Layer => {
      const adjustment = layer.adjustment?.kind === 'Colour Lookup' ? { ...layer.adjustment,
        parameters: { ...layer.adjustment.parameters,
          resourceId: resourceMap.get(layer.adjustment.parameters.resourceId) ?? layer.adjustment.parameters.resourceId } } : layer.adjustment;
      return { ...layer, id: idMap.get(layer.id)!, parentId: layer.parentId ? idMap.get(layer.parentId) ?? null : null,
        maskSourceId: layer.maskSourceId ? idMap.get(layer.maskSourceId) ?? null : null,
        transform: { ...layer.transform, origin: { x: layer.transform.origin.x + dx, y: layer.transform.origin.y + dy } },
        mask: layer.mask ? { ...layer.mask, placement: layer.mask.placement ? { ...layer.mask.placement,
          origin: { x: layer.mask.placement.origin.x + dx, y: layer.mask.placement.origin.y + dy } } : null } : null,
        ...(adjustment ? { adjustment } : {}) } as Layer;
    };
    const layers = imported.document.layers.map(shift);
    session.beginEdit('Import PSD Layers');
    try {
      session.replaceDocument({ ...session.document, layers: [...session.document.layers, ...layers],
        resources: [...(session.document.resources ?? []), ...(imported.document.resources ?? []).map((resource) => ({
          ...resource, id: resourceMap.get(resource.id)!, bytes: resource.bytes.slice(),
        }))] });
      session.setActiveLayer([...layers].reverse().find((layer) => layer.visible)?.id ?? null);
    } finally { session.endEdit(); }
    this.psdNotices(imported);
    return layers.map((layer) => layer.id);
  }

  /** Browser paste entry point: external decoding shares the same per-session queue as file drops. */
  private readonly dispatchPasteEvent = (event: ClipboardEvent, native?: File | null): boolean => {
    const data = event.clipboardData;
    const file = native ?? [...(data?.files ?? [])].find((candidate) => candidate.type.startsWith('image/'))
      ?? [...(data?.items ?? [])].find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
    const tab = this.workspace.current;
    const internal = pixelClipboard.entry;
    const read = this.capabilities.clipboard?.readImage;
    if (native === undefined && !file && read && event.isTrusted && data && !data.files.length && !data.getData('text/plain')) {
      const document = tab.session.document;
      void read().then(image => {
        if (this.disposed || this.workspace.current !== tab || tab.session.document !== document) return;
        if (image && !document && !this.layerClipboard.available) void this.importFiles([image], tab);
        else this.dispatchPasteEvent(event, image);
      });
      return true;
    }
    if (file && this.layerClipboard.available && this.capabilities.clipboard) {
      // Read the File before the event expires, then compare ownership with the copy.
      void this.layerClipboard.unchanged().then(local => {
        if (this.workspace.current !== tab || this.disposed) return;
        if (local) this.layerClipboard.paste(tab.session);
        else if (!tab.session.document) void this.importFiles([file], tab);
        else void this.importPastedFile(file, tab, internal);
      });
      return true;
    }
    if (!file && internal && tab.session.document && (tab.session.isImporting || tab.session.isProjectBusy)) {
      void pixelClipboard.unchanged(this.capabilities.clipboard?.changeCount).then(local => {
        if (local && !this.disposed && this.workspace.current === tab) void this.importInternalPaste(tab, internal);
      });
      return true;
    }
    if (!file || !tab.session.document
      || !(tab.session.canEditLayers || tab.session.isImporting || tab.session.isProjectBusy)) {
      return this.assignedPasteEvent?.(event) ?? false;
    }
    void this.importPastedFile(file, tab, internal);
    return true;
  };

  private async importInternalPaste(into: ProjectTab, entry: PixelClipboardEntry): Promise<void> {
    await this.imports.enqueue(into.session, [{ name: 'Pasted image', read: async () => new Uint8Array() }], {
      transactionName: 'Paste',
      decoder: async () => entry.raster,
      insert: (session) => session.addPixelLayer(entry.raster, entry.origin, session.nextLayerName(), 'Paste'),
    });
  }

  private async importPastedFile(file: File, into: ProjectTab, internal: PixelClipboardEntry | null): Promise<void> {
    const result = await this.imports.enqueue(into.session, [{
      name: file.name || 'Pasted image',
      read: async () => new Uint8Array(await file.arrayBuffer()),
    }], {
      transactionName: 'Paste',
      insert: (session, raster) => {
        const document = session.document;
        if (!document) return null;
        const usesInternalPixels = internal && sameClipboardPixels(internal.raster, raster);
        if (!usesInternalPixels) { pixelClipboard.clear(); this.layerClipboard.clear(); }
        const pasted = usesInternalPixels ? internal : {
          raster,
          origin: {
            x: Math.floor((document.width - raster.width) / 2),
            y: Math.floor((document.height - raster.height) / 2),
          },
        };
        return session.addPixelLayer(pasted.raster, pasted.origin, session.nextLayerName(), 'Paste');
      },
    });
    const failure = result.failures[0];
    if (failure) this.reportError('paste-failed', failure.error);
  }

  /** File › Import Folder as Layers… (Compositor 1.4.10): every image of a folder, in name order, as layers of this project. */
  async chooseFolderAndImport(): Promise<void> {
    const files = await new Promise<File[]>((resolve) => {
      const input = globalThis.document.createElement('input');
      input.type = 'file';
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
      input.style.display = 'none';
      input.addEventListener('change', () => { resolve([...(input.files ?? [])]); input.remove(); });
      input.addEventListener('cancel', () => { resolve([]); input.remove(); });
      globalThis.document.body.append(input);
      input.click();
    });
    // Only the folder's own images, as a drop does; webkitdirectory also lists subfolders' files.
    const images = folderImages(files.filter((file) => ((file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '').split('/').length <= 2));
    if (!images.length) { if (files.length) this.alert(this.t('Import Folder as Layers'), this.t('This folder holds no images to import.')); return; }
    try { await this.importFiles(images, this.workspace.current); }
    catch (error) { this.reportError('import-failed', error, this.t('Import couldn’t finish')); }
  }

  /** Opens the host's sample image as a document: in this tab when it is still empty, else in a new one. */
  async openSample(): Promise<void> {
    const sample = this.sample;
    if (!sample || !this.workspace.canSwitch) return;
    try {
      const blob = await sample.load();
      const tab = this.session.document ? this.workspace.newCanvas() ?? this.workspace.current : this.workspace.current;
      await this.importFiles([namedImageFile(blob, sample.name)], tab);
    } catch (error) { this.reportError('import-failed', error, this.t('Import couldn’t finish')); }
  }

  async chooseAndImport(): Promise<void> {
    try {
      const files = await this.host.chooseImages();
      if (files.length) await this.importFiles(files, this.workspace.current, null, true);
    } catch (error) { this.reportError('import-failed', error, this.t('Import couldn’t finish')); }
  }

  private hostOpens = 0;
  private deferredFiles: HostFileReference[] | null = null;
  private disposed = false;

  /** A native open may select an existing tab even before it reads the file. Hold the whole request. */
  private deferFileOpens() {
    if (this.deferredFiles || this.hostOpens || this.disposed) return null;
    const queue: HostFileReference[] = [];
    this.deferredFiles = queue;
    return {
      names: this.workspace.tabs.filter((tab) => tab.session.document).map((tab) => this.fileName(tab)),
      finish: (closing: boolean) => {
        if (this.deferredFiles !== queue) return;
        this.deferredFiles = null;
        if (!closing && queue.length) void this.openHostFiles(queue);
      },
    };
  }

  private fileName(tab: ProjectTab): string {
    return this.projects.get(tab)?.target.name ?? copyRequired.get(tab.session)?.sourceName ?? tab.title;
  }

  /** File-association/second-instance entry point supplied by FileSystemHost. */
  async openHostFiles(files: readonly HostFileReference[]): Promise<void> {
    if (this.disposed) return;
    if (this.deferredFiles) { this.deferredFiles.push(...files); return; }
    this.hostOpens++;
    try { await this.openFilesNow(files); }
    finally { this.hostOpens--; }
  }

  private async openFilesNow(files: readonly HostFileReference[]): Promise<void> {
    const capability = this.capabilities.files;
    if (!capability?.readFile) return;
    for (const reference of files) {
      let reserved: ProjectFile | undefined;
      try {
        const target = capability.saveTargetFor?.(reference);
        if (target) {
          const file = await this.projects.inspect(target);
          if (!await this.projects.reserve(file, reference)) continue;
          reserved = file;
        }
        const blob = await capability.readFile(reference);
        let tab: ProjectTab | undefined;
        if (/\.ps[db]$/i.test(reference.name)) {
          const { readPsdDocumentInBackground } = await import('../workers/psdClient');
          const imported = await readPsdDocumentInBackground(new Uint8Array(await blob.arrayBuffer()), true, this.limits);
          tab = this.openPsd(imported, reference.name, null);
        } else if (/\.(fwimg|zip|comp)$/i.test(reference.name)) {
          tab = await this.openArchive(blob, reference.name);
        } else {
          tab = await this.openImage(blob, reference.name);
          if (!tab) continue;
          if (reserved) reserved = { ...reserved, sourceOnly: true };
        }
        if (tab && reserved) {
          this.projects.remember(tab, reserved);
          reserved = undefined;
        }
        await capability.recordRecentFile(reference);
      } catch (error) { this.reportError('open-failed', error); }
      finally { if (reserved) this.projects.release(reserved); }
    }
  }

  /** Opening a picture creates a document named after it. Import into the current tab remains a separate command. */
  private async openImage(blob: Blob, name: string): Promise<ProjectTab | undefined> {
    const tab = this.workspace.createTab(fileBaseName(name));
    const ids = await this.importFiles([namedImageFile(blob, name)], tab);
    if (!ids.length) return undefined;
    tab.session.history.reset();
    this.workspace.adopt(tab);
    return tab;
  }

  private readProjectArchive(blob: Blob, partial = false, showPreview?: (preview: Blob) => void) {
    // Retained non-PNG sources use the import colour/orientation pipeline.
    return readArchive(blob, (data) => decodeImageAssetInBackground(data, this.limits.maxPixels,
      { host: this.capabilities.codecs, maxSide: this.limits.maxSide }), this.limits, this.residency ?? undefined, partial, showPreview);
  }

  async openArchive(blob: Blob, name?: string): Promise<ProjectTab> {
    // Reserve and select the destination before the first await. A previous project must never remain
    // observable as if it were the just-dropped archive, and concurrent drops keep input order even
    // when their decoders finish out of order.
    const loadingName = name ? fileBaseName(name.replace(/\.comp$/i, '')) : this.t('Opening…');
    const tab = this.workspace.createTab(loadingName);
    tab.session.isProjectBusy = true;
    this.workspace.adopt(tab);
    try {
      // A zipped macOS Compositor package (`X.comp/…`, format com.compositor.project) or this port's own archive.
      if (/\.comp$/i.test(name ?? '')) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const loaded = await readCompZip(bytes);
        tab.session.isProjectBusy = false;
        tab.session.installProject(loaded.document, loaded.activeLayerId, name?.replace(/\.comp$/i, '') ?? loaded.name);
        copyRequired.set(tab.session, { sourceName: name!, reason: 'Compositor packages can only be saved as a new project.' });
        return tab;
      }
      let loaded: Awaited<ReturnType<typeof readArchive>>;
      try {
        loaded = await this.readProjectArchive(blob, true, preview => {
          tab.session.projectPreview = preview;
          tab.session.notify('ui');
        });
      } catch (error) {
        // Ambiguous legacy `.zip` files have no useful extension. Only pay for a contiguous copy
        // after the streaming Fernwork reader has established that this is not its format.
        if (!(error instanceof ProjectError) || error.code !== 'invalid' || /\.fwimg$/i.test(name ?? '')) throw error;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!isCompZip(bytes)) throw error;
        const legacy = await readCompZip(bytes);
        tab.session.isProjectBusy = false;
        tab.session.installProject(legacy.document, legacy.activeLayerId, name ?? legacy.name);
        copyRequired.set(tab.session, { sourceName: name ?? legacy.name, reason: 'Compositor packages can only be saved as a new project.' });
        return tab;
      }
      tab.session.projectPreview = null;
      const projectName = name ? fileBaseName(name) : loaded.name;
      tab.session.isProjectBusy = false;
      tab.session.installProject(loaded.document, loaded.activeLayerId, projectName, loaded.history);
      if (loaded.damaged?.length) {
        partialProjects.add(tab.session);
        tab.session.history.markUnsaved();
        tab.session.notify('document');
        this.alert(this.t('Project opened partially'), this.t('Some parts could not be read. Save the recovered layers as a copy.')
          + '\n' + loaded.damaged.slice(0, 10).join(', '));
      }
      return tab;
    } catch (error) {
      this.workspace.removeTab(tab.id);
      throw error;
    }
  }

  private installLoaded(document: CanvasDocument, activeLayerId: string | null, name: string): ProjectTab {
    const tab = this.workspace.createTab(name);
    tab.session.installProject(document, activeLayerId, name);
    this.workspace.adopt(tab);
    return tab;
  }

  /** Opens an unzipped `.comp` package directory (the macOS app's own project format) chosen as a folder. */
  async openCompFolder(files: readonly File[]): Promise<void> {
    if (!files.length || !this.workspace.canSwitch) return;
    try {
      const entries = new Map<string, Uint8Array>();
      for (const file of files) {
        const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        entries.set(path.replace(/^[^/]*\.comp\//i, ''), new Uint8Array(await file.arrayBuffer()));
      }
      const root = ((files[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '').split('/')[0] ?? '';
      const loaded = await readCompPackage(entries);
      this.installLoaded(loaded.document, loaded.activeLayerId, root.replace(/\.comp$/i, '') || loaded.name);
    } catch (error) { this.reportError(error instanceof ProjectError ? error.code : 'open-failed', error); }
  }

  async chooseCompFolder(): Promise<void> {
    if (!this.workspace.canSwitch) return;
    const files = await new Promise<File[]>((resolve) => {
      const input = globalThis.document.createElement('input');
      input.type = 'file';
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
      input.style.display = 'none';
      input.addEventListener('change', () => { resolve([...(input.files ?? [])]); input.remove(); });
      input.addEventListener('cancel', () => { resolve([]); input.remove(); });
      globalThis.document.body.append(input);
      input.click();
    });
    await this.openCompFolder(files);
  }

  /** @deprecated Compatibility hook for the legacy E2E fixture; no production menu exposes Mac-project writing. */
  async saveCompCopy(): Promise<void> {
    const session = this.session, document = session.document;
    if (!document) return;
    try {
      session.commitTransform();
      const name = session.projectName ?? this.workspace.current.title;
      const files = this.capabilities.files;
      const target = files ? await files.chooseSaveTarget(`${name}.comp.zip`, 'project') : null;
      if (files && !target) return;
      const bytes = await writeCompZip(session.document ?? document, { name, activeLayerId: session.activeLayerId });
      const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
      if (target && files) await files.writeFile(target, blob);
      else await this.host.saveFile(blob, `${name}.comp.zip`);
    } catch (error) { this.reportError('save-failed', error); }
  }

  async chooseAndOpen(): Promise<void> {
    if (!this.workspace.canSwitch) return;
    try {
      const files = this.capabilities.files;
      if (files?.readFile && files.fileState) return await this.openHostFiles(await files.chooseFiles('project'));
      const blob = await this.host.chooseProject();
      const sourceName = blob && typeof (blob as Blob & { name?: unknown }).name === 'string'
        ? (blob as Blob & { name: string }).name : undefined;
      if (blob && /\.ps[db]$/i.test(sourceName ?? '')) {
        const { readPsdDocumentInBackground } = await import('../workers/psdClient');
        const imported = await readPsdDocumentInBackground(new Uint8Array(await blob.arrayBuffer()), true, this.limits);
        this.openPsd(imported, sourceName!, null);
      } else if (blob && sourceName && (RASTER_FILE.test(sourceName) || RAW_FILE.test(sourceName))) await this.openImage(blob, sourceName);
      else if (blob) await this.openArchive(blob, sourceName);
    } catch (error) { this.reportError(error instanceof ProjectError ? error.code : 'open-failed', error); }
  }

  manifest(session: EditorSession = this.session): ProjectManifestV1 {
    const document = session.document;
    if (!document) {
      return { format: 'fernwork-compositor', version: 1, id: '', name: session.projectName ?? this.workspace.current.title, width: 0, height: 0,
        colorSpace: 'srgb', layers: [], assets: [] };
    }
    return buildManifest(document, session.projectName ?? this.workspace.current.title, session.activeLayerId);
  }

  manifestV2(session: EditorSession = this.session): ProjectManifestV2 {
    const document = session.document;
    if (!document) return { format: 'fernwork-image', version: 2, id: '', name: session.projectName ?? this.workspace.current.title,
      width: 0, height: 0, resolution: 72, colorSpace: 'srgb', activeLayerId: null, layers: [], artboards: [], assets: [] };
    return buildManifestV2(document, session.projectName ?? this.workspace.current.title, session.activeLayerId);
  }

  /** Whether saved projects carry their undo history (P7; on by default, remembered per device). Recovery copies always do. */
  get saveHistoryWithProject(): boolean { return globalThis.localStorage?.getItem('fernwork.saveHistory') !== 'off'; }
  set saveHistoryWithProject(value: boolean) {
    try { globalThis.localStorage?.setItem('fernwork.saveHistory', value ? 'on' : 'off'); } catch { /* storage unavailable */ }
  }

  async archive(session: EditorSession = this.session): Promise<Blob> {
    return (await this.archiveResult(session)).blob;
  }

  private async archiveResult(session: EditorSession,
    emitChunk?: (chunk: Uint8Array) => void | Promise<void>,
    progress?: (bytes: number) => Promise<void>, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof writeArchiveStreaming>> & { markSaved: () => void }> {
    const document = session.document;
    if (!document) throw new ProjectError('no-document', 'There is no canvas to save.');
    signal?.throwIfAborted();
    if (this.saveWithoutCompositorBarrier) await this.whenContentResolved();
    else await this.whenFullyResolved();
    signal?.throwIfAborted();
    session.commitTransform();
    const final = session.document ?? document;
    const name = session.projectName ?? this.workspace.current.title;
    const markSaved = session.history.captureSavePoint();
    const archived = await writeArchiveStreaming(final, name, session.activeLayerId, this.residency ?? undefined,
      this.saveHistoryWithProject ? session.history.exportState() : undefined, emitChunk, progress, previewLevel());
    return { ...archived, markSaved };
  }

  // MARK: Crash journal recovery (ScratchHost / OPFS)

  private recovery: RecoveryStore | null = null;
  private readonly recoveryStartup: Promise<void>;
  private finishRecoveryStartup!: () => void;
  private recoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private recoveryPaused = new Set<string>();
  /** A restored tab owns the previous instance's journal until its first durable replacement. */
  private recoveredFrom = new Map<string, string>();
  private replacingRecovered = new Set<string>();
  private recoveryWatchers = new Map<string, () => void>();
  private recoveryOperations = new Map<string, Promise<void>>();

  /** Resolves after startup garbage collection, before any recovery prompt needs user input. */
  whenRecoveryReady(): Promise<void> { return this.recoveryStartup; }

  /** Offers archives left by an earlier page load, then keeps copies of modified tabs. */
  async startRecovery(): Promise<void> {
    const scratch = (this.host as HostAdapter & Partial<ScratchHostCapability>).scratchHost;
    if (!RecoveryStore.available(scratch)) { this.finishRecoveryStartup(); return; }
    this.recovery = new RecoveryStore(scratch, (error) => this.recoveryFailed(error,
      this.workspace.tabs.filter(({ id, session }) => this.recoveryWatchers.has(id) && session.isModified)));
    try {
      await this.recovery.beginSession(this.workspace.tabs.every(({ session }) => !session.document && !session.isProjectBusy));
      this.finishRecoveryStartup();
      const previous = await this.recovery.previous();
      this.watchTabsForRecovery();
      this.workspaceRecoveryOff = this.workspace.subscribe(() => this.watchTabsForRecovery());
      if (previous.length) {
        const answer = await this.confirm(this.t(previous.length === 1 ? 'Recover an unsaved project?' : 'Recover unsaved projects?'),
          previous.map((r) => `${r.name} · ${new Date(r.savedAt).toLocaleString(this.locale)}`).join('\n'),
          [{ label: this.t('Recover'), value: 'recover', role: 'default' }, { label: this.t('Discard'), value: 'discard', role: 'destructive' },
            { label: this.t('Later'), value: 'later', role: 'cancel' }], null);
        if (answer === 'recover') {
          for (const record of previous) {
            try {
              if (record.damaged) {
                const message = this.t('The recovery copy of “{name}” is damaged and cannot be opened.').replace('{name}', () => record.name);
                this.host.reportError({ code: 'recovery-failed', message });
                this.alert(this.t('Something went wrong'), message);
                continue;
              }
              const loaded = record.kind === 'state' && this.residency
                ? await this.recovery.recover(record, this.residency)
                : await this.readProjectArchive(record.archive);
              if (record.kind === 'state' && this.residency) {
                const rasters = documentRasters(loaded.document);
                const bytes = rasters.reduce((sum, raster) => sum + this.residency!.describe(raster).tiles.reduce((n, tile) => n + (tile?.byteLength ?? 0), 0), 0);
                // Current thumbnails are synchronous. Keep a modest recovered document pinned for
                // its first render; large documents stay on compositor LODs and hydrate on demand.
                const firstFrame = bytes <= 64 * 1024 * 1024 ? await this.residency.ensureResident(rasters) : null;
                if (firstFrame) setTimeout(() => firstFrame.release(), 250);
              }
              const tab = this.workspace.createTab(record.name);
              tab.session.installProject(loaded.document, loaded.activeLayerId, record.name, loaded.history);
              // Publish the dirty state in the very first notification, including for archive recovery.
              tab.session.history.markUnsaved();
              this.recoveredFrom.set(tab.id, record.id);
              this.workspace.adopt(tab);
            } catch (error) { this.reportError('recovery-failed', error); }
          }
        } else if (answer === 'discard') {
          for (const record of previous) await this.recovery.remove(record.id);
        }
      }
    } catch (error) {
      this.finishRecoveryStartup();
      this.host.reportError({ code: 'recovery-unavailable', message: technicalErrorMessage(error, 'Recovery is unavailable.') });
      // A browser may refuse its storage on purpose (private window). The desktop app always has a file, so there it matters.
      if (this.recovery.onDisk) this.alert(this.t('Something went wrong'),
        this.t('Image could not look for unsaved work and is not making recovery copies now. Save often, then close Image and open it again.'));
      this.workspaceRecoveryOff?.();
      this.recovery.close();
      this.recovery = null;
    }
  }

  private async retireRecoveredCopy(store: RecoveryStore, id: string): Promise<void> {
    const old = this.recoveredFrom.get(id);
    if (!old) return;
    await store.remove(old);
    this.recoveredFrom.delete(id);
  }

  private workspaceRecoveryOff: (() => void) | null = null;

  private watchTabsForRecovery(): void {
    const ids = new Set(this.workspace.tabs.map((t) => t.id));
    for (const [id, off] of this.recoveryWatchers) {
      if (ids.has(id)) continue;
      off();
      this.recoveryWatchers.delete(id);
      this.recoveryPaused.delete(id);
      clearTimeout(this.recoveryTimers.get(id));
      this.recoveryTimers.delete(id);
      const store = this.recovery;
      // An explicit discard must follow an in-flight writer, or it can resurrect the closed tab.
      if (store) void this.enqueueRecoveryOperation(id, async () => {
        await store.remove(id);
        await this.retireRecoveredCopy(store, id);
      }).catch((error) => this.host.reportError({ code: 'recovery-write-failed',
        message: technicalErrorMessage(error, 'Recovery cleanup failed.') }));
    }
    for (const tab of this.workspace.tabs) {
      if (this.recoveryWatchers.has(tab.id)) continue;
      this.recoveryWatchers.set(tab.id, tab.session.subscribe((kind) => {
        if (kind === 'document') {
          this.startDocumentResidency(tab);
          this.scheduleRecoveryCopy(tab);
        }
      }));
      this.startDocumentResidency(tab);
      // Changes made while the program was still starting up.
      if (tab.session.document && tab.session.isModified) this.scheduleRecoveryCopy(tab);
    }
  }

  private startDocumentResidency(tab: ProjectTab): void {
    // Linux WebKit can continue background history registration while the streaming writer starts;
    // the writer still awaits/manages every raster it actually consumes. Other hosts keep the
    // original all-resolution barrier.
    void this.trackResolution(this.trackDocumentResidency(tab), !this.saveWithoutCompositorBarrier).catch((error) => {
      this.host.reportError({ code: 'scratch-write-failed', message: technicalErrorMessage(error, 'Scratch storage write failed.') });
    });
  }

  private async trackDocumentResidency(tab: ProjectTab): Promise<void> {
    if (!this.residency) return;
    const session = tab.session;
    const state = session.history.exportState();
    const historyDocuments = [...state.past, ...state.future].flatMap((entry) => [entry.before.document, entry.after.document]);
    const current = session.document;
    for (const document of historyDocuments) for (const raster of documentRasters(document)) {
      await this.residency.manage(raster, 'history');
    }
    if (current) for (const layer of current.layers) {
      for (const raster of [layer.raster, layer.mask?.raster ?? null,
        session.displayedRaster(layer), session.displayedMaskRaster(layer)]) if (raster) {
        await this.residency.manage(raster, layer.visible ? 'offscreen' : 'hidden');
      }
    }
    if (current?.selection) await this.residency.manage(current.selection.mask, 'visible');
  }

  private scheduleRecoveryCopy(tab: ProjectTab): void {
    if (!this.recoveryWatchers.has(tab.id)) return;
    // PRODUCT-PLAN section 8: journal commits are batched for at most one second.
    void this.recovery?.markPending(tab.id).catch(() => undefined);
    if (this.recoveryTimers.has(tab.id)) return;
    this.recoveryTimers.set(tab.id, setTimeout(() => {
      const operation = this.enqueueRecoveryOperation(tab.id, async () => { await this.writeRecoveryCopy(tab); });
      void operation.catch(() => {});
    }, 750));
  }

  /** Order each tab's whole operation (including verification and retirement). The store serializes writes across tabs. */
  private enqueueRecoveryOperation(id: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.recoveryOperations.get(id) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.recoveryOperations.set(id, current);
    void current.finally(() => { if (this.recoveryOperations.get(id) === current) this.recoveryOperations.delete(id); }).catch(() => {});
    return current;
  }

  /** The journal a tab was restored from goes once its successor is on the disk. That may take long; copies go on meanwhile. */
  private replaceRecoveredCopy(store: RecoveryStore, tab: ProjectTab, savedAt: number): void {
    if (!this.recoveredFrom.has(tab.id) || this.replacingRecovered.has(tab.id)) return;
    this.replacingRecovered.add(tab.id);
    void store.verifyReplacement(tab.id, savedAt).then(() => this.retireRecoveredCopy(store, tab.id)).catch((error) => {
      // A save or close that came first has removed both journals.
      if (!tab.session.isModified || !this.workspace.tabs.includes(tab)) return;
      this.host.reportError({ code: 'recovery-write-failed', message: technicalErrorMessage(error, 'Recovery write failed.') });
    }).finally(() => this.replacingRecovered.delete(tab.id));
  }

  /** Prevent a native inference failure from taking unsaved work with it. */
  async prepareLocalAi(session: EditorSession, outputPixels: number): Promise<void> {
    const tab = this.workspace.current, document = session.document;
    if (session.isModified) {
      await this.whenRecoveryReady();
      const store = this.recovery;
      const failure = this.t('Could not confirm a recovery copy. Save your project before using AI.');
      if (!store) throw new Error(failure);
      try {
        await this.enqueueRecoveryOperation(tab.id, async () => {
          if (tab.session !== session || !this.workspace.tabs.includes(tab)) throw new Error(failure);
          clearTimeout(this.recoveryTimers.get(tab.id));
          const savedAt = await this.writeRecoveryCopy(tab);
          if (savedAt === undefined) throw new Error(failure);
          await store.verifyReplacement(tab.id, savedAt);
        });
      } catch { throw new Error(failure); }
    }
    await this.checkModelMemory('upscale', outputPixels);
    if (session !== this.session || session.document !== document || session.isProjectBusy) {
      throw new Error(this.t('The project changed. Please try again.'));
    }
  }

  /** The desktop host reports physical RAM and, on Windows, remaining commit capacity. */
  async checkModelMemory(job: 'upscale' | 'best' | 'selection', pixels: number): Promise<void> {
    const free = await this.capabilities.models?.availableMemoryBytes?.();
    if (free == null) return;
    const needed = localAiMemoryBytes(job, pixels);
    if (free >= needed) return;
    const gb = (needed / 1_000_000_000).toLocaleString(this.locale, { minimumFractionDigits: job === 'upscale' ? 0 : 1 });
    const reason = this.t('Not enough memory right now (about {gb} GB needed).').replace('{gb}', gb);
    const advice = job === 'best' ? this.t('Close other applications or choose “Fast”.')
      : job === 'selection' ? this.t('Close other applications and try again.')
        : this.t('Close other applications or reduce the output size.');
    throw new Error(reason + ' ' + advice);
  }

  private async writeRecoveryCopy(tab: ProjectTab): Promise<number | undefined> {
    this.recoveryTimers.delete(tab.id);
    const store = this.recovery, session = tab.session;
    if (!store || this.recoveryPaused.has(tab.id)) return;
    // An open transform leaves the document alone until it is applied, unless it moves cut-out pixels.
    if (session.isProjectBusy || session.transformEdit?.floating || session.history.isInTransaction) { this.scheduleRecoveryCopy(tab); return; }
    if (!session.document || !session.isModified) { await store.remove(tab.id).catch(() => undefined); return; }
    try {
      const name = session.projectName ?? tab.title, savedAt = Date.now(), document = session.document;
      // Document and history are immutable: this state is written to the end even when editing goes on meanwhile. Each
      // later change has planned the next copy already.
      const savePoint = session.history.savePoint;
      const wanted = () => session.isModified && session.history.savePoint === savePoint && this.workspace.tabs.includes(tab);
      if (this.residency) {
        const written = await store.putState({ id: tab.id, name, savedAt, document,
          activeLayerId: session.activeLayerId, history: session.history.exportState(),
          ...(session.history.undoName ? { command: session.history.undoName } : {}) }, this.residency, wanted);
        if (!written) {
          if (session.isModified) this.scheduleRecoveryCopy(tab);
          return;
        }
      }
      else {
        const archive = (await writeArchiveStreaming(document, name, session.activeLayerId, undefined,
          session.history.exportState(), undefined, undefined, previewLevel())).blob;
        if (!wanted()) { if (session.isModified) this.scheduleRecoveryCopy(tab); return; }
        await store.put({ id: tab.id, name, savedAt, size: archive.size, archive,
          ...(session.history.undoName ? { command: session.history.undoName } : {}) });
      }
      this.replaceRecoveredCopy(store, tab, savedAt);
      return savedAt;
    } catch (error) {
      this.recoveryFailed(error, [tab]);
    }
  }

  private recoveryFailed(error: unknown, tabs: readonly ProjectTab[]): void {
    if (!isQuotaError(error)) {
      this.host.reportError({ code: 'recovery-write-failed', message: technicalErrorMessage(error, 'Recovery write failed.') });
      return;
    }
    const affected = tabs.filter(({ id }) => !this.recoveryPaused.has(id));
    for (const { id } of affected) this.recoveryPaused.add(id);
    // Untranslated: describeError knows the English text and shows it in the person's language, not under the details.
    if (affected.length) this.reportError('storage-quota', new Error(this.recovery?.onDisk ? 'The disk is full. Automatic recovery copies of this project are paused; save the project to another disk to keep your work.'
      : 'Browser storage is full. Automatic recovery copies of this project are paused; save the project to keep your work.'));
  }

  private async saveDestination(tab: ProjectTab, saveAs: boolean, name: string): Promise<ProjectFile | null> {
    const files = this.capabilities.files!;
    const original = this.projects.get(tab);
    const partial = partialProjects.has(tab.session);
    const imported = copyRequired.get(tab.session);
    let requireCopy = partial || !!imported;
    const copyName = name.replace(/\.fwimg$/i, ` - ${this.t(partial ? 'Recovered' : 'Copy')}.fwimg`);
    let target = saveAs || requireCopy || original?.sourceOnly ? undefined : original?.target;
    for (;;) {
      const chosen = target ?? await files.chooseSaveTarget(requireCopy ? copyName : name, 'project', original?.target);
      if (!chosen) return null;
      const file = await this.projects.inspect(chosen);
      const same = target !== undefined || (file.state && original?.state
        ? file.state.key === original.state.key : chosen.name.toLowerCase() === (original?.target.name ?? imported?.sourceName ?? name).toLowerCase());
      if (((requireCopy || original?.sourceOnly) && same) || RASTER_FILE.test(chosen.name) || RAW_FILE.test(chosen.name)) {
        this.alert(this.t('Save a Copy'), this.t('Choose a different name to preserve the original.'));
        return null;
      }
      if (same && original?.state && (file.state?.stamp !== original.state.stamp || file.state.key !== original.state.key)) {
        const answer = await this.confirm(this.t('File changed outside the editor'),
          this.t('Overwriting this file will replace changes made since you opened or saved it.'),
          [{ label: this.t('Save a Copy'), value: 'copy', role: 'default' },
            { label: this.t('Cancel'), value: 'cancel', role: 'cancel' },
            { label: this.t('Overwrite'), value: 'overwrite', role: 'destructive' }], tab);
        if (answer === 'copy') { requireCopy = true; target = undefined; continue; }
        if (answer !== 'overwrite') return null;
      }
      return file;
    }
  }

  /**
   * Save overwrites the place the project was last saved to; Save As (or the first save) asks where (ProjectController.save).
   * The destination is chosen before the archive is encoded: a browser shows its save dialog only while the click or key
   * press that asked for it still counts, and encoding a large document takes longer than that.
   */
  async save(saveAs = false): Promise<void> {
    const tab = this.workspace.current, session = tab.session;
    if (!session.document) return;
    if (!this.workspace.canSwitch) {
      this.alert(this.t('Save'), this.t('Finish the current operation before saving.'));
      return;
    }
    // Serialize repeat shortcuts for this tab, including Save As and its chosen destination.
    const previous = this.saves.get(session);
    const cancellation = this.saveCancellations.get(session) ?? new AbortController();
    this.saveCancellations.set(session, cancellation);
    const run = () => cancellation.signal.aborted ? Promise.resolve() : this.saveTab(tab, saveAs, cancellation);
    const operation = previous ? previous.then(run) : run();
    this.saves.set(session, operation);
    try { await operation; }
    finally {
      if (this.saves.get(session) === operation) {
        this.saves.delete(session);
        this.saveCancellations.delete(session);
      }
    }
  }

  private readonly saveCancellations = new WeakMap<EditorSession, AbortController>();
  private readonly saves = new Map<EditorSession, Promise<void>>();
  private exporting = 0;

  private async saveTab(tab: ProjectTab, saveAs: boolean, cancellation: AbortController): Promise<void> {
    const { signal } = cancellation;
    const session = tab.session;
    if (!session.document || !this.workspace.tabs.includes(tab)) return;
    let reserved: ProjectFile | undefined;
    // A slow or full disk can take a minute; a quick save needs no notice.
    let slow: ReturnType<typeof setTimeout> | undefined;
    try {
      for (const intercept of this.saveInterceptors) if (await intercept(session, saveAs)) return;
      const name = `${session.projectName ?? tab.title}.fwimg`;
      const files = this.capabilities.files;
      const targetHost = this.host as FileTargetHost;
      const imported = copyRequired.get(session);
      if (imported && await this.confirm(this.t('Save a Copy'), this.t(imported.reason), [
        { label: this.t('Save a Copy'), value: 'copy', role: 'default' },
        { label: this.t('Cancel'), value: 'cancel', role: 'cancel' },
      ], tab) !== 'copy') return;
      const destination = files ? await this.saveDestination(tab, saveAs, name) : undefined;
      if (destination === null) return;
      slow = setTimeout(() => { session.isSaving = true; session.notify('ui'); }, 1000);
      if (destination?.state && destination.state.key !== this.projects.get(tab)?.state?.key) {
        if (!await this.projects.reserve(destination)) {
          this.alert(this.t('File already open'), this.t('This file is open in another tab or window. Choose a different name.'));
          return;
        }
        reserved = destination;
      }
      const target = destination?.target;
      type Phase = NonNullable<EditorSession['saveProgress']>['phase'];
      const cancel = () => cancellation.abort();
      let last = performance.now();
      const stage = (phase: Phase, mb = 0) => {
        signal.throwIfAborted();
        if (phase === session.saveProgress?.phase && mb === session.saveProgress.mb) return;
        const cancellable = phase === 'Saving…' || phase === 'Checking project…';
        session.saveProgress = { phase, mb, cancel: cancellable ? cancel : undefined };
        if (session.isSaving) session.notifySaveProgress();
      };
      const progress = async (bytes: number) => {
        signal.throwIfAborted();
        // A download can run exclusively in microtasks. Give paint and input a turn too.
        if (performance.now() - last < 64) return;
        const phase = session.saveProgress!.phase;
        stage(phase, Math.floor(bytes / 1_000_000));
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        last = performance.now();
        signal.throwIfAborted();
      };
      stage('Saving…');
      const sink = target && targetHost.openFileSink ? await targetHost.openFileSink(target, signal) : null;
      const photoshop = !!target && /\.ps[db]$/i.test(target.name);
      type Archive = Awaited<ReturnType<typeof writeArchiveStreaming>>;
      let checked: VerifiedProject | undefined;
      const verify = async (archive: Archive, read: () => Promise<Blob | null | undefined>, published = false) => {
        stage(published ? 'Checking saved file…' : 'Checking project…');
        try {
          const saved = await read() ?? (sink ? null : archive.blob);
          if (!saved || saved.size !== archive.metrics.emittedBytes) throw new Error('Unexpected project file length.');
          const sound = await verifyProjectSave(saved, archive.manifest, this.limits, archive.sourceHeaders, progress);
          checked ??= sound;
        } catch (error) {
          signal.throwIfAborted();
          session.history.markUnsaved();
          session.notify('document');
          throw new ProjectError('save-check', technicalErrorMessage(error, 'Archive verification failed.'));
        }
      };
      const verifyPublished = async (archive: Archive) => {
        if (target && (files?.readSaveTarget || targetHost.readSaveTarget)) {
          await verify(archive, () => files?.readSaveTarget ? files.readSaveTarget(target) : targetHost.readSaveTarget!(target), true);
        }
      };
      let markSaved: () => void;
      if (target && photoshop) {
        try {
          signal.throwIfAborted();
          await this.whenFullyResolved();
          signal.throwIfAborted();
          session.commitTransform();
          await this.prepareRender();
          const document = session.document;
          if (!document) throw new ProjectError('no-document', 'There is no canvas to save.');
          markSaved = session.history.captureSavePoint();
          // Resolve lazy display state once on the UI thread; the immutable tiles then transfer to
          // the PSD worker. This is equivalent to the writer's former CompositeHooks projection.
          const layers = document.layers.map((layer): Layer => {
            let prepared = { ...layer, transform: session.displayedTransform(layer),
              blendMode: session.displayedBlendMode(layer) } as Layer;
            if ('raster' in prepared) prepared = { ...prepared, raster: session.displayedRaster(layer) } as Layer;
            if (layer.mask) prepared = { ...prepared, mask: { ...layer.mask,
              raster: session.displayedMaskRaster(layer) ?? layer.mask.raster,
              placement: session.displayedMaskPlacement(layer) } } as Layer;
            return prepared;
          });
          const prepared = { ...document, layers };
          const [{ psdFormatForName }, { writePsdDocumentInBackground }] = await Promise.all([
            import('../io/psd'), import('../workers/psdClient'),
          ]);
          const written = await session.runHydrated('save', () => writePsdDocumentInBackground(prepared,
            { format: psdFormatForName(target.name, document) }));
          const blob = new Blob([written.bytes as Uint8Array<ArrayBuffer>], { type: 'image/vnd.adobe.photoshop' });
          signal.throwIfAborted();
          if (sink) await sink.write(written.bytes);
          stage('Finishing save…');
          if (sink) await sink.close();
          else if (files) await files.writeFile(target, blob);
          else throw new Error('The selected PSD destination is unavailable.');
          this.psdWriteNotices(written.notices);
        } catch (error) { await sink?.abort().catch(() => {}); throw error; }
        session.projectName = target.name.replace(/\.(?:psd|psb)$/i, '');
      } else if (target && sink) {
        let archived: Archive;
        try {
          // Native hosts expose the synced sibling. Browser write streams hide their
          // temporary file, so keep immutable Blob parts for a pre-commit format check.
          const parts: Blob[] | null = sink.readPending ? null : [];
          const result = await this.archiveResult(session, async (chunk) => {
            signal.throwIfAborted();
            parts?.push(new Blob([chunk as BlobPart]));
            await sink.write(chunk);
          }, progress, signal);
          archived = result;
          markSaved = result.markSaved;
          await verify(archived, async () => sink.readPending ? sink.readPending() : new Blob(parts!));
          stage('Finishing save…');
          await sink.close();
        } catch (error) { await sink.abort().catch(() => {}); throw error; }
        if (!sink.readPending) await verifyPublished(archived);
        session.projectName = target.name.replace(/(\.fwimg|\.compositor\.zip|\.zip)$/i, '');
      } else {
        const archived = await this.archiveResult(session, undefined, progress, signal), blob = archived.blob;
        markSaved = archived.markSaved;
        await verify(archived, async () => blob);
        stage('Finishing save…');
        if (target && files) {
          await files.writeFile(target, blob);
          await verifyPublished(archived);
          session.projectName = target.name.replace(/(\.fwimg|\.compositor\.zip|\.zip)$/i, '');
        } else {
          await this.host.saveFile(blob, name);
        }
      }
      if (target) {
        this.projects.remember(tab, await this.projects.inspect(target));
        reserved = undefined;
      }
      partialProjects.delete(session);
      copyRequired.delete(session);
      session.projectName ??= tab.title;
      markSaved();
      if (checked) void this.noteReopenLosses(session, checked);
      this.recoveryPaused.delete(tab.id);
      session.notify('ui');
      const recovery = this.recovery;
      // Undo during the write may have removed the journal for the previously saved state.
      if (recovery && session.isModified && this.workspace.tabs.includes(tab)) this.scheduleRecoveryCopy(tab);
      if (recovery && !session.isModified) {
        const timer = this.recoveryTimers.get(tab.id);
        if (timer) { clearTimeout(timer); this.recoveryTimers.delete(tab.id); }
        // The file is already durable and the saved revision must become visible immediately. Cleanup follows any
        // journal writer that was already in flight; a later edit keeps/supersedes that recovery state.
        const cleanup = this.enqueueRecoveryOperation(tab.id, async () => {
          if (session.isModified) return;
          await recovery.remove(tab.id);
          await this.retireRecoveredCopy(recovery, tab.id);
          // Other tabs may be spilling tiles or embedding images. Reclaim orphans only on a fresh startup.
        });
        void cleanup.catch((error) => this.host.reportError({ code: 'recovery-write-failed',
          message: technicalErrorMessage(error, 'Recovery cleanup failed.') }));
      }
    } catch (error) {
      if (isCancellation(error)) this.alert(this.t('Save cancelled'), this.t('Your changes have not been saved.'));
      else this.reportError('save-failed', error, this.t('Save failed'));
    } finally {
      clearTimeout(slow);
      session.saveProgress = null;
      if (session.isSaving) { session.isSaving = false; session.notify('ui'); }
      if (reserved) this.projects.release(reserved);
    }
  }

  private readonly notedLosses = new WeakSet<EditorSession>();
  /** The file is saved and its bytes are sound. Says once per project if it would not open whole again. */
  private async noteReopenLosses(session: EditorSession, saved: VerifiedProject): Promise<void> {
    if (this.notedLosses.has(session)) return;
    const layers = await reopenLosses(saved, this.limits);
    if (!layers) return;
    this.notedLosses.add(session);
    this.host.reportError({ code: 'save-reopen-check', message: `The saved project will not open whole: ${layers.join(', ') || 'unknown part'}` });
    session.saveNotice = { layers, photoshop: (session.document as { psdColorMode?: number } | null)?.psdColorMode !== undefined, at: Date.now() };
    session.notify('ui');
  }

  // MARK: Export (one pipeline: src/io/exportPipeline.ts)

  /** The canvas compositor as export renderer (GPU where available, the same pixels as the canvas). */
  async exportRenderer(): Promise<ExportRenderer> {
    const canvas = await this.readyCanvas();
    await this.prepareRender();
    if (canvas.readView) {
      return {
        readView: (document, width, height, view, scale) => canvas.readView!(document, width, height, view, scale),
        readViewFloat: (document, width, height, view, scale) => canvas.readViewFloat?.(document, width, height, view, scale) ?? null,
      };
    }
    const cpu = (await import('../io/exportPipeline')).cpuExportRenderer();
    return {
      readView: (document, width, height, view, scale) => (view.a === 1 && view.d === 1 && view.b === 0 && view.c === 0
        && Number.isInteger(view.tx) && Number.isInteger(view.ty)
        ? canvas.readRegion(document, view.tx, view.ty, width, height) : cpu.readView(document, width, height, view, scale)),
      readViewFloat: cpu.readViewFloat!,
    };
  }

  /** Request defaults shared by every entry point (the Export As dialog, `EditorHandle.exportImage`): the project name and the JPEG defaults. */
  exportRequest(format: ExportFormat, overrides: Partial<ExportRequest> = {}, session: EditorSession = this.session): ExportRequest {
    if (overrides.cmyk && !profileHasFeature(this.profile, 'cmyk-export', this.capabilities)) {
      throw new Error('CMYK export is available in the Pro profile only.');
    }
    const jpeg = format === 'jpeg' ? { quality: this.jpegOptions.quality,
      matte: { red: this.jpegOptions.red, green: this.jpegOptions.green, blue: this.jpegOptions.blue } } : {};
    return { targets: [{ kind: 'document' }], format, baseName: session.projectName ?? this.workspace.current.title, ...jpeg, ...overrides };
  }

  /** File names and pixel sizes a request produces (synchronous; for the export dialog). */
  planExport(request: ExportRequest, session: EditorSession = this.session): ExportPlanItem[] {
    if (request.cmyk && !profileHasFeature(this.profile, 'cmyk-export', this.capabilities)) {
      throw new Error('CMYK export is available in the Pro profile only.');
    }
    return planExport(session.document, request);
  }

  /** Renders and encodes a request without saving (dialog previews, `EditorHandle.exportImage`). */
  async exportFiles(request: ExportRequest, options: ExportRunOptions = {}, session: EditorSession = this.session): Promise<ExportFile[]> {
    if (request.cmyk && !profileHasFeature(this.profile, 'cmyk-export', this.capabilities)) {
      throw new Error('CMYK export is available in the Pro profile only.');
    }
    await this.whenFullyResolved();
    session.commitTransform();
    planExport(session.document, request); // fail fast before waiting for the canvas
    const { runExport } = await import('../io/exportPipeline');
    const renderer = await this.exportRenderer();
    this.suppressCompositorHydration++;
    try {
      return await this.trackResolution(session.runHydrated('export', () => runExport(session.document, request, renderer, options)));
    } finally { this.resumeCanvasPixels(); }
  }

  /** File-size preview: really encodes (small outputs in full, large ones as a tile mosaic) in a worker; cancel with `signal`. */
  async estimateExport(request: ExportRequest, options: ExportRunOptions = {}, session: EditorSession = this.session): Promise<ExportSizeEstimate[]> {
    await this.whenFullyResolved();
    session.commitTransform();
    const { estimateExportSize } = await import('../io/exportPipeline');
    const renderer = await this.exportRenderer();
    this.suppressCompositorHydration++;
    try {
      return await this.trackResolution(session.runHydrated('export', () => estimateExportSize(session.document, request, renderer, options)));
    } finally { this.resumeCanvasPixels(); }
  }

  /**
   * Export with saving: the destination is chosen first, while the user's click still counts (see save),
   * then pixels are rendered and encoded. Several files are saved as one ZIP.
   */
  async exportWith(request: ExportRequest, options: ExportRunOptions = {}, session: EditorSession = this.session): Promise<boolean> {
    if (!session.document) return false;
    if (request.cmyk && !profileHasFeature(this.profile, 'cmyk-export', this.capabilities)) return false;
    this.exporting++;
    try {
      session.commitTransform();
      const plan = planExport(session.document, request);
      const single = plan.length === 1;
      const name = single ? plan[0]!.name : `${request.baseName ?? session.projectName ?? this.workspace.current.title} export.zip`;
      const files = this.capabilities.files;
      let target: FileSaveTarget | null = null;
      if (files) {
        target = await files.chooseSaveTarget(name, single ? request.format : 'zip', this.projects.get(this.workspace.current)?.target);
        if (!target) return false;
      }
      const targetHost = this.host as FileTargetHost;
      const streamable = single && request.format === 'png' && !request.cmyk
        && plan[0]!.width * plan[0]!.height >= 1_000_000;
      options.signal?.throwIfAborted();
      if (streamable && target && targetHost.openFileSink) {
        const pipeline = await import('../io/exportPipeline');
        const sink = pipeline.canStreamPngExport(session.document, request) ? await targetHost.openFileSink(target, options.signal) : null;
        if (sink) {
          try {
            await this.whenFullyResolved();
            session.commitTransform();
            const renderer = await this.exportRenderer();
            this.suppressCompositorHydration++;
            try {
              await this.trackResolution(session.runHydrated('export', () => pipeline.runPngExportToSink(
                session.document, request, renderer, (chunk) => sink.write(chunk), options)));
            } finally { this.resumeCanvasPixels(); }
            options.signal?.throwIfAborted();
            await sink.close();
            return true;
          } catch (error) { await sink.abort().catch(() => {}); throw error; }
        }
      }
      const encoded = await this.exportFiles(request, options, session);
      const blob = single
        ? new Blob([encoded[0]!.bytes as Uint8Array<ArrayBuffer>], { type: encoded[0]!.mime })
        : new Blob([zipSync(Object.fromEntries(encoded.map((file) => [file.name, [file.bytes, { level: 0 }]]))) as Uint8Array<ArrayBuffer>],
          { type: 'application/zip' });
      options.signal?.throwIfAborted();
      if (target && files) await files.writeFile(target, blob, options.signal);
      else await this.host.saveFile(blob, name);
      if (request.format === 'jpeg') storeQuality(request.quality ?? this.jpegOptions.quality);
      return true;
    } catch (error) {
      if (isCancellation(error)) this.alert(this.t('Export'), this.t('Export cancelled.'));
      else this.reportError('export-failed', error, this.t('Export failed'));
      return false;
    } finally { this.exporting--; }
  }

  async exportBlob(format: 'png' | 'jpeg', options: Partial<JpegOptions> = {}, session: EditorSession = this.session): Promise<Blob> {
    const jpeg = { ...this.jpegOptions, ...options };
    const request = this.exportRequest(format, format === 'jpeg'
      ? { quality: jpeg.quality, matte: { red: jpeg.red, green: jpeg.green, blue: jpeg.blue } } : {}, session);
    const [file] = await this.exportFiles(request, {}, session);
    return new Blob([file!.bytes as Uint8Array<ArrayBuffer>], { type: file!.mime });
  }

  private tabBusy(session: EditorSession): boolean {
    return this.saves.has(session) || !session.canStartProjectOperation || session.history.isInTransaction
      || (!!session.document && !session.canEditLayers);
  }

  /** Hosts must check live state. The title subscription only describes the selected tab. */
  hasUnsavedChanges(): boolean {
    return !!this.hostOpens || !!this.exporting || !!this.saves.size || this.workspace.tabs.some(({ session }) =>
      this.tabBusy(session) || (!!session.document && session.isModified));
  }

  /** Keep Working cancels the close only. A late save can still succeed, but cannot remove the tab. */
  private async waitForClose(work: Promise<unknown>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let reminder: Dialog | null = null;
    const keepWorking = new Promise<boolean>((resolve) => {
      const remind = async () => {
        if (!active) return;
        // Never replace a file conflict, copy question or error.
        if (!this.ui.getState().dialog) {
          const answer = this.confirm(this.t('Saving is still in progress'),
            this.t('You can keep working while the save finishes.'), [
              { label: this.t('Keep Working'), value: 'cancel', role: 'cancel' },
              { label: this.t('Wait'), value: 'wait', role: 'default' },
            ]);
          reminder = this.ui.getState().dialog;
          if (await answer !== 'wait') { resolve(false); return; }
        }
        if (active) timer = setTimeout(remind, 5000);
      };
      timer = setTimeout(remind, 5000);
    });
    try { return await Promise.race([work.then(() => true), keepWorking]); }
    finally {
      active = false;
      clearTimeout(timer);
      const dialog = this.ui.getState().dialog;
      if (dialog?.kind === 'confirm' && Object.is(dialog, reminder)) dialog.resolve('wait');
    }
  }

  private async withCloseRequest(scope: 'tab' | 'window', action: () => Promise<boolean>): Promise<boolean> {
    const pending = this.deferFileOpens();
    if (!pending) return false;
    let closing = false;
    try { closing = await action(); return closing; }
    finally { pending.finish(scope === 'window' && closing); }
  }

  private async requestClose(): Promise<boolean> {
    if (!this.hasUnsavedChanges()) return true;
    if (this.ui.getState().dialog) return false;
    if (this.saves.size) {
      // Ctrl+S followed by Close waits for the existing save, without asking for another one.
      if (!await this.waitForClose(Promise.all(this.saves.values())) || this.ui.getState().dialog) return false;
    }
    if (this.exporting || this.saves.size || this.workspace.tabs.some(({ session }) => this.tabBusy(session))) {
      this.alert(this.t('Close Project'), this.t('Finish the current operation before closing.'));
      return false;
    }
    const modified = this.workspace.tabs.filter(({ session }) => session.document && session.isModified);
    for (const tab of modified) {
      if (!await this.closeProject(tab.id, modified)) return false;
    }
    return !this.hasUnsavedChanges() && !this.ui.getState().dialog;
  }

  closeTab(id: string): Promise<boolean> {
    return this.withCloseRequest('tab', () => this.closeProject(id));
  }

  private async closeProject(id: string, modified: readonly ProjectTab[] = []): Promise<boolean> {
    const tab = this.workspace.tabs.find((t) => t.id === id);
    if (!tab) return false;
    const pending = this.saves.get(tab.session);
    if (pending && (!await this.waitForClose(pending) || this.ui.getState().dialog || tab.session.isModified)) return false;
    if (!this.workspace.canSwitch || !this.workspace.tabs.includes(tab)) return false;
    if (this.tabBusy(tab.session)) {
      this.alert(this.t('Close Project'), this.t('Finish the current operation before closing.'));
      return false;
    }
    if (tab.session.isModified && tab.session.document) {
      this.workspace.select(id);
      if (this.workspace.current !== tab) return false;
      const document = tab.session.document;
      const names = modified.filter((item) => this.workspace.tabs.includes(item) && item.session.isModified)
        .map((item) => this.fileName(item));
      const summary = names.length > 1
        ? '\n\n' + this.t('{count} unsaved projects').replace('{count}', String(names.length)) + '\n' + names.join('\n') : '';
      const answer = await this.confirm(this.t('Close “{name}” without saving?').replace('{name}', () => this.fileName(tab)),
        this.t('Unsaved changes will be lost.') + summary,
        [{ label: this.t('Save'), value: 'save', role: 'default' }, { label: this.t('Cancel'), value: 'cancel', role: 'cancel' },
          { label: this.t('Don’t Save'), value: 'discard', role: 'destructive' }], tab);
      if ((answer !== 'save' && answer !== 'discard') || this.workspace.current !== tab
        || tab.session.document !== document || this.tabBusy(tab.session)) return false;
      if (answer === 'save') {
        if (!await this.waitForClose(this.save()) || tab.session.isModified) return false;
      }
    }
    this.workspace.removeTab(id);
    // A native close may tear down the webview as soon as its request resolves.
    const cleanup = this.recoveryOperations.get(id);
    return !cleanup || this.waitForClose(cleanup.catch(() => {})); // The watcher reports cleanup failures.
  }

  async mergeLayers(): Promise<void> {
    await this.session.mergeLayers((raster) => trimToAlpha(raster));
  }

  // MARK: Public handle (contracts.ts EditorHandle)

  handle(destroy: () => void): EditorHandleV2 {
    return {
      newProject: async ({ name, width, height }) => {
        if (!(Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1
          && width <= this.limits.maxSide && height <= this.limits.maxSide && width * height <= this.limits.maxPixels)) {
          throw new ProjectError('invalid-size', `Enter dimensions within ${this.limits.maxSide.toLocaleString()} pixels per side and ${Math.floor(this.limits.maxPixels / 1_000_000)} megapixels.`);
        }
        const tab = this.workspace.current.session.document ? this.workspace.newCanvas() ?? this.workspace.current : this.workspace.current;
        const session = tab.session;
        session.clearProject();
        session.createDocument(width, height, false);
        session.history.reset();
        session.projectName = name;
        session.notify('document');
      },
      importImage: async (file: Blob, name: string): Promise<LayerId> => {
        const session = this.session;
        const result = await this.imports.enqueue(session, [{ name, read: async () => new Uint8Array(await file.arrayBuffer()) }]);
        const failure = result.failures[0];
        if (failure) {
          const error = failure.error;
          const code = error instanceof ImageImportError ? error.code : 'unreadable';
          this.host.reportError({ code: `import-${code}`, message: error instanceof Error ? error.message : String(error) });
          throw error;
        }
        const id = result.layerIds[0];
        if (!id) throw new Error('The image could not be imported.');
        return id;
      },
      openProject: async (archive: Blob) => {
        try { await this.openArchive(archive); } catch (error) {
          this.host.reportError({ code: error instanceof ProjectError ? error.code : 'open-failed',
            message: technicalErrorMessage(error, 'Opening the project failed.') });
          throw error;
        }
      },
      saveProject: async () => this.archive(),
      exportImage: async ({ format, quality }) => this.exportBlob(format, quality === undefined ? {} : { quality }),
      getManifest: () => this.manifest(),
      getManifestV2: () => this.manifestV2(),
      hasUnsavedChanges: () => this.hasUnsavedChanges(),
      requestClose: () => this.withCloseRequest('window', () => this.requestClose()),
      deferFileOpens: () => this.deferFileOpens(),
      subscribeDocument: (listener) => {
        let last = '';
        const tell = () => {
          const tab = this.workspace.current, document = tab.session.document;
          const info = { title: tab.title, width: document?.width ?? null, height: document?.height ?? null,
            modified: !!document && tab.session.isModified };
          const key = JSON.stringify(info);
          if (key !== last) { last = key; listener(info); }
        };
        tell();
        return this.workspace.subscribe(tell);
      },
      openSample: async () => this.openSample(),
      showEnterprise: () => this.showEnterprise(),
      undo: async () => this.session.undo(),
      redo: async () => this.session.redo(),
      destroy,
    };
  }

  destroy(): void {
    this.disposed = true;
    this.deferredFiles = null;
    this.dialogQueue.destroy();
    for (const timer of this.recoveryTimers.values()) clearTimeout(timer);
    for (const off of this.recoveryWatchers.values()) off();
    this.recoveryWatchers.clear();
    this.workspaceRecoveryOff?.();
    const recovery = this.recovery;
    if (recovery) {
      // Tearing down the view is not a decision to discard an unsaved project.
      const clean = this.workspace.tabs.filter((tab) => !tab.session.isModified);
      void Promise.allSettled([...this.recoveryOperations.values(),
        ...clean.map(({ id }) => this.enqueueRecoveryOperation(id, () => recovery.remove(id)))])
        .finally(() => recovery.close());
    }
    this.layerClipboard.clear();
    this.projects.destroy();
    this.workspace.destroy();
  }
}

/** PixelFilter.trimmed semantics for merge results: tight alpha bounds, or null when empty. */
export function trimToAlpha(raster: Raster): { raster: Raster; x: number; y: number } | null {
  const bounds = alphaBounds(raster);
  if (!bounds) return null;
  if (bounds.x === 0 && bounds.y === 0 && bounds.width === raster.width && bounds.height === raster.height) return { raster, x: 0, y: 0 };
  return { raster: cropRaster(raster, bounds.x, bounds.y, bounds.width, bounds.height), x: bounds.x, y: bounds.y };
}
/** Whether loading `have` (null: everything, undefined: nothing) also brings `want`. */
function covers(have: Rect | null | undefined, want: Rect | null): boolean {
  if (have === undefined) return false;
  return have === null || (!!want && want.x >= have.x && want.y >= have.y
    && want.x + want.width <= have.x + have.width && want.y + want.height <= have.y + have.height);
}

function documentRasters(document: CanvasDocument | null): Raster[] {
  if (!document) return [];
  const rasters: Raster[] = [];
  for (const layer of document.layers) {
    if (layer.raster) rasters.push(layer.raster);
    if (layer.mask) rasters.push(layer.mask.raster);
    if (layer.filterMask) rasters.push(layer.filterMask.raster);
  }
  if (document.selection) rasters.push(document.selection.mask);
  return rasters;
}

function storedQuality(): number {
  const value = Number(globalThis.localStorage?.getItem('compositor.jpegExportQuality'));
  return Number.isFinite(value) && value >= 0 && value <= 1 && globalThis.localStorage?.getItem('compositor.jpegExportQuality') !== null ? value : DEFAULT_JPEG.quality;
}
function storeQuality(value: number): void { try { globalThis.localStorage?.setItem('compositor.jpegExportQuality', String(value)); } catch { /* private mode */ } }
