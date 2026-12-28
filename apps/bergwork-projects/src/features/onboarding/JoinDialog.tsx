// Beitreten, obwohl man schon selbst eingerichtet hat (Rückmeldung 23.11.2026: was gilt, wenn jemand im Team schon
// anders eingerichtet hat): eigene abweichende Werte als Liste (Einstellung, deine, Firma), Wahl je
// Punkt, vorher Sicherung im eigenen App-Ordner (domain/setup-join.ts, graph/setup-join.ts).

import { useEffect, useState } from "react";
import type { DialogProps } from "../registry";
import type { SetupProposal, State, StorageLocation } from "../../domain/types";
import { applyExternal, getState, mutate } from "../../store/store";
import { toast } from "../../store/ui";
import { Btn, Dialog, Segments } from "../../ui/primitives";
import { itemValues, joinOutcome, joinRows, proposalItems, settleItems, undoJoin, rowValues, applyValues, type JoinChoice, type JoinRow, type SetupDocLike } from "../../domain/setup-join";
import { canManageCompany, personalSetupOf, updatePersonalSetup } from "../../domain/onboarding";
import { companySetup } from "../../domain/workspace";
import { rememberChoice, stopWaiting } from "../../domain/einrichtung";
import { setupToDoc, applySetupDoc, type SetupDoc } from "../../graph/docs";
import { backupSetup, readBackup, readSetupDoc, sendProposal, settleProposal as settleProposalFile } from "../../graph/setup-join";
import { graphSync } from "../../graph/boot";
import { appLog, kurz } from "../../platform/applog";
import { userError } from "../../ui/errors";
import { t } from "../../i18n";
import "../../i18n/einrichtung";
import "../../i18n/einrichtung";
import "./ablage.css";

/** `proposal`: Vorschlag eines Kollegen je Punkt prüfen (Verwalter) statt beitreten */
type Request = { type: "setup-join"; anchor: string; company?: string; proposal?: string };

const live = () => {
  const sync = graphSync();
  return sync?.status().account ? sync : null;
};

/** Eigene Einrichtung, die beim Beitreten zählt: nur eine selbst angelegte (Ursprung = ich), nicht eine gefundene */
function ownSetup(s: State): SetupDoc | null {
  const origin = s.setup?.origin;
  const me = s.people.find((p) => p.id === s.me);
  if (!origin || !me) return null;
  const mine = origin.id === me.id || (!!origin.email && !!me.email && origin.email.toLowerCase() === me.email.toLowerCase());
  return mine ? setupToDoc(s) : null;
}

export default function JoinDialog({ request, onClose }: DialogProps<Request>) {
  if (request.proposal) return <ProposalDialog itemId={request.proposal} onClose={onClose} />;
  return <JoinSetup request={request} onClose={onClose} />;
}

