// Bilder für die Signatur speicherbar machen (Browser-Teil zu domain/signature.ts): Die Signatur liegt mit ihren Bildern
// in einstellungen.json (auf allen Geräten gleich) – darum je Bild verkleinert und begrenzt. Kleine PNG/JPEG/GIF bleiben
// unverändert (Logos aus Outlook), größere werden auf höchstens 800 px Kantenlänge verkleinert, Fotos als JPEG.

/** Größte Bilddatei je Signaturbild (Zeichen Base64, ≈ 120 kB) */
export const IMAGE_MAX = 160_000;
/** Längste Bildseite in Pixeln (reicht für scharfe Logos auf hochauflösenden Bildschirmen) */
const SIDE_MAX = 800;

const readDataUrl = (blob: Blob) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(blob);
  });

function load(src: string): Promise<HTMLImageElement | null> {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok(img.naturalWidth ? img : null);
    img.onerror = () => ok(null);
    img.src = src;
    setTimeout(() => ok(null), 8000);
  });
}

const split = (url: string) => {
  const m = /^data:([^;,]+);base64,(.*)$/is.exec(url);
  return m ? { mime: m[1]!.toLowerCase(), data: m[2]!.replace(/\s+/g, "") } : null;
};

/** Bilddatei → speicherbares Bild (Base64); `null`, wenn es sich nicht lesen oder klein genug machen lässt */
export async function storableImage(file: Blob): Promise<{ mime: string; data: string } | null> {
  const url = await readDataUrl(file);
  const raw = split(url);
  const img = await load(url);
  if (!img || !raw) return null;
  const small = Math.max(img.naturalWidth, img.naturalHeight) <= SIDE_MAX;
  if (small && raw.data.length <= IMAGE_MAX && /^image\/(png|jpe?g|gif)$/.test(raw.mime)) return raw;
  let scale = Math.min(1, SIDE_MAX / Math.max(img.naturalWidth, img.naturalHeight));
  for (let round = 0; round < 6; round += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const png = split(canvas.toDataURL("image/png"));
    if (png && png.data.length <= IMAGE_MAX) return png;
    // Foto o. Ä.: JPEG auf weißem Grund (Transparenz wird weiß wie im Mailfenster)
    g.globalCompositeOperation = "destination-over";
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    const jpeg = split(canvas.toDataURL("image/jpeg", 0.85));
    if (jpeg && jpeg.data.length <= IMAGE_MAX) return jpeg;
    scale *= 0.7;
  }
  return null;
}

/** Base64 → Blob (ohne fetch: die Inhaltsrichtlinie der App lässt data: nicht über connect-src) */
export function base64Blob(data: string, mime: string): Blob {
  const raw = atob(data);
  return new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], { type: mime });
}
