/**
 * Fernwork Image v2 archive and v1 migration reader: ZIP with `manifest.json` and binary assets.
 * Validation limits continue to follow upstream IO/ProjectStore.swift (`validate`, `readPackage`): 30,000 px per side,
 * 100 Mpx of image pixels plus 100 Mpx of mask pixels, 10,000 layers, 4 MiB manifest, 512 MiB per
 * asset, safe relative paths only, hierarchy and live-mask graph validation, everything checked
 * before the live document is replaced.
 *
 * The v1 compatibility projection carries exact upstream values absent from that contract (origin/size/rotation/
 * flips/sampling, placed mask transforms, live-mask sources, resolution, active layer) travel in
 * `extensions["org.compositor.port"]`. Readers without it reconstruct them from the matrices.
 */

import {
  defaultBasic, defaultBrightnessContrast, defaultChannelMixer, defaultColour, defaultCurves, defaultExposure,
  defaultGradientMap, defaultGrain, defaultHueSaturation, defaultLevels, defaultPhotoFilter,
  isValidAdjustment,
} from '../core/adjustments';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import type { AssetRecord, LayerRecord, Matrix2D, ProjectManifestV1 } from '../../contracts';
import type {
  AdjustmentRecordV2, AssetRecordV2, LayerCommonV2, LayerRecordV2, ProjectHistoryV2, ProjectManifestV2,
} from '../../contracts-v2';
import type { HistorySnapshot, PersistedHistoryState } from '../core/history';
import {
  BLEND_MODE_SET, documentsEqual, hierarchyRecord, InvalidProjectError, layerPixelHeight, layerPixelWidth, MAX_LAYERS,
  LITE_DOCUMENT_LIMITS, PRO_DOCUMENT_LIMITS,
  newLayer, validateHierarchy, validateLiveMasks, type Guide, type BlendMode, type CanvasDocument, type Layer, type LayerAdjustment, type LayerShape,
  type DocumentLimits,
  renderedPlacement,
} from '../core/document';
import {
  concat, fromMatrix, isValidTransform, makeTransform, pixelToDocument, placing, scaling, toMatrix,
  LAYER_SAMPLINGS, type LayerTransform,
} from '../core/geometry';
import { compositeView } from '../core/composite';
import { prepareSampler } from '../core/resample';
import { applyAdjustment } from '../core/adjust/apply';
import { Raster, TILE } from '../core/raster';
import { isWebKitGtk } from '../platform/runtimeMemory';
import { vectorPathsForShape } from '../core/shape';
import { canStreamPng, pngDimensions, decodePng, decodePngNativeRGBA, encodePng, encodePngRasterStream } from './png';
import type { PsdCmykTransfer } from '../core/adjust/apply';
import { prepareStreamingSha256, sha256Hex } from './sha256';
import { normalizeArtboards } from '../core/artboards';
import { normalizeSwatchGroups, validSwatchGroups } from '../core/color/swatches';
import { parseCubeLut } from '../core/adjust/cube';
import { isValidMeshWarp } from '../core/meshWarp';
import { pngNeedsColorConversion, sniffImage } from './imageImport';
import type { RasterResidency } from '../core/storage';
import { convertStreamedPng, PngTileStreamDecoder, restoreStreamedPng, type StreamedPngRaster } from './pngStream';
import { readZipEntries, Zip64StreamWriter } from './zipStream';
import { validTextOnPath } from '../core/text/pathText';
import { validTextWarp } from '../core/text/warp';
import { productText } from '../product';

export const EXTENSION_KEY = 'org.compositor.port';
const MANIFEST_LIMIT = 4 * 1024 * 1024;
const ASSET_LIMIT = 512 * 1024 * 1024;

interface LayerExtension {
  transform: LayerTransform;
  maskPlacement?: LayerTransform | null;
  maskSourceId?: string | null;
}
interface PortExtension {
  resolution: number;
  activeLayerId: string | null;
  layers: Record<string, LayerExtension>;
}

export class ProjectError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; this.name = 'ProjectError'; }
}

function legacyRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('adjustment parameters');
  return value as Record<string, unknown>;
}

function legacySetting<T>(record: Record<string, unknown>, key: string, fallback: T): T {
  const value = record[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as T : fallback;
}

/** LayerAdjustment.swift's v1/v7 Codable shape is accepted only here, then becomes the strict live union. */
export function migrateLegacyAdjustment(value: unknown): LayerAdjustment {
  const record = legacyRecord(value);
  const kind = record.kind;
  let adjustment: LayerAdjustment;
  switch (kind) {
    case 'Hue/Saturation': {
      const hue = typeof record.hue === 'number' ? record.hue : 0;
      const saturation = typeof record.saturation === 'number' ? record.saturation : 0;
      const lightness = typeof record.lightness === 'number' ? record.lightness : 0;
      const colorize = typeof record.colorize === 'boolean' ? record.colorize : false;
      adjustment = { kind, schemaVersion: 1, parameters: { hue, saturation, lightness, colorize,
        settings: legacySetting(record, 'hsvSettings', defaultHueSaturation(hue, saturation, lightness, colorize)) } };
      break;
    }
    case 'Levels': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'levels', defaultLevels()) }; break;
    case 'Curves': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'curves', defaultCurves()) }; break;
    case 'Exposure': adjustment = { kind, schemaVersion: 1,
      parameters: legacySetting(record, 'exposureSettings', defaultExposure()) }; break;
    case 'Gradient Map': adjustment = { kind, schemaVersion: 1,
      parameters: legacySetting(record, 'gradientMapSettings', defaultGradientMap()) }; break;
    case 'Grain': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'grainSettings', defaultGrain()) }; break;
    case 'Basic': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', defaultBasic()) }; break;
    case 'Colour Lookup': adjustment = { kind, schemaVersion: 1,
      parameters: legacySetting(record, 'parameters', { resourceId: '', interpolation: 'tetrahedral' as const }) }; break;
    case 'Colour': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', defaultColour()) }; break;
    case 'Invert': adjustment = { kind, schemaVersion: 1, parameters: {} }; break;
    case 'Threshold': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', { level: 128 }) }; break;
    case 'Posterize': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', { levels: 4 }) }; break;
    case 'Brightness/Contrast': adjustment = { kind, schemaVersion: 1,
      parameters: legacySetting(record, 'parameters', defaultBrightnessContrast()) }; break;
    case 'Photo Filter': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', defaultPhotoFilter()) }; break;
    case 'Channel Mixer': adjustment = { kind, schemaVersion: 1, parameters: legacySetting(record, 'parameters', defaultChannelMixer()) }; break;
    default: invalid('adjustment parameters');
  }
  if (!isValidAdjustment(adjustment)) invalid('adjustment parameters');
  return adjustment;
}

export function legacyAdjustmentProjection(value: LayerAdjustment): Record<string, unknown> {
  switch (value.kind) {
    case 'Hue/Saturation': return { kind: value.kind, hue: value.parameters.hue, saturation: value.parameters.saturation,
      lightness: value.parameters.lightness, colorize: value.parameters.colorize, hsvSettings: value.parameters.settings };
    case 'Levels': return { kind: value.kind, levels: value.parameters };
    case 'Curves': return { kind: value.kind, curves: value.parameters };
    case 'Exposure': return { kind: value.kind, exposureSettings: value.parameters };
    case 'Gradient Map': return { kind: value.kind, gradientMapSettings: value.parameters };
    case 'Grain': return { kind: value.kind, grainSettings: value.parameters };
    case 'Basic': case 'Colour Lookup': case 'Colour': case 'Invert': case 'Threshold': case 'Posterize':
    case 'Brightness/Contrast': case 'Photo Filter': case 'Channel Mixer':
      return { kind: value.kind, parameters: value.parameters };
  }
}

// MARK: Encoding assets

export interface EncodedAsset { bytes: Uint8Array; mime: string; sha256: string }
const encodedCache = new WeakMap<Raster, EncodedAsset>();

// A retained file must fit the normal reader. Larger sources use the existing tiled PNG encoder.
function retainedSource(raster: Raster) {
  return raster.format !== 'rgba16' && raster.source && raster.source.bytes.length <= ASSET_LIMIT ? raster.source : null;
}

/** The raster's bytes as stored: its original file when unchanged, else a deterministic PNG. */
export function encodedAsset(raster: Raster): EncodedAsset {
  const cached = encodedCache.get(raster);
  if (cached) return cached;
  let asset: EncodedAsset;
  const source = retainedSource(raster);
  // V1 has no bit-depth field. RGBA16 is therefore canonicalized to a self-describing PNG16 asset;
  // retaining an original TIFF here would route reload through the legacy external RGBA8 decoder.
  if (raster.format === 'rgba16') {
    const bytes = encodePng(raster.toPixels16(), raster.width, raster.height, 4,
      { bitDepth: 16, limits: PRO_DOCUMENT_LIMITS });
    asset = { bytes, mime: 'image/png', sha256: sha256Hex(bytes) };
  } else if (source) asset = { bytes: source.bytes, mime: source.mime, sha256: source.sha256 };
  else {
    const bytes = encodePng(raster.toPixels(), raster.width, raster.height, raster.channels,
      { limits: PRO_DOCUMENT_LIMITS });
    asset = { bytes, mime: 'image/png', sha256: sha256Hex(bytes) };
  }
  encodedCache.set(raster, asset);
  return asset;
}

function extensionFor(mime: string): string {
  return mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : mime === 'image/heic' ? 'heic' : mime === 'image/tiff' ? 'tiff' : 'bin';
}

function matrix(transform: LayerTransform, width: number, height: number): Matrix2D {
  return toMatrix(pixelToDocument(transform, width, height));
}

/** The contract manifest for a document (EditorHandle.getManifest). */
export function buildManifest(document: CanvasDocument, name: string, activeLayerId: string | null): ProjectManifestV1 {
  const assets = new Map<string, AssetRecord>();
  const addAsset = (raster: Raster): string => {
    if (!assets.has(raster.id)) {
      const encoded = raster.archivedSource ?? encodedAsset(raster);
      assets.set(raster.id, {
        id: raster.id, path: `assets/${raster.id}.${extensionFor(encoded.mime)}`, mime: encoded.mime,
        width: raster.width, height: raster.height, sha256: encoded.sha256,
      });
    }
    return raster.id;
  };
  const extension: PortExtension = { resolution: document.resolution, activeLayerId, layers: {} };
  const layers: LayerRecord[] = document.layers.map((layer) => {
    const kind: LayerRecord['kind'] = layer.kind === 'group' ? 'group' : layer.kind === 'adjustment' ? 'adjustment'
      : layer.kind === 'vector' && layer.sourceShape ? 'shape' : 'raster';
    const record: LayerRecord = {
      id: layer.id, parentId: layer.parentId, name: layer.name, kind, visible: layer.visible, locked: layer.locks.all,
      opacity: layer.opacity, blendMode: layer.blendMode,
      transform: matrix(layer.transform, layerPixelWidth(layer), layerPixelHeight(layer)),
      clippedToBelow: layer.maskSourceId !== null,
      parameters: (layer.kind === 'adjustment' ? legacyAdjustmentProjection(layer.adjustment)
        : layer.kind === 'vector' ? layer.sourceShape ?? {} : {}) as Record<string, unknown>,
    };
    if (layer.raster) record.assetId = addAsset(layer.raster);
    if (layer.mask) {
      const placement = layer.mask.placement ?? layer.transform;
      record.mask = { assetId: addAsset(layer.mask.raster), transform: matrix(placement, layer.mask.raster.width, layer.mask.raster.height),
        linked: layer.mask.linked, enabled: layer.mask.enabled };
    }
    const ext: LayerExtension = { transform: layer.transform };
    if (layer.mask) ext.maskPlacement = layer.mask.placement;
    if (layer.maskSourceId) ext.maskSourceId = layer.maskSourceId;
    extension.layers[layer.id] = ext;
    return record;
  });
  return {
    format: 'fernwork-compositor', version: 1, id: document.id, name, width: document.width, height: document.height,
    colorSpace: 'srgb', layers, assets: [...assets.values()], extensions: { [EXTENSION_KEY]: extension },
  };
}

function v2Adjustment(value: LayerAdjustment): AdjustmentRecordV2 {
  switch (value.kind) {
    case 'Hue/Saturation': return value;
    case 'Levels': return value;
    case 'Curves': return value;
    case 'Exposure': return value;
    case 'Gradient Map': return value;
    case 'Grain': return value;
    case 'Basic': return value;
    case 'Colour Lookup': return value;
    case 'Colour': return value;
    case 'Invert': return value;
    case 'Threshold': return value;
    case 'Posterize': return value;
    case 'Brightness/Contrast': return value;
    case 'Photo Filter': return value;
    case 'Channel Mixer': return value;
  }
}

