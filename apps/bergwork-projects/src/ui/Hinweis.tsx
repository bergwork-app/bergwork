// Anzeige des gemeinsamen Hinweis-Typs (platform/hinweise.ts): eine Zeile an der Stelle, an der es klemmt, ein Toast für
// Einmaliges und die gesammelte Liste in der Aktivitätsanzeige (shell/Transfers.tsx). Kein Erklärtext: was + warum
// sichtbar, wer es beheben kann als kleine Marke mit Tooltip, Auswege als Knöpfe (zwei sichtbar, der Rest im Menü).
//
// Auswege hängen am Typ des Ziels, nicht am einzelnen Fehlerfall – so hat auch Unvorhergesehenes einen Weg:
//   „Erneut versuchen“ (wo die Stelle es anbietet), „In Microsoft öffnen“ (Outlook, Planner, Teams, OneNote, SharePoint
//   bzw. der Ordner im Explorer), „Neu aus Microsoft 365 laden“ (wiederkehrender Abgleich-Fehler), „An Verwalter senden“
//   (Mail-Entwurf mit Bericht ohne Inhalte) bzw. „Fehlerbericht kopieren“.

import type { ReactNode } from "react";
import { ausblenden, useHinweisZu, type Hinweis, type HinweisAktion, type HinweisZiel, type StandardAusweg } from "../platform/hinweise";
import { grundText, meldeFehler } from "../platform/hinweis-melden";
import { appLog, recentLog } from "../platform/applog";
import { platform } from "../platform";
import { putBlob } from "../domain/blobs";
import { uid } from "../domain/id";
import type { Attachment } from "../domain/types";
import { getMode, getState } from "../store/store";
import { confirmAction, openDialog, toast } from "../store/ui";
import { useMenu, type MenuEntry } from "./menu";
import { Btn } from "./primitives";
import { MoreHorizontal, TriangleAlert, X } from "./icons";
import { copyText } from "./clipboard";
import { openContentUrl } from "../features/m365/OpenIn";
import { requestCompose } from "../features/mail/outbox";
import { navigate } from "../store/nav";
import { currentAppVersion } from "../domain/doc-format";
import { t } from "../i18n";
import "../i18n/hinweise";
import "./hinweis.css";
import { tauriAufruf } from "../platform/seite";

const internals = () => tauriAufruf();

/** App im Web, wenn das Element selbst keine Adresse hat */
const WEB: Record<HinweisZiel["art"], string | null> = {
  mail: "https://outlook.office.com/mail/",
  termin: "https://outlook.office.com/calendar/",
  kontakt: "https://outlook.office.com/people/",
  aufgabe: "https://planner.cloud.microsoft/",
  todo: "https://to-do.office.com/tasks/",
  chat: "https://teams.microsoft.com/",
  kanal: "https://teams.microsoft.com/",
  notiz: "https://www.onenote.com/notebooks",
  datei: null,
  ordner: null,
  projekt: null,
};

const OPEN_LABEL: Record<HinweisZiel["art"], Parameters<typeof t>[0]> = {
  mail: "hw.aus.outlook",
  termin: "hw.aus.outlook",
  kontakt: "hw.aus.outlook",
  aufgabe: "hw.aus.planner",
  todo: "hw.aus.todo",
  chat: "hw.aus.teams",
  kanal: "hw.aus.teams",
  notiz: "hw.aus.onenote",
  datei: "hw.aus.web",
  ordner: "hw.aus.web",
  projekt: "hw.aus.web",
};

export interface Ausweg {
  key: string;
  label: string;
  tip?: string;
  run: () => unknown;
}

// Ausweg kann aus einem empfangenen Link stammen (`w=`): fremder Inhalt, enge Liste (#297)
const openUrl = (url: string) => openContentUrl(url);

async function reveal(path: string) {
  const { openDownloaded } = await import("../platform/filesync");
  await openDownloaded(path, true).catch((error) => meldeFehler(error, { key: "oeffnen:ordner", bereich: "dateien", was: t("hw.open.failed"), laut: true }));
}

const sync = () => import("../graph/boot").then((m) => m.graphSync());

/** „Neu aus Microsoft 365 laden“ mit Rückfrage; nicht Übertragenes und Gerätesachen bleiben (graph/sync.ts `rebuild`) */
export function confirmRebuild() {
  confirmAction(t("hw.rebuild.confirm"), t("hw.rebuild.go"), () => void rebuildNow(), { body: t("hw.rebuild.body") });
}

