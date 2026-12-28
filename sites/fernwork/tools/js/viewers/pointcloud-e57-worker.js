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
    // The module instance is normally one-shot per worker, but tolerate reuse.
  }
  FS.mount(FileFS, { file }, mountPath);
  return `${mountPath}/${fileName}`;
}

function normalizeColor(value) {
  const n = Number(value) || 0;
  if (n <= 0) return 0;
  if (n <= 1) return Math.min(1, n);
  if (n <= 255) return Math.min(1, n / 255);
  return Math.min(1, n / 65535);
}

function packedPointCount(bytes) {
  return Math.floor((bytes?.byteLength || 0) / 16);
}

function readPackedPoint(view, index) {
  const offset = index * 16;
  return {
    x: view.getFloat32(offset, true),
    y: view.getFloat32(offset + 4, true),
    z: view.getFloat32(offset + 8, true),
    r: (view.getUint8(offset + 12) || 255) / 255,
    g: (view.getUint8(offset + 13) || 255) / 255,
    b: (view.getUint8(offset + 14) || 255) / 255,
  };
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

function readScanBalancedSample(createReader, firstReader, headers, total, target, chunkSize, onProgress = null, onDebug = null) {
  const capacity = Math.max(1, Math.min(target, total));
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  let hasAnyColor = false;
  let accepted = 0;
  let lastProgress = 0;

  const sendProgress = (scanIndex, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgress < 180) return;
    lastProgress = now;
    onProgress?.({
      accepted,
      target: capacity,
      scanIndex,
      scanCount: headers.length,
    });
  };

  for (let scanIndex = 0; scanIndex < headers.length && accepted < capacity; scanIndex += 1) {
    const { count, pose } = headers[scanIndex];
    if (!count) continue;
    const reader = scanIndex === 0 && firstReader ? firstReader : createReader();
    const scanQuota = Math.max(1, Math.ceil((count / total) * capacity));
    let readInScan = 0;
    let acceptedInScan = 0;
    try {
      while (readInScan < count && accepted < capacity && acceptedInScan < scanQuota) {
        const wanted = Math.min(chunkSize, count - readInScan);
        onDebug?.({
          scanIndex,
          wanted,
          count,
          readInScan,
          acceptedInScan,
          scanQuota,
        });
        const chunk = reader.ReadScanSync(scanIndex, wanted);
        const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
        if (!chunkCount) break;
        for (let i = 0; i < chunkCount && accepted < capacity && acceptedInScan < scanQuota; i += 1) {
          const point = chunk.get(i);
          try {
            if (pose) point.transform(pose);
            const x = Number(point.cartesianX);
            const y = Number(point.cartesianY);
            const z = Number(point.cartesianZ);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            const out = accepted * 3;
            positions[out] = x;
            positions[out + 1] = y;
            positions[out + 2] = z;

            const rawR = Number(point.colorRed) || 0;
            const rawG = Number(point.colorGreen) || 0;
            const rawB = Number(point.colorBlue) || 0;
            if (rawR || rawG || rawB) {
              colors[out] = normalizeColor(rawR);
              colors[out + 1] = normalizeColor(rawG);
              colors[out + 2] = normalizeColor(rawB);
              hasAnyColor = true;
            }
            accepted += 1;
            acceptedInScan += 1;
          } finally {
            point.delete?.();
          }
        }
        chunk.delete?.();
        readInScan += chunkCount;
        sendProgress(scanIndex);
      }
    } finally {
      reader.delete?.();
    }
  }
  sendProgress(headers.length - 1, true);

  return {
    positions: accepted * 3 === positions.length ? positions : positions.slice(0, accepted * 3),
    colors: hasAnyColor ? (accepted * 3 === colors.length ? colors : colors.slice(0, accepted * 3)) : null,
    count: accepted,
  };
}

