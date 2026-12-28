// Mail schreiben nachgeladen (#264): Composer zieht Editor, Anhänge, Empfängerfelder, Signatur-Bilder … (gut 100 kB roh)
// – in der Mail-Startansicht steht er erst, wenn jemand antwortet oder eine neue Mail beginnt. Nach dem ersten Bild im
// Leerlauf vorgewärmt (MailView), damit „Antworten“ ohne Wartezeit aufgeht.
import { type ComponentProps } from "react";
import { nachladen } from "../../ui/nachladen";
import type { Composer as Real } from "./Composer";

const Lazy = nachladen("mail-schreiben", () => import("./Composer").then((m) => ({ default: m.Composer })));
export const loadComposer = Lazy.laden;

export function Composer(props: ComponentProps<typeof Real>) {
  return (
    <Lazy {...props} />
  );
}
