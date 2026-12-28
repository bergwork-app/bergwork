import '@bergwork/ui/styles.css';
// Schliff, die Gestaltung von berg:work Projects (Etappe d der UI-Core); setzt html[data-look] vor dem ersten Bild.
import '@bergwork/ui/schliff/look.css';
// Tinte (Studie 8, Rückmeldung 18.12.2026): einfarbig, Tinte + Strich statt Hinterlegung, Titelleiste 48 px; dazu die OpenMoji.
import '@bergwork/ui/schliff/tinte.css';
import '@bergwork/ui/emoji/openmoji.css';
import './bergwork-pdf.css';
import { renderShell } from './shell';

renderShell(document.getElementById('root')!);