function JoinSetup({ request, onClose }: Pick<DialogProps<Request>, "request" | "onClose">) {
  const [company, setCompany] = useState<SetupDocLike | null | undefined>(undefined);
  const [choices, setChoices] = useState<Record<string, JoinChoice>>({});
  const [error, setError] = useState<string | null>(null);
  const s = getState();
  const mine = ownSetup(s);

  useEffect(() => {
    let alive = true;
    const sync = live();
    if (!sync) return;
    readSetupDoc(sync.transport, request.anchor)
      .then((doc) => alive && setCompany(doc))
      .catch((e) => alive && setError(userError(e, "storage")));
    return () => {
      alive = false;
    };
  }, [request.anchor]);

  const name = company?.company?.name || request.company || "";
  const rows: JoinRow[] = company ? joinRows(mine, company) : [];
  const me = s.people.find((p) => p.id === s.me);
  const view = company?.setup ? ({ ...s, setup: company.setup } as unknown as State) : s;
  const mayMine = canManageCompany(me, view);
  const steward = (company?.setup as { steward?: { name?: string } } | undefined)?.steward?.name ?? "";

  const join = async () => {
    const sync = live();
    if (!sync || !company?.setup) return;
    const storage = (company.setup as { projectsStorage?: StorageLocation }).projectsStorage;
    if (!storage?.driveId) return setError(t("einr.found.none"));
    // 1. Sicherung der eigenen Einrichtung – ohne sie kein Beitritt
    let backup: string | null = null;
    if (mine) {
      try {
        backup = await backupSetup(sync.transport, mine);
      } catch (e) {
        return setError(t("stand.join.backupFailed", { error: userError(e, "storage") }));
      }
      const at = new Date().toISOString();
      mutate(t("stand.join.action"), (d) => updatePersonalSetup(d, { setupBackups: [...(personalSetupOf(d).setupBackups ?? []), { path: backup!, company: getState().company.name, at }] }), { undoable: false });
    }
    // 2. nur der Ort (schreibt nichts); der Abgleich liest die gemeinsame Einrichtung dort
    const mineValues: Record<string, unknown> = {};
    const suggested: Record<string, unknown> = {};
    const labels: string[] = [];
    for (const r of rows) {
      const c = choices[r.key] ?? "company";
      if (c === "mine" && mine) Object.assign(mineValues, rowValues(mine, r.key));
      if (c === "suggest" && mine) {
        Object.assign(suggested, rowValues(mine, r.key));
        labels.push(r.label);
      }
    }
    const rememberedBefore = personalSetupOf(getState()).joinedSetup;
    const storageBefore = companySetup(getState()).projectsStorage;
    applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: storage };
      rememberChoice(d, storage);
      stopWaiting(d);
    });
    try {
      await sync.syncNow();
      // tatsächliches Ergebnis zeigen: gilt nach dem Abgleich eine andere Einrichtung, ist man nicht beigetreten
      const outcome = joinOutcome(getState(), company);
      if (!outcome.ok) {
        // nichts halb stehen lassen: gemerkte Einrichtung und (falls der Abgleich ihn nicht ersetzt hat) Ort wie vorher
        applyExternal((d) => undoJoin(d, storage, { joined: rememberedBefore, storage: storageBefore }));
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "einrichtung", "Beitreten: nach dem Abgleich gilt eine andere Einrichtung – nicht beigetreten");
        setError(outcome.by ? t("stand.join.notJoined", { company: outcome.company, name: outcome.by }) : t("stand.join.notJoinedNone"));
        return;
      }
      // 3. eigene Werte, die bleiben sollen (nur wer die Firma verwaltet): normale Änderung, die der Abgleich zusammenführt
      const joined = getState().setup?.origin?.at === (company.setup as { origin?: { at?: string } }).origin?.at;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog(joined ? "info" : "warn", "einrichtung", `Beitreten: Einrichtung ${kurz((company.setup as { origin?: { at?: string } }).origin?.at)} ${joined ? "übernommen" : "NICHT übernommen (nach dem Abgleich gilt eine andere)"}, Hauptablage ${storage.kind}:${kurz(storage.driveId)}/${kurz(storage.itemId)}, eigene Werte ${Object.keys(mineValues).length}, Vorschläge ${labels.length}, Sicherung ${backup ? "ja" : "nein"}`);
      if (joined && Object.keys(mineValues).length) mutate(t("stand.join.action"), (d) => void applyValues(d, mineValues));
      // 4. Vorschläge an den Verwalter
      if (labels.length && me) {
        await sendProposal(sync.transport, storage, { by: { id: me.id, email: me.email, name: me.name }, at: new Date().toISOString(), values: suggested, labels }, (me.email || me.id).toLowerCase());
        toast(t("stand.proposal.sent", { count: labels.length, name: steward }));
      }
    } catch (e) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "einrichtung", `Beitreten: ${String(e)}`);
      setError(t("stand.join.failed", { error: userError(e, "storage") }));
      return;
    }
    onClose();
    toast(t("stand.join.done", { company: name }), backup ? { label: t("stand.join.restore"), run: () => void restoreSetup(backup!) } : undefined);
  };

  return (
    <Dialog
      title={t("stand.join.title", { company: name })}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!company} onClick={join} tip={mine ? t("stand.join.backupTip") : undefined}>
            {t("stand.join.action")}
          </Btn>
        </>
      }
    >
      {error && <p className="ab-warn">{error}</p>}
      {company === null && <p className="ab-warn">{t("einr.found.none")}</p>}
      {rows.length > 0 && (
        <div className="sj-rows" role="table" aria-label={t("stand.join.title", { company: name })}>
          <div className="sj-row sj-head" role="row">
            <span role="columnheader">{t("stand.join.setting")}</span>
            <span role="columnheader">{t("stand.join.mine")}</span>
            <span role="columnheader">{t("stand.join.company")}</span>
            <span role="columnheader" />
          </div>
          {rows.map((r) => (
            <div key={r.key} className="sj-row" role="row">
              <span role="cell">{r.label}</span>
              <span role="cell" className="app-muted">{r.mine}</span>
              <span role="cell" className="app-muted">{r.company}</span>
              <span role="cell">
                <Segments
                  label={r.label}
                  value={choices[r.key] ?? "company"}
                  onChange={(v) => setChoices((c) => ({ ...c, [r.key]: v }))}
                  options={[{ value: "company" as JoinChoice, label: t("stand.join.useCompany") }, mayMine ? { value: "mine" as JoinChoice, label: t("stand.join.useMine") } : { value: "suggest" as JoinChoice, label: t("stand.join.suggest"), tip: t("stand.join.suggestTip", { name: steward }) }]}
                />
              </span>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/**
 * Gesicherte Einrichtung wiederherstellen: zurück an ihren Ort; liegt dort ihre Datei nicht mehr, wird sie aus der
 * Sicherung neu geschrieben (eigene Einrichtung, gleicher Ursprung).
 */
export async function restoreSetup(path: string): Promise<void> {
  const sync = live();
  if (!sync) return;
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  const doc = await readBackup(sync.transport, path).catch(() => null);
  const storage = (doc?.setup as { projectsStorage?: StorageLocation } | undefined)?.projectsStorage;
  if (!doc?.setup || !storage) return void toast(t("stand.join.failed", { error: path }));
  applyExternal((d) => {
    d.setup = { ...companySetup(d), projectsStorage: storage };
    rememberChoice(d, storage);
  });
  await sync.syncNow();
  const origin = (doc.setup as { origin?: { at?: string } }).origin?.at;
  if (getState().setup?.origin?.at !== origin) mutate(t("stand.join.restore"), (d) => applySetupDoc(d, doc as SetupDoc));
  toast(t("stand.join.restored"));
}

/**
 * Punkte eines Vorschlags übernehmen bzw. verwerfen (Verwalter): übernommene Werte als normale Änderung der Einrichtung
 * (der Abgleich führt sie zusammen), danach die erledigten Punkte aus `vorschlaege.json` (nur, wenn die Person
 * inzwischen nicht neu vorgeschlagen hat). Ohne `keys`: alle Punkte.
 */
export async function settleProposal(proposal: SetupProposal, apply: string[], reject: string[] = []): Promise<void> {
  const storage = getState().setup?.projectsStorage;
  const values = itemValues(proposal, apply);
  if (Object.keys(values).length) mutate(t("stand.proposal.apply"), (d) => void applyValues(d, values));
  let rest: SetupProposal | null = null;
  applyExternal((d) => void (rest = settleItems(d, proposal, [...apply, ...reject])));
  const sync = live();
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  if (sync && storage) await settleProposalFile(sync.transport, storage, proposal, rest).catch(() => undefined);
  if (apply.length) toast(t("stand.proposal.applied", { name: proposal.by.name ?? proposal.by.email ?? "" }));
}

/** Alle Punkte eines Vorschlags (Banner „Übernehmen“/„Verwerfen“ bei einem einzigen Punkt) */
export const settleWhole = (proposal: SetupProposal, apply: boolean) => {
  // alle Werte, auch solche, die keinen Punkt ergeben (sonst bliebe der Vorschlag ewig stehen)
  const keys = Object.keys(proposal.values ?? {});
  return apply ? settleProposal(proposal, keys) : settleProposal(proposal, [], keys);
};

type ItemChoice = "apply" | "reject";

/** Vorschlag eines Kollegen je Punkt: Einstellung, Firma, Vorschlag, Wahl (wie beim Beitreten) */
function ProposalDialog({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const s = getState();
  const proposal = (s.graph?.proposals ?? []).find((x) => x.itemId === itemId);
  const [choices, setChoices] = useState<Record<string, ItemChoice>>({});
  const name = proposal?.by.name ?? proposal?.by.email ?? "";
  const items = proposal ? proposalItems(s, proposal) : [];
  const done = async () => {
    if (!proposal) return onClose();
    const pick = (c: ItemChoice) => items.filter((x) => (choices[x.key] ?? "apply") === c).map((x) => x.key);
    // Werte ohne eigenen Punkt (z. B. von einer neueren Fassung) sind nicht zu entscheiden: mit erledigt
    const shown = new Set(items.flatMap((x) => x.key.split(",")));
    const rest = Object.keys(proposal.values ?? {}).filter((k) => !shown.has(k));
    await settleProposal(proposal, pick("apply"), [...pick("reject"), ...rest]);
    onClose();
  };
  return (
    <Dialog
      title={t("stand.proposal.title", { name })}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!items.length} onClick={done}>
            {t("stand.proposal.done")}
          </Btn>
        </>
      }
    >
      {items.length > 0 && (
        <div className="sj-rows" role="table" aria-label={t("stand.proposal.title", { name })}>
          <div className="sj-row sj-head" role="row">
            <span role="columnheader">{t("stand.join.setting")}</span>
            <span role="columnheader">{t("stand.join.company")}</span>
            <span role="columnheader">{t("stand.proposal.proposed")}</span>
            <span role="columnheader" />
          </div>
          {items.map((r) => (
            <div key={r.key} className="sj-row" role="row">
              <span role="cell">{r.label}</span>
              <span role="cell" className="app-muted">{r.company}</span>
              <span role="cell" className="app-muted">{r.proposed}</span>
              <span role="cell">
                <Segments
                  label={r.label}
                  value={choices[r.key] ?? "apply"}
                  onChange={(v) => setChoices((c) => ({ ...c, [r.key]: v }))}
                  options={[
                    { value: "apply" as ItemChoice, label: t("stand.proposal.apply") },
                    { value: "reject" as ItemChoice, label: t("stand.proposal.reject") },
                  ]}
                />
              </span>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
