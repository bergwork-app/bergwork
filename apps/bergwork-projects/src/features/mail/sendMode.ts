// Schalter „Mails mit Formatierung und Bildern senden“ (Projects-Hauptthread 27.11.2026): je Gerät, Standard an. Aus = Versand wie
// 0.1.41 (graph/exec.ts `plainMail`) – Rückweg ohne Update, falls die Probe am echten Postfach etwas zeigt.

import { deviceValue, setDeviceValue } from "../../ui/remember";

const KEY = "mail:richSend";

export const richSendHere = (): boolean => deviceValue(KEY, true);
export const plainMailHere = (): boolean => !richSendHere();
export const setRichSendHere = (on: boolean) => setDeviceValue(KEY, on);
