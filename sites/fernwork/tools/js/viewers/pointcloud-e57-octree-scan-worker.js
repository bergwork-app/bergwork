const POINT_BYTES = 16;
const BUCKET_CHUNK_POINTS = 512;
const FLUSH_BYTES = 16 * 1024 * 1024;

let modulePromise = null;

function loadModule() {
  if (modulePromise) return modulePromise;
  modulePromise = (async () => {
    const mod = await import('../../vendor/e57-js/libe57-js.js');
    const wasmBase = new URL('../../vendor/e57-js/', import.meta.url);
    return mod.default({
      locateFile: (file) => new URL(file, wasmBase).href,
    });
  })();
  return modulePromise;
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
    /* Reused worker module; tolerate existing mount path. */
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

function normalizeColor(value) {
  const n = Number(value) || 0;
  if (n <= 0) return 0;
  if (n <= 1) return Math.min(255, Math.round(n * 255));
  if (n <= 255) return Math.min(255, Math.round(n));
  return Math.min(255, Math.round((n / 65535) * 255));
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
  constructor(scanIndex, grid, offset, shard) {
    this.scanIndex = scanIndex;
    this.grid = grid;
    this.offset = offset;
    this.shard = shard;
    this.axis = Math.max(1, Math.floor(Number(grid.axis) || 32));
    this.axisSq = this.axis * this.axis;
    this.buckets = new Array(this.axis * this.axis * this.axis);
    this.activeBuckets = [];
    this.bufferedBytes = 0;
  }

  static async create(nodesDir, scanIndex, grid, offset) {
    const shard = await ShardWriter.create(nodesDir, `scan-${scanIndex}.bin`);
    return new BucketWriter(scanIndex, grid, offset, shard);
  }

  addPoint(x, y, z, r, g, b) {
    const lx = x - this.offset.x;
    const ly = y - this.offset.y;
    const lz = z - this.offset.z;
    let ix = Math.floor((x - this.grid.origin.x) / this.grid.cellSize);
    let iy = Math.floor((y - this.grid.origin.y) / this.grid.cellSize);
    let iz = Math.floor((z - this.grid.origin.z) / this.grid.cellSize);
    if (ix < 0) ix = 0;
    else if (ix >= this.axis) ix = this.axis - 1;
    if (iy < 0) iy = 0;
    else if (iy >= this.axis) iy = this.axis - 1;
    if (iz < 0) iz = 0;
    else if (iz >= this.axis) iz = this.axis - 1;
    const index = ix + (iy * this.axis) + (iz * this.axisSq);
    let bucket = this.buckets[index];
    if (!bucket) {
      bucket = {
        id: `s${this.scanIndex}_n_${ix}_${iy}_${iz}`,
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
      this.buckets[index] = bucket;
      this.activeBuckets.push(bucket);
    }
    if (bucket.currentOffset + POINT_BYTES > bucket.current.byteLength) {
      bucket.chunks.push(bucket.current);
      bucket.current = new Uint8Array(BUCKET_CHUNK_POINTS * POINT_BYTES);
      bucket.view = new DataView(bucket.current.buffer);
      bucket.currentOffset = 0;
    }
    packPoint(bucket.view, bucket.currentOffset, lx, ly, lz, r, g, b);
    bucket.currentOffset += POINT_BYTES;
    bucket.count += 1;
    bucket.bounds.add(lx, ly, lz);
    this.bufferedBytes += POINT_BYTES;
  }

  shouldFlush() {
    return this.bufferedBytes >= FLUSH_BYTES;
  }

  async flush() {
    if (!this.bufferedBytes) return;
    for (const bucket of this.activeBuckets) {
      const pieces = bucket.chunks.slice();
      if (bucket.currentOffset) pieces.push(bucket.current.slice(0, bucket.currentOffset));
      if (!pieces.length) continue;
      for (const piece of pieces) {
        const segment = await this.shard.write(piece);
        bucket.segments.push(segment);
        bucket.byteLength += piece.byteLength;
      }
      bucket.chunks = [];
      bucket.current = new Uint8Array(BUCKET_CHUNK_POINTS * POINT_BYTES);
      bucket.view = new DataView(bucket.current.buffer);
      bucket.currentOffset = 0;
    }
    this.bufferedBytes = 0;
  }

  nodeMetadata() {
    return this.activeBuckets.filter((bucket) => bucket.count > 0).map((bucket) => ({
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

  async write(bytes) {
    const offset = this.offset;
    this.access.write(bytes, { at: offset });
    this.offset += bytes.byteLength;
    return { file: this.fileName, offset, byteLength: bytes.byteLength };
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

  async write(bytes) {
    const offset = this.offset;
    await this.writable.write(bytes);
    this.offset += bytes.byteLength;
    return { file: this.fileName, offset, byteLength: bytes.byteLength };
  }

  async close() {
    await this.writable.close();
  }
}

async function getCacheHandles(cacheKey) {
  const root = await navigator.storage.getDirectory();
  const base = await root.getDirectoryHandle('oo-pointcloud-v1', { create: true });
  const dir = await base.getDirectoryHandle(cacheKey, { create: true });
  return {
    dir,
    nodesDir: await dir.getDirectoryHandle('nodes', { create: true }),
    rootsDir: await dir.getDirectoryHandle('roots', { create: true }),
  };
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

function packedPointCount(bytes) {
  return Math.floor((bytes?.byteLength || 0) / POINT_BYTES);
}

function forEachPackedPoint(bytes, callback) {
  const count = packedPointCount(bytes);
  if (!count) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * POINT_BYTES);
  for (let i = 0; i < count; i += 1) {
    const offset = i * POINT_BYTES;
    callback(
      view.getFloat32(offset, true),
      view.getFloat32(offset + 4, true),
      view.getFloat32(offset + 8, true),
      view.getUint8(offset + 12) || 255,
      view.getUint8(offset + 13) || 255,
      view.getUint8(offset + 14) || 255,
      i,
    );
  }
  return count;
}

async function buildScan(data) {
  if (typeof FileReaderSync === 'undefined' || typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated) {
    throw new Error('E57 octree scan import needs FileReaderSync and Cross-Origin-Isolation.');
  }
  const Module = await loadModule();
  const path = installFileSystem(Module, `/e57-octree-scan-${data.scanIndex}`, 'input.e57', data.file);
  const headerReader = new Module.E57Reader(path);
  const header = headerReader.GetData3DHeader(data.scanIndex);
  const sourceCount = Number(header?.pointCount || data.sourceCount || 0);
  const count = Math.max(0, Math.min(sourceCount, Number(data.sourceLimit || sourceCount || 0)));
  if (!count) throw new Error(`E57 scan ${data.scanIndex + 1} has no points.`);
  const pose = hasPose(header.pose) ? header.pose : null;
  const { nodesDir, rootsDir } = await getCacheHandles(data.cacheKey);
  const offset = data.offset || { x: 0, y: 0, z: 0 };
  const pointStride = Math.max(1, Math.floor(Number(data.pointStride) || 1));
  const expectedStoredPoints = Math.max(1, Math.ceil(count / pointStride));
  const writer = await BucketWriter.create(nodesDir, data.scanIndex, data.grid, offset);
  const root = new RootSampler(data.rootSampleTarget || 1, expectedStoredPoints);
  const bounds = new Bounds();
  const reader = new Module.E57Reader(path);
  const readSize = Math.max(1024, Math.min(Number(data.chunkSize) || 65536, 262144));
  const samplePhase = pointStride <= 1
    ? 0
    : ((Math.floor(Number(data.samplePhase) || 0) % pointStride) + pointStride) % pointStride;
  const usePacked = typeof reader.ReadScanPackedSync === 'function';
  const useStridePacked = pointStride > 1 && typeof reader.ReadScanPackedStrideSync === 'function';
  let sourceProcessed = 0;
  let validPoints = 0;
  let lastProgress = 0;

  try {
    while (sourceProcessed < count) {
      const wanted = Math.min(readSize, count - sourceProcessed);

      if (usePacked) {
        const packed = useStridePacked
          ? reader.ReadScanPackedStrideSync(data.scanIndex, wanted, pointStride, samplePhase, true)
          : reader.ReadScanPackedSync(data.scanIndex, wanted, true);
        const chunkCount = forEachPackedPoint(packed, (x, y, z, r, g, b) => {
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
          const lx = x - offset.x;
          const ly = y - offset.y;
          const lz = z - offset.z;
          bounds.add(lx, ly, lz);
          root.consider(validPoints, lx, ly, lz, r, g, b);
          writer.addPoint(x, y, z, r, g, b);
          validPoints += 1;
        });
        if (!chunkCount && !useStridePacked) break;
        sourceProcessed += wanted;
      } else {
        const chunk = reader.ReadScanSync(data.scanIndex, wanted);
        const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
        if (!chunkCount) break;
        for (let i = 0; i < chunkCount; i += 1) {
          const point = chunk.get(i);
          try {
            if (pose) point.transform(pose);
            const x = Number(point.cartesianX);
            const y = Number(point.cartesianY);
            const z = Number(point.cartesianZ);
            if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
              const shouldStore = pointStride <= 1 || ((sourceProcessed + i) % pointStride) === samplePhase;
              if (!shouldStore) continue;
              const r = normalizeColor(point.colorRed) || 255;
              const g = normalizeColor(point.colorGreen) || 255;
              const b = normalizeColor(point.colorBlue) || 255;
              const lx = x - offset.x;
              const ly = y - offset.y;
              const lz = z - offset.z;
              bounds.add(lx, ly, lz);
              root.consider(validPoints, lx, ly, lz, r, g, b);
              writer.addPoint(x, y, z, r, g, b);
              validPoints += 1;
            }
          } finally {
            point.delete?.();
          }
        }
        chunk.delete?.();
        sourceProcessed += chunkCount;
      }
      const now = Date.now();
      if (now - lastProgress > 220) {
        lastProgress = now;
        self.postMessage({
          type: 'progress',
          scanIndex: data.scanIndex,
          processed: sourceProcessed,
          validPoints,
          total: count,
        });
      }
      if (writer.shouldFlush()) await writer.flush();
    }
  } finally {
    reader.delete?.();
  }

  await writer.close();
  const rootFile = `root-s${data.scanIndex}.bin`;
  await writeWholeFile(rootsDir, rootFile, root.bytes());
  self.postMessage({
    type: 'done',
    scanIndex: data.scanIndex,
    processed: sourceProcessed,
    validPoints,
    total: count,
    bounds: bounds.toArray(),
    nodes: writer.nodeMetadata(),
    root: {
      file: rootFile,
      count: root.count,
      byteLength: root.count * POINT_BYTES,
      stride: root.stride,
    },
  });
}

self.onmessage = (event) => {
  if (event.data?.type !== 'build-scan') return;
  buildScan(event.data).catch((err) => {
    self.postMessage({
      type: 'error',
      scanIndex: event.data?.scanIndex,
      message: err?.message || 'Failed to build E57 scan octree.',
      stack: err?.stack || '',
    });
  });
};
