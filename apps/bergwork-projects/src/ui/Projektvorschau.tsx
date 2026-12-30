import { Fragment, type ReactNode } from "react";
import { matcher } from "../domain/fold";
import { compareTitles } from "../domain/naming";
import { t } from "../i18n";
import { useStateOf } from "../store/store";
import { useVorschau, vormerken, type VorschauZeile } from "../store/projektvorschau";
import { Loading } from "./Loading";
import { ProjectIcon, projectColor } from "./primitives";
import { Windowed } from "./windowed";

type Vorschau = NonNullable<ReturnType<typeof useVorschau>>;

export function Lesefortschritt({ v, schublade }: { v: Vorschau; schublade?: boolean }) {
  return <div className={schublade ? "mdrawer-empty" : "sidebar-empty"} role="status" aria-busy="true"><Loading inline /> {t("loading.projects", { done: v.done, total: v.total })}</div>;
}

function zeilenProps(v: Vorschau, z: VorschauZeile, oeffnen: (id: string) => void) {
  return {
    "data-vorschau": z.id,
    "aria-busy": z === v.wahl?.zeile,
    onClick: () => vormerken(z, oeffnen),
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); },
  };
}

// Bis zur Einrichtung bleibt die Verbindungsseite stehen. Die Reihenfolge des Eingangs
// hält die Zeilen beim Nachladen an Ort und Stelle.
export function VerbindungsListe({ v, oeffnen }: { v: Vorschau; oeffnen: (id: string) => void }) {
  return (
    <div className="welcome-projects">
      <div className="welcome-project-list" role="group" aria-label={t("common.projects")}>
        <Windowed count={v.zeilen.length} estimate={48} render={(i) => {
          const z = v.zeilen[i]!;
          const props = zeilenProps(v, z, oeffnen);
          return (
            <button type="button" className="welcome-project" key={z.id} {...props}>
              <ProjectIcon project={z} />
              <span className="app-ellipsis">{z.name}</span>
              <span className="app-secondary app-num">{z.number}</span>
              {props["aria-busy"] && <Loading inline />}
            </button>
          );
        }} />
      </div>
      <Lesefortschritt v={v} />
    </div>
  );
}

export function LeistenVorschau({ handy, q, oeffnen, children }: {
  handy?: boolean; q: string; oeffnen: (id: string) => void; children: ReactNode;
}) {
  const s = useStateOf((x) => [x.projects, x.graph?.account]);
  const v = useVorschau(s);
  if (!v) return children;
  const hit = matcher(q);
  const titel = compareTitles();
  const gruppen = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const gruppe = (z: VorschauZeile) => z.pin !== undefined ? t("common.pinned") : handy ? "" : z.gruppe ?? "";
  const zeilen = v.zeilen.filter((z) => !q || hit(z.name, z.number)).sort((a, b) =>
    (a.pin ?? Infinity) - (b.pin ?? Infinity) || gruppen.compare(gruppe(a), gruppe(b)) || titel(a, b));
  return <>
    <Windowed count={zeilen.length} estimate={handy ? 56 : 37} render={(i) => {
      const z = zeilen[i]!;
      const props = zeilenProps(v, z, oeffnen);
      const style = { ["--pc" as string]: `var(--tc-${projectColor(z)})` };
      const label = gruppe(z);
      return <Fragment key={z.id}>
        {label && (!i || label !== gruppe(zeilen[i - 1]!)) && <div className={handy ? "mdrawer-group-head" : "app-group-head"}>{label}</div>}
        {handy ? (
          <button type="button" className="mdrawer-project" {...props}>
            <span className="mdrawer-tile" style={style}><ProjectIcon project={z} size={20} /></span>
            <span className="mdrawer-text">
              <span className="mdrawer-name app-ellipsis">{z.name}</span>
              <span className="mdrawer-sub app-ellipsis">{z.number}</span>
            </span>
            {props["aria-busy"] && <Loading inline />}
          </button>
        ) : (
          <div className="project-row">
            <button type="button" className="project-line vorschau-knopf" style={style} {...props}>
              <span className="project-icon"><ProjectIcon project={z} size={17} /></span>
              <span className="project-name app-ellipsis">{z.name}</span>
              <span className="app-secondary app-num">{z.number}</span>
              {props["aria-busy"] && <Loading inline />}
            </button>
          </div>
        )}
      </Fragment>;
    }} />
    <Lesefortschritt v={v} schublade={handy} />
  </>;
}

export function UebersichtVorschau({ v, q, sort, handy, oeffnen }: {
  v: Vorschau; q: string; sort: { key: string; dir: number }; handy?: boolean; oeffnen: (id: string) => void;
}) {
  const hit = matcher(q);
  const titel = compareTitles();
  const nummer = new Intl.Collator(undefined, { numeric: true });
  const zeilen = v.zeilen.filter((z) => !q || hit(z.name, z.number)).sort((a, b) => {
    if (sort.key === "name") return (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * sort.dir;
    if (sort.key !== "number") return 0;
    if (!a.number.trim() !== !b.number.trim()) return a.number.trim() ? -1 : 1;
    return a.number.trim() ? nummer.compare(a.number, b.number) * sort.dir : titel(a, b);
  });
  return <Windowed count={zeilen.length} estimate={handy ? 56 : 37} tableColumns={handy ? undefined : 11} render={(i) => {
    const z = zeilen[i]!;
    const props = zeilenProps(v, z, oeffnen);
    const laden = props["aria-busy"] && <Loading inline />;
    return handy ? (
      <button key={z.id} type="button" className="pv-mrow" {...props}>
        <span className="pv-mrow-tile" style={{ ["--pc" as string]: `var(--tc-${projectColor(z)})` }}><ProjectIcon project={z} size={20} /></span>
        <span className="pv-mrow-text"><span className="pv-mrow-name app-ellipsis">{z.name}</span></span>
        {laden}<span className="pv-mrow-end app-num">{z.number}</span>
      </button>
    ) : (
      <tr key={z.id} {...props}>
        <td className="pv-col-name"><button type="button" className="pv-name vorschau-knopf"><ProjectIcon project={z} /><span className="app-ellipsis">{z.name}</span>{laden}</button></td>
        <td className="app-num app-secondary">{z.number}</td>
        <td colSpan={9} />
      </tr>
    );
  }} />;
}