async function rebuildNow() {
  const s = await sync();
  if (!s) return;
  toast(t("hw.rebuild.started"));
  try {
    const r = await s.rebuild();
    if (r === "offline") toast(t("hw.rebuild.offline"));
    else toast(t("hw.rebuild.done"));
  } catch (error) {
    meldeFehler(error, { key: "neuLaden", bereich: "abgleich", was: t("hw.rebuild.failed"), laut: true });
  }
}

const STANDARD: Record<StandardAusweg, { label: () => string; run: () => unknown }> = {
  anmelden: { label: () => t("hw.aus.anmelden"), run: () => sync().then((s) => s?.login()) },
  zugriff: { label: () => t("hw.aus.zugriff"), run: () => openDialog({ type: "full-access" }) },
  firmenteam: { label: () => t("hw.aus.firmenteam"), run: () => openDialog({ type: "company-setup", section: "team" }) },
  ablage: { label: () => t("hw.aus.ablage"), run: () => openDialog({ type: "company-setup", section: "storage" }) },
  personalSetup: { label: () => t("hw.files.mySettings"), run: () => openDialog({ type: "personal-setup" }) },
  update: { label: () => t("hw.aus.update"), run: () => (openDialog({ type: "update" }), void import("../platform/update").then((m) => m.checkForUpdates({ quiet: true }))) },
  // still: Protokoll-Ordner öffnen: nur Komfort
  protokoll: { label: () => t("hw.aus.protokoll"), run: () => void internals()?.invoke("app_log_open_dir").catch(() => undefined) },
  neuLaden: { label: () => t("hw.aus.neuLaden"), run: confirmRebuild },
  teams: { label: () => t("hw.aus.teams"), run: () => openUrl("https://teams.microsoft.com") },
  // Überblick (#343) bei den Ablagen, mit `arg` auf die betroffene Ablage (aufgeklappt)
  ablagen: { label: () => t("hw.aus.ablagen"), run: () => openDialog({ type: "ablagen" }) },
};

function aktion(a: HinweisAktion, i: number): Ausweg | null {
  // Protokoll-Ordner gibt es nur in der Desktop-App
  if (a.id === "protokoll" && !internals()) return null;
  const std = a.id ? STANDARD[a.id] : undefined;
  const run = a.run ?? (a.id === "personalSetup" && a.arg ? () => openDialog({ type: "personal-setup", section: a.arg }) : a.id === "ablagen" && a.arg ? () => openDialog({ type: "ablagen", ablage: a.arg }) : std?.run);
  const label = a.label ?? std?.label();
  if (!run || !label) return null;
  // erst fragen (z. B. „2 Änderungen verwerfen?“)
  const ask = a.frage;
  return { key: a.id ?? `a${i}`, label, tip: a.tip, run: ask ? () => confirmAction(ask, t("hw.verwerfen.go"), () => void run(), { danger: true }) : run };
}

/** Verwalter der Einrichtung (nicht man selbst) */
function admin(): { name: string; email: string } | null {
  const s = getState();
  const st = s.setup?.steward;
  const self = s.people.find((p) => p.id === s.me);
  if (!st?.email || (self?.email && self.email.toLowerCase() === st.email.toLowerCase())) return null;
  return { name: st.name || st.email, email: st.email };
}

/** Bericht ohne Inhalte: was, warum, wer, Bereich, seit/wie oft, Fassung, Protokollzeilen des Bereichs */
export function hinweisBericht(h: Hinweis, name = ""): string {
  const lines = recentLog().filter((l) => / (warn|error) /.test(l)).slice(-25);
  return [
    t("hw.bericht.an", { name }),
    `${h.was}`,
    h.warum ? `${t("hw.bericht.warum")}: ${h.warum}` : "",
    h.wer ? `${t("hw.bericht.wer")}: ${t(`hw.wer.${h.wer}` as "hw.wer.du")}` : "",
    `${t("hw.bericht.wo")}: ${t(`hw.bereich.${h.bereich}` as "hw.bereich.app")}${h.ziel?.name ? ` · ${h.ziel.name}` : ""}`,
    `${t("hw.bericht.wann")}: ${new Date(h.seit).toLocaleString()}${h.anzahl > 1 ? ` · ${t("hw.bericht.wieOft")}: ${h.anzahl}` : ""}`,
    `${t("hw.bericht.fassung")}: ${currentAppVersion() || "?"}`,
    h.detail ? `\n${h.detail}` : "",
    "",
    `${t("hw.bericht.protokoll")}:`,
    ...lines,
  ].filter((l, i, all) => l !== "" || all[i - 1] !== "").join("\n");
}

