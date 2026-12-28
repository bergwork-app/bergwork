// Ablageziele (features/dnd/targets.tsx) für die Hülle (Projektleiste, Reiter): nicht im Startpfad, nach dem ersten
// Bild im Leerlauf vorgewärmt (App.tsx). Bis dahin nehmen Reiter und Projektleiste beim Ziehen noch nichts an; ein
// Ablegen läuft gleich, sobald sie geladen sind (#253).

type Targets = typeof import("./targets");

let mod: Targets | null = null;
let loading: Promise<Targets> | null = null;

/** Laden (einmal) */
export function loadTargets(): Promise<Targets> {
  loading ??= import("./targets").then((m) => (mod = m));
  return loading;
}

/** Schon geladen? Sonst null und Laden anstoßen */
export function targetsNow(): Targets | null {
  if (!mod) void loadTargets();
  return mod;
}

/** Mit den Ablagezielen ausführen: sofort, wenn geladen, sonst nach dem Laden */
export function withTargets(run: (m: Targets) => void): void {
  if (mod) run(mod);
  else void loadTargets().then(run);
}