function readSingleScanPackedSample(reader, scanIndex, count, target, chunkSize, onProgress = null) {
  const capacity = Math.max(1, Math.min(target, count));
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  let accepted = 0;
  let readInScan = 0;
  let lastProgress = 0;

  const sendProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastProgress < 180) return;
    lastProgress = now;
    onProgress?.({ accepted, target: capacity, readInScan, sourceCount: count });
  };

  sendProgress(true);
  while (readInScan < count && accepted < capacity) {
    const wanted = Math.min(chunkSize, count - readInScan);
    const packed = reader.ReadScanPackedSync(scanIndex, wanted, true);
    const chunkCount = packedPointCount(packed);
    if (!chunkCount) break;
    const view = new DataView(packed.buffer, packed.byteOffset, chunkCount * 16);
    for (let i = 0; i < chunkCount && accepted < capacity; i += 1) {
      const point = readPackedPoint(view, i);
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue;
      const out = accepted * 3;
      positions[out] = point.x;
      positions[out + 1] = point.y;
      positions[out + 2] = point.z;
      colors[out] = point.r;
      colors[out + 1] = point.g;
      colors[out + 2] = point.b;
      accepted += 1;
    }
    readInScan += wanted;
    sendProgress();
  }
  sendProgress(true);

  return {
    positions: accepted * 3 === positions.length ? positions : positions.slice(0, accepted * 3),
    colors: accepted ? (accepted * 3 === colors.length ? colors : colors.slice(0, accepted * 3)) : null,
    count: accepted,
  };
}

function readSingleScanSample(reader, scanIndex, count, pose, target, chunkSize, onProgress = null) {
  const capacity = Math.max(1, Math.min(target, count));
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  let hasAnyColor = false;
  let accepted = 0;
  let readInScan = 0;
  let lastProgress = 0;

  const sendProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastProgress < 180) return;
    lastProgress = now;
    onProgress?.({ accepted, target: capacity, readInScan, sourceCount: count });
  };

  sendProgress(true);
  while (readInScan < count && accepted < capacity) {
    const wanted = Math.min(chunkSize, count - readInScan);
    const chunk = reader.ReadScanSync(scanIndex, wanted);
    const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
    if (!chunkCount) break;
    for (let i = 0; i < chunkCount && accepted < capacity; i += 1) {
      const point = chunk.get(i);
      try {
        if (pose) point.transform(pose);
        const x = Number(point.cartesianX);
        const y = Number(point.cartesianY);
        const z = Number(point.cartesianZ);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const out = accepted * 3;
        positions[out] = x;
        positions[out + 1] = y;
        positions[out + 2] = z;

        const rawR = Number(point.colorRed) || 0;
        const rawG = Number(point.colorGreen) || 0;
        const rawB = Number(point.colorBlue) || 0;
        if (rawR || rawG || rawB) {
          colors[out] = normalizeColor(rawR);
          colors[out + 1] = normalizeColor(rawG);
          colors[out + 2] = normalizeColor(rawB);
          hasAnyColor = true;
        }
        accepted += 1;
      } finally {
        point.delete?.();
      }
    }
    chunk.delete?.();
    readInScan += chunkCount;
    sendProgress();
  }
  sendProgress(true);

  return {
    positions: accepted * 3 === positions.length ? positions : positions.slice(0, accepted * 3),
    colors: hasAnyColor ? (accepted * 3 === colors.length ? colors : colors.slice(0, accepted * 3)) : null,
    count: accepted,
  };
}

