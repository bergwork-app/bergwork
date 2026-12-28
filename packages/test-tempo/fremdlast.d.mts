export interface Anteile {
  /** Anteil der Maschine (0 bis 1), den fremde Prozesse belegt haben */
  fremd: number;
  /** Anteil der eigenen Prozessfamilie (dieser Prozess und alle Nachkommen) */
  eigen: number;
  /** der VM gestohlen, in `fremd` nicht enthalten */
  steal: number;
}
export interface Stand { zeit: number; belegt: number; gestohlen: number; eigen: number }
export function fenster(): () => Anteile | null;
export function anteile(a: Stand, b: Stand, threads?: number): Anteile;
export function belegtAus(text: string): { belegt: number; gestohlen: number };
export function prozessAus(text: string): { pid: number; eltern: number; ticks: number };
export function familienTicks(prozesse: { pid: number; eltern: number; ticks: number }[], wurzel: number): number;
