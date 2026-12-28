// Profil des aktuellen Beispielmandanten (in der Sprache seiner Beispieldaten) und Firmenname für generierte Vorschauen. Eigene Abfrage statt
// `useAppState`, damit Vorschaubilder nur neu zeichnen, wenn sich Mandant oder Firmenname ändern.

import { useMemo, useSyncExternalStore } from "react";
import { getState, onStateChange } from "../store/store";
import { demoProfile, type DemoProfile } from "./profiles";

export interface Demo {
  profile: DemoProfile;
  /** Absender im Kopf generierter Dokumente */
  company: string;
}

const subscribe = (cb: () => void) => onStateChange(() => cb());
const flavorOf = () => getState().demoFlavor ?? "standard";
const langOf = () => getState().demoLang ?? "de";
const companyOf = () => getState().company.name;

export function currentDemo(): Demo {
  return { profile: demoProfile(flavorOf(), langOf()), company: companyOf() };
}

export function useDemo(): Demo {
  const flavor = useSyncExternalStore(subscribe, flavorOf, flavorOf);
  const lang = useSyncExternalStore(subscribe, langOf, langOf);
  const company = useSyncExternalStore(subscribe, companyOf, companyOf);
  return useMemo(() => ({ profile: demoProfile(flavor, lang), company }), [flavor, lang, company]);
}
