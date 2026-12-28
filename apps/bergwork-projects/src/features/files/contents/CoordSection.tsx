// Abschnitt „An Koordinate“ über den Namenstreffern (#181): geratenes System sichtbar am Kopf, andere Deutungen im Menü
// daran (schreiben die Eingabe eindeutig um, contents/coords.ts). Je Datei: Name, Ort, System der Datei, Abstand.

import type { State } from "../../../domain/types";
import { rootById, rootLabel } from "../../../domain/files";
import type { CoordFound, CoordHit, CoordReading } from "../../../platform/types";
import { ChevronDown, MapPin } from "../../../ui/icons";
import { useMenu } from "../../../ui/menu";
import { FileIcon } from "../previews";
import { t } from "../../../i18n";
import "../../../i18n/suche";
import { readingLabel, systemLabel } from "./coords";

function where(s: State, hit: CoordHit): string {
  const root = rootById(s, hit.rootId);
  return [root ? rootLabel(s, root) : "", hit.rel.split("/").slice(0, -1).join(" › ")].filter(Boolean).join(" › ");
}

export function CoordSection({ s, found, onOpen, onPick }: { s: State; found: CoordFound; onOpen: (hit: CoordHit) => void; onPick: (r: CoordReading) => void }) {
  const menu = useMenu();
  const reading = found.readings[found.chosen]!;
  const others = found.readings.filter((_, i) => i !== found.chosen);
  const at = `${reading.lat.toFixed(5)}, ${reading.lon.toFixed(5)}`;
  return (
    <section className="fx-contents fx-coords" aria-label={t("suche.coords")}>
      <header className="fx-section-head">
        <MapPin size={13} aria-hidden />
        <span>{t("suche.coords")}</span>
        <button
          type="button"
          className="fx-cbadge fx-coord-system"
          data-tip={at}
          aria-haspopup={others.length ? "menu" : undefined}
          disabled={!others.length}
          onClick={(e) => menu.openBelow(e.currentTarget, others.map((o) => ({ label: t("suche.coordAs", { system: systemLabel(o.system) }), onSelect: () => onPick(o) })))}
        >
          {readingLabel(reading)}
          {others.length > 0 && <ChevronDown size={12} aria-hidden />}
        </button>
        <span className="app-muted app-num">{found.total}</span>
      </header>
      {found.hits.map((h) => (
        <div className="fx-chit" key={`${h.rootId}|${h.rel}`} data-key={`${h.rootId}|${h.rel}`}>
          <button type="button" className="fx-chit-head" onClick={() => onOpen(h)}>
            <FileIcon node={{ kind: "file", name: h.name }} size={16} />
            <span className="fx-chit-name app-ellipsis">{h.name}</span>
            <span className="fx-chit-where app-muted app-ellipsis">{where(s, h)}</span>
            <span className="fx-cbadge" data-tip={t("suche.coordPoints", { count: h.points })}>
              {h.zoneGuessed ? t("suche.coordFileZone", { system: systemLabel(h.system) }) : systemLabel(h.system)}
            </span>
            {h.distance > 0 && <span className="app-muted app-num">{t("suche.coordNear", { m: Math.round(h.distance) })}</span>}
          </button>
        </div>
      ))}
      {!found.hits.length && <div className="fx-contents-empty app-muted">{t("suche.noCoordHits")}</div>}
      {menu.element}
    </section>
  );
}
