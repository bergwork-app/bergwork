/* =====================================================================
 * Service Worker â€” installable PWA + offline shell.
 *
 * Strategy:
 *   - Precache the app shell (HTML, CSS, JS, icons) on install so the
 *     site works offline / on poor connections and feels instant when
 *     installed to the home screen.
 *   - For HTML/JS/CSS: network-first, falling back to cache. Keeps
 *     development changes fresh while still offline-capable.
 *   - For icons / manifest / static images: cache-first, since they
 *     change rarely and are small.
 *   - Third-party CDN assets (esm.sh, jsdelivr, unpkg) are NOT cached
 *     here on purpose â€” they're fetched lazily by the viewers and have
 *     their own long-lived HTTP cache headers, so we don't want stale
 *     copies hiding bugs in vendored libraries.
 *
 * Bumping CACHE_VERSION invalidates this worker's own caches (their
 * names start with 'oo-v'); do that whenever the
 * shell changes meaningfully.
 * ===================================================================== */
const CACHE_VERSION = 'oo-v192-20261230';
const SHELL_CACHE   = `${CACHE_VERSION}-shell`;
const PRECACHE_CONCURRENCY = 6;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

// Files that should be available offline immediately after install.
// Keep this lean â€” anything not listed here is fetched on demand.
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/style.css',
  './assets/fonts/geist/geist-latin-400-normal.woff2',
  './assets/fonts/geist/geist-latin-500-normal.woff2',
  './assets/fonts/geist/geist-latin-600-normal.woff2',
  './assets/fonts/geist/geist-latin-700-normal.woff2',
  './assets/fonts/geist/geist-latin-ext-400-normal.woff2',
  './assets/fonts/geist/geist-latin-ext-500-normal.woff2',
  './assets/fonts/geist/geist-latin-ext-600-normal.woff2',
  './assets/fonts/geist/geist-latin-ext-700-normal.woff2',
  './assets/fonts/inter/inter-latin-400-normal.woff2',
  './assets/fonts/inter/inter-latin-500-normal.woff2',
  './assets/fonts/inter/inter-latin-600-normal.woff2',
  './assets/fonts/inter/inter-latin-700-normal.woff2',
  './assets/fonts/inter/inter-latin-ext-400-normal.woff2',
  './assets/fonts/inter/inter-latin-ext-500-normal.woff2',
  './assets/fonts/inter/inter-latin-ext-600-normal.woff2',
  './assets/fonts/inter/inter-latin-ext-700-normal.woff2',
  './assets/fonts/geist-mono/geist-mono-latin-400-normal.woff2',
  './assets/fonts/geist-mono/geist-mono-latin-500-normal.woff2',
  './assets/fonts/geist-mono/geist-mono-latin-600-normal.woff2',
  './assets/kit/tokens.css',
  './assets/kit/components.css',
  './assets/kit/shell.js',
  './assets/kit/registry.js',
  './assets/kit/icons.js',
  './assets/kit/files.js',
  './assets/kit/progress.js',
  './assets/kit/stable-resize.js',
  './assets/kit/tenant.js',
  './assets/kit/tenant-color.js',
  './assets/kit/enterprise.js',
  './assets/kit/logo-colors.js',
  './assets/kit/frame-snapshot.js',
  './404.html',
  './assets/theme.js',
  './assets/nav.js',
  './assets/icons.js',
  './assets/app-version.js',
  './assets/utils.js',
  './assets/toast.js',
  './assets/debug-log.js',
  './assets/debug-capture.js',
  './assets/dialog.js',
  './assets/dropzone.js',
  './assets/file-paste.js',
  './assets/viewer-session.js',
  './assets/seo.js',
  './assets/zoom-controller.js',
  './assets/consent-notice.js',
  './assets/file-open.js',
  './assets/file-capabilities.js',
  './assets/install-prompt.js',
  // Shared with berg:work (packages/web-kit): assets/{icons,utils,toast,debug-log,file-paste}.js re-export these.
  './packages/web-kit/src/icons.js',
  './packages/web-kit/src/utils.js',
  './packages/web-kit/src/toast.js',
  './packages/web-kit/src/debug-log.js',
  './packages/web-kit/src/file-paste.js',
  './favicon.ico',
  './tools/js/viewers/vector-3d.js',
  './tools/js/viewers/vector-viewer.js',
  './tools/js/viewers/geo-frame.js',
  './tools/js/viewers/office-frame.js',
  './tools/js/viewers/vector-viewer-utils.js',
  './tools/js/viewers/viewer-dropdowns.js',
  './tools/js/viewers/dxf-loader.js',
  './tools/js/viewers/dxf-viewer.js',
  './tools/js/viewers/shapefile-loader.js',
  './tools/js/viewers/shapefile-viewer.js',
  './tools/js/viewers/ifc-viewer.js',
  './tools/js/viewers/stl-viewer.js',
  './tools/js/viewers/pointcloud-viewer.js',
  './tools/js/viewers/pointcloud-streaming-policy.js',
  './tools/js/viewers/pointcloud-e57-worker.js',
  './tools/js/viewers/pointcloud-e57-octree-scan-worker.js',
  './tools/js/viewers/pointcloud-octree-worker.js',
  './tools/js/viewers/basemap-tiles.js',
  './tools/js/viewers/crs-picker.js',
  './tools/vendor/e57-js/libe57-js.js',
  './tools/vendor/e57-js/libe57-js.wasm',
  './tools/vendor/web-e57/local.js',
  './tools/vendor/web-e57/e57_bg.js',
  './tools/vendor/web-e57/e57_bg.wasm',
  './assets/crs.js',
  './assets/icons/favicon.svg',
  './assets/icons/icon-48.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/apple-touch-icon.png',
  './tools/pdf-tools.html',
  './tools/js/pdf-tools-shell.js',
  './tools/js/pdf-tools.js',
  './tools/js/pdf-text-edit.js',
  './tools/js/pdf-redact.js',
  './tools/vendor/pdf-tools/oo-pdf-tools.js',
  './tools/vendor/pdf-tools/oo-pdf-tools.css',
  './tools/vendor/pdf-tools/qpdf.wasm',
  './tools/vendor/pdf-runtime/pdf-lib.esm.min.js',
  './tools/vendor/pdf-runtime/pdf.min.mjs',
  './tools/vendor/pdf-runtime/pdf.worker.min.mjs',
  './tools/converters.html',
  './tools/viewers.html',
  './tools/xlsx-viewer.html',
  './tools/ods-viewer.html',
  './tools/csv-viewer.html',
  './tools/dxf-viewer.html',
  './tools/ifc-viewer.html',
  './tools/stl-viewer.html',
  './tools/svg-viewer.html',
  './tools/sqlite-viewer.html',
  './tools/parquet-viewer.html',
  './tools/arrow-viewer.html',
  './tools/pdf-merge.html',
  './tools/pdf-split.html',
  './tools/pdf-compress.html',
  './tools/pdf-sign.html',
  './tools/pdf-ocr.html',
  './tools/pdf-redact.html',
  './tools/pdf-edit.html',
  './tools/pdf-to-jpg.html',
  './tools/pdf-to-png.html',
  './tools/docx-to-pdf.html',
  './tools/odt-to-pdf.html',
  './tools/csv-to-xlsx.html',
  './tools/xlsx-to-csv.html',
  './tools/jpeg-to-png.html',
  './tools/png-to-jpeg.html',
  './tools/webp-to-png.html',
  './tools/png-to-webp.html',
  './tools/heic-to-jpg.html',
  './tools/avif-to-png.html',
  './tools/tiff-to-png.html',
  './tools/mp4-to-mp3.html',
  './tools/mov-to-mp4.html',
  './tools/webm-to-mp4.html',
  './tools/mp4-to-gif.html',
  './tools/mkv-to-mp4.html',
  './tools/mp3-to-wav.html',
  './tools/wav-to-mp3.html',
  './tools/m4a-to-mp3.html',
  './tools/flac-to-mp3.html',
  './tools/mp3-to-ogg.html',
  './tools/ods-to-xlsx.html',
  './tools/xlsx-to-ods.html',
  './tools/json-to-csv.html',
  './tools/csv-to-json.html',
  './tools/rtf-to-pdf.html',
  './tools/docx-to-txt.html',
  './tools/odt-to-docx.html',
  './tools/markdown-to-pdf.html',
  './tools/html-to-pdf.html',
  './tools/conversion-intent.css',
  './tools/js/conversion-intents.js',
  './tools/image-converter.html',
  './tools/video-converter.html',
  './tools/audio-converter.html',
  './tools/viewers.css',
  './tools/viewers-geo.css',
  './tools/viewers-docs.css',
  './tools/js/viewers.js',
  './tools/js/viewers/file-validation.js',
  './tools/js/viewers/delimited-data.js',
  './tools/js/viewers/delimited-worker.js',
  './tools/js/viewers/table-viewer.js',
  './tools/js/viewers/legacy-hashes.js',
  './tools/js/file-engines/document-engine.js',
  './tools/js/converters.js',
  './tools/js/image-resize-core.js',
  './tools/js/converters/image-formats.js',
  './tools/js/converters/file-names.js',
  './tools/js/converters/delimited-data.js',
  './tools/js/converters/json-data.js',
  './tools/js/converters/image-codecs.js',
  './tools/js/converters/heic-decode-worker.js',
  './tools/vendor/libheif-js-1.23.5/libheif-bundle.js',
  './tools/js/converters/ffmpeg-session.js',
  './tools/js/converters/video-encoding.js',
  './tools/js/converters/webcodecs-video.js',
  './tools/vendor/mediabunny/mediabunny.js',
  './tools/vendor/mediabunny/LICENSE',
  './tools/js/converters/data-converter.js',
  './tools/js/converters/data-formats-core.js',
  './tools/js/converters/data-convert-client.js',
  './tools/js/converters/data-convert-worker.js',
  './tools/js/converters/documents-converter.js',
  './tools/js/converters/word-engine.js',
  './tools/js/converters/table-converter.js',
  './tools/js/converters/ui.js',
  './tools/vendor/jsquash-avif-2.1.1/avif_enc.js',
  './tools/vendor/jsquash-avif-2.1.1/avif_enc.wasm',
  './tools/js/converters/image-encode-worker.js',
  './tools/vendor/jszip-3.10.1/jszip.min.js',
  './tools/canvas.html',
  './tools/office-canvas.css',
  './tools/js/office.js',
  './tools/vendor/apache-arrow/apache-arrow-13.0.0.esm.js',
  './tools/vendor/apache-arrow/tslib-2.6.2.esm.js',
  './tools/vendor/apache-arrow/flatbuffers-23.5.26.esm.js',
  './tools/vendor/apache-arrow/LICENSE-apache-arrow.txt',
  './tools/vendor/apache-arrow/LICENSE-tslib.txt',
  './tools/vendor/apache-arrow/LICENSE-flatbuffers.txt',
  './tools/vendor/apache-arrow/NOTICE-apache-arrow.txt',
  './tools/js/canvas.js',
  './tools/js/canvas-store.js',
  './tools/js/canvas-export.js',
  './tools/js/canvas-shelf.js',
  './tools/canvas.css',
  './tools/vendor/excalidraw/oo-excalidraw.js',
  // Lazy editor features and the font-subsetting worker emitted by esbuild.
  './tools/vendor/excalidraw/chunks/abnfDiagram-VCTEODGH-2TTG6OH5.js',
  './tools/vendor/excalidraw/chunks/ar-SA-G6X2FPQ2-UFMSOHRM.js',
  './tools/vendor/excalidraw/chunks/architecture-7GRP2DOG-4D6W6C2X.js',
  './tools/vendor/excalidraw/chunks/architectureDiagram-5GKGNRK7-R4B7IMYZ.js',
  './tools/vendor/excalidraw/chunks/az-AZ-76LH7QW2-Q6BX2YGW.js',
  './tools/vendor/excalidraw/chunks/bg-BG-XCXSNQG7-WEMOG3GQ.js',
  './tools/vendor/excalidraw/chunks/blockDiagram-I7D4REHJ-A7FSTDUN.js',
  './tools/vendor/excalidraw/chunks/bn-BD-2XOGV67Q-SA7UU2MR.js',
  './tools/vendor/excalidraw/chunks/c4Diagram-7LVT6UL2-HS6Z76QR.js',
  './tools/vendor/excalidraw/chunks/ca-ES-6MX7JW3Y-PI4DH6GQ.js',
  './tools/vendor/excalidraw/chunks/chunk-27YJO72Z.js',
  './tools/vendor/excalidraw/chunks/chunk-2O5GPJTN.js',
  './tools/vendor/excalidraw/chunks/chunk-4WZCUPTZ.js',
  './tools/vendor/excalidraw/chunks/chunk-6GHBDBJQ.js',
  './tools/vendor/excalidraw/chunks/chunk-6TDRUTY3.js',
  './tools/vendor/excalidraw/chunks/chunk-7S7D4TWR.js',
  './tools/vendor/excalidraw/chunks/chunk-7U7MVMFA.js',
  './tools/vendor/excalidraw/chunks/chunk-7UZ2WMOU.js',
  './tools/vendor/excalidraw/chunks/chunk-AN3R2556.js',
  './tools/vendor/excalidraw/chunks/chunk-ANVLMRCX.js',
  './tools/vendor/excalidraw/chunks/chunk-B4N4MMBI.js',
  './tools/vendor/excalidraw/chunks/chunk-BEXVCBAX.js',
  './tools/vendor/excalidraw/chunks/chunk-BQUUIEM4.js',
  './tools/vendor/excalidraw/chunks/chunk-DTIS3Y2A.js',
  './tools/vendor/excalidraw/chunks/chunk-E7IJQXVK.js',
  './tools/vendor/excalidraw/chunks/chunk-EIBFAW37.js',
  './tools/vendor/excalidraw/chunks/chunk-EUVBRL33.js',
  './tools/vendor/excalidraw/chunks/chunk-FPZLZAB3.js',
  './tools/vendor/excalidraw/chunks/chunk-G3MKUESV.js',
  './tools/vendor/excalidraw/chunks/chunk-GIK2URCW.js',
  './tools/vendor/excalidraw/chunks/chunk-ID5H6KHC.js',
  './tools/vendor/excalidraw/chunks/chunk-ISDTV4V3.js',
  './tools/vendor/excalidraw/chunks/chunk-J75CO4NA.js',
  './tools/vendor/excalidraw/chunks/chunk-JZYDTWH7.js',
  './tools/vendor/excalidraw/chunks/chunk-KEJQE4M2.js',
  './tools/vendor/excalidraw/chunks/chunk-KOMHX7XM.js',
  './tools/vendor/excalidraw/chunks/chunk-KW3YPKSF.js',
  './tools/vendor/excalidraw/chunks/chunk-NBH7YOBD.js',
  './tools/vendor/excalidraw/chunks/chunk-NCOVM3YF.js',
  './tools/vendor/excalidraw/chunks/chunk-NLJATZ3V.js',
  './tools/vendor/excalidraw/chunks/chunk-OAJ2NQVN.js',
  './tools/vendor/excalidraw/chunks/chunk-PIGJJCXQ.js',
  './tools/vendor/excalidraw/chunks/chunk-PNLAYCKG.js',
  './tools/vendor/excalidraw/chunks/chunk-PYWBAM3J.js',
  './tools/vendor/excalidraw/chunks/chunk-Q3PVA7JC.js',
  './tools/vendor/excalidraw/chunks/chunk-R4TNTZTY.js',
  './tools/vendor/excalidraw/chunks/chunk-RAOPKUM2.js',
  './tools/vendor/excalidraw/chunks/chunk-SU2Z73VX.js',
  './tools/vendor/excalidraw/chunks/chunk-SWE2JGPR.js',
  './tools/vendor/excalidraw/chunks/chunk-SZXAR7Y2.js',
  './tools/vendor/excalidraw/chunks/chunk-U5SCDU5E.js',
  './tools/vendor/excalidraw/chunks/chunk-UYIUW43X.js',
  './tools/vendor/excalidraw/chunks/chunk-VETZHJ52.js',
  './tools/vendor/excalidraw/chunks/chunk-WDV2TUKD.js',
  './tools/vendor/excalidraw/chunks/chunk-WI6UMBDO.js',
  './tools/vendor/excalidraw/chunks/chunk-WTDYTZPN.js',
  './tools/vendor/excalidraw/chunks/chunk-WULF4BSC.js',
  './tools/vendor/excalidraw/chunks/chunk-X4EQRST4.js',
  './tools/vendor/excalidraw/chunks/chunk-XWYV4OPA.js',
  './tools/vendor/excalidraw/chunks/chunk-YBHB4UV7.js',
  './tools/vendor/excalidraw/chunks/chunk-YFTJNPSB.js',
  './tools/vendor/excalidraw/chunks/chunk-YHC3NEWO.js',
  './tools/vendor/excalidraw/chunks/chunk-YO7RVH37.js',
  './tools/vendor/excalidraw/chunks/chunk-ZQUL5GOZ.js',
  './tools/vendor/excalidraw/chunks/classDiagram-ZZMXUADV-QT7ZLLA3.js',
  './tools/vendor/excalidraw/chunks/classDiagram-v2-VYDZK3BY-OU4CIKB6.js',
  './tools/vendor/excalidraw/chunks/cose-bilkent-JH36ORCC-SPDJUSFM.js',
  './tools/vendor/excalidraw/chunks/cs-CZ-2BRQDIVT-MYEY62CI.js',
  './tools/vendor/excalidraw/chunks/cynefin-OW5HDTMX-DG3RGVFA.js',
  './tools/vendor/excalidraw/chunks/cynefinDiagram-5FMLGOSQ-X5BZOKNZ.js',
  './tools/vendor/excalidraw/chunks/da-DK-5WZEPLOC-JN6UL5UE.js',
  './tools/vendor/excalidraw/chunks/dagre-GXQ25YYZ-NOOPPWE7.js',
  './tools/vendor/excalidraw/chunks/de-DE-XR44H4JA-Z2LCMJR2.js',
  './tools/vendor/excalidraw/chunks/diagram-S7CK7UJ4-EXCDEJCD.js',
  './tools/vendor/excalidraw/chunks/diagram-UQ7AKVKN-FEB3WBSG.js',
  './tools/vendor/excalidraw/chunks/diagram-VSXAHHWV-IHKTYJVC.js',
  './tools/vendor/excalidraw/chunks/diagram-VX7I27RA-HN2B5VHL.js',
  './tools/vendor/excalidraw/chunks/diagram-Z3DM3KII-P7DVALND.js',
  './tools/vendor/excalidraw/chunks/directory-open-01563666-EPYUAYIO.js',
  './tools/vendor/excalidraw/chunks/directory-open-4ed118d0-3672XPEO.js',
  './tools/vendor/excalidraw/chunks/dist-AQVZTUWP.js',
  './tools/vendor/excalidraw/chunks/ebnfDiagram-PWID7BFC-WZP6SKBB.js',
  './tools/vendor/excalidraw/chunks/el-GR-BZB4AONW-CSKUE3MY.js',
  './tools/vendor/excalidraw/chunks/en-B4ZKOASM-LWDORUTR.js',
  './tools/vendor/excalidraw/chunks/erDiagram-RLTQ6QDP-WU7PHDXX.js',
  './tools/vendor/excalidraw/chunks/es-ES-U4NZUMDT-IQC2BXZZ.js',
  './tools/vendor/excalidraw/chunks/eu-ES-A7QVB2H4-IAS67656.js',
  './tools/vendor/excalidraw/chunks/eventmodeling-NTZA5JFV-MZZHL5EC.js',
  './tools/vendor/excalidraw/chunks/fa-IR-HGAKTJCU-HVDSNG7M.js',
  './tools/vendor/excalidraw/chunks/fi-FI-Z5N7JZ37-SV6RQPUF.js',
  './tools/vendor/excalidraw/chunks/file-open-002ab408-SHW6Z2TA.js',
  './tools/vendor/excalidraw/chunks/file-open-7c801643-WL6YWVCN.js',
  './tools/vendor/excalidraw/chunks/file-save-3189631c-VCH226K6.js',
  './tools/vendor/excalidraw/chunks/file-save-745eba88-I2YIYZWQ.js',
  './tools/vendor/excalidraw/chunks/flowDiagram-HODETNUW-AES2RQDZ.js',
  './tools/vendor/excalidraw/chunks/fr-FR-RHASNOE6-BLSWUR5Q.js',
  './tools/vendor/excalidraw/chunks/ganttDiagram-EL5Y4UJY-2VQYBZED.js',
  './tools/vendor/excalidraw/chunks/gitGraph-4MIJSDKK-LOKKVTRV.js',
  './tools/vendor/excalidraw/chunks/gitGraphDiagram-WWUBYQGX-FFB7654I.js',
  './tools/vendor/excalidraw/chunks/gl-ES-HMX3MZ6V-JY3SE33U.js',
  './tools/vendor/excalidraw/chunks/he-IL-6SHJWFNN-KA3KRFWI.js',
  './tools/vendor/excalidraw/chunks/hi-IN-IWLTKZ5I-XHAR3MRK.js',
  './tools/vendor/excalidraw/chunks/hu-HU-A5ZG7DT2-5EB7G5XR.js',
  './tools/vendor/excalidraw/chunks/id-ID-SAP4L64H-KGKQDMSA.js',
  './tools/vendor/excalidraw/chunks/image-GAAHSSAO-KDEEF2QC.js',
  './tools/vendor/excalidraw/chunks/image-blob-reduce.esm-QF2OL6PQ.js',
  './tools/vendor/excalidraw/chunks/info-A6RAGUB7-OFEUZT3X.js',
  './tools/vendor/excalidraw/chunks/infoDiagram-27XIBGKW-2TM55TB7.js',
  './tools/vendor/excalidraw/chunks/ishikawaDiagram-5VMMS53U-GJNQ36UE.js',
  './tools/vendor/excalidraw/chunks/it-IT-JPQ66NNP-JJJ2MPQC.js',
  './tools/vendor/excalidraw/chunks/ja-JP-DBVTYXUO-QCV4LDHU.js',
  './tools/vendor/excalidraw/chunks/journeyDiagram-3NMN7TZE-LKL6Z3Z7.js',
  './tools/vendor/excalidraw/chunks/kaa-6HZHGXH3-DBV7PCBK.js',
  './tools/vendor/excalidraw/chunks/kab-KAB-ZGHBKWFO-X6LYXHLF.js',
  './tools/vendor/excalidraw/chunks/kanban-definition-UXKFOSKX-NRYJQ32M.js',
  './tools/vendor/excalidraw/chunks/katex-ISEM62ZW.js',
  './tools/vendor/excalidraw/chunks/kk-KZ-P5N5QNE5-VHSPGERQ.js',
  './tools/vendor/excalidraw/chunks/km-KH-HSX4SM5Z-JTD3FCR7.js',
  './tools/vendor/excalidraw/chunks/ko-KR-MTYHY66A-QHDDSYZJ.js',
  './tools/vendor/excalidraw/chunks/ku-TR-6OUDTVRD-XXNTVRTY.js',
  './tools/vendor/excalidraw/chunks/lt-LT-XHIRWOB4-JAN2XGEV.js',
  './tools/vendor/excalidraw/chunks/lv-LV-5QDEKY6T-RR4DDUIC.js',
  './tools/vendor/excalidraw/chunks/mindmap-definition-YA3MSWOX-DPHKUHDN.js',
  './tools/vendor/excalidraw/chunks/mr-IN-CRQNXWMA-63EEDAT6.js',
  './tools/vendor/excalidraw/chunks/my-MM-5M5IBNSE-5GECSRWE.js',
  './tools/vendor/excalidraw/chunks/nb-NO-T6EIAALU-NCPDHVMK.js',
  './tools/vendor/excalidraw/chunks/nl-NL-IS3SIHDZ-2MRW7TMH.js',
  './tools/vendor/excalidraw/chunks/nn-NO-6E72VCQL-3HAEU6CM.js',
  './tools/vendor/excalidraw/chunks/oc-FR-POXYY2M6-ZZTZAQPJ.js',
  './tools/vendor/excalidraw/chunks/pa-IN-N4M65BXN-HAEGC35R.js',
  './tools/vendor/excalidraw/chunks/packet-AYTQ26CC-I657J2CS.js',
  './tools/vendor/excalidraw/chunks/pegDiagram-XKGWAZYB-E4EXQWOM.js',
  './tools/vendor/excalidraw/chunks/percentages-BXMCSKIN-K35EHEGO.js',
  './tools/vendor/excalidraw/chunks/pica-GVFZ3D55.js',
  './tools/vendor/excalidraw/chunks/pie-WAS4IAKB-YVW4UFYU.js',
  './tools/vendor/excalidraw/chunks/pieDiagram-E7YTZNPT-ZC5ATNGC.js',
  './tools/vendor/excalidraw/chunks/pl-PL-T2D74RX3-2W5A4W2R.js',
  './tools/vendor/excalidraw/chunks/pt-BR-5N22H2LF-4MDG3256.js',
  './tools/vendor/excalidraw/chunks/pt-PT-UZXXM6DQ-P2D4QPMH.js',
  './tools/vendor/excalidraw/chunks/quadrantDiagram-AXDQQJYC-ENXL2Z2P.js',
  './tools/vendor/excalidraw/chunks/radar-RG4KPBEZ-4GUG7OOO.js',
  './tools/vendor/excalidraw/chunks/railroad-74A4TZTK-FULCKJLH.js',
  './tools/vendor/excalidraw/chunks/railroad-abnf-HS5TGJTU-5KGA25EC.js',
  './tools/vendor/excalidraw/chunks/railroad-ebnf-LZEXJU2U-YYCE5CJY.js',
  './tools/vendor/excalidraw/chunks/railroad-peg-WCYAUIDC-TBCDRIYL.js',
  './tools/vendor/excalidraw/chunks/railroadDiagram-O6MQD6OU-ZVR63J6L.js',
  './tools/vendor/excalidraw/chunks/requirementDiagram-BXWQKSXE-VC7OV6TO.js',
  './tools/vendor/excalidraw/chunks/ro-RO-JPDTUUEW-5MORCV2P.js',
  './tools/vendor/excalidraw/chunks/roundRect-ZZCAGKGG.js',
  './tools/vendor/excalidraw/chunks/ru-RU-B4JR7IUQ-PQDMAR2C.js',
  './tools/vendor/excalidraw/chunks/sankeyDiagram-P5KCCOFB-RZAPUF2E.js',
  './tools/vendor/excalidraw/chunks/sequenceDiagram-WJ2MYXX4-C6SSYZK2.js',
  './tools/vendor/excalidraw/chunks/si-LK-N5RQ5JYF-OIOIOH4R.js',
  './tools/vendor/excalidraw/chunks/sizeCapture-INFHLROL-NHPSHKFY.js',
  './tools/vendor/excalidraw/chunks/sk-SK-C5VTKIMK-WSGXAT22.js',
  './tools/vendor/excalidraw/chunks/sl-SI-NN7IZMDC-RURQOJKQ.js',
  './tools/vendor/excalidraw/chunks/stateDiagram-D77RDMKH-OUTMCFXQ.js',
  './tools/vendor/excalidraw/chunks/stateDiagram-v2-MP3YSRHH-L5TFJZDH.js',
  './tools/vendor/excalidraw/chunks/subset-shared.chunk-Z2EIZB2F.js',
  './tools/vendor/excalidraw/chunks/subset-worker.chunk-O2SP56EU.js',
  './tools/vendor/excalidraw/chunks/sv-SE-XGPEYMSR-BMMXSZ37.js',
  './tools/vendor/excalidraw/chunks/swimlanes-42K2YHIH-5MWIGTAA.js',
  './tools/vendor/excalidraw/chunks/swimlanesDiagram-VR7AAH4N-VL6VB3OU.js',
  './tools/vendor/excalidraw/chunks/ta-IN-2NMHFXQM-57SJ6BGJ.js',
  './tools/vendor/excalidraw/chunks/th-TH-HPSO5L25-UT52SFJM.js',
  './tools/vendor/excalidraw/chunks/timeline-definition-24CTP7MA-PN4B4FYL.js',
  './tools/vendor/excalidraw/chunks/tr-TR-DEFEU3FU-X3QVM4V4.js',
  './tools/vendor/excalidraw/chunks/treeView-Q6P3EWNA-7M734DBK.js',
  './tools/vendor/excalidraw/chunks/treemap-WGGIJYW6-HV7IC4WP.js',
  './tools/vendor/excalidraw/chunks/uk-UA-QMV73CPH-KKZNDQVV.js',
  './tools/vendor/excalidraw/chunks/vennDiagram-4TSXK5OY-5RT4HT7K.js',
  './tools/vendor/excalidraw/chunks/vi-VN-M7AON7JQ-G2VGUQQD.js',
  './tools/vendor/excalidraw/chunks/wardley-WFR3VGLG-UVRQVT2U.js',
  './tools/vendor/excalidraw/chunks/wardleyDiagram-VM6X3IG4-WCT5DSUK.js',
  './tools/vendor/excalidraw/chunks/xychartDiagram-S5SC5T6Z-QQDJCJNP.js',
  './tools/vendor/excalidraw/chunks/zh-CN-LNUGB5OW-ML4PBOTM.js',
  './tools/vendor/excalidraw/chunks/zh-HK-E62DVLB3-R4KPIMWR.js',
  './tools/vendor/excalidraw/chunks/zh-TW-RAJ6MFWO-ZZDYXO6T.js',
  './tools/vendor/excalidraw/oo-excalidraw.css',
  './tools/vendor/excalidraw/fonts/Assistant/Assistant-Regular.woff2',
  './tools/vendor/excalidraw/fonts/Assistant/Assistant-Medium.woff2',
  './tools/vendor/excalidraw/fonts/Assistant/Assistant-SemiBold.woff2',
  './tools/vendor/excalidraw/fonts/Assistant/Assistant-Bold.woff2',
  './tools/vendor/markmap/markmap.esm.js',
  './tools/vendor/mermaid/mermaid.esm.js',
  './tools/js/image-tools.js',
  './tools/js/image-store.js',
  './tools/vendor/image-tools/oo-image-tools.js',
  './tools/vendor/image-tools/oo-image-tools.css',
  './tools/utilities.html',
  './tools/js/utilities.js',
  './tools/js/utilities-core.js',
  './tools/vendor/qrcode/1.5.3/qrcode.bundle.mjs',
  './tools/vendor/jsqr/1.4.0/jsqr.bundle.mjs',
  './tools/crypto.html',
  './tools/js/crypto.js',
  './tools/js/crypto-core.js',
  './tools/js/crypto-hash-worker.js',
  './tools/vendor/hash-wasm/md5.umd.min.js',
  './tools/vendor/hash-wasm/sha1.umd.min.js',
  './tools/vendor/hash-wasm/sha256.umd.min.js',
  './tools/vendor/hash-wasm/sha384.umd.min.js',
  './tools/vendor/hash-wasm/sha512.umd.min.js',
  './tools/text-tools.html',
  './tools/js/text-tools.js',
  './tools/js/text-tools-core.js',
  './tools/js/regex-worker.js',
  './tools/quick-tools.css',
  './tools/js/quick-ui.js',
  './tools/image-tools.html',
  './tools/image-pro.html',
  './tools/unit-converter.html',
  './tools/unit-converter.css',
  './tools/js/unit-converter.js',
  './tools/js/unit-pairs.js',
  './tools/cm-to-inches.html',
  './tools/inches-to-cm.html',
  './tools/feet-to-meters.html',
  './tools/meters-to-feet.html',
  './tools/km-to-miles.html',
  './tools/miles-to-km.html',
  './tools/sqft-to-sqm.html',
  './tools/sqm-to-sqft.html',
  './tools/ml-to-oz.html',
  './tools/oz-to-ml.html',
  './tools/liters-to-gallons.html',
  './tools/gallons-to-liters.html',
  './tools/lbs-to-kg.html',
  './tools/kg-to-lbs.html',
  './tools/oz-to-grams.html',
  './tools/grams-to-oz.html',
  './tools/c-to-f.html',
  './tools/f-to-c.html',
  './tools/mph-to-kmh.html',
  './tools/kmh-to-mph.html',
  './tools/mb-to-gb.html',
  './tools/gb-to-mb.html',
  './tools/l100km-to-mpg.html',
  './tools/mpg-to-l100km.html',
  './tools/games.html',
  './tools/games.css',
  './tools/games-expedition.css',
  './tools/js/games/games.js',
  './tools/games-hub.css',
  './tools/js/games/cel-shading.js',
  './tools/js/games/fern-rangers-art.js',
  './tools/js/games/fern-rangers-formation.js',
  './tools/js/games/fern-rangers-meadow.js',
  './tools/js/games/fern-rangers-motion.js',
  './tools/js/games/fern-rangers-panorama.js',
  './tools/js/games/fern-rangers-props.js',
  './tools/js/games/fern-rangers-scenery.js',
  './tools/js/games/fern-rangers-sturmbastion-3d.js',
  './tools/js/games/fern-rangers-sturmbastion-levels.js',
  './tools/js/games/fern-rangers-sturmbastion-progress.js',
  './tools/js/games/fern-rangers-sturmbastion.js',
  './tools/js/games/fern-rangers-terrain.js',
  './tools/js/games/fern-rangers-worlds.js',
  './tools/js/games/fernling-canon.js',
  './tools/js/games/gl-probe.js',
  './tools/js/games/hub-art.js',
  './tools/js/games/hub-cabinet.js',
  './tools/js/games/hub-camera.js',
  './tools/js/games/hub-fx.js',
  './tools/js/games/hub-merge.js',
  './tools/js/games/hub-panels.js',
  './tools/js/games/hub-progress-view.js',
  './tools/js/games/hub-progress.js',
  './tools/js/games/hub-room.js',
  './tools/js/games/hub-theme.js',
  './tools/js/games/loading-status.js',
  './tools/js/games/momo-choice-layout.js',
  './tools/js/games/momo-gait.js',
  './tools/js/games/momo-motion.js',
  './tools/js/games/momo-scale.js',
  './tools/js/games/overworld-occlusion.js',
  './tools/js/games/overworld-overview.js',
  './tools/js/games/overworld-wayfinding.js',
  './tools/js/games/pips-tower-assets.js',
  './tools/js/games/tanks-art.js',
  './tools/js/games/tanks-tabletop.js',
  './tools/js/games/world/archipelago.js',
  './tools/js/games/world/arena-ground.js',
  './tools/js/games/world/arena-layout.js',
  './tools/js/games/world/arena-mesh.js',
  './tools/js/games/world/arena-scenes.js',
  './tools/js/games/world/arena-slab.js',
  './tools/js/games/world/backdrops.js',
  './tools/js/games/world/cloud-bank.js',
  './tools/js/games/world/continent.js',
  './tools/js/games/world/far-regions.js',
  './tools/js/games/world/fernhaven-landscape.js',
  './tools/js/games/world/island-terrain.js',
  './tools/js/games/world/joins.js',
  './tools/js/games/world/lands.js',
  './tools/js/games/world/mountain-body.js',
  './tools/js/games/world/perspective-fit.js',
  './tools/js/games/world/playroom.js',
  './tools/js/games/world/rim-profile.js',
  './tools/js/games/world/sea.js',
  './tools/js/games/world/signpost.js',
  './tools/js/games/world/sky-islands.js',
  './tools/js/games/world/tower-dressing.js',
  './tools/js/games/world/toy-cover.js',
  './tools/js/games/world/world-styles.js',
  './tools/js/games/core.js',
  './tools/js/games/three-kit.js',
  './tools/js/games/characters.js',
  './tools/js/games/fern-rangers.js',
  './tools/js/games/fern-rangers-levels.js',
  './tools/js/games/fern-rangers-3d.js',
  './tools/js/games/pips-tower.js',
  './tools/js/games/pips-tower-levels.js',
  './tools/js/games/pips-tower-3d.js',
  './tools/js/games/hub.js',
  './tools/js/games/momo.js',
  './tools/js/games/momo-levels.js',
  './tools/js/games/momo-3d.js',
  './tools/js/games/tanks.js',
  './tools/js/games/tanks-levels.js',
  './tools/js/games/tanks-3d.js',
  './tools/js/games/tanks-touch.js',
  './tools/js/games/games-help.js',
  './tools/js/games/overworld.js',
  './tools/js/games/world/island.js',
  './tools/js/games/world/themes.js',
  './tools/js/games/world/noise.js',
  './tools/js/games/world/arena.js',
  './tools/js/games/world/decor.js',
  './tools/js/games/world/panorama.js',
  './tools/js/games/world/roadside.js',
  './tools/js/games/world/sky.js',
  './tools/js/games/world/stage.js',
  './tools/js/games/world/tower-scenery.js',
  './tools/js/games/world/fern.js',
  './tools/js/games/world/figure.js',
  './tools/js/games/contact-shadows.js',
  './tools/js/games/crowd-faces.js',
  './tools/js/games/crowd-ink.js',
  './tools/js/games/crowd-motion.js',
  './tools/js/games/edge-pass.js',
  './tools/js/games/expedition-medals.js',
  './tools/js/games/fern-rangers-callouts.js',
  './tools/js/games/fern-rangers-convoy-3d.js',
  './tools/js/games/fern-rangers-convoy-view.js',
  './tools/js/games/fern-rangers-convoy.js',
  './tools/js/games/fern-rangers-hamlet.js',
  './tools/js/games/fern-rangers-harbour.js',
  './tools/js/games/fern-rangers-landlight.js',
  './tools/js/games/fern-rangers-landmarks.js',
  './tools/js/games/fern-rangers-outpost-view.js',
  './tools/js/games/fern-rangers-outpost.js',
  './tools/js/games/fern-rangers-paving.js',
  './tools/js/games/fern-rangers-rally.js',
  './tools/js/games/fern-rangers-routes.js',
  './tools/js/games/fern-rangers-signals.js',
  './tools/js/games/fern-rangers-strip.js',
  './tools/js/games/fern-rangers-tracers.js',
  './tools/js/games/fern-rangers-workshop-view.js',
  './tools/js/games/fern-rangers-workshop.js',
  './tools/js/games/field-kit.js',
  './tools/js/games/frame-resolution.js',
  './tools/js/games/island-journal.js',
  './tools/js/games/momo-companions.js',
  './tools/js/games/momo-disc-view.js',
  './tools/js/games/momo-disc.js',
  './tools/js/games/momo-hexes.js',
  './tools/js/games/momo-night.js',
  './tools/js/games/momo-orders-view.js',
  './tools/js/games/momo-shadow.js',
  './tools/js/games/momo-siege.js',
  './tools/js/games/momo-trails.js',
  './tools/js/games/momo-trials-3d.js',
  './tools/js/games/momo-trials-view.js',
  './tools/js/games/momo-trials.js',
  './tools/js/games/overworld-terrain.js',
  './tools/js/games/pips-clockwork-3d.js',
  './tools/js/games/pips-clockwork-drive.js',
  './tools/js/games/pips-clockwork-levels.js',
  './tools/js/games/pips-clockwork-view.js',
  './tools/js/games/pips-clockwork.js',
  './tools/js/games/pips-elements.js',
  './tools/js/games/pips-groschen.js',
  './tools/js/games/pips-keyway-view.js',
  './tools/js/games/pips-keyway.js',
  './tools/js/games/pips-keyways.js',
  './tools/js/games/pips-pools.js',
  './tools/js/games/pips-winding-view.js',
  './tools/js/games/pips-winding.js',
  './tools/js/games/silhouette.js',
  './tools/js/games/skin-detail.js',
  './tools/js/games/still-surface.js',
  './tools/js/games/sunball-3d.js',
  './tools/js/games/sunball-courts.js',
  './tools/js/games/sunball-physics.js',
  './tools/js/games/sunball-plays.js',
  './tools/js/games/sunball-turf.js',
  './tools/js/games/sunball-view.js',
  './tools/js/games/sunball.js',
  './tools/js/games/tanks-blueprint-art.js',
  './tools/js/games/tanks-blueprint.js',
  './tools/js/games/tanks-board-editor.js',
  './tools/js/games/tanks-duel-menu.js',
  './tools/js/games/tanks-duel-view.js',
  './tools/js/games/tanks-duel.js',
  './tools/js/games/tanks-encore.js',
  './tools/js/games/tanks-foundry.js',
  './tools/js/games/tanks-grandstand.js',
  './tools/js/games/tanks-marquetry.js',
  './tools/js/games/tanks-paint.js',
  './tools/js/games/tanks-trickshot-3d.js',
  './tools/js/games/tanks-trickshot-levels.js',
  './tools/js/games/tanks-trickshot-view.js',
  './tools/js/games/tanks-trickshot.js',
  './tools/js/games/world/arena-court.js',
  './tools/js/games/world/breezes.js',
  './tools/js/games/world/island-finish.js',
  './tools/js/games/world/landscape-detail.js',
  './tools/js/games/world/route-fittings.js',
  './tools/js/games/world/tower-belfries.js',
  './tools/js/games/world/tower-courtyard.js',
  './tools/games-assets/models/MOMO.lo.json',
  './tools/games-assets/models/MOMO.sh.json',
  './tools/games-assets/models/KLONKBOT.lo.json',
  './tools/games-assets/models/KLONKBOT.sh.json',
  './tools/games-assets/models/SHIELD_KLONK.lo.json',
  './tools/games-assets/models/SHIELD_KLONK.sh.json',
  './tools/games-assets/models/SPITTER.lo.json',
  './tools/games-assets/models/SPITTER.sh.json',
  './tools/games-assets/models/BUZZBOT.lo.json',
  './tools/games-assets/models/BUZZBOT.sh.json',
  './tools/games-assets/models/KLONK_TANK.lo.json',
  './tools/games-assets/models/KLONK_TANK.sh.json',
  './tools/games-assets/models/TREE_ROUND.lo.json',
  './tools/games-assets/models/BUSH.lo.json',
  './tools/games-assets/models/ROCK.lo.json',
  './tools/games-assets/models/COTTAGE.lo.json',
  './tools/games-assets/models/WINDMILL.lo.json',
  './tools/games-assets/models/CACTUS.lo.json',
  './tools/games-assets/models/DESERT_ROCK.lo.json',
  './tools/games-assets/models/MESA.lo.json',
  './tools/games-assets/models/PALM.lo.json',
  './tools/games-assets/models/PINE_SNOW.lo.json',
  './tools/games-assets/models/SNOW_ROCK.lo.json',
  './tools/games-assets/models/ICE_CRYSTAL.lo.json',
  './tools/games-assets/models/OBSERVATORY.lo.json',
  './tools/games-assets/models/BASALT.lo.json',
  './tools/games-assets/models/FERNSTONE.lo.json',
  './tools/games-assets/models/VOLCANO.lo.json',
  './tools/games-assets/models/UFO.lo.json',
  './tools/js/games/profile.js',
  './tools/js/games/models.js',
  './tools/games-assets/covers/cover-fern-rangers.webp',
  './tools/games-assets/covers/cover-pips-tower.webp',
  './tools/games-assets/covers/cover-momo.webp',
  './tools/games-assets/covers/cover-tanks.webp',
  './tools/games-assets/models/RANGER_BUNNY.lo.json',
  './tools/games-assets/models/RANGER_BUNNY.sh.json',
  './tools/games-assets/models/RANGER_FOX.lo.json',
  './tools/games-assets/models/RANGER_FOX.sh.json',
  './tools/games-assets/models/RANGER_HEDGEHOG.lo.json',
  './tools/games-assets/models/RANGER_HEDGEHOG.sh.json',
  './tools/games-assets/models/RANGER_RACCOON.lo.json',
  './tools/games-assets/models/RANGER_RACCOON.sh.json',
  './tools/games-assets/models/ZORBLING.lo.json',
  './tools/games-assets/models/ZORBLING.sh.json',
  './tools/games-assets/models/ZIPPER.lo.json',
  './tools/games-assets/models/ZIPPER.sh.json',
  './tools/games-assets/models/BLORB.lo.json',
  './tools/games-assets/models/BLORB.sh.json',
  './tools/games-assets/k-fern-rangers.webp',
  './tools/games-assets/k-pips-tower.webp',
  './tools/games-assets/s-city.webp',
  './tools/games-assets/s-desert.webp',
  './tools/games-assets/s-lava.webp',
  './tools/games-assets/s-meadow.webp',
  './tools/games-assets/s-night.webp',
  './tools/games-assets/s-snow.webp',
  './tools/games-assets/s-valley-night-wide.webp',
  './tools/games-assets/s-valley-night.webp',
  './tools/games-assets/s-valley-wide.webp',
  './tools/games-assets/s-valley.webp',
  './tools/games-assets/t-asphalt.webp',
  './tools/games-assets/t-brick.webp',
  './tools/games-assets/t-cobble.webp',
  './tools/games-assets/t-facade.webp',
  './tools/games-assets/t-grass.webp',
  './tools/games-assets/t-lavarock.webp',
  './tools/games-assets/t-sand.webp',
  './tools/games-assets/t-snow.webp',
  './tools/games-assets/t-stone.webp',
  './tools/games-assets/t-wood.webp',
  './tools/vendor/three-0.170.0/three.module.min.js',
  './tools/calculator.html',
  './tools/calculator.css',
  './tools/js/calculator.js',
  './tools/js/calculator-core.js',
  './tools/vendor/calculator/mathjs-15.2.0.js',
  './tools/vendor/calculator/jsxgraph-1.12.2.js',
  './tools/vendor/calculator/jsxgraph-1.12.2.css',
  './legal/imprint.html',
  './legal/privacy.html',
  './legal/tos.html',
  './de/legal/imprint.html',
  './de/legal/privacy.html',
  './de/legal/tos.html',
];