function liveAdjustment(value: AdjustmentRecordV2): LayerAdjustment {
  switch (value.kind) {
    case 'Hue/Saturation': return value;
    case 'Levels': return value;
    case 'Curves': return value;
    case 'Exposure': return value;
    case 'Gradient Map': return value;
    case 'Grain': return value;
    case 'Basic': return value;
    case 'Colour Lookup': return value;
    case 'Colour': return value;
    case 'Invert': return value;
    case 'Threshold': return value;
    case 'Posterize': return value;
    case 'Brightness/Contrast': return value;
    case 'Photo Filter': return value;
    case 'Channel Mixer': return value;
  }
}

interface V2BuildContext {
  assets: Map<string, AssetRecordV2>;
  rasters: Map<string, Raster>;
  binaryAssets: Map<string, Uint8Array>;
  deferEncoding?: boolean;
  transferIds?: Map<Uint8Array | Float32Array, string>;
}

interface SerializedSelectionV2 {
  readonly assetId: string;
  readonly x: number;
  readonly y: number;
  readonly antialiased: boolean;
}

// These affect the composite. Keep the tables out of JSON, including every history snapshot.
interface PhotoshopRender {
  psdOpaqueCanvas?: boolean;
  psdColorMode?: number;
  psdGrayTransfer?: Float32Array;
  psdCmykTransfer?: PsdCmykTransfer;
}
interface PhotoshopRecord {
  opaque?: boolean;
  mode?: number;
  gray?: string;
  cmyk?: { inverseSize: number; inverse: string; forwardSize: number; forward: string };
}

function photoshopRecord(source: CanvasDocument | LayerAdjustment, context: V2BuildContext): PhotoshopRecord | undefined {
  const { psdOpaqueCanvas: opaque, psdColorMode: mode, psdGrayTransfer: gray, psdCmykTransfer: cmyk } = source as PhotoshopRender;
  if (mode === undefined && opaque === undefined && !gray && !cmyk) return undefined;
  const store = (table: Uint8Array | Float32Array): string => {
    const ids = context.transferIds ??= new Map();
    const known = ids.get(table);
    if (known) return known;
    const bytes = new Uint8Array(table.buffer, table.byteOffset, table.byteLength);
    const sha256 = sha256Hex(bytes), id = `psd-table-${sha256}`;
    context.assets.set(id, { id, path: `assets/${id}.bin`, mime: 'application/octet-stream', sha256, role: 'embedded' });
    context.binaryAssets.set(id, bytes);
    ids.set(table, id);
    return id;
  };
  return { opaque, mode, gray: gray && store(gray), cmyk: cmyk && { inverseSize: cmyk.inverseSize,
    inverse: store(cmyk.inverse), forwardSize: cmyk.forwardSize, forward: store(cmyk.forward) } };
}

interface V2DocumentExtras {
  readonly photoshop?: PhotoshopRecord;
  readonly guides: NonNullable<CanvasDocument['guides']>;
  /** Resource bytes remain global ZIP assets; documents carry only their references. */
  readonly resources: readonly string[];
  readonly fonts: NonNullable<CanvasDocument['fonts']>;
  readonly selection: SerializedSelectionV2 | null;
  readonly swatches: NonNullable<CanvasDocument['swatches']>;
}

type V2DocumentSource = Pick<ProjectManifestV2,
  'id' | 'width' | 'height' | 'resolution' | 'globalLightAngle' | 'layers' | 'artboards'>
  & Partial<Pick<ProjectManifestV2, 'guides' | 'fonts' | 'swatches'>>
  & Partial<Pick<V2DocumentExtras, 'resources' | 'selection' | 'photoshop'>>;

function addV2Asset(context: V2BuildContext, raster: Raster, role: AssetRecordV2['role']): string {
  const occupied = context.assets.get(raster.id);
  if (occupied && occupied.role !== role) throw new ProjectError('invalid', `Asset ID ${raster.id} is used for incompatible roles.`);
  if (!context.assets.has(raster.id)) {
    const original = retainedSource(raster);
    const encoded = context.deferEncoding
      ? { mime: original?.mime ?? 'image/png', sha256: original?.sha256 ?? '' }
      : encodedAsset(raster);
    context.assets.set(raster.id, { id: raster.id, path: `assets/${raster.id}.${extensionFor(encoded.mime)}`,
      mime: encoded.mime, width: raster.width, height: raster.height, channels: raster.channels,
      sha256: encoded.sha256, role });
    context.rasters.set(raster.id, raster);
  }
  return raster.id;
}

function v2DocumentExtras(document: CanvasDocument, context: V2BuildContext): V2DocumentExtras {
  return {
    photoshop: photoshopRecord(document, context),
    guides: document.guides ?? [],
    resources: (document.resources ?? []).map((resource) => resource.id),
    fonts: document.fonts ?? [],
    selection: document.selection ? { assetId: addV2Asset(context, document.selection.mask, 'mask'),
      x: document.selection.x, y: document.selection.y, antialiased: document.selection.antialiased } : null,
    swatches: document.swatches ?? [],
  };
}

// A PSD stroke carries raw RGBA samples. Old v2 files have JSON's numeric keys for the typed array.
type StrokePattern = { width: number; height: number; x: number; y: number; id: string; name: string; linked: boolean };
type StrokeEffect<T> = { psdPattern?: StrokePattern & { data: T } };

function v2Effect(effect: Layer['effects'][number], context: V2BuildContext) {
  const pattern = effect.kind === 'stroke' && (effect as StrokeEffect<Uint8Array>).psdPattern;
  if (!pattern) return effect;
  const { data, ...fields } = pattern;
  const sha256 = sha256Hex(data), id = `psd-stroke-${sha256}`;
  context.assets.set(id, { id, path: `assets/${id}.bin`, mime: 'application/x-fernwork-rgba8', sha256, role: 'pattern' });
  context.binaryAssets.set(id, data);
  return { ...effect, psdPattern: { ...fields, data: id } };
}

function liveEffect(effect: Layer['effects'][number], resources: ReadonlyMap<string, NonNullable<CanvasDocument['resources']>[number]>) {
  const pattern = effect.kind === 'stroke' && (effect as StrokeEffect<string | Record<string, number>>).psdPattern;
  if (!pattern) return effect;
  const { data, width, height } = pattern;
  const asset = typeof data === 'string' ? resources.get(data) : undefined;
  let bytes = asset?.role === 'pattern' ? asset.bytes : undefined;
  if (data && typeof data === 'object') {
    const values = Object.values(data);
    if (values.every((v, i) => v === data[i] && Number.isInteger(v) && v >= 0 && v <= 255)) bytes = Uint8Array.from(values);
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || !num(pattern.x) || !num(pattern.y)
    || typeof pattern.id !== 'string' || typeof pattern.name !== 'string' || typeof pattern.linked !== 'boolean'
    || !bytes || bytes.length !== width * height * 4) invalid('stroke pattern');
  return { ...effect, psdPattern: { ...pattern, data: bytes } };
}

type PhotoshopLayer = Pick<LayerCommonV2, 'psdIsolated' | 'psdKnockout' | 'psdBlendInteriorEffects' | 'psdBlendClippedElements'>;

function photoshopLayerFields(source: Layer | LayerCommonV2): PhotoshopLayer {
  const { psdIsolated, psdKnockout, psdBlendInteriorEffects, psdBlendClippedElements } = source as PhotoshopLayer;
  if ([psdIsolated, psdBlendInteriorEffects, psdBlendClippedElements].some((v) => v !== undefined && typeof v !== 'boolean')
    || (psdKnockout !== undefined && typeof psdKnockout !== 'boolean' && psdKnockout !== 'shallow' && psdKnockout !== 'deep')) {
    invalid('Photoshop layer blending');
  }
  return {
    ...(psdIsolated === undefined ? {} : { psdIsolated }),
    ...(psdKnockout === undefined ? {} : { psdKnockout }),
    ...(psdBlendInteriorEffects === undefined ? {} : { psdBlendInteriorEffects }),
    ...(psdBlendClippedElements === undefined ? {} : { psdBlendClippedElements }),
  };
}

function v2Layer(layer: Layer, context: V2BuildContext): LayerRecordV2 {
  const common: LayerCommonV2 = {
    ...photoshopLayerFields(layer),
    id: layer.id, parentId: layer.parentId, name: layer.name, visible: layer.visible, opacity: layer.opacity,
    fillOpacity: layer.fillOpacity ?? 1, blendMode: layer.blendMode, blendIf: layer.blendIf ?? null,
    locks: layer.locks,
    colorLabel: layer.colorLabel, transform: layer.transform, warp: layer.warp ?? null, crop: layer.crop ?? null,
    mask: layer.mask ? { assetId: addV2Asset(context, layer.mask.raster, 'mask'), transform: layer.mask.placement,
      linked: layer.mask.linked, enabled: layer.mask.enabled, ...(layer.mask.defaultColor === undefined
        ? {} : { defaultColor: layer.mask.defaultColor }) } : null,
    filterMask: layer.filterMask ? { assetId: addV2Asset(context, layer.filterMask.raster, 'mask'),
      transform: layer.filterMask.placement, linked: layer.filterMask.linked, enabled: layer.filterMask.enabled,
      ...(layer.filterMask.defaultColor === undefined ? {} : { defaultColor: layer.filterMask.defaultColor }) } : null,
    vectorMask: layer.vectorMask ? { ...layer.vectorMask, schemaVersion: 1, density: layer.vectorMask.density ?? 1,
      feather: layer.vectorMask.feather ?? 0, paths: layer.vectorMask.paths.map(v2VectorPath) } : null, clippedTo: layer.maskSourceId,
    effects: layer.effects.map((effect) => v2Effect(effect, context)), filters: layer.filters ?? [],
  };
  const preview = layer.raster ? addV2Asset(context, layer.raster, 'image') : null;
  switch (layer.kind) {
    case 'group': return { ...common, kind: 'group' };
    case 'adjustment': {
      const photoshop = photoshopRecord(layer.adjustment, context);
      const adjustment = v2Adjustment(layer.adjustment);
      return { ...common, kind: 'adjustment', adjustment: photoshop ? Object.assign({ ...adjustment },
        { psdGrayTransfer: undefined, psdCmykTransfer: undefined, photoshop }) : adjustment };
    }
    case 'fill': return { ...common, kind: 'fill', fill: (layer as import('../core/model').FillLayer).fill };
    case 'vector': {
      const value = layer as Partial<import('../core/model').VectorLayer>;
      const shape = layer.sourceShape;
      const sourceShape = shape ? { ...shape, schemaVersion: 1 as const } : null;
      const style = value.style ?? { fill: null, stroke: null };
      return { ...common, kind: 'vector', paths: (value.paths ?? []).map(v2VectorPath), style: { ...style, schemaVersion: 1 },
        previewAssetId: preview, sourceShape };
    }
    case 'text': {
      const value = layer as import('../core/model').TextLayer;
      return { ...common, kind: 'text', textSchemaVersion: 1, text: value.text, runs: value.runs,
        paragraphs: value.paragraphs, box: value.box,
        alignment: value.alignment, previewAssetId: preview, previewTransform: renderedPlacement(value),
        ...(value.textPath ? { textPath: { ...value.textPath, schemaVersion: 1 as const, path: v2VectorPath(value.textPath.path) } } : {}),
        ...(value.textWarp ? { textWarp: { ...value.textWarp, schemaVersion: 1 as const } } : {}) };
    }
    case 'embedded': {
      const value = layer as import('../core/model').EmbeddedLayer;
      return { ...common, kind: 'embedded', content: value.content, previewAssetId: preview };
    }
    default: return { ...common, kind: 'pixel', assetId: preview };
  }
}

function v2VectorPath(path: import('../core/model').VectorPath): import('../../contracts-v2').VectorPathRecordV2 {
  return { schemaVersion: 1, closed: path.closed, fillRule: path.fillRule ?? 'nonzero', points: path.points.map((point) => ({
    anchor: point.anchor, in: point.in, out: point.out, kind: point.kind ?? 'corner',
  })) };
}

function manifestV2WithContext(document: CanvasDocument, name: string, activeLayerId: string | null,
  context: V2BuildContext): ProjectManifestV2 {
  for (const resource of document.resources ?? []) {
    if (context.assets.has(resource.id)) continue;
    const hash = sha256Hex(resource.bytes);
    context.assets.set(resource.id, { id: resource.id, path: `assets/resource-${hash}.bin`, mime: resource.mime,
      sha256: hash, role: resource.role });
    context.binaryAssets.set(resource.id, resource.bytes);
  }
  const layers = document.layers.map((layer) => v2Layer(layer, context));
  const extras = v2DocumentExtras(document, context);
  return { format: 'fernwork-image', version: 2, id: document.id, name, width: document.width, height: document.height,
    resolution: document.resolution, globalLightAngle: document.globalLightAngle ?? 120,
    colorSpace: 'srgb', activeLayerId, layers, artboards: document.artboards ?? [],
    ...extras, assets: [...context.assets.values()] };
}

/** Native v2 manifest. `buildManifest` remains the v1 compatibility projection for EditorHandle. */
export function buildManifestV2(document: CanvasDocument, name: string, activeLayerId: string | null): ProjectManifestV2 {
  return manifestV2WithContext(document, name, activeLayerId, { assets: new Map(), rasters: new Map(), binaryAssets: new Map() });
}

