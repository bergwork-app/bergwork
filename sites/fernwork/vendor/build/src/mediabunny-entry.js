// Browser entry for the vendored Mediabunny bundle (MPL-2.0, unmodified).
// Only re-exports the API used by tools/js/converters/webcodecs-video.js so
// esbuild can tree-shake the rest of the library.
export {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  UnsupportedInputFormatError,
  WebMOutputFormat,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