const PRECACHE_TIMEOUT_MS = 20_000;

/** `cache.add` with a time limit: fetch, refuse what is not ok (as `cache.add` does), store. */
async function precacheAsset(cache, url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(PRECACHE_TIMEOUT_MS) });
  if (!response.ok) throw new TypeError(`precache ${url}: ${response.status}`);
  await cache.put(url, response);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // Cache each asset individually. `cache.addAll` is all-or-nothing:
    // a single 404 aborts the whole install and leaves us offline-broken.
    // This way a renamed / not-yet-deployed asset just logs a warning
    // and the rest of the shell still precaches.
    // Only a few run at once: the page is already fetching what the user
    // needs right now, and starting every asset together starved those
    // requests on a first visit.
    // Each asset has a time limit: with several missing assets Chromium
    // answered the first three at once and never sent the fourth and fifth
    // request (the server never saw them), so `cache.add` never settled and
    // the worker stayed "installing" for good (2026-12-19: five legal pages
    // missing from the test machine's copy of the site).
    const failures = [];
    let nextAsset = 0;
    const precacheNext = async () => {
      while (nextAsset < SHELL_ASSETS.length) {
        const url = SHELL_ASSETS[nextAsset];
        nextAsset += 1;
        await precacheAsset(cache, url).catch((reason) => failures.push({ url, reason }));
      }
    };
    await Promise.all(Array.from({ length: PRECACHE_CONCURRENCY }, precacheNext));
    if (failures.length) {
      console.warn('[sw] Some shell assets failed to precache:', failures);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names
        // Only this worker's own older versions. Other caches belong to the tools, such as the AI models
        // (fernwork-models-v1), which people would otherwise download again after every release.
        .filter((n) => n.startsWith('oo-v') && n !== SHELL_CACHE && n !== RUNTIME_CACHE)
        .map((n) => caches.delete(n))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Local development should never be served from the PWA cache. A
  // stale localhost service worker can otherwise keep an old HTML shell
  // alive while dynamic modules such as tools/js/viewers.js fail with
  // net::ERR_FAILED in Chromium-based browsers.
  if (LOCAL_DEV_HOSTS.has(self.location.hostname) && url.origin === self.location.origin) return;

  // Other cross-origin: let the browser deal with CDN fetches on its
  // own (esm.sh, jsdelivr, etc.); they have their own long-lived
  // HTTP cache headers, no point doubling them up.
  if (url.origin !== self.location.origin) return;

  // HTML navigations: network-first so users always see fresh content
  // when online, with a cache fallback for offline / spotty networks.
  if (req.mode === 'navigate' || req.headers.get('Accept')?.includes('text/html')) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(RUNTIME_CACHE);
        cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      } catch (_) {
        const cached = await matchHtmlFallback(req);
        return cached || Response.error();
      }
    })());
    return;
  }

  // Office engines (tools/vendor/office/office-<app>.<hash>.wasm and its glue): the hash in the name is the content
  // hash, so a cached copy is never stale. They are far too large for the install-time list; the first visit to an
  // Office app fetches one, and from then on it comes from the cache (also offline).
  if (/\/tools\/vendor\/office\/office-(?:word|sheets|slides)\.[0-9a-f]{12}\.(?:wasm|js)$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const fresh = await fetch(req);
      if (fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
      return fresh;
    })());
    return;
  }

  // Code/config assets: network-first so deployments and local dev do
  // not mix stale HTML with stale JS/CSS. Offline still falls back to
  // the exact runtime cache entry or the unversioned precache shell.
  if (/\.(?:css|js|webmanifest|json)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (_) {
        // Network is gone â€” try the unversioned precache entry as a
        // last-resort offline fallback so users on a flaky connection
        // still get *some* CSS/JS rather than a blank page.
        const fallback = await caches.match(req, { ignoreSearch: true });
        return fallback || Response.error();
      }
    })());
    return;
  }

  // Static media/fonts: cache-first, with a network fill on miss.
  if (/\.(?:png|jpg|jpeg|svg|webp|ico|woff2?|ttf|pfb|bcmap)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (_) {
        const fallback = await caches.match(req, { ignoreSearch: true });
        return fallback || Response.error();
      }
    })());
    return;
  }
});

async function matchHtmlFallback(req) {
  const direct = await caches.match(req);
  if (direct) return direct;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return null;
  if (url.pathname === '/' || url.pathname === '') return caches.match('./index.html');

  if (!/\.[a-z0-9]+$/i.test(url.pathname)) {
    const htmlPath = `.${url.pathname.replace(/\/$/, '')}.html`;
    const cleanHtml = await caches.match(htmlPath, { ignoreSearch: true });
    if (cleanHtml) return cleanHtml;
  }

  return caches.match('./index.html');
}

// Allow the page to nudge an immediate update (e.g. after we deploy a
// new shell). Pages can `navigator.serviceWorker.controller.postMessage('SKIP_WAITING')`.
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