/**
 * Protokoll-ZIP als Anhang (Desktop): dieselbe Diagnose wie „Protokoll als ZIP speichern“ – Protokolle, Fassung,
 * Berechtigungen, Übersicht, keine Inhalte (src-tauri/src/diagzip.rs). Scheitert es, geht der Bericht ohne Anhang.
 */
async function logZipAttachment(h: Hinweis): Promise<Attachment | null> {
  if (!internals() || !platform.files) return null;
  try {
    const { saveLogBundle } = await import("../platform/diagnostics");
    const r = await saveLogBundle(`hinweis:${h.key}`);
    if (!r.path) return null;
    const bytes = await platform.files.read(r.path);
    const key = await putBlob(new Blob([bytes as BlobPart], { type: "application/zip" }));
    return { id: uid("att"), name: r.path.split(/[\\/]/).pop() || "berg-work-protokoll.zip", mime: "application/zip", size: bytes.length, content: { type: "blob", key } };
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "hinweis", `Protokoll-ZIP nicht angehängt: ${String(error)}`);
    return null;
  }
}

async function sendToAdmin(h: Hinweis) {
  const to = admin();
  if (!to || getMode() !== "real") return copyText(hinweisBericht(h), t("hw.berichtKopiert"));
  const zip = await logZipAttachment(h);
  requestCompose({ to: [{ name: to.name, email: to.email }], subject: t("hw.bericht.betreff", { was: h.was }), body: hinweisBericht(h, to.name.split(" ")[0] ?? ""), attachments: zip ? [zip] : [] });
  navigate({ scope: "personal", tab: "mail", item: null });
}

/**
 * Alle Auswege eines Hinweises, wichtigste zuerst: eigene → erneut → in Microsoft öffnen → neu laden (Abgleich klemmt
 * wiederholt) → an Verwalter senden → Fehlerbericht kopieren
 */
export function auswege(h: Hinweis): Ausweg[] {
  const out: Ausweg[] = [];
  (h.aktionen ?? []).forEach((a, i) => {
    const x = aktion(a, i);
    if (x && !out.some((o) => o.key === x.key)) out.push(x);
  });
  if (h.erneut) out.push({ key: "erneut", label: t("hw.aus.erneut"), run: h.erneut });
  const z = h.ziel;
  if (z?.pfad) out.push({ key: "explorer", label: t("hw.aus.explorer"), run: () => reveal(z.pfad!) });
  const url = z ? (z.webUrl ?? WEB[z.art]) : null;
  if (z && url) out.push({ key: "microsoft", label: t(OPEN_LABEL[z.art] as "hw.aus.outlook"), run: () => openUrl(url) });
  if (getMode() === "real" && (h.bereich === "abgleich" || (z && z.art !== "datei" && z.art !== "ordner")) && h.anzahl >= 2 && !out.some((o) => o.key === "neuLaden"))
    out.push({ key: "neuLaden", label: t("hw.aus.neuLaden"), run: confirmRebuild });
  if (admin() && getMode() === "real") out.push({ key: "verwalter", label: t("hw.aus.verwalter"), run: () => sendToAdmin(h) });
  out.push({ key: "bericht", label: t("hw.aus.bericht"), run: () => copyText(hinweisBericht(h), t("hw.berichtKopiert")) });
  return out;
}

/** Text einer Zeile: „Aufgabe nicht in Planner gespeichert · kein Zugriff“ */
export const hinweisText = (h: Hinweis) => [h.anzahl > 1 ? t("hw.sync.many", { count: h.anzahl, was: h.was }) : h.was, h.warum].filter(Boolean).join(" · ");

function WerMarke({ h }: { h: Hinweis }) {
  if (!h.wer || h.wer === "du") return null;
  return (
    <span className="hw-wer" data-tip={t(`hw.wer.${h.wer}` as "hw.wer.du")}>
      {t(`hw.wer.short.${h.wer}` as "hw.wer.short.it")}
    </span>
  );
}