/** Writes the ZIP archive. Assets are stored uncompressed (already compressed images). */
export function writeArchive(document: CanvasDocument, name: string, activeLayerId: string | null,
  history?: PersistedHistoryState): { blob: Blob; manifest: ProjectManifestV2 } {
  const context: V2BuildContext = { assets: new Map(), rasters: new Map(), binaryAssets: new Map() };
  const manifest = manifestV2WithContext(document, name, activeLayerId, context);
  const files: Zippable = {};
  if (history) manifest.history = writeHistory(history, name, context, files);
  manifest.assets = [...context.assets.values()];
  const json = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  if (json.byteLength > MANIFEST_LIMIT) throw new ProjectError('too-large', 'The project manifest exceeds 4 MiB.');
  files['manifest.json'] = [json, { level: 6 }];
  for (const asset of manifest.assets) {
    const raster = context.rasters.get(asset.id);
    if (raster) files[asset.path] = [encodedAsset(raster).bytes, { level: 0 }];
    else {
      const bytes = context.binaryAssets.get(asset.id);
      if (bytes) files[asset.path] = [bytes, { level: 0 }];
    }
  }
  const zipped = zipSync(files, { mtime: new Date('2026-01-01T00:00:00Z') });
  return { blob: new Blob([zipped as BlobPart], { type: 'application/zip' }), manifest };
}

const PREVIEW = 'preview.png';
const PREVIEW_SIDE = 256;
const PREVIEW_LIMIT = 300_000;

/** A disposable composite, never an editable layer or a historical version. Avoid building
 * full-resolution mipmaps just to sample a thumbnail. Skip unsupported live effects. */
function projectPreview(document: CanvasDocument): Uint8Array | null {
  if (document.width * document.height < 4_000_000 ||
    // The archive writer has no prepared vector cache. A missing mask or shape can reveal hidden pixels.
    document.layers.some(layer => layer.effects?.length || layer.filters?.length ||
      layer.vectorMask?.enabled || layer.kind === 'vector')) return null;
  try {
    const scale = PREVIEW_SIDE / Math.max(document.width, document.height);
    const width = Math.max(1, Math.round(document.width * scale));
    const height = Math.max(1, Math.round(document.height * scale));
    const result = compositeView(document, width, height, scaling(document.width / width, document.height / height), {
      sampler: (raster, sampling) => prepareSampler(raster, sampling, raster.width),
      adjust: applyAdjustment,
    });
    // In WebKitGTK, compressing a small PNG in one pass first slows down the
    // subsequent streaming deflater. Even stored, the preview fits PREVIEW_LIMIT.
    const level = isWebKitGtk(globalThis.navigator?.userAgent ?? '') ? 0 : 1;
    return result.adjustmentsApplied ? encodePng(result.rgba, width, height, 4, { level }) : null;
  } catch { return null; } // A preview failure must never prevent saving the document.
}

type SerializedHistoryDocumentV2 = Pick<V2DocumentSource,
  'id' | 'width' | 'height' | 'resolution' | 'globalLightAngle' | 'layers' | 'artboards'> & V2DocumentExtras;

/**
 * A4 large-document writer: PNG rows and ZIP entries are pushed incrementally. The returned Blob
 * consists of bounded ZIP chunks; no contiguous raster or archive `Uint8Array` is constructed.
 */
export async function writeArchiveStreaming(document: CanvasDocument, name: string, activeLayerId: string | null,
  residency?: RasterResidency, history?: PersistedHistoryState,
  emitChunk?: (chunk: Uint8Array) => void | Promise<void>,
  progress?: (bytes: number) => Promise<void>): Promise<{ blob: Blob; manifest: ProjectManifestV2;
    sourceHeaders: ReadonlyMap<string, { size: number; prefix: Uint8Array }>;
    metrics: { readonly emittedChunks: number; readonly emittedBytes: number; readonly copiedBytes: number } }> {
  const context: V2BuildContext = { assets: new Map(), rasters: new Map(), binaryAssets: new Map(), deferEncoding: true };
  const manifest = manifestV2WithContext(document, name, activeLayerId, context);
  const extraFiles = new Map<string, Uint8Array>();
  if (history) manifest.history = writeHistoryStreaming(history, name, context, extraFiles);
  const sourceHeaders = new Map<string, { size: number; prefix: Uint8Array }>();
  const zip = new Zip64StreamWriter(emitChunk);
  const drain = async () => {
    await zip.drain();
    await progress?.(zip.metrics.emittedBytes);
  };
  const preview = projectPreview(document);
  if (preview) {
    sourceHeaders.set(PREVIEW, { size: preview.length, prefix: preview });
    await zip.add(PREVIEW, input => input.push(preview, true));
  }
  const makeHasher = await prepareStreamingSha256();
  for (const record of [...context.assets.values()]) {
    const hash = makeHasher();
    const raster = context.rasters.get(record.id);
    const binary = context.binaryAssets.get(record.id);
    await zip.add(record.path, async (input) => {
      const source = raster && retainedSource(raster);
      const data = source?.bytes ?? binary;
      if (source) {
        sourceHeaders.set(record.path, { size: source.bytes.length, prefix: source.bytes.slice(0, 256) });
      }
      if (data) {
        // Retained originals can be hundreds of MB. Bound both hashing and the output queue.
        const block = 1024 * 1024;
        for (let at = 0; at < data.length; at += block) {
          const chunk = data.subarray(at, at + block);
          hash.update(chunk); input.push(chunk);
          await drain();
        }
        input.push(new Uint8Array(), true);
      } else if (raster) {
        const stride = raster.width * raster.channels * (raster.format === 'rgba16' ? 2 : 1);
        // Keep ordinary photos on tile boundaries. For very wide or deep layers
        // split the tile row evenly, keeping each uncompressed band within 8 MiB.
        let bandRows = TILE;
        while (bandRows > 1 && bandRows * stride > 8 * 1024 * 1024) bandRows /= 2;
        await encodePngRasterStream(raster, (chunk) => { hash.update(chunk); input.push(chunk); },
          { bitDepth: raster.format === 'rgba16' ? 16 : 8, limits: PRO_DOCUMENT_LIMITS, residency,
            filter: 'none', level: 1, bandRows, drain });
        input.push(new Uint8Array(), true);
      } else throw new ProjectError('missing-image', `Asset ${record.id} has no bytes.`);
    });
    context.assets.set(record.id, { ...record, sha256: hash.digestHex() });
  }
  for (const [path, bytes] of extraFiles) {
    await zip.add(path, (input) => { input.push(bytes, true); });
  }
  manifest.assets = [...context.assets.values()];
  const json = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  if (json.byteLength > MANIFEST_LIMIT) throw new ProjectError('too-large', 'The project manifest exceeds 4 MiB.');
  await zip.add('manifest.json', (input) => { input.push(json, true); });
  const blob = zip.finish();
  await zip.drain();
  return { blob, manifest, sourceHeaders, metrics: zip.metrics };
}

function writeHistoryStreaming(state: PersistedHistoryState, name: string, context: V2BuildContext,
  files: Map<string, Uint8Array>): ProjectHistoryV2 {
  if (!state.enabled) return { schemaVersion: 1, enabled: false, retainedByteLimit: state.retainedByteLimit,
    cursor: 0, commands: [], snapshots: [] };
  const snapshots: ProjectHistoryV2['snapshots'][number][] = [];
  const ids = new Map<HistorySnapshot, string>();
  const snapshotId = (snapshot: HistorySnapshot): string => {
    const known = ids.get(snapshot);
    if (known) return known;
    const id = `snapshot-${ids.size + 1}`, path = `history/snapshots/${id}.json`;
    ids.set(snapshot, id);
    const built = snapshot.document ? manifestV2WithContext(snapshot.document, name, snapshot.activeLayerId, context) : null;
    const value: HistorySnapshotFile = {
      document: snapshot.document && built ? historyDocument(snapshot.document, built) : null,
      activeLayerId: snapshot.activeLayerId,
      revision: snapshot.revision,
      tileRasters: [],
    };
    files.set(path, new TextEncoder().encode(JSON.stringify(value)));
    snapshots.push({ id, path, activeLayerId: snapshot.activeLayerId, revision: snapshot.revision });
    return id;
  };
  const commands = [...state.past, ...state.future].map((command) => ({
    name: command.name, before: snapshotId(command.before), after: snapshotId(command.after),
  }));
  return { schemaVersion: 1, enabled: true, retainedByteLimit: state.retainedByteLimit,
    cursor: state.past.length, commands, snapshots };
}

interface HistorySnapshotFile {
  document: SerializedHistoryDocumentV2 | null;
  activeLayerId: string | null;
  revision: number;
  tileRasters?: readonly { id: string; width: number; height: number; channels: 1 | 4; format?: string; tiles: readonly (string | null)[] }[];
}

function historyDocument(document: CanvasDocument, built: ProjectManifestV2): SerializedHistoryDocumentV2 {
  const supported = new Set<string>([
    'id', 'width', 'height', 'resolution', 'globalLightAngle', 'layers', 'artboards', 'guides', 'resources', 'fonts', 'selection',
    'swatches', 'psdColorMode', 'psdOpaqueCanvas', 'psdGrayTransfer', 'psdCmykTransfer',
    // A worker request key and its temporary preview expire when the colour tables arrive.
    'psdProgressivePreview', 'psdColorTransferKey',
  ]);
  // A newly added document field must fail loudly until its archive representation is defined.
  for (const key of Object.keys(document) as (keyof CanvasDocument)[]) {
    if (!supported.has(key)) throw new ProjectError('encode', `History cannot encode document field ${String(key)}.`);
  }
  const source = built as ProjectManifestV2 & V2DocumentExtras;
  return { id: built.id, width: built.width, height: built.height, resolution: built.resolution,
    globalLightAngle: built.globalLightAngle, layers: built.layers, artboards: built.artboards,
    photoshop: source.photoshop, guides: source.guides, resources: source.resources, fonts: source.fonts, selection: source.selection, swatches: source.swatches };
}

function writeHistory(state: PersistedHistoryState, name: string, context: V2BuildContext, files: Zippable): ProjectHistoryV2 {
  if (!state.enabled) return { schemaVersion: 1, enabled: false, retainedByteLimit: state.retainedByteLimit,
    cursor: 0, commands: [], snapshots: [] };
  const commands = [...state.past, ...state.future];
  const liveRasterIds = new Set(context.rasters.keys());
  const snapshots: ProjectHistoryV2['snapshots'][number][] = [];
  const ids = new Map<HistorySnapshot, string>();
  const snapshotId = (snapshot: HistorySnapshot): string => {
    const known = ids.get(snapshot);
    if (known) return known;
    const id = `snapshot-${ids.size + 1}`;
    ids.set(snapshot, id);
    const path = `history/snapshots/${id}.json`;
    const built = snapshot.document ? manifestV2WithContext(snapshot.document, name, snapshot.activeLayerId, context) : null;
    const tileRasters: NonNullable<HistorySnapshotFile['tileRasters']>[number][] = [];
    for (const layer of snapshot.document?.layers ?? []) {
      for (const raster of [layer.raster, layer.mask?.raster ?? null]) {
        if (!raster || liveRasterIds.has(raster.id) || tileRasters.some((item) => item.id === raster.id)) continue;
        const tiles = raster.tiles.map((tile) => {
          if (!tile) return null;
          // 16-bit tiles are stored as their little-endian bytes; the raster's format says how to read them.
          const bytes = new Uint8Array(tile.buffer, tile.byteOffset, tile.byteLength);
          const hash = sha256Hex(bytes);
          const assetId = `history-tile-${hash}`;
          const path = `history/tiles/${hash}.bin`;
          if (!context.assets.has(assetId)) {
            context.assets.set(assetId, { id: assetId, path, mime: 'application/octet-stream', sha256: hash, role: 'history-tile' });
            files[path] = [bytes, { level: 0 }];
          }
          return assetId;
        });
        tileRasters.push({ id: raster.id, width: raster.width, height: raster.height, channels: raster.channels, format: raster.format, tiles });
      }
    }
    const value: HistorySnapshotFile = { document: built && snapshot.document ? historyDocument(snapshot.document, built) : null,
      activeLayerId: snapshot.activeLayerId, revision: snapshot.revision, tileRasters };
    files[path] = [new TextEncoder().encode(JSON.stringify(value)), { level: 6 }];
    snapshots.push({ id, path, activeLayerId: snapshot.activeLayerId, revision: snapshot.revision });
    return id;
  };
  const records = commands.map((command) => ({ name: command.name, before: snapshotId(command.before), after: snapshotId(command.after) }));
  return { schemaVersion: 1, enabled: true, retainedByteLimit: state.retainedByteLimit,
    cursor: state.past.length, commands: records, snapshots };
}

// MARK: Reading

export type ImageDecoder = (bytes: Uint8Array, mime: string) => Promise<{
  width: number; height: number; channels: 1 | 4; data: Uint8Array | Uint16Array; bitDepth?: 8 | 16;
}>;

