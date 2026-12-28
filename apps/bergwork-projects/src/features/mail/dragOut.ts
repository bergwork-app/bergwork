// Zeilen ziehen alle Nachrichten der gewählten Unterhaltung(en), ein Nachrichtenkopf genau diese Mail.
// Die existierende Datei-Bridge übernimmt Original-MIME als temporäre .eml. Temporärdateien leben 24 h
// (preview_temp_file), auch nach SHDoDragDrop; Explorer/Outlook können die Bytes sicher fertig lesen.
import type { MailMessage, State } from "../../domain/types";
import type { GraphTransport } from "../../graph/types";
import { messageIdOf } from "../../domain/mail-share";
import { platform } from "../../platform";
import { nativeDragOut, startPreparedDragOut } from "../files/drag-bridge";
import { cancelDrag, endNative, resumeNative, startDrag } from "../../ui/dnd";
import type { DragPayload } from "../../ui/dnd";
import { cancelTransfer, startTransfer, TransferCanceled } from "../../platform/transfers";
import { appLog } from "../../platform/applog";
import { ziehenBeginnt } from "../../platform/hinausziehen-vorrang";
export { nativeDragOut };

export async function exportMailPaths(s: State, messages: MailMessage[], t: GraphTransport, temp: (name:string,bytes:Uint8Array)=>Promise<string>, canceled:()=>boolean, progress?: (loaded:number,total?:number)=>void): Promise<string[]> {
  const { originalMailBytes } = await import("../../graph/mail-original");
  const used = new Set<string>(); const seen = new Set<string>(); const paths: string[] = [];
  // Erst alle Quellen lesen: bei einer fehlenden Mail wird keine unvollständige Auswahl gezogen.
  const wanted: {name:string;m:MailMessage}[] = [];
  for (const m of messages) {
    if(canceled()) throw new TransferCanceled();
    if(m.isDraft) throw new Error("mail-source-draft");
    const key=messageIdOf(s,m); if(seen.has(key)) continue; seen.add(key);
    const base=(m.subject.replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").replace(/[. ]+$/g,"").slice(0,120) || "Mail");
    let name=`${base}.eml`; for(let n=2;used.has(name.toLowerCase());n++) name=`${base} (${n}).eml`;
    used.add(name.toLowerCase());
    wanted.push({name,m});
  }
  // gleichzeitig (#323): die Maus ist gedrückt, bis alle da sind; die Outlook-Ampel hält die Grenze je Postfach ein
  const loaded=new Map<MailMessage,number>();
  const each=(m:MailMessage)=>progress&&((n:number)=>{loaded.set(m,n);let sum=0;for(const v of loaded.values()) sum+=v;progress(sum);});
  const originals=await Promise.all(wanted.map(async({name,m})=>({name,bytes:await originalMailBytes(s,m,t,each(m)||undefined)})));
  for(const {name,bytes} of originals) {
    if(canceled()) throw new TransferCanceled();
    paths.push(await temp(name,bytes));
  }
  if(canceled()) throw new TransferCanceled();
  if(!paths.length) throw new Error("mail-source-empty");
  return paths;
}

/** Windows: internes Zeiger-Ziehen funktioniert sofort, auch offline. Erst fertige Originale gehen an die OS-Bridge. */
export function beginMailDragOut(e: React.PointerEvent, s: State, messages: MailMessage[], payload: DragPayload, done:()=>void = endNative, started:()=>void = () => {}): boolean {
  if (!nativeDragOut()) return false;
  const element = e.currentTarget;
  // Steht eine Textauswahl über der Quelle (Zeile, Nachrichtenkopf), zöge Chromium beim Drücken darauf die Auswahl
  // (eigenes HTML-Ziehen, das den Zeigerstrom abbricht) – die Mail ginge nie an Windows (#304: zweites Hinausziehen
  // nach dem ersten, die Liste war markiert)
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  // nur beim Drücken zum Ziehen (linke Taste, ohne Umschalt/Strg) – Rechtsklick „Kopieren“ behält die Markierung
  const plain = e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey;
  if (plain && sel && !sel.isCollapsed && sel.rangeCount && element instanceof Node && sel.getRangeAt(0).intersectsNode(element)) sel.removeAllRanges();
  const pointerId = e.pointerId;
  let end = (_dropped: boolean) => {};
  startDrag(e, () => payload, {
    onEnd: (dropped) => end(dropped),
    onStart: () => {
      // Zugbeginn (nach der Schwelle): eine in diesen Pixeln angefangene Markierung über der Quelle aufheben – gezogen
      // wird die Mail, nicht der Text (#304)
      const now = window.getSelection();
      if (now && !now.isCollapsed && now.rangeCount && element instanceof Node && now.getRangeAt(0).intersectsNode(element)) now.removeAllRanges();
      started();
      let released = false;
      let nativeStarted = false;
      let finished = false;
      let sourceError: unknown;
      // kein Abgleich beginnt von selbst, bis das Ziehen zu Ende ist (#323); Ende in `complete`
      const ziehenEndet = ziehenBeginnt();
      const begonnen = Date.now();
      /** Abgleich lief beim Beginn oder läuft jetzt (Protokoll, #323) */
      let abgleichBeimStart: boolean | undefined;
      /** so lange nach dem Zugbeginn losgelassen bzw. abgebrochen (vor der Übergabe an Windows) */
      let gehalten: number | undefined;
      const abgleich = async () => {
        const jetzt = (await import("../../graph/boot")).graphSync()?.status?.().syncing;
        return abgleichBeimStart || jetzt ? "ja" : "nein";
      };
      // Capture liefert Loslassen auch außerhalb der Webview: eine spätere Mausgeste darf nie übernommen werden.
      try { element.setPointerCapture(pointerId); } catch { /* Quelle nicht mehr eingehängt */ }
      const cleanup = () => {
        window.removeEventListener("mouseup", release, true);
        window.removeEventListener("keydown", escape, true);
        try { element.releasePointerCapture(pointerId); } catch { /* schon freigegeben */ }
      };
      const complete = () => { if (!finished) { finished = true; cleanup(); ziehenEndet(); done(); } };
      const reportError = (error: unknown) => {
        transfer.fail(error);
        void import("../../platform/hinweis-melden").then(m => m.meldeHinausziehen(error));
      };
      end = (dropped) => {
        if (nativeStarted) return;
        released = true;
        gehalten ??= Date.now() - begonnen;
        if (sourceError && !dropped) reportError(sourceError);
        else cancelTransfer(transfer.id);
        complete();
      };
      const release = () => { if (!nativeStarted) { cancelDrag(); end(false); } };
      const escape = (event: KeyboardEvent) => { if (event.key === "Escape") release(); };
      const transfer = startTransfer({name: `${messages.length} .eml`, kind: "download", outbound: true, cancel: release});
      window.addEventListener("mouseup", release, true);
      window.addEventListener("keydown", escape, true);
      const canceled = () => released || transfer.canceled;
      appLog("info", "mail-drag", `source=mail count=${messages.length} target=os phase=prepare`);
      void (async () => {
        const sync = (await import("../../graph/boot")).graphSync();
        abgleichBeimStart = !!sync?.status?.().syncing;
        const temp = platform.files?.preview?.tempFile;
        if (!sync || !temp) throw new Error("mail-source-unavailable");
        const paths = await exportMailPaths(s, messages, sync.transport, temp, canceled, (n,total) => transfer.progress(n,total));
        if (canceled()) throw new TransferCanceled();
        const vorbereitet = Date.now() - begonnen;
        nativeStarted = true;
        cleanup();
        cancelDrag();
        resumeNative(payload);
        const effect = await startPreparedDragOut(async () => paths, complete);
        if (effect === "copy") transfer.done(); else cancelTransfer(transfer.id);
        appLog("info", "mail-drag", `source=mail target=os result=${effect} prepareMs=${vorbereitet}`);
      })().catch(async error => {
        if (canceled() || error instanceof TransferCanceled) { cancelTransfer(transfer.id); complete(); }
        else {
          sourceError = error;
          // Vor Übergabe an Windows bleibt die interne Aktion aktiv, auch wenn Original-MIME nicht ladbar ist.
          if (nativeStarted) { reportError(error); complete(); }
        }
        const reason = canceled() ? "released-or-canceled" : "source-or-bridge-unavailable";
        // heldMs: Maus bis zum Loslassen gedrückt, prepareMs: Vorbereiten bis zum Abbruch bzw. Fehler, sync: Abgleich lief (#323)
        const held = gehalten === undefined ? "" : ` heldMs=${gehalten}`;
        appLog("warn", "mail-drag", `source=mail target=os reason=${reason} prepareMs=${Date.now() - begonnen}${held} sync=${await abgleich().catch(() => "?")}`);
      });
    },
  });
  return true;
}
