// Welche Darstellung eine Datei bekommt (Punkt 41, Rückmeldung 20.11.2026: viel mehr Dateiarten; die vorhandenen
// Fachformate behalten und andere ergänzen, schwere Nischen nur über den Rückfall). Klein und ohne // overfit-ok: Florians Wortlaut, Formate für alle Büros
// Abhängigkeiten: steht im Chunk der Dateien- bzw. Mail-Ansicht; die Darstellungen selbst werden erst beim Öffnen
// nachgeladen (FilePreview.tsx). Die Liste „Format → Darstellung“ für die Abnahme steht in docs/VORSCHAU.md.

/** Eigene Darstellungen (je eine nachgeladene Datei unter ./views) */
export type PreviewKind =
  | "image" // Browser kann es selbst (JPG, PNG, GIF, WebP, AVIF, BMP, ICO, SVG als <img>)
  | "tiff" // TIFF (utif2) – Chromium/WebView2 zeigt TIFF nicht
  | "pdf" // PDF und PDF-kompatible Illustrator-Dateien
  | "video"
  | "audio"
  | "text" // Text/Code/Konfiguration mit Hervorhebung
  | "markdown"
  | "csv"
  | "docx"
  | "sheet" // XLSX/XLSM/XLSB/XLS/ODS/Numbers-Export (SheetJS)
  | "mailfile" // MSG, EML
  | "ics"
  | "vcf"
  | "zip"
  | "tar" // TAR, TGZ, GZ
  | "font"
  | "epub"
  | "dxf"
  | "dwg"
  | "geojson"
  | "kml"
  | "gpx"
  | "shape"
  | "geotiff"
  | "pointcloud" // LAS, LAZ, E57, PLY, PTS, PTX, XYZ (Rust)
  | "survey" // Leica GSI, LandXML, Trimble JobXML/JXL, Koordinatenlisten
  | "embedded"; // nur das eingebettete Vorschaubild (PPTX, ODF, iWork, RAW, PSD, EPS, SKP …)

const EXT: Record<string, PreviewKind> = {};
const put = (kind: PreviewKind, exts: string) => {
  for (const e of exts.split(" ")) EXT[e] = kind;
};
put("image", "jpg jpeg jpe jfif png apng gif webp avif bmp ico svg");
put("tiff", "tif tiff");
put("pdf", "pdf ai");
put("video", "mp4 m4v webm mov ogv");
put("audio", "mp3 m4a aac wav ogg oga opus flac weba");
put(
  "text",
  "txt log ini cfg conf env properties json jsonc json5 geojsonl xml xsd xsl xslt yml yaml toml html htm css scss less js mjs cjs jsx ts tsx py rb php java kt cs c h cpp hpp rs go swift sh bash zsh ps1 psm1 bat cmd sql r m lua pl vb vbs ahk tex bib srt vtt reg gitignore editorconfig dockerfile makefile lsp scr",
);
put("markdown", "md markdown mdown mkd");
put("csv", "csv tsv tab");
put("docx", "docx docm dotx dotm");
put("sheet", "xlsx xlsm xltx xltm xlsb xls ods fods");
put("mailfile", "msg eml oft");
put("ics", "ics ical");
put("vcf", "vcf vcard");
put("zip", "zip");
put("tar", "tar tgz gz");
put("font", "ttf otf woff woff2");
put("epub", "epub");
put("dxf", "dxf");
put("dwg", "dwg");
put("geojson", "geojson");
put("kml", "kml kmz");
put("gpx", "gpx");
put("shape", "shp");
put("pointcloud", "las laz e57 ply pts ptx xyz");
put("survey", "gsi landxml jxl job koo kor");
put(
  "embedded",
  "pptx pptm ppsx potx odt odp odg pages numbers key psd psb eps skp cr2 cr3 nef nrw arw srf sr2 dng raf orf rw2 pef srw x3f 3fr erf kdc mrw raw rwl iiq",
);

