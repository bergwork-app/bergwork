// Onboarding-Ebene über der App (nachgeladen, nur wenn es einen Onboarding-Durchlauf gibt): Einrichtung im Vollbild,
// danach das Angebot „Kurzer Rundgang?“ und einmalige Kontext-Tipps an Ort und Stelle (abschaltbar).

import { useEffect, useLayoutEffect, useState } from "react";
import { GraduationCap, Lightbulb, X } from "../../../ui/icons";
import { mutate, useAppState } from "../../../store/store";
import { useNavPlace } from "../../../store/nav";
import { toast, useUIValue } from "../../../store/ui";
import { markTipSeen, needsFirstRun, pendingTips, setTipsOff, skipTour, tourChapters, tourOffered, type TipDef } from "../../../domain/firstrun";
import { Btn, IconBtn, useMobile } from "../../../ui/primitives";
import { notifyAny } from "../../../domain/notify";
import FirstRun from "./FirstRun";
import { openTour } from "./shared";
import { useConnectReminder } from "./Connect";
import { EinrichtungBanner } from "../Einrichtung";
import { t } from "../../../i18n";
import "./firstrun.css";
import { CONTROL_SELECTOR, SURFACE_SELECTOR, tipPlace, type TipSpot } from "./tipPlace";

// Ein Chunk für das ganze Onboarding (Willkommen, Einrichtung, Rundgang, Freischalten): App und Dialog-Registry laden
// es über dieses Modul – sonst entstünden je Teil eigene Chunks, deren Namen alle in der Nachladetabelle des
// Startpfads stehen (Bundle-Budget, docs/PERFORMANCE.md)
export { default as SignIn } from "../../../shell/SignIn";
export { default as TourDialog } from "./TourDialog";
export { default as FullAccessDialog } from "./FullAccessDialog";
export { default as ItInfoDialog } from "./ItInfoDialog";
export { default as AccountSwitchDialog } from "../AccountSwitchDialog";
export { SignOutDialog, AccountRestoreDialog } from "../AnmeldungDialogs";

export default function OnboardingLayer() {
  const s = useAppState();
  // Systembenachrichtigungen (im Onboarding bzw. Meine Einstellungen gewählt) – Beobachter nur bei Bedarf
  const notify = notifyAny(s);
  useEffect(() => {
    if (notify) void import("./notifyWatch").then((m) => m.startNotify());
  }, [notify]);
  // Anleitung an die IT verschickt, noch nicht verbunden (lokal, Beispieldaten): Schritt beim nächsten Start wieder zeigen
  useConnectReminder();
  if (needsFirstRun(s)) return <FirstRun />;
  return (
    <>
      {tourOffered(s) && <TourOffer count={tourChapters(s).length} />}
      <TipHost />
      {/* Beitreten/Übernehmen/Warten + neue Ordner automatisch übernehmen (ABLAUF.md) */}
      {!tourOffered(s) && <EinrichtungBanner />}
    </>
  );
}

