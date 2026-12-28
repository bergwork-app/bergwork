// Outlook speichert den Inhalt vieler .msg-Dateien nur als komprimiertes RTF, in das das HTML der Mail eingebettet ist
// („\fromhtml1“, Microsoft MS-OXRTFEX). Hier: RTF → HTML zurückgewinnen (bzw. Text bei „\fromtext“). Klein und ohne
// Node-Abhängigkeiten, damit es im Worker läuft. Das Ergebnis geht danach durch die Mail-Positivliste (mail-html.ts).

/** Codepage aus \ansicpgNNNN; TextDecoder kennt die üblichen Windows-Codepages */
function decoderFor(cp: number): TextDecoder {
  try {
    return new TextDecoder(cp === 65001 ? "utf-8" : `windows-${cp}`); // kodierung-ok: Codepage steht im RTF (\\ansicpg), nur Anzeige
  } catch {
    return new TextDecoder("windows-1252"); // kodierung-ok: Rückfall-Codepage für RTF, nur Anzeige
  }
}

/** Ziele, deren Inhalt nie in die Ausgabe gehört */
const SKIP_DEST = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "pntext", "pntxta", "pntxtb", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl", "mmathPr", "themedata", "datastore", "latentstyles"]);

/**
 * Eingebettetes HTML bzw. Text aus RTF. Rückgabe null, wenn das RTF weder \fromhtml noch \fromtext trägt (echtes RTF
 * aus Word – dann zeigt die Vorschau den Klartext-Inhalt der Mail).
 */
export function deEncapsulate(rtf: string): { html?: string; text?: string } | null {
  const fromHtml = /\\fromhtml1/.test(rtf.slice(0, 2000));
  const fromText = /\\fromtext/.test(rtf.slice(0, 2000));
  if (!fromHtml && !fromText) return null;
  let cp = Number(/\\ansicpg(\d+)/.exec(rtf.slice(0, 2000))?.[1] ?? 1252);
  let dec = decoderFor(cp);
  interface Group {
    skip: boolean;
    htmltag: boolean;
    htmlrtf: boolean;
    uc: number;
  }
  const stack: Group[] = [];
  let g: Group = { skip: false, htmltag: false, htmlrtf: false, uc: 1 };
  let out = "";
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length) {
      out += dec.decode(new Uint8Array(bytes));
      bytes = [];
    }
  };
  const emit = (s: string) => {
    if (g.skip || (g.htmlrtf && !g.htmltag)) return;
    flush();
    out += s;
  };
  let pendingSkip = 0;
  let destNext = false;
  let i = 0;
  const n = rtf.length;
  while (i < n) {
    const ch = rtf[i]!;
    if (ch === "{") {
      flush();
      stack.push(g);
      g = { ...g };
      destNext = false;
      i += 1;
      continue;
    }
    if (ch === "}") {
      flush();
      g = stack.pop() ?? g;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      const next = rtf[i + 1];
      if (next === "\\" || next === "{" || next === "}") {
        emit(next);
        i += 2;
        continue;
      }
      if (next === "'") {
        const hex = parseInt(rtf.slice(i + 2, i + 4), 16);
        i += 4;
        if (pendingSkip > 0) {
          pendingSkip -= 1;
          continue;
        }
        if (!g.skip && !(g.htmlrtf && !g.htmltag) && Number.isFinite(hex)) bytes.push(hex);
        continue;
      }
      if (next === "*") {
        destNext = true;
        i += 2;
        continue;
      }
      if (next === "~") {
        emit(" ");
        i += 2;
        continue;
      }
      if (next === "\r" || next === "\n") {
        emit("\n");
        i += 2;
        continue;
      }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40));
      if (!m) {
        i += 2;
        continue;
      }
      i += m[0].length;
      const word = m[1]!;
      const arg = m[2] !== undefined ? Number(m[2]) : undefined;
      if (word === "htmltag") {
        g.htmltag = true;
        g.skip = false;
        destNext = false;
        continue;
      }
      if (destNext) {
        // unbekanntes \*-Ziel: überspringen (außer htmltag oben)
        destNext = false;
        g.skip = true;
        continue;
      }
      if (SKIP_DEST.has(word)) {
        g.skip = true;
        continue;
      }
      switch (word) {
        case "htmlrtf":
          flush();
          g.htmlrtf = arg !== 0;
          break;
        case "par":
        case "line":
          emit(fromHtml ? "\r\n" : "\n");
          break;
        case "tab":
          emit("\t");
          break;
        case "uc":
          g.uc = arg ?? 1;
          break;
        case "u": {
          const code = (arg ?? 0) < 0 ? (arg ?? 0) + 65536 : (arg ?? 0);
          emit(String.fromCharCode(code));
          pendingSkip = g.uc;
          break;
        }
        case "ansicpg":
          flush();
          cp = arg ?? cp;
          dec = decoderFor(cp);
          break;
        case "lquote":
          emit("‘");
          break;
        case "rquote":
          emit("’");
          break;
        case "ldblquote":
          emit("“");
          break;
        case "rdblquote":
          emit("”");
          break;
        case "emdash":
          emit("—");
          break;
        case "endash":
          emit("–");
          break;
        case "bullet":
          emit("•");
          break;
        default:
          break;
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    // Ersatzzeichen nach \u überspringen
    if (pendingSkip > 0) {
      pendingSkip -= 1;
      i += 1;
      continue;
    }
    if (!g.skip && !(g.htmlrtf && !g.htmltag)) bytes.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  flush();
  return fromHtml ? { html: out } : { text: out };
}

/** Komprimiertes RTF (PR_RTF_COMPRESSED) → HTML/Text */
export async function compressedRtfContent(compressed: Uint8Array): Promise<{ html?: string; text?: string } | null> {
  const mod = (await import("@kenjiuno/decompressrtf")) as unknown as { decompressRTF?: (a: number[]) => number[]; default?: { decompressRTF: (a: number[]) => number[] } };
  const decompress = mod.decompressRTF ?? mod.default?.decompressRTF;
  if (!decompress) return null;
  const raw = decompress(Array.from(compressed));
  // RTF ist 7-Bit-ASCII mit Escapes – latin1 erhält jedes Byte
  let rtf = "";
  for (let i = 0; i < raw.length; i += 0x8000) rtf += String.fromCharCode(...raw.slice(i, i + 0x8000));
  return deEncapsulate(rtf);
}