/** Rejects absolute paths, drive letters, backslashes and any `..` segment. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.length > 1024) return false;
  if (/^[\\/]|^[A-Za-z]:|\\/.test(path)) return false;
  if (path.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) return false;
  return !/[\u0000-\u001f]/.test(path);
}

function num(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function invalid(detail: string): never { throw new ProjectError('invalid', productText(`This is not a valid berg:work Image project, or its metadata is damaged (${detail}).`)); }

export interface LoadedProject {
  document: CanvasDocument;
  name: string;
  activeLayerId: string | null;
  history?: PersistedHistoryState;
  damaged?: string[];
}

interface StreamedArchive {
  readonly entries: Record<string, Uint8Array>;
  readonly png: ReadonlyMap<string, StreamedPngRaster>;
}

async function unzipBlobStreaming(blob: Blob, residency?: RasterResidency,
  limits: DocumentLimits = LITE_DOCUMENT_LIMITS, partial = false,
  showPreview?: (preview: Blob) => void): Promise<StreamedArchive> {
  const entries: Record<string, Uint8Array> = Object.create(null);
  const png = new Map<string, StreamedPngRaster>();
  const makeHasher = await prepareStreamingSha256();
  // Blob streams can keep satisfying reads in microtasks for an entire layer.
  // Leave the main thread time to paint the preview and accept input during decode.
  let lastYield = performance.now();
  for await (const file of readZipEntries(blob, partial)) {
    if (file.name === PREVIEW) {
      if (showPreview && file.stored && file.size <= PREVIEW_LIMIT) {
        try {
          const bytes = new Uint8Array(await file.stored.arrayBuffer());
          pngDimensions(bytes, { maxSide: PREVIEW_SIDE, maxPixels: PREVIEW_SIDE ** 2 });
          showPreview(new Blob([bytes], { type: 'image/png' }));
        } catch { /* Optional, never used to reconstruct pixels. */ }
      }
      continue;
    }
    try {
      // Retained sources can be any PNG, including indexed, Adam7, tRNS and ICC. Inspect just
      // IHDR and the start of the next chunks before committing to the scratch-backed decoder.
      const stream = residency && file.stored && file.name.toLowerCase().endsWith('.png')
        && canStreamPng(new Uint8Array(await file.stored.slice(0, 54).arrayBuffer()), limits);
      const maximum = stream ? Math.max(ASSET_LIMIT, limits.maxPixels * 8 + 128 * 1024 * 1024) : ASSET_LIMIT;
      if (file.size > maximum) throw new ProjectError('too-large', 'A file inside the project exceeds the supported size.');
      const decoder = stream && residency ? new PngTileStreamDecoder(residency, limits, makeHasher()) : null;
      const bytes = decoder ? null : new Uint8Array(file.size);
      let length = 0;
      for await (const chunk of file.chunks) {
        if (length + chunk.byteLength > file.size) invalid('ZIP entry exceeds declared size');
        if (decoder) { decoder.push(chunk); await decoder.idle(); }
        else bytes!.set(chunk, length);
        length += chunk.byteLength;
        if (showPreview && performance.now() - lastYield >= 48) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
      if (length !== file.size) invalid('ZIP entry size');
      if (decoder) png.set(file.name, await decoder.finish());
      else entries[file.name] = bytes!;
    } catch (error) {
      // Let the document reader identify affected layers. Never install damaged bytes.
      if (!partial || !file.name.startsWith('assets/') && !file.name.startsWith('history/')) throw error;
    }
  }
  return { entries, png };
}

/** Check the newly written ZIP64 file in place, before releasing the journal. No raster is inflated here. */
export async function verifyProjectSave(blob: Blob, manifest: ProjectManifestV2, limits: DocumentLimits,
  sourceHeaders?: ReadonlyMap<string, { size: number; prefix: Uint8Array }>,
  progress?: (bytes: number) => Promise<void>): Promise<VerifiedProject> {
  let checked = 0;
  const assets = new Map(manifest.assets.map((asset) => [asset.path, asset]));
  // Distinct resources can have the same content-addressed path.
  const remaining = new Set(assets.keys());
  const snapshots = new Map(manifest.history?.snapshots.map((item) => [item.path, item]));
  const makeHasher = await prepareStreamingSha256();
  let saved: ProjectManifestV2 | undefined;
  const entries: Record<string, Uint8Array> = Object.create(null);
  for await (const file of readZipEntries(blob)) {
    if (!file.stored || file.size !== file.stored.size || !isSafeRelativePath(file.name)) invalid('saved ZIP entry');
    if (file.name === PREVIEW) {
      const expected = sourceHeaders?.get(PREVIEW);
      if (!expected || file.size !== expected.size) invalid('saved preview');
      const bytes = new Uint8Array(await file.stored.arrayBuffer());
      if (expected.prefix.some((byte, i) => byte !== bytes[i])) invalid('saved preview');
    } else if (file.name === 'manifest.json') {
      if (saved || file.size > MANIFEST_LIMIT) invalid('saved manifest');
      const json = new TextDecoder().decode(await file.stored.arrayBuffer());
      if (json !== JSON.stringify(manifest, null, 2)) invalid('saved manifest');
      saved = JSON.parse(json);
    } else if (snapshots.has(file.name)) {
      if (!file.size || file.size > MANIFEST_LIMIT) invalid('saved history');
      const bytes = new Uint8Array(await file.stored.arrayBuffer());
      const snapshot: HistorySnapshotFile = JSON.parse(new TextDecoder().decode(bytes));
      if (snapshot?.revision !== snapshots.get(file.name)!.revision ||
        (snapshot.document !== null && !Array.isArray(snapshot.document?.layers))) invalid('saved history');
      entries[file.name] = bytes;
      snapshots.delete(file.name);
    } else {
      const asset = assets.get(file.name);
      if (!asset || !file.size) invalid('saved asset');
      remaining.delete(file.name);
      const resource = asset.role !== 'image' && asset.role !== 'mask';
      if (resource && file.size > ASSET_LIMIT) invalid('saved resource size');
      // Keep exactly the resource bytes verified here for the reopen check.
      const bytes = resource ? new Uint8Array(file.size) : null;
      const hash = makeHasher();
      let offset = 0;
      for await (const chunk of file.chunks) {
        bytes?.set(chunk, offset);
        offset += chunk.length;
        hash.update(chunk);
        checked += chunk.length;
        await progress?.(checked);
      }
      if (offset !== file.size || hash.digestHex() !== asset.sha256) invalid('saved asset checksum');
      if (bytes) {
        entries[file.name] = bytes;
        continue;
      }
      const header = new Uint8Array(await file.stored.slice(0, 256).arrayBuffer());
      const source = sourceHeaders?.get(file.name);
      if (source) {
        // Compare with the already decoded original. Some HEIF brand boxes exceed the probe size.
        if (file.size !== source.size || source.prefix.some((byte, i) => byte !== header[i])) invalid('saved image header');
      } else if (asset.mime !== 'image/x-camera-raw' && asset.mime !== 'image/x-adobe-dng'
        && sniffImage(header) !== asset.mime) invalid('saved image type');
      if (asset.mime === 'image/png') {
        const { width, height } = pngDimensions(header, limits);
        if (width !== asset.width || height !== asset.height) invalid('saved PNG dimensions');
      }
    }
  }
  if (!saved || remaining.size || snapshots.size) invalid('missing saved entry');
  return { manifest: saved, entries };
}

/** What `verifyProjectSave` has read back: the manifest and every small file, without the pixels. */
export interface VerifiedProject { readonly manifest: ProjectManifestV2; readonly entries: Record<string, Uint8Array> }

/**
 * Runs the same strict layer, resource and history checks as Open on a file whose bytes are sound. Null when it opens whole, else
 * the names of the layers that would lose something, as far as they are known. Never a reason not to save: the program can hold
 * what the reader does not accept, and refusing would leave the work nowhere to go.
 */
export async function reopenLosses({ manifest, entries }: VerifiedProject, limits: DocumentLimits): Promise<string[] | null> {
  try { await readV2Archive(manifest, entries, new Map(), null, limits); return null; } catch { /* find out where */ }
  const damaged = new Set<string>();
  try { await readV2Archive(manifest, entries, new Map(), null, limits, undefined, damaged); } catch { return []; }
  return [...new Set(manifest.layers.map((layer) => layer.name))].filter((name) => name.trim() && damaged.has(name));
}