/** Hinweis an der Stelle, an der es klemmt; `sichtbar` = so viele Auswege als Knöpfe, der Rest im Menü */
export function HinweisZeile({ h, sichtbar = 1, icon }: { h: Hinweis; sichtbar?: number; icon?: ReactNode }) {
  const menu = useMenu();
  const all = auswege(h);
  const shown = all.slice(0, sichtbar);
  const rest = all.slice(sichtbar);
  const entries = (): MenuEntry[] => rest.map((a) => ({ label: a.label, onSelect: () => void a.run() }));
  return (
    <div className={`hw-line is-${h.schwere ?? "fehler"}`} role="note" data-hinweis={h.key}>
      <span className="hw-icon" aria-hidden>{icon ?? <TriangleAlert size={14} />}</span>
      <span className="hw-text">{hinweisText(h)}</span>
      <WerMarke h={h} />
      <span className="hw-actions">
        {shown.map((a) => (
          <Btn key={a.key} variant="ghost" tip={a.tip} onClick={() => a.run()}>
            {a.label}
          </Btn>
        ))}
        {rest.length > 0 && (
          <button type="button" className="app-icon-btn hw-more" aria-haspopup="menu" aria-label={t("hw.aus.mehr")} data-tip={t("hw.aus.mehr")} onClick={(e) => menu.openBelow(e.currentTarget, entries(), t("hw.aus.mehr"))}>
            <MoreHorizontal size={14} />
          </button>
        )}
        <button type="button" className="app-icon-btn hw-hide" aria-label={t("hw.aus.schliessen")} data-tip={t("hw.aus.schliessen")} onClick={() => ausblenden(h.id)}>
          <X size={14} />
        </button>
      </span>
      {menu.element}
    </div>
  );
}

/**
 * Marke direkt am Eintrag (Aufgabe, Mail, Termin): Microsoft 365 hat eine Änderung daran nicht übernommen bzw. sie
 * wartet auf eine Freigabe. Tooltip mit was · warum, Klick öffnet die Auswege des Hinweises. Ohne passenden Hinweis
 * (älterer Stand) trägt die Marke am Eintrag (`graph.conflict`) den Grund, Ausweg „Neu aus Microsoft 365 laden“.
 */
export function EintragHinweis({ id, ids, graph }: { id: string; ids?: readonly string[]; graph?: { conflict?: { text: string } } | null }) {
  // außen nur die billige Frage (steht in jeder Datei- und Kontaktzeile, #408); Menü und Knopf erst, wenn es etwas gibt.
  // `ids`: Hinweis zu einem dieser Einträge (alle Nachrichten einer Unterhaltung, #412)
  const h = useHinweisZu(ids ?? id);
  if (!h && !graph?.conflict) return null;
  return <EintragMarke h={h} graph={graph} />;
}

function EintragMarke({ h, graph }: { h: Hinweis | undefined; graph?: { conflict?: { text: string } } | null }) {
  const menu = useMenu();
  const text = h ? hinweisText(h) : grundText(graph!.conflict!.text);
  const list: Ausweg[] = h ? auswege(h) : getMode() === "real" ? [{ key: "neuLaden", label: t("hw.aus.neuLaden"), run: confirmRebuild }] : [];
  return (
    <>
      <button
        type="button"
        className={`hw-mark is-${h?.schwere ?? "fehler"}`}
        aria-label={text}
        data-tip={text}
        onClick={(e) => {
          e.stopPropagation();
          if (list.length) menu.openBelow(e.currentTarget, list.map((a) => ({ label: a.label, onSelect: () => void a.run() })), text);
        }}
      >
        <TriangleAlert size={13} />
      </button>
      {menu.element}
    </>
  );
}

/** Kurz als Toast (Einmaliges, das an der Stelle nicht stehen bleiben kann); erster Ausweg als Knopf, der zweite daneben */
export function hinweisToast(h: Hinweis) {
  const alle = auswege(h);
  // kann die Person es selbst beheben, braucht es im Toast keinen Fehlerbericht (er bleibt in der Aktivitätsanzeige)
  const [a, b] = h.wer === "du" && alle.length > 1 ? alle.filter((x) => x.key !== "bericht") : alle;
  toast(hinweisText(h), a && { label: a.label, run: () => void a.run() }, b && { label: b.label, run: () => void b.run() });
}

export { meldeFehler, meldeLaut as meldeUndZeige } from "../platform/hinweis-melden";
