// Rundgang (überspringbar, später unter Konto › Rundgang): kurze Kapitel mit echten Clips aus der App, Texte mit
// den Werten des Unternehmens (Status, Vorlagen, Nummer) und dem Weg, wo man es ändert. Fortschritt im Zustand.

import { useEffect } from "react";
import { Check, ChevronLeft, ChevronRight, GraduationCap } from "../../../ui/icons";
import type { DialogProps } from "../../registry";
import { mutate, useAppState } from "../../../store/store";
import { toast } from "../../../store/ui";
import { companyFacts, ensureTourRecord, finishTour, firstRunOf, openTourChapter, skipTour, tourChapters } from "../../../domain/firstrun";
import { Btn, Dialog, useMobile } from "../../../ui/primitives";
import { TourMedia } from "./shared";
import { where } from "./where";
import { t } from "../../../i18n";
import { kbd } from "../../../i18n/keys";
import type { State } from "../../../domain/types";
import "./firstrun.css";

type Key = Parameters<typeof t>[0];

export function chapterText(s: State, id: string): { title: string; text: string; change?: string } {
  const f = companyFacts(s);
  const key = kbd("Mod K");
  const title = t(`tour.${id}.title` as Key, { key } as never);
  switch (id) {
    case "projects":
      return { title, text: t("tour.projects.text"), change: where("modules") };
    case "intake":
      return { title, text: t("tour.intake.text"), change: where("mine") };
    case "work":
      return { title, text: t("tour.work.text", { statuses: f.statuses.join(" → ") }), change: where("newProjects") };
    case "drag":
      return { title, text: t("tour.drag.text") };
    case "commands":
      return { title, text: t("tour.commands.text", { key }) };
    case "sharedMail":
      return { title, text: t("tour.sharedMail.text"), change: where("work") };
    case "time":
      return { title, text: t("tour.time.text"), change: where("mine") };
    default:
      return { title, text: t("tour.templates.text", { templates: f.templates.map((x) => (x.variables.length ? `${x.name} (${x.variables.slice(0, 3).join(", ")})` : x.name)).join(", ") || t("tour.templatesNone"), number: f.nextNumber || "—" }), change: where("templates") };
  }
}

export default function TourDialog({ request, onClose }: DialogProps<{ type: "tour"; chapter?: string }>) {
  const s = useAppState();
  const mobile = useMobile();
  const chapters = tourChapters(s);
  const fr = firstRunOf(s);
  const current = chapters.find((c) => c.id === (fr?.tour?.chapter ?? request.chapter)) ?? chapters[0]!;
  const index = chapters.indexOf(current);
  const last = index === chapters.length - 1;
  const seen = new Set(fr?.tour?.seen ?? []);
  const go = (id: string) => mutate(t("tour.title"), (d) => openTourChapter(d, id), { undoable: false });

  // erstes Kapitel als gesehen merken; Kapitel aus der Anfrage (Hilfe › Rundgang) öffnen – ohne Onboarding-Durchlauf
  // (Beispieldaten, ältere Stände) legt das erst den Eintrag für den Fortschritt an
  useEffect(() => {
    if (!fr) mutate(t("tour.title"), (d) => ensureTourRecord(d), { undoable: false });
    if (fr?.tour?.chapter !== current.id) go(current.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      if (e.key === "ArrowRight" && !last) go(chapters[index + 1]!.id);
      if (e.key === "ArrowLeft" && index > 0) go(chapters[index - 1]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const close = (how: "done" | "skip" | "close") => {
    if (how === "done") mutate(t("tour.done"), (d) => finishTour(d), { undoable: false });
    if (how === "skip") {
      mutate(t("firstRun.skip"), (d) => skipTour(d), { undoable: false });
      toast(t("tour.laterToast"));
    }
    onClose();
  };
  const c = chapterText(s, current.id);

  return (
    <Dialog
      title={t("tour.title")}
      icon={<GraduationCap size={18} />}
      onClose={() => close("close")}
      width={940}
      className="tour-dialog"
      footer={
        <>
          <Btn variant="ghost" onClick={() => close("skip")}>
            {t("firstRun.skip")}
          </Btn>
          <span className="app-spacer" />
          <span className="tour-count">{t("tour.of", { n: index + 1, count: chapters.length })}</span>
          <Btn variant="ghost" icon={<ChevronLeft size={15} />} disabled={index === 0} onClick={() => go(chapters[index - 1]!.id)}>
            {t("common.back")}
          </Btn>
          {last ? (
            <Btn variant="primary" icon={<Check size={15} />} onClick={() => close("done")}>
              {t("firstRun.finish")}
            </Btn>
          ) : (
            <Btn variant="primary" className="fr-next" onClick={() => go(chapters[index + 1]!.id)}>
              {t("common.next")}
              <ChevronRight size={15} />
            </Btn>
          )}
        </>
      }
    >
      <div className="tour-layout">
        {!mobile && (
          <ol className="tour-nav">
            {chapters.map((ch, i) => {
              const ct = chapterText(s, ch.id);
              return (
                <li key={ch.id}>
                  <button type="button" className={`tour-nav-btn${ch.id === current.id ? " is-on" : ""}`} aria-current={ch.id === current.id ? "step" : undefined} onClick={() => go(ch.id)}>
                    <span className={`tour-dot${seen.has(ch.id) && ch.id !== current.id ? " is-seen" : ""}`}>{seen.has(ch.id) && ch.id !== current.id ? <Check size={11} strokeWidth={2.5} /> : i + 1}</span>
                    <span className="app-ellipsis">{ct.title}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        <div className="tour-body" key={current.id}>
          <TourMedia id={current.id} label={c.title} className="tour-media" />
          {mobile && (
            <span className="tour-dots" aria-hidden>
              {chapters.map((ch) => (
                <span key={ch.id} className={ch.id === current.id ? "is-on" : seen.has(ch.id) ? "is-seen" : ""} />
              ))}
            </span>
          )}
          <h2 className="tour-title">{c.title}</h2>
          <p className="tour-text">{c.text}</p>
          {c.change && <p className="tour-change">{t("tour.change", { where: c.change })}</p>}
        </div>
      </div>
    </Dialog>
  );
}
