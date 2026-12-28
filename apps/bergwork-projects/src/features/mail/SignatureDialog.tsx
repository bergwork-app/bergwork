// Signatur je Postfach bearbeiten (Audit Mail #12; mit Links und Bildern seit 27.11.2026, #158): derselbe Editor wie
// der Mailtext – Strg+V aus Outlook/Word behält Links, Bilder und Schrift, Bilder lassen sich einfügen, hineinziehen
// oder auswählen. Gespeichert wird HTML samt verkleinerten Bildern (domain/signature.ts, signatureImages.ts).

import { useRef, useState } from "react";
import type { ID } from "../../domain/types";
import { defaultSignature, mailSignature, type RichSignature, type SignatureImage } from "../../domain/signature";
import { ownSignature, richSignature, setSignature, signatureSize, SIGNATURE_MAX } from "../../domain/signature-draft";
import { cidsOf, newContentId } from "../../domain/mail-compose";
import { cidKey } from "../../domain/mail-html";
import { getState, mutate } from "../../store/store";
import { toast } from "../../store/ui";
import { Btn, Dialog, IconBtn } from "../../ui/primitives";
import { ImagePlus } from "../../ui/icons";
import { RichEditor, type RichEditorHandle } from "./RichEditor";
import { storableImage } from "./signatureImages";
import { t } from "../../i18n";

const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp,image/bmp";

export function SignatureDialog({ mailboxId, onClose, onSaved }: { mailboxId: ID; onClose: () => void; onSaved: (before: string, after: RichSignature) => void }) {
  const s = getState();
  const box = s.mailboxes.find((b) => b.id === mailboxId);
  const [initial] = useState(() => richSignature(s, mailboxId));
  const [html, setHtml] = useState(initial.html);
  // Bilder der Signatur (gespeicherte und neu eingefügte) je cid
  const images = useRef(new Map<string, SignatureImage>(initial.images.map((i) => [cidKey(i.contentId), i])));
  const editor = useRef<RichEditorHandle>(null);

  const urlOf = (i: SignatureImage) => `data:${i.mime};base64,${i.data}`;
  const addImages = async (files: File[]) => {
    const out: { cid: string; url: string; name: string }[] = [];
    let dropped = 0;
    for (const file of files) {
      const got = await storableImage(file);
      if (!got) {
        dropped += 1;
        continue;
      }
      const ext = got.mime === "image/jpeg" ? "jpg" : got.mime.slice(6);
      const name = `image${String(images.current.size + 1).padStart(3, "0")}.${ext}`;
      const img: SignatureImage = { contentId: newContentId(name, images.current.size + 1), name, mime: got.mime, data: got.data };
      images.current.set(cidKey(img.contentId), img);
      out.push({ cid: img.contentId, url: urlOf(img), name: file.name || name });
    }
    if (dropped) toast(t("mail.signatureImageSkipped", { count: dropped }));
    return out;
  };
  const pickImages = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = IMAGE_TYPES;
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      if (files.length) editor.current?.insertImages(await addImages(files));
    };
    input.click();
  };

  const save = (value: RichSignature | null) => {
    if (value && signatureSize(value) > SIGNATURE_MAX) return toast(t("mail.signatureTooLarge"));
    const before = mailSignature(getState(), mailboxId);
    mutate(t("mail.signatureSaved"), (d) => setSignature(d, mailboxId, value));
    onSaved(before, richSignature(getState(), mailboxId));
    toast(t("mail.signatureSaved"));
    onClose();
  };
  const current = (): RichSignature => {
    const refs = cidsOf(html);
    return { html, images: [...images.current.values()].filter((i) => refs.has(cidKey(i.contentId))) };
  };

  return (
    <Dialog
      confirmDiscard
      title={t("mail.signatureFor", { address: box?.address ?? "" })}
      onClose={onClose}
      width={600}
      footer={
        <>
          <IconBtn label={t("mail.insertImage")} icon={<ImagePlus size={16} />} onClick={pickImages} />
          {ownSignature(s, mailboxId) !== undefined && (
            <Btn variant="ghost" onClick={() => save(null)}>
              {t("mail.signatureReset")}
            </Btn>
          )}
          <span className="app-spacer" />
          <Btn variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="primary" onClick={() => save(current())}>
            {t("common.save")}
          </Btn>
        </>
      }
    >
      <RichEditor
        ref={editor}
        className="ml-sig-editor"
        initial={initial.html}
        onChange={setHtml}
        imageUrl={async (cid) => {
          const img = images.current.get(cidKey(cid));
          return img ? urlOf(img) : undefined;
        }}
        onImages={addImages}
        ariaLabel={t("mail.signatureFor", { address: box?.address ?? "" })}
        placeholder={defaultSignature(s, mailboxId)}
        autoFocus
      />
    </Dialog>
  );
}