function TourOffer({ count }: { count: number }) {
  const dialog = useUIValue("dialog");
  if (dialog) return null;
  return (
    <div className="tour-offer" role="complementary" aria-label={t("tour.offerTitle")}>
      <span className="tour-offer-icon">
        <GraduationCap size={18} />
      </span>
      <span className="tour-offer-text">
        <strong>{t("tour.offerTitle")}</strong>
        <span>{t("tour.offerText", { count, minutes: Math.max(1, Math.round(count * 0.4)) })}</span>
      </span>
      <span className="tour-offer-actions">
        <Btn
          variant="ghost"
          onClick={() => {
            mutate(t("tour.later"), (d) => skipTour(d), { undoable: false });
            toast(t("tour.laterToast"));
          }}
        >
          {t("tour.later")}
        </Btn>
        <Btn variant="primary" onClick={() => openTour()}>
          {t("tour.watch")}
        </Btn>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- Kontext-Tipps

function TipHost() {
  const s = useAppState();
  const place = useNavPlace();
  const dialog = useUIValue("dialog");
  const palette = useUIValue("palette");
  const mobile = useMobile();
  const scope = place.projectId ? "project" : place.scope;
  const tips = pendingTips(s, { tab: place.tab, scope });
  const [shown, setShown] = useState<{ tip: TipDef; rect: DOMRect } | null>(null);
  // Tipps ohne freien Platz warten (#255) – nach einer Weile wieder versuchen (Leiste zu, Fenster größer …)
  const [waiting, setWaiting] = useState<string[]>([]);
  const key = tips.map((x) => x.id).join();

  // erst nach kurzer Ruhe zeigen (nicht bei jedem Reiterwechsel aufblitzen), nur wenn der Anker sichtbar ist
  useEffect(() => {
    setShown(null);
    if (!tips.length || dialog || palette) return;
    const timer = setTimeout(() => {
      for (const tip of tips) {
        if (waiting.includes(tip.id)) continue;
        const el = document.querySelector(tip.anchor);
        const rect = el?.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight) return setShown({ tip, rect });
      }
    }, 1200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, place.tab, place.scope, place.projectId, dialog, palette, mobile, waiting]);
  useEffect(() => {
    if (!waiting.length) return;
    const timer = setTimeout(() => setWaiting([]), 8000);
    return () => clearTimeout(timer);
  }, [waiting]);
  // neue Ansicht: wartende Tipps dürfen gleich wieder versuchen
  useEffect(() => setWaiting([]), [place.tab, place.scope, place.projectId]);

  // wartende Tipps (kein Platz ohne zu verdecken) als unsichtbare Marke: Diagnose und Tests sehen den Zustand, ohne auf
  // die Uhr zu warten (tests/tipps-verdecken.spec.ts)
  const marker = waiting.length > 0 && <span hidden data-tips-waiting={waiting.join(" ")} />;
  if (!shown || dialog || palette) return marker || null;
  return (
    <>
      {marker}
      <Tip
        key={shown.tip.id}
        tip={shown.tip}
        rect={shown.rect}
        onNoRoom={() => setWaiting((w) => [...w, shown.tip.id])}
        onDone={(off) => mutate(off ? t("tips.off") : t("tips.got"), (d) => (off ? setTipsOff(d, true) : markTipSeen(d, shown.tip.id)), { undoable: false })}
      />
    </>
  );
}

function Tip({ tip, rect, onDone, onNoRoom }: { tip: TipDef; rect: DOMRect; onDone: (off: boolean) => void; onNoRoom: () => void }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<TipSpot | null>(null);
  // Platz wählen (erst ausmessen, unsichtbar) und neu wählen, wenn sich die Ansicht ändert (Leiste klappt auf, Knöpfe
  // kommen nach, Fenstergröße): nie über einem bedienbaren Element – sonst warten
  useLayoutEffect(() => {
    if (!box) return;
    const anchor = document.querySelector(tip.anchor);
    const place = () => {
      const r = anchor?.isConnected ? anchor.getBoundingClientRect() : rect;
      const spot = tipPlace(r, { w: box.offsetWidth, h: box.offsetHeight }, { w: innerWidth, h: innerHeight }, controlRects(box));
      if (!spot) return onNoRoom();
      setPos((p) => (p && p.left === spot.left && p.top === spot.top && p.side === spot.side && p.arrow === spot.arrow ? p : spot));
      // abseits ohne Pfeil: der Anker selbst zeigt, worum es geht
      anchor?.classList.toggle("tip-anchor", spot.arrow === null);
    };
    place();
    let timer = 0;
    const later = () => {
      clearTimeout(timer);
      timer = window.setTimeout(place, 200);
    };
    // eigene Änderungen (Karte, Hervorhebung des Ankers) lösen nichts aus
    const mo = new MutationObserver((list) => !list.every((m) => box.contains(m.target) || (m.target === anchor && m.attributeName === "class")) && later());
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-expanded"] });
    window.addEventListener("resize", later);
    return () => {
      clearTimeout(timer);
      mo.disconnect();
      window.removeEventListener("resize", later);
      anchor?.classList.remove("tip-anchor");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, rect, tip.anchor]);
  return (
    <div
      ref={setBox}
      className={`tip-card is-${pos?.side ?? "below"}${pos && pos.arrow === null ? " is-detached" : ""}`}
      role="dialog"
      aria-label={t("tips.got")}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : "hidden", ["--tip-arrow" as string]: pos?.arrow != null ? `${Math.round(pos.arrow)}px` : undefined }}
    >
      <span className="tip-icon">
        <Lightbulb size={15} />
      </span>
      <p>{t(`tips.${tip.id}` as "tips.intakeCount")}</p>
      <IconBtn className="tip-close" label={t("common.close")} icon={<X size={14} />} onClick={() => onDone(false)} />
      <span className="tip-actions">
        <button type="button" className="fr-link" onClick={() => onDone(true)}>
          {t("tips.off")}
        </button>
        <Btn variant="primary" onClick={() => onDone(false)}>
          {t("tips.got")}
        </Btn>
      </span>
    </div>
  );
}

/**
 * Bedienbare Elemente der Ansicht, die ein Tipp nie verdecken darf (#255; vorher nur die obere Leiste): sichtbar, im
 * Fenster, nicht im Tipp selbst, keine reine Listenfläche (tipPlace.ts SURFACE_SELECTOR)
 */
function controlRects(own: HTMLElement): DOMRect[] {
  const out: DOMRect[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)) {
    if (own.contains(el) || el.matches(SURFACE_SELECTOR)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    out.push(r);
  }
  return out;
}