/** Parses, validates and decodes an archive. Nothing is installed until everything succeeded. */
export async function readArchive(blob: Blob, decodeImage: ImageDecoder, limits: DocumentLimits = LITE_DOCUMENT_LIMITS,
  residency?: RasterResidency, partial = false, showPreview?: (preview: Blob) => void): Promise<LoadedProject> {
  let archive: StreamedArchive;
  try {
    archive = await unzipBlobStreaming(blob, residency, limits, partial, showPreview);
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProjectError('invalid', `This file is not a readable project archive: ${detail}`);
  }
  const { entries } = archive;
  const damaged = partial ? new Set<string>() : undefined;
  const manifestBytes = entries['manifest.json'];
  if (!manifestBytes) invalid('manifest.json is missing');
  if (manifestBytes.byteLength > MANIFEST_LIMIT) throw new ProjectError('too-large', 'The project manifest exceeds 4 MiB.');
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(manifestBytes)) as unknown; } catch { invalid('manifest is not JSON'); }
  const discriminator = parsed as { format?: unknown; version?: unknown };
  if (discriminator.format === 'fernwork-image') {
    if (discriminator.version !== 2) throw new ProjectError('version', `This project uses format version ${String(discriminator.version)}. This editor supports version 2.`);
    return readV2Archive(parsed as ProjectManifestV2, entries, archive.png, decodeImage, limits, residency, damaged);
  }
  const manifest = parsed as ProjectManifestV1;
  if (manifest.format !== 'fernwork-compositor') invalid('unknown format');
  if (manifest.version !== 1) throw new ProjectError('version', `This project uses format version ${String(manifest.version)}. This editor supports version 1.`);
  if (manifest.colorSpace !== 'srgb') invalid('colour space');
  if (!Number.isInteger(manifest.width) || !Number.isInteger(manifest.height) || manifest.width < 1 || manifest.height < 1
    || manifest.width > limits.maxSide || manifest.height > limits.maxSide || manifest.width * manifest.height > limits.maxPixels) throw new ProjectError('too-large', 'This project exceeds the supported canvas size.');
  if (!Array.isArray(manifest.layers) || !Array.isArray(manifest.assets) || manifest.layers.length > MAX_LAYERS) invalid('layers');
  if (typeof manifest.id !== 'string' || !manifest.id) invalid('id');
  const ext = (manifest.extensions?.[EXTENSION_KEY] ?? null) as PortExtension | null;
  const resolution = ext && num(ext.resolution) && ext.resolution >= 1 && ext.resolution <= 9600 ? ext.resolution : 72;

  // Assets: validate records, then decode each once.
  const records = new Map<string, AssetRecord>();
  for (const asset of manifest.assets) {
    if (!asset || typeof asset.id !== 'string' || !asset.id || records.has(asset.id)) invalid('asset ids');
    if (!isSafeRelativePath(asset.path)) invalid(`unsafe asset path ${JSON.stringify(asset.path)}`);
    if (!Number.isInteger(asset.width) || !Number.isInteger(asset.height) || asset.width < 1 || asset.height < 1
      || asset.width > limits.maxSide || asset.height > limits.maxSide) throw new ProjectError('too-large', 'An image inside the project exceeds the current side limit.');
    if (typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) invalid('asset hash');
    records.set(asset.id, asset);
  }
  const maskAssetIds = new Set<string>();
  const imageAssetIds = new Set<string>();
  for (const layer of manifest.layers) {
    if (layer?.assetId) imageAssetIds.add(layer.assetId);
    if (layer?.mask?.assetId) maskAssetIds.add(layer.mask.assetId);
  }
  for (const id of [...imageAssetIds, ...maskAssetIds]) {
    const asset = records.get(id);
    if (asset && asset.width * asset.height > limits.maxPixels) {
      throw new ProjectError('too-large', 'An image inside the project exceeds the current pixel limit.');
    }
  }

  const rasters = new Map<string, Raster>();
  const decode = async (id: string, mask: boolean): Promise<Raster> => {
    const existing = rasters.get(id);
    if (existing) {
      if ((existing.channels === 1) !== mask) invalid('asset used as both mask and image');
      return existing;
    }
    const record = records.get(id);
    if (!record) invalid(`missing asset record ${id}`);
    const streamed = archive.png.get(record.path);
    if (streamed) {
      if (!residency || streamed.sha256 !== record.sha256) throw new ProjectError('missing-image', 'An image inside the project is damaged (checksum mismatch). The current document has not been replaced.');
      if (streamed.width !== record.width || streamed.height !== record.height) invalid('asset size does not match its record');
      const converted = await convertStreamedPng(streamed, mask ? 1 : 4, residency);
      const raster = restoreStreamedPng(converted, id, residency);
      rasters.set(id, raster);
      return raster;
    }
    const bytes = entries[record.path];
    if (!bytes) throw new ProjectError('missing-image', 'An image inside the project is missing or damaged. The current document has not been replaced.');
    const hash = sha256Hex(bytes);
    if (hash !== record.sha256) throw new ProjectError('missing-image', 'An image inside the project is damaged (checksum mismatch). The current document has not been replaced.');
    let pixels: { width: number; height: number; channels: 1 | 4; data: Uint8Array | Uint16Array; bitDepth: 8 | 16 };
    if (record.mime === 'image/png' && (mask || !pngNeedsColorConversion(bytes, limits))) {
      const codecLimits = { maxSide: limits.maxSide, maxPixels: limits.maxPixels };
      pixels = mask ? { ...decodePng(bytes, codecLimits), bitDepth: 8 }
        : { ...decodePngNativeRGBA(bytes, codecLimits), channels: 4 };
    }
    else {
      const image = await decodeImage(bytes, record.mime);
      pixels = { ...image, bitDepth: image.bitDepth ?? (image.data instanceof Uint16Array ? 16 : 8) };
    }
    if (pixels.width !== record.width || pixels.height !== record.height) invalid('asset size does not match its record');
    let data = pixels.data;
    let channels = pixels.channels;
    if (mask && channels === 4) {
      // Masks are scalar coverage; accept an RGBA writer's gray by taking the red channel.
      const gray = new Uint8Array(pixels.width * pixels.height);
      for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4]!;
      data = gray; channels = 1;
    } else if (!mask && channels === 1) {
      const rgba = pixels.bitDepth === 16
        ? new Uint16Array(pixels.width * pixels.height * 4) : new Uint8Array(pixels.width * pixels.height * 4);
      const maximum = pixels.bitDepth === 16 ? 65535 : 255;
      for (let i = 0; i < data.length; i++) { const v = data[i]!; rgba.set([v, v, v, maximum], i * 4); }
      data = rgba; channels = 4;
    }
    const raster = Raster.fromPixels(pixels.width, pixels.height, channels, data, {
      id, format: channels === 4 && pixels.bitDepth === 16 ? 'rgba16' : channels === 4 ? 'rgba8' : 'gray8',
      source: { bytes, mime: record.mime, sha256: hash } });
    rasters.set(id, raster);
    return raster;
  };

  const ids = new Set<string>();
  const layers: Layer[] = [];
  for (const record of manifest.layers) {
    if (!record || typeof record.id !== 'string' || !record.id || ids.has(record.id)) invalid('layer ids');
    ids.add(record.id);
    if (typeof record.name !== 'string' || !record.name.trim() || new TextEncoder().encode(record.name).length > 16_384) invalid('layer name');
    if (!['raster', 'group', 'adjustment', 'shape'].includes(record.kind)) invalid('layer kind');
    if (!num(record.opacity) || record.opacity < 0 || record.opacity > 1) invalid('opacity');
    if (!BLEND_MODE_SET.has(record.blendMode)) invalid(`blend mode ${String(record.blendMode)}`);
    if (!Array.isArray(record.transform) || record.transform.length !== 6 || !record.transform.every(num)) invalid('transform');
    const isGroup = record.kind === 'group';
    if (isGroup && record.assetId) invalid('group with pixels');
    if (isGroup && (record.opacity !== 1 || record.blendMode !== 'normal')) invalid('group appearance');
    const raster = record.assetId ? await readLayerAsset(decode, record.assetId, false, damaged, record.name) : null;
    const lext = ext?.layers?.[record.id];
    const gridW = raster?.width ?? null, gridH = raster?.height ?? null;
    const transform = resolveTransform(record.transform, lext?.transform, gridW, gridH, manifest.width, manifest.height);
    let mask: Layer['mask'] = null;
    if (record.mask) {
      if (!Array.isArray(record.mask.transform) || record.mask.transform.length !== 6 || !record.mask.transform.every(num)) invalid('mask transform');
      const maskRaster = await readLayerAsset(decode, record.mask.assetId, true, damaged, record.name);
      if (maskRaster) {
        const stated = resolveTransform(record.mask.transform, lext?.maskPlacement ?? undefined, maskRaster.width, maskRaster.height,
          manifest.width, manifest.height);
        const same = sameMatrix(record.mask.transform, matrix(transform, maskRaster.width, maskRaster.height));
        mask = { raster: maskRaster, enabled: record.mask.enabled !== false, linked: record.mask.linked !== false,
          placement: lext && 'maskPlacement' in lext ? lext.maskPlacement ?? null : same ? null : stated };
      }
    }
    const sourceShape = record.kind === 'shape' ? validLegacyShape(record.parameters) : null;
    layers.push(newLayer({
      id: record.id, name: record.name, visible: record.visible !== false && (!record.mask || !!mask), locked: record.locked === true,
      parentId: record.parentId ?? null,
      kind: isGroup ? 'group' : record.kind === 'adjustment' ? 'adjustment' : record.kind === 'shape' ? 'vector' : 'pixel',
      opacity: record.opacity, blendMode: record.blendMode as BlendMode, transform, raster, mask,
      maskSourceId: null,
      ...(record.kind === 'adjustment' ? { adjustment: validAdjustment(record.parameters) } : {}),
      ...(sourceShape ? {
        sourceShape,
        paths: vectorPathsForShape(sourceShape.kind, raster?.width ?? Math.max(1, Math.round(transform.size.width)),
          raster?.height ?? Math.max(1, Math.round(transform.size.height)), sourceShape.cornerRadius),
        style: { fill: { kind: 'solid' as const, schemaVersion: 1 as const,
          color: { red: sourceShape.red, green: sourceShape.green, blue: sourceShape.blue } }, stroke: null },
      } : {}),
    }));
  }
  // Live-mask sources: exact ids from the extension, else the clipping base below.
  for (let i = 0; i < layers.length; i++) {
    const record = manifest.layers[i]!;
    const stated = ext?.layers?.[record.id]?.maskSourceId;
    if (stated) layers[i] = { ...layers[i]!, maskSourceId: stated };
    else if (record.clippedToBelow) {
      const siblings = layers.filter((l) => l.parentId === layers[i]!.parentId);
      const index = siblings.findIndex((l) => l.id === layers[i]!.id);
      const below = siblings[index - 1];
      if (!below || below.kind === 'group') invalid('clipping mask without a base');
      layers[i] = { ...layers[i]!, maskSourceId: below.maskSourceId ?? below.id };
    }
  }
  const structure = layers.map(hierarchyRecord);
  try { validateHierarchy(structure); validateLiveMasks(structure); } catch (error) {
    if (error instanceof InvalidProjectError) invalid('layer hierarchy or clipping graph');
    throw error;
  }
  const activeLayerId = ext?.activeLayerId && ids.has(ext.activeLayerId) ? ext.activeLayerId : null;
  return {
    document: { id: manifest.id, width: manifest.width, height: manifest.height, resolution, layers, artboards: [], selection: null },
    name: typeof manifest.name === 'string' && manifest.name ? manifest.name : 'Untitled',
    activeLayerId, ...(damaged?.size ? { damaged: [...damaged] } : {}),
  };
}

async function readLayerAsset(decode: (id: string, mask: boolean) => Promise<Raster>, id: string, mask: boolean,
  damaged: Set<string> | undefined, name: string): Promise<Raster | null> {
  try { return await decode(id, mask); }
  catch (error) {
    if (!damaged) throw error;
    damaged.add(name);
    return null;
  }
}

function sameMatrix(a: readonly number[], b: readonly number[], tolerance = 1e-6): boolean {
  return a.every((v, i) => Math.abs(v - b[i]!) <= tolerance * Math.max(1, Math.abs(v)));
}

/** The exact stored LayerTransform when it matches the matrix, else one reconstructed from it. */
function resolveTransform(m: readonly number[], stated: LayerTransform | undefined, gridW: number | null, gridH: number | null,
  canvasW: number, canvasH: number): LayerTransform {
  if (stated && isLayerTransform(stated)) {
    const w = gridW ?? Math.max(1, Math.round(stated.size.width)), h = gridH ?? Math.max(1, Math.round(stated.size.height));
    if (sameMatrix(m, matrix(stated, w, h))) return stated;
  }
  const affine = fromMatrix(m);
  const w = gridW ?? Math.max(1, Math.round(Math.hypot(affine.a, affine.b) || canvasW));
  const h = gridH ?? Math.max(1, Math.round(Math.hypot(affine.c, affine.d) || canvasH));
  const unit = concat(scaling(w, h), affine);
  const base = makeTransform({ x: 0, y: 0 }, { width: 1, height: 1 });
  const result = placing(base, unit);
  if (!isValidTransform(result)) invalid('transform out of range');
  return result;
}

function isLayerTransform(value: unknown): value is LayerTransform {
  const t = value as LayerTransform;
  return !!t && typeof t === 'object' && !!t.origin && !!t.size && num(t.origin.x) && num(t.origin.y) && num(t.size.width)
    && num(t.size.height) && num(t.rotation) && typeof t.flipX === 'boolean' && typeof t.flipY === 'boolean'
    && LAYER_SAMPLINGS.includes(t.sampling) && isValidTransform(t);
}

function validAdjustment(parameters: unknown): LayerAdjustment {
  return migrateLegacyAdjustment(parameters);
}

function validLegacyShape(parameters: unknown): LayerShape {
  const value = legacyRecord(parameters);
  if ((value.kind !== 'Rectangle' && value.kind !== 'Ellipse') || !num(value.red) || !num(value.green)
    || !num(value.blue) || !num(value.cornerRadius)) invalid('shape parameters');
  return { ...(value as unknown as LayerShape), schemaVersion: 1 };
}

function validParametricShape(parameters: unknown): LayerShape {
  const value = legacyRecord(parameters);
  if (!['Rectangle', 'Ellipse', 'Polygon', 'Star', 'Line'].includes(String(value.kind))
    || !num(value.red) || !num(value.green) || !num(value.blue) || !num(value.cornerRadius)
    || ![value.red, value.green, value.blue].every((part) => (part as number) >= 0 && (part as number) <= 1)
    || (value.schemaVersion !== undefined && value.schemaVersion !== 1)) invalid('parametric shape');
  if (value.cornerRadii !== undefined && (!Array.isArray(value.cornerRadii) || value.cornerRadii.length !== 4
    || !value.cornerRadii.every((part) => num(part) && part >= 0))) invalid('rectangle radii');
  if ((value.kind === 'Polygon' || value.kind === 'Star') && (!num(value.sides) || !Number.isInteger(value.sides)
    || value.sides < (value.kind === 'Star' ? 2 : 3) || value.sides > 1000)) invalid('shape sides');
  if (value.kind === 'Star' && (!num(value.innerRatio) || value.innerRatio <= 0 || value.innerRatio >= 1)) invalid('star ratio');
  if (value.kind === 'Line' && (!num(value.lineWidth) || value.lineWidth <= 0)) invalid('line width');
  return { ...(value as unknown as LayerShape), schemaVersion: 1 };
}

