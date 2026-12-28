const CACHE_VERSION = 5;
const POINT_BYTES = 16;
const GRID_AXIS = 32;
const PLAN_SAMPLE_TARGET = 520_000;
const BUCKET_CHUNK_POINTS = 4096;
const FLUSH_BYTES = 48 * 1024 * 1024;

let e57ModulePromise = null;

function postProgress(message, percent = null) {
  self.postMessage({
    type: 'progress',
    message,
    percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null,
  });
}

function fieldsIncludeColor(fields = []) {
  const names = new Set((fields || []).map((field) => String(field).toLowerCase()));
  return names.has('colorred') && names.has('colorgreen') && names.has('colorblue');
}

function loadE57Module() {
  if (e57ModulePromise) return e57ModulePromise;
  e57ModulePromise = (async () => {
    const mod = await import('../../vendor/e57-js/libe57-js.js');
    const wasmBase = new URL('../../vendor/e57-js/', import.meta.url);
    return mod.default({
      locateFile: (file) => new URL(file, wasmBase).href,
    });
  })();
  return e57ModulePromise;
}

function installFileSystem(Module, mountPath, fileName, file) {
  const FS = Module.FS;
  const reader = new FileReaderSync();
  const now = Date.now();

  const FileFS = {
    mount(mount) {
      const root = FileFS.createNode(null, '/', 0o40755, 0);
      root.contents = Object.create(null);
      const child = FileFS.createNode(root, fileName, 0o100444, 0);
      child.file = mount.opts.file;
      child.timestamp = mount.opts.file.lastModified || now;
      root.contents[fileName] = child;
      return root;
    },
    createNode(parent, name, mode, dev) {
      const node = FS.createNode(parent, name, mode, dev);
      node.node_ops = FileFS.node_ops;
      node.stream_ops = FileFS.stream_ops;
      node.contents = Object.create(null);
      node.file = null;
      node.timestamp = now;
      return node;
    },
    node_ops: {
      getattr(node) {
        const isFile = FS.isFile(node.mode);
        const size = isFile ? node.file.size : 4096;
        const date = new Date(node.timestamp || now);
        return {
          dev: 1,
          ino: node.id,
          mode: node.mode,
          nlink: 1,
          uid: 0,
          gid: 0,
          rdev: 0,
          size,
          atime: date,
          mtime: date,
          ctime: date,
          blksize: 4096,
          blocks: Math.ceil(size / 4096),
        };
      },
      lookup(parent, name) {
        const node = parent.contents?.[name];
        if (!node) throw new FS.ErrnoError(44);
        return node;
      },
      readdir(node) {
        return ['.', '..', ...Object.keys(node.contents || {})];
      },
    },
    stream_ops: {
      open(stream) {
        stream.seekable = true;
      },
      read(stream, buffer, offset, length, position) {
        const source = stream.node.file;
        if (!source || position >= source.size) return 0;
        const end = Math.min(source.size, position + length);
        const bytes = new Uint8Array(reader.readAsArrayBuffer(source.slice(position, end)));
        buffer.set(bytes, offset);
        return bytes.length;
      },
      llseek(stream, offset, whence) {
        let position = offset;
        if (whence === 1) position += stream.position;
        else if (whence === 2) position += stream.node.file ? stream.node.file.size : 0;
        if (position < 0) throw new FS.ErrnoError(28);
        return position;
      },
    },
  };

  try {
    FS.mkdir(mountPath);
  } catch {
    /* The module is normally one-shot per worker. */
  }
  FS.mount(FileFS, { file }, mountPath);
  return `${mountPath}/${fileName}`;
}

function hasPose(pose) {
  if (!pose) return false;
  const t = pose.translation;
  const r = pose.rotation;
  if (!t || !r) return true;
  return Math.abs(Number(t.x) || 0) > 1e-12
    || Math.abs(Number(t.y) || 0) > 1e-12
    || Math.abs(Number(t.z) || 0) > 1e-12
    || Math.abs((Number(r.w) || 1) - 1) > 1e-12
    || Math.abs(Number(r.x) || 0) > 1e-12
    || Math.abs(Number(r.y) || 0) > 1e-12
    || Math.abs(Number(r.z) || 0) > 1e-12;
}

