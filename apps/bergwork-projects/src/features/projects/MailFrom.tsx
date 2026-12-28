// „Neues Projekt aus Mail“: was aus der Mail übernommen wird (Name steht schon im Schritt Projekt). Kein Erklärtext,
// nur die Fakten – Absender → Rolle, Anhänge → Eingangsordner, Konversation wird zugeordnet.

import { Mail, Paperclip, UserRound } from "../../ui/icons";
import type { State } from "../../domain/types";
import type { MailProjectSeed } from "../../domain/project-from-mail";
import { Section, SetRow } from "../onboarding/fields";
import { t as tr } from "../../i18n";

export function MailFrom({ s, seed, role }: { s: State; seed: MailProjectSeed; role?: { key: string; label: string } }) {
  const party = seed.party ? seed.party.name || seed.party.email : null;
  const known = seed.contactId ? s.contacts.find((c) => c.id === seed.contactId)?.name : undefined;
  return (
    <Section title={tr("projects.fromMail")}>
      <SetRow icon={<Mail size={16} />} label={seed.name} hint={tr("projects.fromMailConversation")} />
      {party && <SetRow icon={<UserRound size={16} />} label={role ? tr("projects.fromMailRole", { name: known ?? party, role: role.label }) : tr("projects.fromMailContact", { name: known ?? party })} hint={seed.party?.email} />}
      {seed.attachments > 0 && <SetRow icon={<Paperclip size={16} />} label={tr("projects.fromMailAttachments", { count: seed.attachments })} />}
    </Section>
  );
}
