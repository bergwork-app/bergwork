// „Für Firmen“ (Titelleiste ab 1300 px, Kontomenü, „Über berg:work Projects“): das gemeinsame Fenster der Designbasis
// (packages/ui-bergwork/schliff/enterprise) mit Version und System dieser App; Mail und Links über den Opener der App.

import type { DialogProps } from "../registry";
import { EnterpriseDialog as Window } from "@bergwork/schliff/enterprise/Enterprise";
import { useUpdateState } from "../../platform/update-state";
import { openAppLink } from "../../platform/external-link";
import { isNative } from "../../platform";
import { useLang } from "../../i18n";

const system = (): string => {
  const agent = navigator.userAgent;
  const os = /Android/.test(agent) ? "Android" : /Windows/.test(agent) ? "Windows" : /Mac OS X|Macintosh/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
  return isNative ? os : os ? `Web, ${os}` : "Web";
};

export default function EnterpriseDialog({ onClose }: DialogProps<{ type: "enterprise" }>) {
  const lang = useLang();
  const u = useUpdateState();
  return (
    <Window locale={lang} request={{ product: "Projects", version: u.currentVersion || undefined, platform: system() }} onClose={onClose}
      openUrl={(url) => { if (!openAppLink(url)) throw new Error("not opened"); }} />
  );
}