async function readV2Archive(manifest: ProjectManifestV2, entries: Record<string, Uint8Array>,
  streamedPng: ReadonlyMap<string, StreamedPngRaster>, decodeImage: ImageDecoder | null,
  limits: DocumentLimits, residency?: RasterResidency, damaged?: Set<string>): Promise<LoadedProject> {
  if (manifest.format !== 'fernwork-image' || manifest.version !== 2 || manifest.colorSpace !== 'srgb') invalid('v2 header');
  if (!Number.isInteger(manifest.width) || !Number.isInteger(manifest.height) || manifest.width < 1 || manifest.height < 1
    || manifest.width > limits.maxSide || manifest.height > limits.maxSide || manifest.width * manifest.height > limits.maxPixels) throw new ProjectError('too-large', 'This project exceeds the supported canvas size.');
  if (!num(manifest.resolution) || manifest.resolution < 1 || manifest.resolution > 9600) invalid('resolution');
  if (typeof manifest.id !== 'string' || !manifest.id || typeof manifest.name !== 'string') invalid('identity');
  if (!Array.isArray(manifest.layers) || !Array.isArray(manifest.assets) || !Array.isArray(manifest.artboards)
    || manifest.layers.length > MAX_LAYERS) invalid('v2 collections');

  const records = new Map<string, AssetRecordV2>();
  const registerAsset = (asset: AssetRecordV2) => {
    if (!asset || typeof asset.id !== 'string' || !asset.id || records.has(asset.id) || !isSafeRelativePath(asset.path)
      || typeof asset.mime !== 'string' || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)
      || !['image', 'mask', 'pattern', 'embedded', 'font', 'lut', 'history-tile', 'brushes'].includes(asset.role)) invalid('v2 asset');
    if (asset.width !== undefined && (!Number.isInteger(asset.width) || asset.width < 1 || asset.width > limits.maxSide)) invalid('v2 asset width');
    if (asset.height !== undefined && (!Number.isInteger(asset.height) || asset.height < 1 || asset.height > limits.maxSide)) invalid('v2 asset height');
    if (asset.width && asset.height && asset.width * asset.height > limits.maxPixels) {
      throw new ProjectError('too-large', 'An image inside the project exceeds the current pixel limit.');
    }
    records.set(asset.id, asset);
  };
  for (const asset of manifest.assets) {
    try { registerAsset(asset); }
    catch (error) {
      if (!damaged) throw error;
      damaged.add(typeof asset?.id === 'string' ? asset.id : 'Asset');
    }
  }

  const rasters = new Map<string, Raster>();
  const resourceValues = new Map<string, NonNullable<CanvasDocument['resources']>[number]>();
  for (const record of records.values()) {
    if (record.role !== 'pattern' && record.role !== 'embedded' && record.role !== 'font' && record.role !== 'lut'
      && record.role !== 'brushes') continue;
    const bytes = entries[record.path];
    try {
      if (!bytes || sha256Hex(bytes) !== record.sha256) throw new ProjectError('missing-image', 'An embedded project asset is missing or damaged.');
      if (record.role === 'lut') try { parseCubeLut(bytes); } catch { invalid('colour lookup resource'); }
      resourceValues.set(record.id, { id: record.id, role: record.role, mime: record.mime, bytes });
    } catch (error) {
      if (!damaged) throw error;
      damaged.add(record.id);
      records.delete(record.id);
    }
  }
  const decode = async (id: string, mask: boolean): Promise<Raster> => {
    const existing = rasters.get(id);
    if (existing) {
      if ((existing.channels === 1) !== mask) invalid('asset used as both mask and image');
      return existing;
    }
    const record = records.get(id);
    if (!record || record.width === undefined || record.height === undefined) invalid(`missing raster record ${id}`);
    if (mask ? record.role !== 'mask' : record.role !== 'image') invalid('raster asset role');
    if (!decodeImage) {
      // Save already checked the image headers. History compares raster identity, never pixel values.
      const identity = Raster.blank(1, 1, mask ? 1 : 4);
      rasters.set(id, identity);
      return identity;
    }
    const streamed = streamedPng.get(record.path);
    if (streamed) {
      if (!residency || streamed.sha256 !== record.sha256) throw new ProjectError('missing-image', 'An image inside the project is missing or damaged.');
      if (streamed.width !== record.width || streamed.height !== record.height) invalid('asset size does not match its record');
      const converted = await convertStreamedPng(streamed, mask ? 1 : 4, residency);
      const raster = restoreStreamedPng(converted, id, residency);
      rasters.set(id, raster);
      return raster;
    }
    const bytes = entries[record.path];
    if (!bytes || sha256Hex(bytes) !== record.sha256) throw new ProjectError('missing-image', 'An image inside the project is missing or damaged.');
    // Image assets keep their depth: PNG16 stays 16-bit (A3); masks and other codecs are 8-bit.
    let decoded: { width: number; height: number; channels: 1 | 4; data: Uint8Array | Uint16Array; bitDepth: 8 | 16 };
    if (record.mime === 'image/png' && (mask || !pngNeedsColorConversion(bytes, limits))) {
      const codecLimits = { maxSide: limits.maxSide, maxPixels: limits.maxPixels };
      decoded = mask ? { ...decodePng(bytes, codecLimits), bitDepth: 8 }
        : { ...decodePngNativeRGBA(bytes, codecLimits), channels: 4 };
    }
    else {
      const image = await decodeImage(bytes, record.mime);
      decoded = { ...image, bitDepth: image.bitDepth ?? (image.data instanceof Uint16Array ? 16 : 8) };
    }
    if (decoded.width !== record.width || decoded.height !== record.height) invalid('asset size does not match its record');
    let data = decoded.data, channels = decoded.channels;
    if (mask && channels === 4) {
      const gray = new Uint8Array(decoded.width * decoded.height);
      for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4]!;
      data = gray; channels = 1;
    } else if (!mask && channels === 1) {
      const maximum = decoded.bitDepth === 16 ? 65535 : 255;
      const rgba = decoded.bitDepth === 16 ? new Uint16Array(decoded.width * decoded.height * 4) : new Uint8Array(decoded.width * decoded.height * 4);
      for (let i = 0; i < data.length; i++) { const v = data[i]!; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = maximum; }
      data = rgba; channels = 4;
    }
    const raster = Raster.fromPixels(decoded.width, decoded.height, channels, data, {
      id, format: channels === 4 && decoded.bitDepth === 16 ? 'rgba16' : channels === 4 ? 'rgba8' : 'gray8',
      source: { bytes, mime: record.mime, sha256: record.sha256 } });
    rasters.set(id, raster);
    return raster;
  };

  const grayTables = new Map<string, Float32Array>();
  const photoshopFields = (record?: PhotoshopRecord): PhotoshopRender => {
    if (record === undefined) return {};
    try {
      if (!record || typeof record !== 'object' || (record.opaque !== undefined && typeof record.opaque !== 'boolean')
        || (record.mode !== undefined && !Number.isInteger(record.mode))) invalid('Photoshop rendering');
      const fields: PhotoshopRender = {};
      if (record.opaque !== undefined) fields.psdOpaqueCanvas = record.opaque;
      if (record.mode !== undefined) fields.psdColorMode = record.mode;
      if (record.gray !== undefined) {
        const bytes = resourceValues.get(record.gray)?.bytes;
        if (!bytes || ![256 * 4, 65536 * 4].includes(bytes.length)) invalid('Photoshop gray table');
        const gray = grayTables.get(record.gray) ?? new Float32Array(bytes.slice().buffer);
        grayTables.set(record.gray, gray);
        fields.psdGrayTransfer = gray;
      }
      if (record.cmyk !== undefined) {
        const { inverseSize, forwardSize } = record.cmyk;
        const inverse = resourceValues.get(record.cmyk.inverse)?.bytes, forward = resourceValues.get(record.cmyk.forward)?.bytes;
        if (!Number.isInteger(inverseSize) || !Number.isInteger(forwardSize) || inverseSize < 2 || forwardSize < 2
          || inverse?.length !== inverseSize ** 3 * 4 || forward?.length !== forwardSize ** 4 * 4) invalid('Photoshop CMYK tables');
        fields.psdCmykTransfer = { inverseSize, inverse, forwardSize, forward };
      }
      return fields;
    } catch (error) {
      if (!damaged) throw error;
      damaged.add('Photoshop');
      return {};
    }
  };

  const selectionValues = new Map<string, NonNullable<CanvasDocument['selection']>>();
  const parseDocument = async (source: V2DocumentSource): Promise<CanvasDocument> => {
    if (typeof source.id !== 'string' || !source.id || !Number.isInteger(source.width) || !Number.isInteger(source.height)
      || source.width < 1 || source.height < 1 || source.width > limits.maxSide || source.height > limits.maxSide
      || source.width * source.height > limits.maxPixels
      || !num(source.resolution) || source.resolution < 1 || source.resolution > 9600
      || !Array.isArray(source.layers) || !Array.isArray(source.artboards) || source.layers.length > MAX_LAYERS) invalid('snapshot document');
    const ids = new Set<string>();
    const layers: Layer[] = [];
    const parseLayer = async (record: V2DocumentSource['layers'][number]) => {
      if (!record || typeof record.id !== 'string' || !record.id || ids.has(record.id) || typeof record.name !== 'string'
        || !num(record.opacity) || record.opacity < 0 || record.opacity > 1
        || !num(record.fillOpacity) || record.fillOpacity < 0 || record.fillOpacity > 1
        || !BLEND_MODE_SET.has(record.blendMode) || !validBlendIf(record.blendIf) || !isLayerTransform(record.transform) || !validWarp(record.warp) || !validCrop(record.crop)
        || !validLocks(record.locks) || !['none', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray'].includes(record.colorLabel)
        || !Array.isArray(record.effects) || !record.effects.every((effect: import('../../contracts-v2').EffectRecordV2) => validEffect(effect, records))
        || !Array.isArray(record.filters) || !record.filters.every(validLiveFilter)
        || !validVectorMaskRecord(record.vectorMask)) invalid('v2 layer');
      ids.add(record.id);
      if (!['pixel', 'group', 'adjustment', 'fill', 'vector', 'text', 'embedded'].includes(record.kind)) invalid('v2 layer kind');
      const assetId = record.kind === 'pixel' ? record.assetId
        : record.kind === 'vector' || record.kind === 'text' || record.kind === 'embedded' ? record.previewAssetId : null;
      const raster = assetId ? await readLayerAsset(decode, assetId, false, damaged, record.name) : null;
      const maskRaster = record.mask ? await readLayerAsset(decode, record.mask.assetId, true, damaged, record.name) : null;
      const filterMaskRaster = record.filterMask ? await readLayerAsset(decode, record.filterMask.assetId, true, damaged, record.name) : null;
      if (record.mask?.defaultColor !== undefined && (!Number.isInteger(record.mask.defaultColor)
        || record.mask.defaultColor < 0 || record.mask.defaultColor > 255)) invalid('mask default colour');
      const mask = record.mask && maskRaster ? { raster: maskRaster, enabled: record.mask.enabled,
        linked: record.mask.linked, placement: record.mask.transform,
        ...(record.mask.defaultColor === undefined ? {} : { defaultColor: record.mask.defaultColor }) } : null;
      if (record.filterMask?.defaultColor !== undefined && (!Number.isInteger(record.filterMask.defaultColor)
        || record.filterMask.defaultColor < 0 || record.filterMask.defaultColor > 255)) invalid('filter mask default colour');
      const filterMask = record.filterMask && filterMaskRaster ? { raster: filterMaskRaster, enabled: record.filterMask.enabled,
        linked: record.filterMask.linked, placement: record.filterMask.transform,
        ...(record.filterMask.defaultColor === undefined ? {} : { defaultColor: record.filterMask.defaultColor }) } : null;
      const blending = photoshopLayerFields(record);
      const common = {
        id: record.id, name: record.name,
        visible: record.visible !== false && (!record.mask || !!mask) && (!record.filterMask || !!filterMask),
        parentId: record.parentId, opacity: record.opacity, fillOpacity: record.fillOpacity,
        blendMode: record.blendMode as BlendMode, blendIf: record.blendIf ?? null, locks: record.locks, colorLabel: record.colorLabel,
        transform: record.transform, warp: record.warp, crop: record.crop, raster, mask, filterMask,
        vectorMask: normalizeVectorMaskRecord(record.vectorMask), maskSourceId: record.clippedTo,
        effects: record.effects.map((effect: Layer['effects'][number]) => liveEffect(effect, resourceValues)), filters: record.filters,
      };
      switch (record.kind) {
        case 'group': layers.push(newLayer({ ...common, kind: 'group' })); break;
        case 'adjustment': {
          if (!record.adjustment || record.adjustment.schemaVersion !== 1) invalid('adjustment schema');
          const { photoshop, ...stored } = record.adjustment as AdjustmentRecordV2 & { photoshop?: PhotoshopRecord };
          const adjustment = Object.assign(liveAdjustment(stored), photoshopFields(photoshop));
          if (!isValidAdjustment(adjustment)) invalid('adjustment parameters');
          // An empty id: the layer exists, but no table was chosen yet.
          if (adjustment.kind === 'Colour Lookup' && adjustment.parameters.resourceId !== '' && records.get(adjustment.parameters.resourceId)?.role !== 'lut') {
            invalid('colour lookup resource');
          }
          layers.push(newLayer({ ...common, kind: 'adjustment', adjustment }));
          break;
        }
        case 'fill':
          if (!validFill(record.fill, records)) invalid('fill parameters');
          layers.push(newLayer({ ...common, kind: 'fill', fill: record.fill }));
          break;
        case 'vector':
          if (!Array.isArray(record.paths) || !record.paths.every(validVectorPath) || !record.style
            || (record.style.schemaVersion !== undefined && record.style.schemaVersion !== 1)
            || (record.style.fill !== null && !validFill(record.style.fill, records))
            || !validVectorStroke(record.style.stroke, records)) invalid('vector parameters');
          layers.push(newLayer({ ...common, kind: 'vector', paths: record.paths.map(normalizeVectorPath),
            style: { ...record.style, schemaVersion: 1 },
            sourceShape: record.sourceShape === null ? null : validParametricShape(record.sourceShape) })); break;
        case 'text':
          if (typeof record.text !== 'string' || !Array.isArray(record.runs)
            || !record.runs.every((run: unknown) => validTextRun(run, record.text.length))
            || !['left', 'center', 'right', 'justify'].includes(record.alignment)) invalid('text parameters');
          if ('textSchemaVersion' in record && record.textSchemaVersion !== 1) invalid('text schema');
          if ('paragraphs' in record && (!Array.isArray(record.paragraphs)
            || !record.paragraphs.every((paragraph: unknown) => validTextParagraph(paragraph, record.text.length)))) invalid('paragraph parameters');
          if (record.textPath != null && (typeof record.textPath !== 'object' || !validVectorPath(record.textPath.path)
            || !validTextOnPath({ ...record.textPath, path: normalizeVectorPath(record.textPath.path) }))) invalid('text path');
          if (record.textWarp != null && (typeof record.textWarp !== 'object' || !validTextWarp(record.textWarp))) invalid('text warp');
          // Files written by the first v2 implementation used flat runs and one alignment.
          // `newLayer` performs that one-time migration; all new files carry textSchemaVersion 1.
          layers.push(newLayer({ ...common, kind: 'text', text: record.text, runs: record.runs,
            paragraphs: 'paragraphs' in record && Array.isArray(record.paragraphs) ? record.paragraphs : undefined,
            box: record.box, alignment: record.alignment,
            renderedTransform: 'previewTransform' in record ? record.previewTransform : null,
            textPath: record.textPath ? { ...record.textPath, path: normalizeVectorPath(record.textPath.path) } : null,
            textWarp: record.textWarp ? { ...record.textWarp } : null })); break;
        case 'embedded': {
          const content = record.content as import('../core/model').EmbeddedLayer['content'];
          if (!content || !['embedded', 'linked'].includes(content.mode) || !['image', 'svg', 'pdf', 'project'].includes(content.mediaType)
            || typeof content.sourceName !== 'string' || (content.mode === 'embedded'
              ? typeof content.assetId !== 'string' || records.get(content.assetId)?.role !== 'embedded'
              : typeof content.uri !== 'string')
            || (content.width !== undefined && (!num(content.width) || content.width < 1 || content.width > PRO_DOCUMENT_LIMITS.maxSide))
            || (content.height !== undefined && (!num(content.height) || content.height < 1 || content.height > PRO_DOCUMENT_LIMITS.maxSide))
            || (content.page !== undefined && (!Number.isInteger(content.page) || content.page < 0))
            || (content.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(content.sha256))
            || (content.modifiedAt !== undefined && !num(content.modifiedAt))) invalid('embedded parameters');
          layers.push(newLayer({ ...common, kind: 'embedded', content })); break;
        }
        case 'pixel': layers.push(newLayer({ ...common, kind: 'pixel' })); break;
      }
      Object.assign(layers.at(-1)!, blending);
    };
    for (const record of source.layers) {
      try { await parseLayer(record); }
      catch (error) {
        if (!damaged) throw error;
        damaged.add(typeof record?.name === 'string' ? record.name : 'Layer');
        // Keep a valid embedded preview even if its original resource or layer metadata was lost.
        if (record?.id && typeof record.id === 'string' && !layers.some((layer) => layer.id === record.id)) {
          ids.add(record.id);
          const preview = 'previewAssetId' in record ? record.previewAssetId : record.kind === 'pixel' ? record.assetId : null;
          const raster = preview ? rasters.get(preview) : null;
          layers.push(newLayer({ id: record.id, name: typeof record.name === 'string' && record.name.trim() ? record.name : record.id,
            kind: record.kind === 'group' ? 'group' : 'pixel', visible: false, raster: raster ?? null,
            transform: isLayerTransform(record.transform) ? record.transform
              : makeTransform({ x: 0, y: 0 }, { width: source.width, height: source.height }) }));
        }
      }
    }
    const structure = layers.map(hierarchyRecord);
    try { validateHierarchy(structure); validateLiveMasks(structure); } catch {
      if (!damaged) invalid('v2 layer hierarchy or clipping graph');
      damaged.add('Layer hierarchy');
      validateHierarchy(structure, true);
      validateLiveMasks(structure, true);
      for (const [i, { parentId, maskSourceId }] of structure.entries()) {
        layers[i] = { ...layers[i]!, parentId, maskSourceId };
      }
    }
    for (const artboard of source.artboards) {
      if (!artboard || typeof artboard.id !== 'string' || !artboard.id || typeof artboard.name !== 'string'
        || !num(artboard.rect?.x) || !num(artboard.rect?.y) || !num(artboard.rect?.width) || !num(artboard.rect?.height)
        || artboard.rect.width < 1 || artboard.rect.height < 1) invalid('artboard');
    }
    // Snapshots written before document fields were complete inherit the live values. New files
    // always write empty arrays/null explicitly, so an intentional earlier state stays empty.
    const guides = source.guides ?? manifest.guides;
    if (guides !== undefined && (!Array.isArray(guides) || guides.length > 10_000 || !guides.every((g) => g && typeof g.id === 'string'
      && (g.orientation === 'horizontal' || g.orientation === 'vertical') && num(g.position) && Math.abs(g.position) <= 1_000_000))) invalid('guides');
    const fonts = source.fonts ?? manifest.fonts;
    const fontRecords = damaged?.size && Array.isArray(fonts)
      ? fonts.filter((font) => !font?.resourceId || records.get(font.resourceId)?.role === 'font') : fonts;
    if (fontRecords !== undefined && (!Array.isArray(fontRecords) || fontRecords.some((font) => !font
      || typeof font.id !== 'string' || typeof font.family !== 'string' || typeof font.style !== 'string'
      || !num(font.weight) || typeof font.embeddingAllowed !== 'boolean'
      || !['bundled', 'system', 'local', 'embedded'].includes(font.source)
      || (font.resourceId !== undefined && records.get(font.resourceId)?.role !== 'font')))) invalid('fonts');
    const resourceIds = damaged?.size && Array.isArray(source.resources)
      ? source.resources.filter((id) => resourceValues.has(id)) : source.resources;
    if (resourceIds !== undefined && (!Array.isArray(resourceIds) || new Set(resourceIds).size !== resourceIds.length
      || resourceIds.some((id) => typeof id !== 'string' || !resourceValues.has(id)))) invalid('resource references');
    const resources = resourceIds === undefined ? [...resourceValues.values()] : resourceIds.map((id) => resourceValues.get(id)!);
    const selectionRecord = source.selection;
    let selection: CanvasDocument['selection'] = null;
    if (selectionRecord !== undefined && selectionRecord !== null) {
      if (typeof selectionRecord.assetId !== 'string' || records.get(selectionRecord.assetId)?.role !== 'mask'
        || !Number.isInteger(selectionRecord.x) || !Number.isInteger(selectionRecord.y)
        || typeof selectionRecord.antialiased !== 'boolean') invalid('selection');
      const key = `${selectionRecord.assetId}:${selectionRecord.x}:${selectionRecord.y}:${selectionRecord.antialiased}`;
      const mask = await readLayerAsset(decode, selectionRecord.assetId, true, damaged, 'Selection');
      if (mask) {
        selection = selectionValues.get(key) ?? { mask, x: selectionRecord.x, y: selectionRecord.y, antialiased: selectionRecord.antialiased };
        selectionValues.set(key, selection);
      }
    }
    if (source.globalLightAngle !== undefined && (!num(source.globalLightAngle) || Math.abs(source.globalLightAngle) > 360_000)) invalid('global light');
    const swatchGroups = source.swatches ?? manifest.swatches;
    if (swatchGroups !== undefined && !validSwatchGroups(swatchGroups)) invalid('swatches');
    return { ...photoshopFields(source.photoshop), id: source.id, width: source.width, height: source.height, resolution: source.resolution,
      globalLightAngle: source.globalLightAngle ?? 120,
      layers, artboards: normalizeArtboards(source.artboards), ...(guides?.length ? { guides: (guides as Guide[]).map((g) => ({ id: g.id, orientation: g.orientation, position: g.position })) } : {}),
      resources, ...(fontRecords?.length ? { fonts: fontRecords } : {}),
      ...(swatchGroups?.length ? { swatches: normalizeSwatchGroups(swatchGroups) } : {}), selection };
  };

  const document = await parseDocument(manifest);
  const activeLayerId = manifest.activeLayerId && document.layers.some((layer) => layer.id === manifest.activeLayerId)
    ? manifest.activeLayerId : null;
  let history: PersistedHistoryState | undefined;
  if (manifest.history && !damaged?.size) {
    try {
      history = await readHistory(manifest.history, entries, records, parseDocument);
      const expected = history?.past.at(-1)?.after ?? history?.future.at(-1)?.before;
      // Changing the active layer alone does not create a command.
      if (expected && !documentsEqual(expected.document, document)) invalid('history cursor state');
    } catch (error) {
      if (!damaged) throw error;
      damaged.add('History');
    }
  }
  return { document, name: manifest.name || 'Untitled', activeLayerId,
    ...(damaged?.size ? { damaged: [...damaged] } : history ? { history } : {}) };
}

