import { describe, expect, it } from "vitest";
import { extForMime, hasExtension, sniffImageMime, withExtension, withImageExtension } from "./file-ext";
import { saveChatAttachmentTo } from "./chat-tools";
import { seed } from "./seed";

describe("#189 Endung aus dem Inhaltstyp", () => {
  it("Name ohne Endung bekommt sie, vorhandene bleibt", () => {
    expect(withExtension("Bild 1", "image/png")).toBe("Bild 1.png");
    expect(withExtension("Foto", "image/jpeg")).toBe("Foto.jpg");
    expect(withExtension("Stand 25.11.2026", "image/png")).toBe("Stand 25.11.2026.png");
    expect(withExtension("Plan.pdf", "application/pdf")).toBe("Plan.pdf");
    expect(withExtension("Foto.jpeg", "image/png")).toBe("Foto.jpeg");
    expect(withExtension("Messung", "application/octet-stream")).toBe("Messung");
    expect(withExtension("Bild.", "image/gif")).toBe("Bild.gif");
    expect(extForMime("image/png; charset=binary")).toBe("png");
  });

  it("Bild: falsche Bild-Endung ersetzt, gleich für Abgleich und Nachladen (Name springt nicht)", () => {
    expect(withImageExtension("Bild 1.png", "image/jpeg")).toBe("Bild 1.jpg");
    expect(withImageExtension("foto.png", "image/jpeg")).toBe("foto.jpg");
    expect(withImageExtension("foto.jpeg", "image/jpeg")).toBe("foto.jpeg");
    expect(withImageExtension("Bild 1", "image/gif")).toBe("Bild 1.gif");
    expect(withImageExtension("Plan.pdf", "image/png")).toBe("Plan.pdf");
    // Abgleich rechnet aus dem Alt-Text mit der nachgeladenen Art, Nachladen aus dem alten Namen: gleiches Ergebnis
    expect(withImageExtension(withImageExtension("foto.png", "image/png"), "image/jpeg")).toBe(withImageExtension("foto.png", "image/jpeg"));
  });

  it("Endung erkennen", () => {
    expect(hasExtension("a.dwg")).toBe(true);
    expect(hasExtension(".gitignore")).toBe(false);
    expect(hasExtension("Bild 1")).toBe(false);
    expect(hasExtension("Version 2.final fassung")).toBe(false);
  });

  it("Bildart aus den Bytes", () => {
    expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe("image/png");
    expect(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("image/gif");
    expect(sniffImageMime(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageMime(new TextEncoder().encode("hallo"))).toBeNull();
  });

  it("Chat-Bild in die Ablage: Datei mit Endung", () => {
    const s = seed();
    const root = s.fileRoots[0]!;
    s.chat.push({ id: "m-x", channelId: s.channels[0]!.id, authorId: s.me, text: "", at: "2026-11-25T14:00:00Z", reactions: [], attachments: [{ id: "a-x", name: "Bild 1", mime: "image/jpeg", size: 3, inline: true }] });
    const file = saveChatAttachmentTo(s, "m-x", "a-x", { rootId: root.id, parentId: null });
    expect(file?.name).toBe("Bild 1.jpg");
  });
});