async function sampleE57Scan({ file, scanIndex, targetPoints, chunkSize }) {
  if (typeof FileReaderSync === 'undefined') {
    throw new Error('Large E57 import needs FileReaderSync in a worker.');
  }
  if (typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated) {
    throw new Error('Large E57 import needs Cross-Origin-Isolation for the E57 WASM decoder.');
  }

  const Module = await loadModule();
  const path = installFileSystem(Module, `/e57-scan-${scanIndex}`, 'input.e57', file);
  const headerReader = new Module.E57Reader(path);
  const scanCount = Number(headerReader.GetData3DCount() || 0);
  if (scanIndex < 0 || scanIndex >= scanCount) {
    throw new Error(`E57 scan ${scanIndex + 1} does not exist.`);
  }
  const header = headerReader.GetData3DHeader(scanIndex);
  const count = safePointCount(header);
  if (!count) throw new Error(`E57 scan ${scanIndex + 1} has no points.`);
  const target = Math.max(1, Math.min(Number(targetPoints) || 1, count));
  const readSize = Math.max(1024, Math.min(Number(chunkSize) || 65536, 262144));
  const reader = new Module.E57Reader(path);
  const sampleProgress = (progress) => {
    self.postMessage({
      type: 'scan-progress',
      scanIndex,
      accepted: progress.accepted,
      target: progress.target,
      sourceCount: count,
      scanCount,
    });
  };
  const sample = typeof reader.ReadScanPackedSync === 'function'
    ? readSingleScanPackedSample(reader, scanIndex, count, target, readSize, sampleProgress)
    : readSingleScanSample(
      reader,
      scanIndex,
      count,
      hasPose(header.pose) ? header.pose : null,
      target,
      readSize,
      sampleProgress,
    );
  const transfers = [sample.positions.buffer];
  if (sample.colors) transfers.push(sample.colors.buffer);
  self.postMessage({
    type: 'scan-done',
    scanIndex,
    positions: sample.positions.buffer,
    colors: sample.colors?.buffer || null,
    count: sample.count,
    sourceCount: count,
    scanCount,
  }, transfers);
}