function validLocks(value: LayerCommonV2['locks']): boolean {
  return !!value && [value.transparency, value.pixels, value.position, value.all].every((part) => typeof part === 'boolean');
}

function validRgb(value: { red: number; green: number; blue: number } | null | undefined): boolean {
  return !!value && [value.red, value.green, value.blue].every((part) => num(part) && part >= 0 && part <= 1);
}

function validTextRun(value: unknown, length: number): boolean {
  if (!value || typeof value !== 'object') return false;
  const run = value as Record<string, unknown>;
  if (!Number.isInteger(run.from) || !Number.isInteger(run.to) || (run.from as number) < 0
    || (run.to as number) <= (run.from as number) || (run.to as number) > length) return false;
  if (!('style' in run)) return typeof run.fontFamily === 'string' && num(run.fontSize)
    && validRgb(run.color as { red: number; green: number; blue: number });
  const style = run.style as Record<string, unknown>;
  if (!style || style.schemaVersion !== 1 || typeof style.fontFamily !== 'string' || !style.fontFamily.trim()
    || !['normal', 'italic', 'oblique'].includes(String(style.fontStyle)) || !num(style.fontWeight)
    || !num(style.fontSize) || (style.fontSize as number) <= 0 || !validRgb(style.color as { red: number; green: number; blue: number })
    || !num(style.tracking) || !['metric', 'optical', 'none'].includes(String(style.kerning))
    || !(style.leading === null || (num(style.leading) && style.leading > 0)) || !num(style.baselineShift)
    || !style.features || typeof style.features !== 'object' || !style.axes || typeof style.axes !== 'object') return false;
  return Object.entries(style.axes as Record<string, unknown>).every(([axis, value]) => axis.length === 4 && num(value));
}

function validTextParagraph(value: unknown, length: number): boolean {
  if (!value || typeof value !== 'object') return false;
  const paragraph = value as Record<string, unknown>, style = paragraph.style as Record<string, unknown> | undefined;
  return Number.isInteger(paragraph.from) && Number.isInteger(paragraph.to) && (paragraph.from as number) >= 0
    && (paragraph.to as number) >= (paragraph.from as number) && (paragraph.to as number) <= length
    && !!style && style.schemaVersion === 1 && ['left', 'center', 'right', 'justify'].includes(String(style.alignment))
    && ['auto', 'ltr', 'rtl'].includes(String(style.direction))
    && ['firstLineIndent', 'startIndent', 'endIndent', 'spaceBefore', 'spaceAfter'].every((key) => num(style[key]));
}

function validVectorPath(value: import('../../contracts-v2').VectorPathRecordV2): boolean {
  return !!value && (value.schemaVersion === undefined || value.schemaVersion === 1)
    && typeof value.closed === 'boolean' && (value.fillRule === undefined || value.fillRule === 'nonzero' || value.fillRule === 'evenodd')
    && Array.isArray(value.points) && value.points.length <= 1_000_000
    && value.points.every((point) => (point.kind === undefined || point.kind === 'corner' || point.kind === 'smooth')
      && [point?.anchor, point?.in, point?.out].every((part) => num(part?.x) && num(part?.y)));
}

function validWarp(value: import('../../contracts-v2').LayerWarpV2 | null): boolean {
  if (value === null) return true;
  if (value.kind === 'mesh') return isValidMeshWarp(value);
  return value.kind === 'quad' && value.schemaVersion === 1 && Array.isArray(value.corners) && value.corners.length === 4
    && value.corners.every((point) => num(point?.x) && num(point?.y)
      && Math.abs(point.x) <= 1_000_000 && Math.abs(point.y) <= 1_000_000);
}

function validCrop(value: import('../../contracts-v2').LayerCommonV2['crop']): boolean {
  if (value === null) return true;
  const rect = value?.rect;
  return !!rect && [rect.x, rect.y, rect.width, rect.height, value.feather].every(num)
    && rect.width > 0 && rect.height > 0 && rect.width <= 30_000 && rect.height <= 30_000
    && Math.abs(rect.x) <= 1_000_000 && Math.abs(rect.y) <= 1_000_000
    && value.feather >= 0 && value.feather <= 30_000;
}

function normalizeVectorPath(value: import('../../contracts-v2').VectorPathRecordV2): import('../core/model').VectorPath {
  return { schemaVersion: 1, closed: value.closed, fillRule: value.fillRule ?? 'nonzero', points: value.points.map((point) => ({
    anchor: point.anchor, in: point.in, out: point.out, kind: point.kind ?? 'corner',
  })) };
}

