// Gespeicherte Mails (.msg, .eml, .oft): Kopf, Inhalt (HTML mit derselben Positivliste und demselben abgeschotteten
// Rahmen wie Mails, eingebettete Bilder aus den cid-Anhängen) und Anhänge – ein Klick öffnet sie im selben Baustein.

import { useMemo, useState } from "react";
import { ChevronLeft, Paperclip } from "../../../ui/icons";
import { Btn, fmtSize } from "../../../ui/primitives";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { FilePreview } from "../FilePreview";
import { inWorker } from "../run";
import { remember } from "../cache";
import { bytesSource } from "../source";
import { extOfName } from "../formats";
import type { MailFileData, MailFileAttachment, MailPerson } from "../parse/mailfile";
import { mailDocument, sanitizeMailHtml } from "../../../domain/mail-html";
import { FileIcon } from "../../files/previews";
import { dateFormat } from "../../../i18n/format";
import { Loading, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

const b64 = (data: Uint8Array) => {
  let s = "";
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
};

export default function MailFileView({ source, full, fail }: ViewProps) {
  const task = extOfName(source.name) === "eml" ? "eml" : (source.mime ?? "").includes("rfc822") ? "eml" : "msg";
  const r = useAsync(source.key, (signal) =>
    remember(`mail|${source.key}`, async () => {
      const bytes = await source.bytes();
      if (!bytes) return null;
      // .msg, die eigentlich MIME-Text sind (manche Exporte): als EML lesen
      const isOle = bytes[0] === 0xd0 && bytes[1] === 0xcf;
      return inWorker<MailFileData>({ task: task === "msg" && !isOle ? "eml" : task }, bytes, signal);
    }),
  );
  const [open, setOpen] = useState<MailFileAttachment | null>(null);
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const mail = r.value;
  if (open) {
    return (
      <div className="pv-stack pv-nested">
        <div className="pv-nested-bar">
          <Btn variant="ghost" icon={<ChevronLeft size={15} />} onClick={() => setOpen(null)}>
            {mail.subject || t("vorschau.mail")}
          </Btn>
          <span className="app-ellipsis app-secondary">{open.name}</span>
        </div>
        <FilePreview source={bytesSource(open.name, open.data, { mime: open.mime, parentKey: source.key })} full={full} />
      </div>
    );
  }
  return <MailBodyView mail={mail} full={full} onOpen={setOpen} />;
}

function people(list: MailPerson[]) {
  return list.map((p) => (p.name && p.address && p.name !== p.address ? `${p.name} <${p.address}>` : p.name || p.address)).join(", ");
}

function MailBodyView({ mail, full, onOpen }: { mail: MailFileData; full?: boolean; onOpen: (a: MailFileAttachment) => void }) {
  const doc = useMemo(() => {
    if (!mail.html) return null;
    const inline = new Map<string, string>();
    for (const a of mail.attachments) if (a.cid && /^image\/(png|gif|jpe?g|webp|bmp)$/i.test(a.mime)) inline.set(a.cid, `data:${a.mime};base64,${b64(a.data)}`);
    return mailDocument(sanitizeMailHtml(mail.html, { inline }));
  }, [mail]);
  const files = mail.attachments.filter((a) => !(a.inline && a.cid && mail.html?.toLowerCase().includes(`cid:${a.cid}`)));
  const date = mail.date ? new Date(mail.date) : null;
  return (
    <div className={`pv-mail${full ? " is-full" : ""}`}>
      <div className="pv-mail-head">
        <div className="pv-mail-subject">{mail.subject || t("vorschau.noSubject")}</div>
        {mail.from && <div className="app-secondary app-ellipsis">{people([mail.from])}</div>}
        {!!mail.to.length && (
          <div className="app-muted app-ellipsis">
            {t("vorschau.to")} {people(mail.to)}
          </div>
        )}
        {!!mail.cc.length && (
          <div className="app-muted app-ellipsis">
            {t("vorschau.cc")} {people(mail.cc)}
          </div>
        )}
        {date && !Number.isNaN(date.getTime()) && <div className="app-muted">{dateFormat({ dateStyle: "medium", timeStyle: "short" }).format(date)}</div>}
      </div>
      {!!files.length && (
        <div className="pv-mail-atts">
          {files.map((a, i) => (
            <button key={`${a.name}-${i}`} type="button" className="ml-att-main pv-att" onClick={() => onOpen(a)} data-tip={t("common.preview")}>
              <FileIcon node={{ kind: "file", name: a.name, mime: a.mime }} />
              <span className="app-ellipsis">{a.name}</span>
              <span className="app-muted app-num">{fmtSize(a.data.length)}</span>
            </button>
          ))}
          <Paperclip size={13} className="app-muted" aria-hidden />
        </div>
      )}
      {doc ? <iframe className="pv-mail-frame" sandbox="allow-same-origin" srcDoc={doc} title={mail.subject} referrerPolicy="no-referrer" /> : <pre className="pv-code pv-mail-text">{mail.text ?? ""}</pre>}
    </div>
  );
}