/** Mime-Arten, die ohne Endung reichen (Anhänge aus Mail/Teams tragen oft nur sie) */
const MIME: [RegExp, PreviewKind][] = [
  [/^image\/tiff$/, "tiff"],
  [/^image\/(jpeg|png|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/, "image"],
  [/^application\/pdf$/, "pdf"],
  [/^video\/(mp4|webm|quicktime|ogg)$/, "video"],
  [/^audio\//, "audio"],
  [/^text\/markdown$/, "markdown"],
  [/^text\/(csv|tab-separated-values)$/, "csv"],
  [/^text\/calendar$/, "ics"],
  [/^text\/(x-)?vcard$/, "vcf"],
  [/^message\/rfc822$/, "mailfile"],
  [/^application\/vnd\.ms-outlook$/, "mailfile"],
  [/^application\/vnd\.openxmlformats-officedocument\.wordprocessingml/, "docx"],
  [/^application\/vnd\.(openxmlformats-officedocument\.spreadsheetml|ms-excel|oasis\.opendocument\.spreadsheet)/, "sheet"],
  [/^application\/zip$/, "zip"],
  [/^(text\/|application\/(json|xml|javascript|x-yaml|yaml|toml|sql))/, "text"],
];

/** Endung klein ohne Punkt (Dateien ohne Endung: Dockerfile, Makefile zählen als Name) */
export function extOfName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const i = base.lastIndexOf(".");
  if (i <= 0) return base.toLowerCase();
  return base.slice(i + 1).toLowerCase();
}

/** Koordinaten-/Messdateien unter allgemeinen Endungen (TXT, CSV, DAT, XML) am Inhalt erkennen */
export function sniffSurvey(head: string): boolean {
  // Leica GSI-8/16: Wörter „11….+“ bzw. „*11….+“
  if (/^\*?11[0-9.]{4}[+-]\S{8,16}\s/m.test(head)) return true;
  if (/<LandXML[\s>]/i.test(head) || /<JOBFile[\s>]/i.test(head) || /<HeXML[\s>]/i.test(head)) return true;
  return false;
}

/** Darstellung für eine Datei; `null` = keine eigene, Rückfallkette */
export function previewKindOf(name: string, mime?: string): PreviewKind | null {
  const ext = extOfName(name);
  const byExt = EXT[ext];
  if (byExt) return byExt;
  if (mime) for (const [re, kind] of MIME) if (re.test(mime)) return kind;
  return null;
}

/** Bis zu dieser Größe liest eine Darstellung die Datei ganz; darüber Steckbrief + Vorschaubild (Rückfall) */
export const MAX_BYTES: Partial<Record<PreviewKind, number>> = {
  image: 80e6,
  tiff: 120e6,
  text: 50e6, // darüber Anfang + Ende (große Logs)
  markdown: 5e6,
  csv: 50e6,
  docx: 40e6,
  sheet: 40e6,
  mailfile: 60e6,
  ics: 2e6,
  vcf: 2e6,
  font: 30e6,
  epub: 120e6,
  dxf: 60e6,
  dwg: 120e6,
  geojson: 60e6,
  kml: 60e6,
  gpx: 40e6,
  shape: 120e6,
  geotiff: 200e6,
  survey: 40e6,
  tar: 300e6,
  embedded: 400e6,
};

/** Liest die Darstellung über Rust direkt von der Platte (große Dateien, Desktop) statt über den WebView */
export const NATIVE_KINDS: ReadonlySet<PreviewKind> = new Set(["pointcloud", "dwg"]);

/** Endungen, die Windows/Microsoft 365 rendern, wir aber nicht (Rückfall zuerst versuchen, keine Fehlermeldung) */
export const FALLBACK_ONLY = new Set(
  "heic heif doc dot ppt pps pot rtf vsd vsdx vsdm vssx vstx pub one xps oxps mpp rvt rfa rte pln 3dm sldprt sldasm slddrw ipt iam idw step stp iges igs fbx dae ecw sid jp2 j2k mkv avi wmv mts m2ts flv rar 7z dgn ifc stl obj glb gltf 3mf".split(" "),
);