function safePointCount(header) {
  const n = Number(header?.pointCount || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function normalizeColor(value) {
  const n = Number(value) || 0;
  if (n <= 0) return 0;
  if (n <= 1) return Math.min(255, Math.round(n * 255));
  if (n <= 255) return Math.min(255, Math.round(n));
  return Math.min(255, Math.round((n / 65535) * 255));
}

async function getCacheDir(cacheKey, create = true) {
  if (!navigator.storage?.getDirectory) {
    throw new Error('Point cloud octree cache needs OPFS support in this browser.');
  }
  const root = await navigator.storage.getDirectory();
  const base = await root.getDirectoryHandle('oo-pointcloud-v1', { create });
  return base.getDirectoryHandle(cacheKey, { create });
}

async function readCachedMetadata(cacheKey, file, format) {
  try {
    const dir = await getCacheDir(cacheKey, false);
    const handle = await dir.getFileHandle('metadata.json');
    const cached = JSON.parse(await (await handle.getFile()).text());
    if (cached?.version !== CACHE_VERSION) return null;
    if (cached?.format !== format) return null;
    if (cached?.source?.size !== file.size) return null;
    if (cached?.source?.lastModified !== (file.lastModified || 0)) return null;
    await dir.getFileHandle(cached.root?.file || 'root.bin');
    return cached;
  } catch {
    return null;
  }
}

async function resetCacheDir(cacheKey) {
  const root = await navigator.storage.getDirectory();
  const base = await root.getDirectoryHandle('oo-pointcloud-v1', { create: true });
  try {
    await base.removeEntry(cacheKey, { recursive: true });
  } catch {
    /* Missing cache is fine. */
  }
  const dir = await base.getDirectoryHandle(cacheKey, { create: true });
  await dir.getDirectoryHandle('nodes', { create: true });
  return dir;
}

class Bounds {
  constructor() {
    this.minX = Infinity;
    this.minY = Infinity;
    this.minZ = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;
    this.maxZ = -Infinity;
  }

  add(x, y, z) {
    if (x < this.minX) this.minX = x;
    if (y < this.minY) this.minY = y;
    if (z < this.minZ) this.minZ = z;
    if (x > this.maxX) this.maxX = x;
    if (y > this.maxY) this.maxY = y;
    if (z > this.maxZ) this.maxZ = z;
  }

  get valid() {
    return Number.isFinite(this.minX)
      && Number.isFinite(this.minY)
      && Number.isFinite(this.minZ)
      && Number.isFinite(this.maxX)
      && Number.isFinite(this.maxY)
      && Number.isFinite(this.maxZ);
  }

  toArray() {
    return [this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ];
  }
}

class RootSampler {
  constructor(target, total) {
    this.capacity = Math.max(1, Math.min(Number(target) || 1, Number(total) || Number(target) || 1));
    this.stride = Math.max(1, Math.floor((Number(total) || this.capacity) / this.capacity));
    this.buffer = new Uint8Array(this.capacity * POINT_BYTES);
    this.view = new DataView(this.buffer.buffer);
    this.count = 0;
  }

  consider(index, x, y, z, r, g, b) {
    if (this.count >= this.capacity || index % this.stride !== 0) return;
    packPoint(this.view, this.count * POINT_BYTES, x, y, z, r, g, b);
    this.count += 1;
  }

  bytes() {
    return this.buffer.slice(0, this.count * POINT_BYTES);
  }
}

class BucketWriter {
  constructor(grid, offset, shard) {
    this.grid = grid;
    this.offset = offset;
    this.shard = shard;
    this.buckets = new Map();
    this.bufferedBytes = 0;
    this.totalBytes = 0;
  }

  static async create(nodesDir, grid, offset) {
    const shard = await ShardWriter.create(nodesDir, 'las-points.bin');
    return new BucketWriter(grid, offset, shard);
  }

  addPoint(x, y, z, r, g, b) {
    const localX = x - this.offset.x;
    const localY = y - this.offset.y;
    const localZ = z - this.offset.z;
    const id = gridKey(this.grid, x, y, z);
    let bucket = this.buckets.get(id);
    if (!bucket) {
      bucket = {
        id,
        file: this.shard.fileName,
        count: 0,
        byteLength: 0,
        segments: [],
        chunks: [],
        current: new Uint8Array(BUCKET_CHUNK_POINTS * POINT_BYTES),
        currentOffset: 0,
        bounds: new Bounds(),
      };
      bucket.view = new DataView(bucket.current.buffer);
      this.buckets.set(id, bucket);
    }
    if (bucket.currentOffset + POINT_BYTES > bucket.current.byteLength) {
      bucket.chunks.push(bucket.current);
      bucket.current = new Uint8Array(BUCKET_CHUNK_POINTS * POINT_BYTES);
      bucket.view = new DataView(bucket.current.buffer);
      bucket.currentOffset = 0;
    }
    packPoint(bucket.view, bucket.currentOffset, localX, localY, localZ, r, g, b);
    bucket.currentOffset += POINT_BYTES;
    bucket.count += 1;
    bucket.bounds.add(localX, localY, localZ);
    this.bufferedBytes += POINT_BYTES;
    this.totalBytes += POINT_BYTES;
  }

  shouldFlush() {
    return this.bufferedBytes >= FLUSH_BYTES;
  }

  async flush() {
    if (!this.bufferedBytes) return;
    for (const bucket of this.buckets.values()) {
      const pieces = bucket.chunks.slice();
      if (bucket.currentOffset) pieces.push(bucket.current.slice(0, bucket.currentOffset));
      if (!pieces.length) continue;
      const segment = await this.shard.writePieces(pieces);
      bucket.segments.push(segment);
      bucket.byteLength += segment.byteLength;
      bucket.chunks = [];
      bucket.current = new Uint8Array(BUCKET_CHUNK_POINTS * POINT_BYTES);
      bucket.view = new DataView(bucket.current.buffer);
      bucket.currentOffset = 0;
    }
    this.bufferedBytes = 0;
  }

  nodeMetadata() {
    return [...this.buckets.values()]
      .filter((bucket) => bucket.count > 0 && bucket.bounds.valid)
      .map((bucket) => ({
        id: bucket.id,
        file: bucket.file,
        count: bucket.count,
        byteLength: bucket.byteLength,
        segments: bucket.segments,
        bounds: bucket.bounds.toArray(),
      }));
  }

  async close() {
    await this.flush();
    await this.shard.close();
  }
}

class ShardWriter {
  constructor(fileName, access) {
    this.fileName = fileName;
    this.access = access;
    this.offset = 0;
  }

  static async create(dir, fileName) {
    const handle = await dir.getFileHandle(fileName, { create: true });
    if (typeof handle.createSyncAccessHandle !== 'function') {
      return new AsyncShardWriter(fileName, await handle.createWritable());
    }
    const access = await handle.createSyncAccessHandle();
    access.truncate(0);
    return new ShardWriter(fileName, access);
  }

  async writePieces(pieces) {
    const offset = this.offset;
    for (const piece of pieces) {
      let written = 0;
      while (written < piece.byteLength) {
        const count = this.access.write(piece.subarray(written), { at: this.offset });
        if (!Number.isFinite(count) || count <= 0) {
          throw new Error('Failed to write LAS octree cache shard.');
        }
        written += count;
        this.offset += count;
      }
    }
    return { file: this.fileName, offset, byteLength: this.offset - offset };
  }

  async close() {
    this.access.flush();
    this.access.close();
  }
}

class AsyncShardWriter {
  constructor(fileName, writable) {
    this.fileName = fileName;
    this.writable = writable;
    this.offset = 0;
  }

  async writePieces(pieces) {
    const offset = this.offset;
    for (const piece of pieces) {
      await this.writable.write(piece);
      this.offset += piece.byteLength;
    }
    return { file: this.fileName, offset, byteLength: this.offset - offset };
  }

  async close() {
    await this.writable.close();
  }
}

async function writeWholeFile(dir, name, bytes) {
  const handle = await dir.getFileHandle(name, { create: true });
  if (typeof handle.createSyncAccessHandle === 'function') {
    const access = await handle.createSyncAccessHandle();
    try {
      access.truncate(0);
      access.write(bytes, { at: 0 });
      access.flush();
    } finally {
      access.close();
    }
    return;
  }
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

function packPoint(view, offset, x, y, z, r, g, b) {
  view.setFloat32(offset, x, true);
  view.setFloat32(offset + 4, y, true);
  view.setFloat32(offset + 8, z, true);
  view.setUint8(offset + 12, r);
  view.setUint8(offset + 13, g);
  view.setUint8(offset + 14, b);
  view.setUint8(offset + 15, 255);
}

function makeGrid(bounds) {
  const spanX = Math.max(1e-9, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-9, bounds.maxY - bounds.minY);
  const spanZ = Math.max(1e-9, bounds.maxZ - bounds.minZ);
  const span = Math.max(spanX, spanY, spanZ, 1);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;
  const padded = span * 1.08;
  return {
    axis: GRID_AXIS,
    cellSize: padded / GRID_AXIS,
    origin: {
      x: cx - padded / 2,
      y: cy - padded / 2,
      z: cz - padded / 2,
    },
  };
}

function gridKey(grid, x, y, z) {
  const ix = Math.floor((x - grid.origin.x) / grid.cellSize);
  const iy = Math.floor((y - grid.origin.y) / grid.cellSize);
  const iz = Math.floor((z - grid.origin.z) / grid.cellSize);
  return `n_${ix}_${iy}_${iz}`;
}

async function buildE57({ file, cacheKey, source, rootSampleTarget, chunkSize }) {
  const cached = await readCachedMetadata(cacheKey, file, 'e57');
  if (cached) {
    if (cached.hasSourceColors == null) cached.hasSourceColors = !!source?.hasSourceColors || fieldsIncludeColor(source?.fields || []);
    postProgress('Point cloud octree cache ready', 100);
    self.postMessage({ type: 'done', cacheKey, metadata: cached, cached: true });
    return;
  }

  if (typeof FileReaderSync === 'undefined' || typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated) {
    throw new Error('E57 octree import needs FileReaderSync and Cross-Origin-Isolation.');
  }

  postProgress('Opening E57 decoder...', 2);
  const Module = await loadE57Module();
  const path = installFileSystem(Module, '/e57-octree', 'input.e57', file);
  const headerReader = new Module.E57Reader(path);
  const scanCount = Number(headerReader.GetData3DCount() || 0);
  const headers = [];
  let total = 0;
  const hasSourceColors = !!source?.hasSourceColors || fieldsIncludeColor(source?.fields || []);
  for (let scanIndex = 0; scanIndex < scanCount; scanIndex += 1) {
    const header = headerReader.GetData3DHeader(scanIndex);
    const count = safePointCount(header);
    headers.push({
      scanIndex,
      count,
      pose: hasPose(header.pose) ? header.pose : null,
      name: source?.scans?.[scanIndex]?.name || `Scan ${scanIndex + 1}`,
    });
    total += count;
  }
  if (!total) throw new Error('No E57 points found.');

  postProgress('Sampling E57 bounds...', 4);
  const planBounds = collectE57PlanBounds(Module, path, headers, total, Math.max(1024, chunkSize || 65536));
  if (!planBounds.valid) throw new Error('Could not determine E57 bounds.');
  const offset = {
    x: (planBounds.minX + planBounds.maxX) / 2,
    y: (planBounds.minY + planBounds.maxY) / 2,
    z: (planBounds.minZ + planBounds.maxZ) / 2,
  };
  const grid = makeGrid(planBounds);

  const dir = await resetCacheDir(cacheKey);
  const nodesDir = await dir.getDirectoryHandle('nodes');
  const writer = await BucketWriter.create(nodesDir, grid, offset);
  const exactBounds = new Bounds();
  const root = new RootSampler(rootSampleTarget, total);
  let processed = 0;
  let lastProgress = 0;
  const readSize = Math.max(1024, Math.min(Number(chunkSize) || 65536, 262144));

  for (const scan of headers) {
    if (!scan.count) continue;
    const reader = new Module.E57Reader(path);
    let readInScan = 0;
    try {
      while (readInScan < scan.count) {
        const wanted = Math.min(readSize, scan.count - readInScan);
        const chunk = reader.ReadScanSync(scan.scanIndex, wanted);
        const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
        if (!chunkCount) break;
        for (let i = 0; i < chunkCount; i += 1) {
          const point = chunk.get(i);
          try {
            if (scan.pose) point.transform(scan.pose);
            const x = Number(point.cartesianX);
            const y = Number(point.cartesianY);
            const z = Number(point.cartesianZ);
            processed += 1;
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            const r = normalizeColor(point.colorRed);
            const g = normalizeColor(point.colorGreen);
            const b = normalizeColor(point.colorBlue);
            exactBounds.add(x - offset.x, y - offset.y, z - offset.z);
            root.consider(processed - 1, x - offset.x, y - offset.y, z - offset.z, r || 255, g || 255, b || 255);
            writer.addPoint(x, y, z, r || 255, g || 255, b || 255);
          } finally {
            point.delete?.();
          }
        }
        chunk.delete?.();
        readInScan += chunkCount;
        const now = Date.now();
        if (now - lastProgress > 220) {
          lastProgress = now;
          const pct = 8 + (processed / total) * 88;
          postProgress(`Building octree ${Math.floor((processed / total) * 100)}% · ${processed.toLocaleString('en-US')} / ${total.toLocaleString('en-US')} points`, pct);
        }
        if (writer.shouldFlush()) {
          postProgress(`Writing octree cache · ${processed.toLocaleString('en-US')} points`, 8 + (processed / total) * 88);
          await writer.flush();
        }
      }
    } finally {
      reader.delete?.();
    }
  }

  postProgress('Finalizing octree cache...', 97);
  await writer.close();
  await writeWholeFile(dir, 'root.bin', root.bytes());
  const metadata = {
    version: CACHE_VERSION,
    format: 'e57',
    source: {
      name: file.name || 'point-cloud.e57',
      size: file.size || 0,
      lastModified: file.lastModified || 0,
    },
    totalPoints: total,
    hasSourceColors,
    storedPoints: processed,
    pointBytes: POINT_BYTES,
    offset: [offset.x, offset.y, offset.z],
    bounds: exactBounds.toArray(),
    grid,
    root: {
      id: 'root',
      file: 'root.bin',
      count: root.count,
      byteLength: root.count * POINT_BYTES,
      stride: root.stride,
      bounds: exactBounds.toArray(),
    },
    nodes: writer.nodeMetadata(),
  };
  await writeWholeFile(dir, 'metadata.json', new TextEncoder().encode(JSON.stringify(metadata)));
  postProgress('Point cloud octree ready', 100);
  self.postMessage({ type: 'done', cacheKey, metadata, cached: false });
}

function collectE57PlanBounds(Module, path, headers, total, readSize) {
  const bounds = new Bounds();
  const perScanTarget = Math.max(1024, Math.ceil(PLAN_SAMPLE_TARGET / Math.max(1, headers.length)));
  let accepted = 0;
  for (const scan of headers) {
    if (!scan.count || accepted >= PLAN_SAMPLE_TARGET) continue;
    const reader = new Module.E57Reader(path);
    const target = Math.min(scan.count, perScanTarget, PLAN_SAMPLE_TARGET - accepted);
    let readInScan = 0;
    try {
      while (readInScan < target) {
        const wanted = Math.min(readSize, target - readInScan);
        const chunk = reader.ReadScanSync(scan.scanIndex, wanted);
        const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
        if (!chunkCount) break;
        for (let i = 0; i < chunkCount; i += 1) {
          const point = chunk.get(i);
          try {
            if (scan.pose) point.transform(scan.pose);
            const x = Number(point.cartesianX);
            const y = Number(point.cartesianY);
            const z = Number(point.cartesianZ);
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
              bounds.add(x, y, z);
              accepted += 1;
            }
          } finally {
            point.delete?.();
          }
        }
        chunk.delete?.();
        readInScan += chunkCount;
      }
    } finally {
      // libe57-js can abort when a reader is destroyed after a partial scan read.
      // Let the worker lifetime clean up these short-lived planning readers.
    }
  }
  return bounds;
}

async function buildLas({ file, cacheKey, rootSampleTarget }) {
  const cached = await readCachedMetadata(cacheKey, file, 'las');
  if (cached) {
    if (cached.hasSourceColors == null) {
      try {
        const header = await readLasHeader(file);
        cached.hasSourceColors = header.colorOffset != null;
      } catch {
        cached.hasSourceColors = false;
      }
    }
    postProgress('Point cloud octree cache ready', 100);
    self.postMessage({ type: 'done', cacheKey, metadata: cached, cached: true });
    return;
  }

  postProgress('Reading LAS header...', 2);
  const header = await readLasHeader(file);
  if (!header.totalPoints) throw new Error('No LAS points found.');
  const offset = {
    x: (header.bounds.minX + header.bounds.maxX) / 2,
    y: (header.bounds.minY + header.bounds.maxY) / 2,
    z: (header.bounds.minZ + header.bounds.maxZ) / 2,
  };
  const grid = makeGrid(header.bounds);
  const dir = await resetCacheDir(cacheKey);
  const nodesDir = await dir.getDirectoryHandle('nodes');
  const writer = await BucketWriter.create(nodesDir, grid, offset);
  const exactBounds = new Bounds();
  const root = new RootSampler(rootSampleTarget, header.totalPoints);
  const chunkBytes = Math.max(header.recordLength, Math.floor((32 * 1024 * 1024) / header.recordLength) * header.recordLength);
  let processed = 0;
  let byteOffset = header.pointDataOffset;
  let lastProgress = 0;

  while (processed < header.totalPoints) {
    const remainingRecords = header.totalPoints - processed;
    const recordsInChunk = Math.min(Math.floor(chunkBytes / header.recordLength), remainingRecords);
    const bytes = new Uint8Array(await file.slice(byteOffset, byteOffset + recordsInChunk * header.recordLength).arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < recordsInChunk; i += 1) {
      const base = i * header.recordLength;
      const ix = view.getInt32(base, true);
      const iy = view.getInt32(base + 4, true);
      const iz = view.getInt32(base + 8, true);
      const x = ix * header.scale.x + header.offset.x;
      const y = iy * header.scale.y + header.offset.y;
      const z = iz * header.scale.z + header.offset.z;
      let r = 255;
      let g = 255;
      let b = 255;
      if (header.colorOffset != null && base + header.colorOffset + 5 < bytes.byteLength) {
        r = normalizeColor(view.getUint16(base + header.colorOffset, true));
        g = normalizeColor(view.getUint16(base + header.colorOffset + 2, true));
        b = normalizeColor(view.getUint16(base + header.colorOffset + 4, true));
      }
      exactBounds.add(x - offset.x, y - offset.y, z - offset.z);
      root.consider(processed, x - offset.x, y - offset.y, z - offset.z, r, g, b);
      writer.addPoint(x, y, z, r, g, b);
      processed += 1;
    }
    byteOffset += recordsInChunk * header.recordLength;
    const now = Date.now();
    if (now - lastProgress > 180) {
      lastProgress = now;
      postProgress(`Building LAS octree ${Math.floor((processed / header.totalPoints) * 100)}% · ${processed.toLocaleString('en-US')} / ${header.totalPoints.toLocaleString('en-US')} points`, 5 + (processed / header.totalPoints) * 91);
    }
    if (writer.shouldFlush()) await writer.flush();
  }

  postProgress('Finalizing LAS octree cache...', 97);
  await writer.close();
  await writeWholeFile(dir, 'root.bin', root.bytes());
  const metadata = {
    version: CACHE_VERSION,
    format: 'las',
    source: {
      name: file.name || 'point-cloud.las',
      size: file.size || 0,
      lastModified: file.lastModified || 0,
    },
    totalPoints: header.totalPoints,
    hasSourceColors: header.colorOffset != null,
    storedPoints: processed,
    pointBytes: POINT_BYTES,
    offset: [offset.x, offset.y, offset.z],
    bounds: exactBounds.toArray(),
    grid,
    root: {
      id: 'root',
      file: 'root.bin',
      count: root.count,
      byteLength: root.count * POINT_BYTES,
      stride: root.stride,
      bounds: exactBounds.toArray(),
    },
    nodes: writer.nodeMetadata(),
  };
  await writeWholeFile(dir, 'metadata.json', new TextEncoder().encode(JSON.stringify(metadata)));
  postProgress('Point cloud octree ready', 100);
  self.postMessage({ type: 'done', cacheKey, metadata, cached: false });
}

async function readLasHeader(file) {
  const minHeaderBytes = Math.min(file.size, 375);
  const buffer = await file.slice(0, minHeaderBytes).arrayBuffer();
  if (buffer.byteLength < 227) throw new Error('Invalid LAS header.');
  const bytes = new Uint8Array(buffer);
  const signature = new TextDecoder('ascii').decode(bytes.slice(0, 4));
  if (signature !== 'LASF') throw new Error('Invalid LAS signature.');
  const view = new DataView(buffer);
  const pointDataOffset = view.getUint32(96, true);
  const rawFormat = view.getUint8(104);
  const pointFormat = rawFormat & 0x3f;
  const recordLength = view.getUint16(105, true);
  const legacyCount = view.getUint32(107, true);
  let totalPoints = legacyCount;
  if ((!totalPoints || pointFormat >= 6) && buffer.byteLength >= 255 && typeof view.getBigUint64 === 'function') {
    totalPoints = Number(view.getBigUint64(247, true));
  }
  const scale = {
    x: view.getFloat64(131, true),
    y: view.getFloat64(139, true),
    z: view.getFloat64(147, true),
  };
  const offset = {
    x: view.getFloat64(155, true),
    y: view.getFloat64(163, true),
    z: view.getFloat64(171, true),
  };
  const bounds = new Bounds();
  bounds.minX = view.getFloat64(187, true);
  bounds.maxX = view.getFloat64(179, true);
  bounds.minY = view.getFloat64(203, true);
  bounds.maxY = view.getFloat64(195, true);
  bounds.minZ = view.getFloat64(219, true);
  bounds.maxZ = view.getFloat64(211, true);
  const colorOffset = lasColorOffset(pointFormat);
  if (!recordLength || !pointDataOffset || !Number.isFinite(totalPoints)) {
    throw new Error('LAS header is missing point layout metadata.');
  }
  return {
    pointDataOffset,
    pointFormat,
    recordLength,
    totalPoints,
    scale,
    offset,
    bounds,
    colorOffset,
  };
}

function lasColorOffset(pointFormat) {
  if (pointFormat === 2) return 20;
  if (pointFormat === 3 || pointFormat === 5) return 28;
  if (pointFormat === 7 || pointFormat === 8 || pointFormat === 10) return 30;
  return null;
}

async function buildOctree(data) {
  const format = String(data.format || '').toLowerCase();
  if (format === 'e57') return buildE57(data);
  if (format === 'las') return buildLas(data);
  throw new Error(`Unsupported octree format: ${format || 'unknown'}`);
}

if (typeof self !== 'undefined') {
  self.onmessage = (event) => {
    const data = event.data || {};
    if (data.type !== 'build') return;
    buildOctree(data).catch((err) => {
      self.postMessage({
        type: 'error',
        message: err?.message || 'Failed to build point cloud octree.',
        stack: err?.stack || '',
      });
    });
  };
}

export { BucketWriter, ShardWriter, AsyncShardWriter };
