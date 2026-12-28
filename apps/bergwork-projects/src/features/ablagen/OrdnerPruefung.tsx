// Überblick (#343, vorher „Ablagen“ #335): Abschnitt „Doppelte und verwaiste Ordner“ (#346). Prüfen und jede Aktion nur
// auf Klick; Daten und Aktionen aus platform/ordner-pruefung.ts. Gestaltet wie „Von Bergwork angelegt“ (ueb-*).

import { useState, useSyncExternalStore } from "react";
import { Btn, IconBtn } from "../../ui/primitives";
import { getState } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import "../../i18n/ordner-pruefung";
import "../../i18n/ablagen";
import "../../i18n/ueberblick";
import { letztePruefung, onPruefung, pruefen, umgebungHier, imBrowser, imExplorer, verwaistHochladen, zusammenfuehren, type PruefFund } from "../../platform/ordner-pruefung";
import { CloudUpload, Copy, ExternalLink, FolderOpen, FolderX } from "../../ui/icons";

type Offen = { id: string; art: "merge" | "upload"; konflikte?: string[] } | null;

/** Erst so viele Funde, der Rest hinter „Alle zeigen“ (wie „Angelegt“) */
const ERST = 4;

function Zeile({ f, lokal, offen, setOffen }: { f: PruefFund; lokal: boolean; offen: Offen; setOffen: (o: Offen) => void }) {
  const auf = offen?.id === f.id ? offen : null;
  const ablage = getState().fileRoots.find((r) => r.id === f.ablageId)?.label ?? "";
  const verwaist = f.zustand === "verwaist";
  const merge = async (resolution?: "keep-both" | "replace" | "skip") => {
    const r = await zusammenfuehren(f, resolution);
    if ("konflikte" in r) return setOffen({ id: f.id, art: "merge", konflikte: r.konflikte });
    setOffen(null);
    if (r.gesperrt) return void toast(`${t("sync.notMoved")} · ${t("sync.onlyCopyBetweenStorages")}`);
    toast(t("op.merged", { count: r.verschoben, name: f.original?.name ?? "" }));
  };
  const upload = async () => {
    const r = await verwaistHochladen(f);
    setOffen(null);
    toast(t("op.uploaded", { count: r.dateien }));
  };
  return (
    <div className="ueb-row" data-pruefung={f.zustand}>
      <span className={`ueb-ic ${verwaist ? "is-bad" : "is-warn"}`}>{verwaist ? <FolderX size={15} aria-hidden /> : <Copy size={15} aria-hidden />}</span>
      <span className="ueb-main">
        <span className="ueb-t is-plain">{f.name}</span>
        <span className="ueb-s">{verwaist ? `${ablage} · ${t("op.entries", { count: f.eintraege ?? 0 })}` : `${ablage} · ${t("op.neben", { name: f.original?.name ?? "" })}`}</span>
      </span>
      <span className="ueb-end">
        {auf?.art === "merge" ? (
          auf.konflikte ? (
            <>
              <Btn variant="primary" className="ueb-sm" onClick={() => merge("keep-both")}>{t("files.keepBoth")}</Btn>
              <Btn className="ueb-sm" onClick={() => merge("replace")}>{t("files.replace")}</Btn>
              <Btn className="ueb-sm" onClick={() => merge("skip")}>{t("common.skip")}</Btn>
              <Btn variant="ghost" className="ueb-sm" onClick={() => setOffen(null)}>{t("common.cancel")}</Btn>
            </>
          ) : (
            <>
              <Btn variant="primary" className="ueb-sm" onClick={() => merge()}>{t("op.mergeInto", { name: f.original?.name ?? "" })}</Btn>
              <Btn variant="ghost" className="ueb-sm" onClick={() => setOffen(null)}>{t("common.cancel")}</Btn>
            </>
          )
        ) : auf?.art === "upload" ? (
          <>
            <Btn variant="primary" className="ueb-sm" onClick={upload}>{t("op.uploadInto", { name: ablage })}</Btn>
            <Btn variant="ghost" className="ueb-sm" onClick={() => setOffen(null)}>{t("common.cancel")}</Btn>
          </>
        ) : (
          <>
            <span className={`ueb-state ${verwaist ? "is-bad" : "is-warn"}`}>{t(verwaist ? "op.verwaist" : "op.doppelt")}</span>
            {lokal && <IconBtn small label={t("abl.do.explorer")} icon={<FolderOpen size={15} />} onClick={() => void imExplorer(f)} />}
            {f.webUrl && <IconBtn small label={t("abl.do.browser")} icon={<ExternalLink size={15} />} onClick={() => void imBrowser(f)} />}
            {!verwaist && f.original && (
              <Btn variant="ghost" className="ueb-sm" onClick={() => setOffen({ id: f.id, art: "merge" })}>
                {t("op.merge")}
              </Btn>
            )}
            {verwaist && (
              <Btn variant="ghost" className="ueb-sm" icon={<CloudUpload size={14} />} onClick={() => setOffen({ id: f.id, art: "upload" })}>
                {t("op.upload")}
              </Btn>
            )}
          </>
        )}
      </span>
    </div>
  );
}

export function OrdnerPruefung({ lokal }: { lokal: boolean }) {
  const ergebnis = useSyncExternalStore(onPruefung, letztePruefung);
  const [offen, setOffen] = useState<Offen>(null);
  const [alle, setAlle] = useState(false);
  const run = async () => {
    setOffen(null);
    await pruefen(getState(), lokal ? await umgebungHier() : null);
  };
  const funde = ergebnis?.funde ?? [];
  return (
    // i18n-ignore (Kennung des Abschnitts, kein Text)
    <section className="ueb-sec" data-abschnitt="ordner-pruefung" data-ordner-pruefung aria-label={t("op.title")}>
      <div className="ueb-sec-h">
        <h3>{t("op.title")}</h3>
        {ergebnis && <span className="ueb-n">{funde.length}</span>}
        <span className="ueb-sp" />
        <Btn variant="ghost" className="ueb-sm" onClick={run}>
          {t("op.check")}
        </Btn>
      </div>
      {ergebnis && (
        <div className="ueb-grp">
          {funde.length ? (
            funde.slice(0, alle ? 50 : ERST).map((f) => <Zeile key={f.id} f={f} lokal={lokal} offen={offen} setOffen={setOffen} />)
          ) : (
            <div className="ueb-row">
              <span className="ueb-lbl">{t("op.none")}</span>
            </div>
          )}
          {funde.length > ERST && (
            <button type="button" className="ueb-more" onClick={() => setAlle(!alle)}>
              {alle ? t("abl.showLess") : t("ueb.alleZeigen")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
