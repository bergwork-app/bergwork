// Die Marke in den berg:work-Programmen: das eigene Zeichen des Programms (Rückmeldung 27.12.2026: Projects, PDF und
// Image haben eigene Zeichen), daneben „berg:work“ in League Spartan 800 mit rotem Doppelpunkt und der Programmname. Farben
// der Schrift hell/dunkel in brand.css. Logo A ist das Zeichen der Dachmarke (Webseite) und steht in keinem Programm.
import type { ReactNode } from "react";
import "./brand.css";

export type Product = "Projects" | "PDF" | "Image";

/** Die Zeichnung auf der hellen Kachel („Tinte“, Rückmeldung 18.12.2026), wie branding/bergwork/logos/werkzeichen */
const LINES: Record<Product, ReactNode> = {
  Projects: <path d="M72 92H160M100 128H184M72 164H140" />,
  PDF: (
    <>
      <path d="M84 56H146L180 90V200H84Z" />
      <path d="M146 56V90H180" />
      <path d="M106 132H158M106 160H146" />
    </>
  ),
  Image: (
    <>
      <rect x="56" y="72" width="144" height="112" rx="12" />
      <path d="M72 166L106 130L130 154L148 138L184 168" />
      <circle cx="158" cy="106" r="10" fill="#1c1b19" stroke="none" />
    </>
  ),
};

/** Kleine Fassung für die Titelleiste: kräftigerer Rand als am App-Symbol, in hell und dunkel gleich */
export function ProductMark({ product, size = 22 }: { readonly product: Product; readonly size?: number }) {
  return (
    <svg className="bw-logo" viewBox="0 0 256 256" width={size} height={size} aria-hidden="true">
      <rect x="8" y="8" width="240" height="240" rx="52" fill="#f4f3f0" />
      <rect x="9.5" y="9.5" width="237" height="237" rx="50.5" fill="none" stroke="rgba(0,0,0,.18)" strokeWidth="3" />
      <g fill="none" stroke="#1c1b19" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round">{LINES[product]}</g>
    </svg>
  );
}

export function BergworkName({ className }: { readonly className?: string }) {
  return <strong className={className ? `bw-name ${className}` : "bw-name"}>berg<i>:</i>work</strong>;
}

/** Zeichen, „berg:work“ und Programmname auf gemeinsamer Grundlinie; die Größe des Namens setzt der Ort */
export function Brand({ product, size = 22 }: { readonly product: Product; readonly size?: number }) {
  return (
    <>
      <ProductMark product={product} size={size} />
      <span className="bw-brand-word">
        <BergworkName />
        <span className="bw-brand-product">{product}</span>
      </span>
    </>
  );
}