function validVectorMaskRecord(value: import('../../contracts-v2').VectorMaskRecordV2 | null): boolean {
  return value === null || (!!value && (value.schemaVersion === undefined || value.schemaVersion === 1)
    && typeof value.enabled === 'boolean' && typeof value.inverted === 'boolean'
    && (value.density === undefined || (num(value.density) && value.density >= 0 && value.density <= 1))
    && (value.feather === undefined || (num(value.feather) && value.feather >= 0 && value.feather <= 10_000))
    && Array.isArray(value.paths) && value.paths.every(validVectorPath));
}

function normalizeVectorMaskRecord(value: import('../../contracts-v2').VectorMaskRecordV2 | null): import('../core/model').VectorMask | null {
  return value ? { schemaVersion: 1, enabled: value.enabled, inverted: value.inverted, density: value.density ?? 1,
    feather: value.feather ?? 0, paths: value.paths.map(normalizeVectorPath) } : null;
}

function validVectorStroke(value: import('../../contracts-v2').VectorStrokeRecordV2 | null,
  assets: ReadonlyMap<string, AssetRecordV2>): boolean {
  if (value === null) return true;
  return !!value && validRgb(value.color) && num(value.width) && value.width > 0
    && ['inside', 'center', 'outside'].includes(value.alignment)
    && (value.paint === undefined || validFill(value.paint, assets))
    && (value.cap === undefined || ['butt', 'round', 'square'].includes(value.cap))
    && (value.join === undefined || ['miter', 'round', 'bevel'].includes(value.join))
    && (value.miterLimit === undefined || (num(value.miterLimit) && value.miterLimit >= 1))
    && (value.dash === undefined || (Array.isArray(value.dash) && value.dash.every((part) => num(part) && part >= 0)))
    && (value.dashOffset === undefined || num(value.dashOffset))
    && [value.startMarker, value.endMarker].every((marker) => marker === undefined
      || ['none', 'arrow', 'openArrow', 'circle', 'square'].includes(marker))
    && (value.markerSize === undefined || (num(value.markerSize) && value.markerSize > 0));
}

function validFill(value: import('../../contracts-v2').FillRecordV2, assets: ReadonlyMap<string, AssetRecordV2>): boolean {
  if (!value || value.schemaVersion !== 1) return false;
  if (value.kind === 'solid') return validRgb(value.color);
  if (value.kind === 'gradient') return num(value.angle) && Array.isArray(value.stops) && value.stops.length >= 2
    && value.stops.every((stop) => num(stop.offset) && stop.offset >= 0 && stop.offset <= 1 && validRgb(stop.color)
      && num(stop.opacity) && stop.opacity >= 0 && stop.opacity <= 1);
  return value.kind === 'pattern' && typeof value.assetId === 'string' && assets.get(value.assetId)?.role === 'pattern'
    && num(value.scale) && value.scale > 0 && num(value.angle);
}

function validEffect(value: import('../../contracts-v2').EffectRecordV2,
  assets: ReadonlyMap<string, AssetRecordV2>): boolean {
  if (!value || value.schemaVersion !== 1 || typeof value.enabled !== 'boolean') return false;
  if (value.kind === 'dropShadow') return validRgb(value.color)
    && unit(value.opacity) && num(value.angle) && range(value.distance, 0, 10_000) && range(value.blur, 0, 10_000)
    && (value.blendMode === undefined || BLEND_MODE_SET.has(value.blendMode))
    && (value.useGlobalLight === undefined || typeof value.useGlobalLight === 'boolean')
    && (value.spread === undefined || range(value.spread, 0, 100)) && (value.size === undefined || range(value.size, 0, 10_000))
    && (value.contour === undefined || value.contour === 'linear') && (value.noise === undefined || value.noise === 0)
    && (value.knockout === undefined || typeof value.knockout === 'boolean');
  if (value.kind === 'stroke') return (value.color !== undefined && validRgb(value.color) || value.fill !== undefined && validEffectFill(value.fill))
    && range(value.width, 0, 10_000) && ['inside', 'center', 'outside'].includes(value.position)
    && (value.opacity === undefined || unit(value.opacity)) && (value.blendMode === undefined || BLEND_MODE_SET.has(value.blendMode));
  if (value.kind === 'outerGlow') return validRgb(value.color) && unit(value.opacity) && range(value.spread, 0, 100)
    && range(value.size, 0, 10_000)
    && BLEND_MODE_SET.has(value.blendMode) && value.contour === 'linear' && value.noise === 0;
  if (value.kind === 'gradientOverlay') return unit(value.opacity) && num(value.angle) && range(value.scale, 1, 10_000)
    && BLEND_MODE_SET.has(value.blendMode) && validEffectGradient(value.gradient);
  if (value.kind === 'colorOverlay') return validRgb(value.color) && unit(value.opacity)
    && (value.blendMode === undefined || BLEND_MODE_SET.has(value.blendMode));
  if (value.kind === 'innerShadow') return validRgb(value.color) && unit(value.opacity) && BLEND_MODE_SET.has(value.blendMode)
    && num(value.angle) && typeof value.useGlobalLight === 'boolean' && range(value.distance, 0, 10_000)
    && range(value.choke, 0, 100) && range(value.size, 0, 10_000) && value.contour === 'linear';
  if (value.kind === 'innerGlow') return validRgb(value.color) && unit(value.opacity) && BLEND_MODE_SET.has(value.blendMode)
    && ['edge', 'center'].includes(value.source) && range(value.choke, 0, 100) && range(value.size, 0, 10_000)
    && value.contour === 'linear';
  if (value.kind === 'bevelEmboss') return ['innerBevel', 'outerBevel', 'emboss', 'pillowEmboss'].includes(value.style)
    && ['smooth', 'chiselHard', 'chiselSoft'].includes(value.technique) && range(value.depth, 1, 1000)
    && ['up', 'down'].includes(value.direction) && range(value.size, 0, 250) && range(value.soften, 0, 16)
    && num(value.angle) && range(value.altitude, 0, 90) && typeof value.useGlobalLight === 'boolean'
    && BLEND_MODE_SET.has(value.highlightMode) && validRgb(value.highlightColor) && unit(value.highlightOpacity)
    && BLEND_MODE_SET.has(value.shadowMode) && validRgb(value.shadowColor) && unit(value.shadowOpacity)
    && value.glossContour === 'linear';
  if (value.kind === 'satin') return validRgb(value.color) && unit(value.opacity) && BLEND_MODE_SET.has(value.blendMode)
    && num(value.angle) && range(value.distance, 0, 10_000) && range(value.size, 0, 250)
    && typeof value.invert === 'boolean' && value.contour === 'linear';
  return value.kind === 'patternOverlay' && unit(value.opacity) && BLEND_MODE_SET.has(value.blendMode)
    && typeof value.resourceId === 'string' && assets.get(value.resourceId)?.role === 'pattern'
    && Number.isInteger(value.patternWidth) && range(value.patternWidth, 1, 30_000)
    && Number.isInteger(value.patternHeight) && range(value.patternHeight, 1, 30_000)
    && range(value.scale, 1, 10_000) && num(value.angle) && typeof value.linkWithLayer === 'boolean'
    && (value.phase === undefined || (num(value.phase.x) && num(value.phase.y)));
}

function range(value: unknown, minimum: number, maximum: number): value is number {
  return num(value) && value >= minimum && value <= maximum;
}
function unit(value: unknown): value is number { return range(value, 0, 1); }

function validBlendIf(value: import('../../contracts-v2').BlendIfSettingsRecordV2 | null | undefined): boolean {
  if (value == null) return true;
  const channels = ['gray', 'red', 'green', 'blue'] as const;
  return !!value.source && !!value.destination && channels.every((channel) => [value.source[channel], value.destination[channel]].every((entry) =>
    !!entry && [entry.black0, entry.black1, entry.white0, entry.white1].every((sample) => Number.isInteger(sample) && sample >= 0 && sample <= 255)
    && entry.black0 <= entry.black1 && entry.black1 <= entry.white0 && entry.white0 <= entry.white1));
}

function validEffectGradient(value: import('../../contracts-v2').EffectGradientV2): boolean {
  return !!value && Array.isArray(value.stops) && value.stops.length >= 2
    && value.stops.every((stop) => num(stop.offset) && stop.offset >= 0 && stop.offset <= 1
      && validRgb(stop.color) && num(stop.opacity) && stop.opacity >= 0 && stop.opacity <= 1)
    && (value.reverse === undefined || typeof value.reverse === 'boolean');
}

function validEffectFill(value: import('../../contracts-v2').EffectFillV2): boolean {
  return value.kind === 'color' ? validRgb(value.color)
    : value.kind === 'gradient' && num(value.angle) && range(value.scale, 1, 10_000) && validEffectGradient(value.gradient);
}

function validLiveFilter(value: import('../../contracts-v2').FilterRecordV2): boolean {
  if (!value || value.schemaVersion !== 1 || typeof value.enabled !== 'boolean') return false;
  if (value.opacity !== undefined && !unit(value.opacity)) return false;
  if (value.blendMode !== undefined && !BLEND_MODE_SET.has(value.blendMode as BlendMode)) return false;
  if (value.kind === 'gaussianBlur') return num(value.radius);
  if (value.kind === 'motionBlur') return num(value.angle) && num(value.distance);
  if (value.kind === 'noise') return num(value.amount) && typeof value.gaussian === 'boolean' && typeof value.monochromatic === 'boolean';
  if (value.kind === 'lensCorrection') return num(value.distortion);
  if (value.kind === 'unsharpMask') return num(value.amount) && num(value.radius) && num(value.threshold);
  if (value.kind === 'smartSharpen') return num(value.amount) && num(value.radius) && num(value.threshold) && num(value.reduceNoise);
  if (value.kind === 'highPass') return num(value.radius);
  if (value.kind === 'vignette') return validRgb(value.color) && num(value.amount) && num(value.midpoint) && num(value.roundness)
    && num(value.feather) && num(value.highlights);
  if (value.kind === 'bloom') return num(value.threshold) && num(value.radius) && num(value.amount);
  if (value.kind === 'tonalContrast') return num(value.radius) && num(value.amount) && num(value.shadows) && num(value.midtones)
    && num(value.highlights);
  if (value.kind === 'progressiveBlur') return num(value.angle) && num(value.start) && num(value.end) && num(value.radius);
  if (value.kind === 'rgbSplit') return num(value.distance) && num(value.blur) && num(value.angle) && typeof value.radial === 'boolean';
  if (value.kind !== 'denoise' || !num(value.luminance) || !num(value.colour)) return false;
  const detail = (value as typeof value & { readonly detail?: unknown }).detail;
  return detail === undefined || num(detail);
}

async function readHistory(history: ProjectHistoryV2, entries: Record<string, Uint8Array>, records: ReadonlyMap<string, AssetRecordV2>,
  parseDocument: (source: V2DocumentSource) => Promise<CanvasDocument>): Promise<PersistedHistoryState | undefined> {
  if (history.schemaVersion !== 1 || !Number.isInteger(history.cursor) || history.cursor < 0 || history.cursor > history.commands.length
    || !num(history.retainedByteLimit) || history.retainedByteLimit < 0) invalid('history header');
  if (!history.enabled) return { schemaVersion: 1, enabled: false, retainedByteLimit: history.retainedByteLimit, past: [], future: [] };
  const snapshots = new Map<string, HistorySnapshot>();
  for (const record of history.snapshots) {
    if (!record || typeof record.id !== 'string' || snapshots.has(record.id) || !isSafeRelativePath(record.path)
      || !record.path.startsWith('history/snapshots/')) invalid('history snapshot');
    const bytes = entries[record.path];
    if (!bytes || bytes.byteLength > MANIFEST_LIMIT) invalid('history snapshot file');
    let raw: HistorySnapshotFile;
    try { raw = JSON.parse(new TextDecoder().decode(bytes)) as HistorySnapshotFile; } catch { invalid('history snapshot JSON'); }
    if (raw.revision !== record.revision) invalid('history snapshot revision');
    for (const raster of raw.tileRasters ?? []) {
      if (!Number.isInteger(raster.width) || !Number.isInteger(raster.height) || raster.width < 1 || raster.height < 1
        || ![1, 4].includes(raster.channels) || raster.tiles.length !== Math.ceil(raster.width / TILE) * Math.ceil(raster.height / TILE)) {
        invalid('history tile raster');
      }
      for (const assetId of raster.tiles) {
        if (assetId === null) continue;
        const asset = records.get(assetId), tile = asset ? entries[asset.path] : undefined;
        if (!asset || asset.role !== 'history-tile' || !tile || sha256Hex(tile) !== asset.sha256) invalid('history tile asset');
      }
    }
    const document = raw.document ? await parseDocument(raw.document) : null;
    snapshots.set(record.id, { document, activeLayerId: raw.activeLayerId, revision: raw.revision });
  }
  const commands = history.commands.map((record) => {
    const before = snapshots.get(record.before), after = snapshots.get(record.after);
    if (!before || !after || typeof record.name !== 'string') invalid('history command');
    return { name: record.name, before, after };
  });
  return { schemaVersion: 1, enabled: true, retainedByteLimit: history.retainedByteLimit,
    past: commands.slice(0, history.cursor), future: commands.slice(history.cursor) };
}
