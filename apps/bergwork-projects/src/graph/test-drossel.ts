// Drossel-Sperren gelten je App-Sitzung (graph/throttle.ts, modulweit). In Tests beginnt jeder Test wie ein neuer Start:
// seit #332 halten Sperren so lange wie Microsofts Retry-After und die Dauerdrosselung zählt über 5 min – ohne
// Zurücksetzen sperrten gedrosselte Antworten eines Tests den Dienst im nächsten.
import { beforeEach } from "vitest";
import { resetThrottle } from "./throttle";

beforeEach(() => {
  resetThrottle();
});