async function downsampleE57({ file, targetPoints, chunkSize, preciseScanLimit, debug }) {
  const postDebug = (stage, extra = {}) => {
    if (debug) self.postMessage({ type: 'debug', stage, ...extra });
  };
  if (typeof FileReaderSync === 'undefined') {
    throw new Error('Large E57 import needs FileReaderSync in a worker.');
  }
  if (typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated) {
    throw new Error('Large E57 import needs Cross-Origin-Isolation for the E57 WASM decoder.');
  }

  postDebug('load-module');
  const Module = await loadModule();
  postDebug('mount-file');
  const path = installFileSystem(Module, '/e57-input', 'input.e57', file);
  postDebug('open-header-reader');
  const headerReader = new Module.E57Reader(path);
  const scanCount = Number(headerReader.GetData3DCount() || 0);
  const headers = [];
  let total = 0;
  for (let scanIndex = 0; scanIndex < scanCount; scanIndex += 1) {
    const header = headerReader.GetData3DHeader(scanIndex);
    const count = safePointCount(header);
    headers.push({ header, count, pose: hasPose(header.pose) ? header.pose : null });
    total += count;
  }
  postDebug('headers-ready', { scanCount, total });
  if (!total) throw new Error('No E57 points found.');

  const target = Math.max(1, Math.min(Number(targetPoints) || 1_000_000, total));
  const readSize = Math.max(1024, Math.min(Number(chunkSize) || 65536, 262144));
  const previewTarget = Math.max(20_000, Math.min(Math.floor(target * 0.18), 350_000, total));
  if (previewTarget < total) {
    postDebug('open-preview-reader', { previewTarget, readSize });
    const previewReader = new Module.E57Reader(path);
    postDebug('read-preview');
    const preview = readScanBalancedSample(
      () => new Module.E57Reader(path),
      previewReader,
      headers,
      total,
      previewTarget,
      readSize,
      null,
      (info) => postDebug('read-preview-chunk', info),
    );
    postDebug('preview-ready', { count: preview.count });
    self.postMessage({
      type: 'preview',
      positions: preview.positions.buffer,
      colors: preview.colors?.buffer || null,
      count: preview.count,
      total,
      stride: Math.max(1, Math.ceil(total / Math.max(1, preview.count))),
      scanCount,
    }, preview.colors ? [preview.positions.buffer, preview.colors.buffer] : [preview.positions.buffer]);
  }

  const preciseLimit = Math.max(0, Number(preciseScanLimit) || 0);
  if (preciseLimit && total > preciseLimit) {
    const fastReader = new Module.E57Reader(path);
    const fast = readScanBalancedSample(
      () => new Module.E57Reader(path),
      fastReader,
      headers,
      total,
      target,
      readSize,
      (progress) => {
        self.postMessage({
          type: 'fast-progress',
          accepted: progress.accepted,
          target: progress.target,
          total,
          scanIndex: progress.scanIndex,
          scanCount,
        });
      },
      (info) => postDebug('read-fast-chunk', info),
    );
    const transfers = [fast.positions.buffer];
    if (fast.colors) transfers.push(fast.colors.buffer);
    self.postMessage({
      type: 'done',
      positions: fast.positions.buffer,
      colors: fast.colors?.buffer || null,
      count: fast.count,
      total,
      stride: Math.max(1, Math.ceil(total / Math.max(1, fast.count))),
      scanCount,
      fast: true,
    }, transfers);
    return;
  }

  const reader = new Module.E57Reader(path);
  const stride = Math.max(1, Math.ceil(total / target));
  const capacity = Math.min(target, Math.ceil(total / stride));
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  let hasAnyColor = false;
  let accepted = 0;
  let globalIndex = 0;
  let processed = 0;
  let lastProgress = 0;

  const sendProgress = (force = false, scanIndex = 0) => {
    const now = Date.now();
    if (!force && now - lastProgress < 180) return;
    lastProgress = now;
    self.postMessage({
      type: 'progress',
      processed,
      total,
      accepted,
      target,
      scanIndex,
      scanCount,
    });
  };

  sendProgress(true);
  for (let scanIndex = 0; scanIndex < headers.length; scanIndex += 1) {
    const { header, count, pose } = headers[scanIndex];
    let readInScan = 0;
    while (readInScan < count) {
      const wanted = Math.min(readSize, count - readInScan);
      const chunk = reader.ReadScanSync(scanIndex, wanted);
      const chunkCount = Math.min(Number(chunk.size() || 0), wanted);
      if (!chunkCount) break;

      for (let i = 0; i < chunkCount; i += 1) {
        const point = chunk.get(i);
        try {
          const shouldKeep = globalIndex % stride === 0 && accepted < capacity;
          globalIndex += 1;
          processed += 1;
          if (!shouldKeep) continue;
          if (pose) point.transform(pose);

          const x = Number(point.cartesianX);
          const y = Number(point.cartesianY);
          const z = Number(point.cartesianZ);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

          const out = accepted * 3;
          positions[out] = x;
          positions[out + 1] = y;
          positions[out + 2] = z;

          const rawR = Number(point.colorRed) || 0;
          const rawG = Number(point.colorGreen) || 0;
          const rawB = Number(point.colorBlue) || 0;
          if (rawR || rawG || rawB) {
            const r = normalizeColor(rawR);
            const g = normalizeColor(rawG);
            const b = normalizeColor(rawB);
            colors[out] = r;
            colors[out + 1] = g;
            colors[out + 2] = b;
            hasAnyColor = true;
          }
          accepted += 1;
        } finally {
          point.delete?.();
        }
      }
      chunk.delete?.();
      readInScan += chunkCount;
      sendProgress(false, scanIndex);
    }
  }
  sendProgress(true, scanCount - 1);

  const positionOut = accepted * 3 === positions.length ? positions : positions.slice(0, accepted * 3);
  const colorOut = hasAnyColor
    ? (accepted * 3 === colors.length ? colors : colors.slice(0, accepted * 3))
    : null;

  const transfers = [positionOut.buffer];
  if (colorOut) transfers.push(colorOut.buffer);
  self.postMessage({
    type: 'done',
    positions: positionOut.buffer,
    colors: colorOut?.buffer || null,
    count: accepted,
    total,
    stride,
    scanCount,
  }, transfers);
}

self.onmessage = (event) => {
  const type = event.data?.type;
  const task = type === 'sample-scan'
    ? sampleE57Scan(event.data)
    : type === 'downsample'
      ? downsampleE57(event.data)
      : null;
  if (!task) return;
  task.catch((err) => {
    self.postMessage({
      type: 'error',
      message: err?.message || 'Failed to import E57.',
      stack: err?.stack || '',
    });
  });
};
