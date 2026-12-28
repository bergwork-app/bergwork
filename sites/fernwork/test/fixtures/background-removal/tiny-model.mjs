// Builds a tiny ONNX model with the same I/O contract as the real
// background-removal models (float32[1,3,S,S] -> float32[1,1,S,S]), so tests
// can exercise download, SHA-256 check, cache, ONNX Runtime and compositing
// without the 200 MB BiRefNet file.
//
//   output_image = ReduceMean(input_image, axis=1) * 40
//
// With the models' ImageNet normalisation, bright pixels become foreground
// (alpha ~255) and dark pixels background (alpha ~0).
// The protobuf is written by hand to avoid a Python/onnx dependency.

function varint(value) {
  const out = [];
  let v = BigInt(value);
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

const key = (field, wire) => varint((field << 3) | wire);
const intField = (field, value) => [...key(field, 0), ...varint(value)];
const bytesField = (field, bytes) => [...key(field, 2), ...varint(bytes.length), ...bytes];
const strField = (field, text) => bytesField(field, [...new TextEncoder().encode(text)]);
const msgField = (field, parts) => bytesField(field, parts.flat());

function attributeInts(name, values) {
  // AttributeProto: name=1, type=20 (INTS=7), ints=8
  return [...strField(1, name), ...intField(20, 7), ...values.flatMap((v) => intField(8, v))];
}

function node(op, inputs, outputs, attributes = []) {
  return [
    ...inputs.flatMap((name) => strField(1, name)),
    ...outputs.flatMap((name) => strField(2, name)),
    ...strField(3, `${op}_0`),
    ...strField(4, op),
    ...attributes.flatMap((attr) => msgField(5, [attr])),
  ];
}

function valueInfo(name, dims) {
  const shape = dims.flatMap((d) => msgField(1, [intField(1, d)]));
  const tensorType = [...intField(1, 1), ...msgField(2, [shape])]; // elem_type FLOAT
  return [...strField(1, name), ...msgField(2, [msgField(1, [tensorType])])];
}

function scalarInitializer(name, value) {
  const raw = new Uint8Array(new Float32Array([value]).buffer);
  // TensorProto: data_type=2 (FLOAT=1), name=8, raw_data=9 (no dims -> scalar)
  return [...intField(2, 1), ...strField(8, name), ...bytesField(9, [...raw])];
}

export function buildTinyBackgroundModel(size = 1024) {
  const graph = [
    ...msgField(1, [node('ReduceMean', ['input_image'], ['mean'], [attributeInts('axes', [1])])]),
    ...msgField(1, [node('Mul', ['mean', 'gain'], ['output_image'])]),
    ...strField(2, 'fernwork_tiny_background'),
    ...msgField(5, [scalarInitializer('gain', 40)]),
    ...msgField(11, [valueInfo('input_image', [1, 3, size, size])]),
    ...msgField(12, [valueInfo('output_image', [1, 1, size, size])]),
  ];
  const model = [
    ...intField(1, 8), // ir_version
    ...strField(2, 'fernwork-test'),
    ...msgField(7, [graph]),
    ...msgField(8, [[...strField(1, ''), ...intField(2, 13)]]), // opset 13
  ];
  return new Uint8Array(model);
}
