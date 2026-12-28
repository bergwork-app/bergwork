// Anhänge, mit denen man etwas tun kann (Rückmeldung 20.11.: in der Mailvorschau fehlen Termine, Teams-Links und
// Kontakte): .ics → Termin zeigen und „In Kalender übernehmen“, .vcf → Kontakt zeigen und „Als Kontakt speichern“.
// Beides läuft über den Zustand – im echten Modus legt der Abgleich Termin bzw. Kontakt in Outlook an.

import { useEffect, useState } from "react";
import { CalendarDays, CalendarPlus, Contact2, MapPin, UserPlus } from "../../ui/icons";
import type { Contact, FileContent } from "../../domain/types";
import { getBlob } from "../../domain/blobs";
import { parseIcs, type IcsEvent } from "../../domain/ics";
import { parseVCards, importVCards } from "../../domain/vcard";
import type { ContactPatch } from "../../domain/contacts";
import { addEvent } from "../../domain/calendar";
import { teamsJoinUrl } from "../../domain/mail-html";
import { fmtEventRange } from "../../domain/dates";
import { getState, mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Btn, Dialog, Empty } from "../../ui/primitives";
import { TeamsJoinButton } from "../m365/OpenIn";
import { t } from "../../i18n";

/** Text eines Anhangs (Blob aus IndexedDB oder Text); undefined = lädt, null = kein Inhalt */
function useText(content: FileContent | undefined): string | null | undefined {
  const [text, setText] = useState<string | null | undefined>(content?.type === "text" ? content.text : undefined);
  useEffect(() => {
    if (content?.type === "text") return setText(content.text);
    if (content?.type !== "blob") return setText(null);
    let live = true;
    void Promise.all([getBlob(content.key), import("../../domain/text-encoding")]).then(async ([b, { blobText }]) => live && setText(b ? await blobText(b) : null));
    return () => void (live = false);
  }, [content]);
  return text;
}

// ---------------------------------------------------------------- .ics

/** Schon im eigenen Kalender? Gleicher Titel und Beginn (Outlook-Einladungen kommen sonst doppelt) */
export function icsInCalendar(e: IcsEvent, me = getState().me) {
  const s = getState();
  return s.events.find((x) => x.ownerId === me && x.title.trim() === e.title.trim() && new Date(x.start).getTime() === new Date(e.start).getTime());
}

export function addIcsToCalendar(e: IcsEvent): string {
  let id = "";
  mutate(t("mailview.added"), (d) => {
    id = addEvent(d, {
      title: e.title,
      start: e.start,
      end: e.end,
      allDay: e.allDay || undefined,
      location: e.location,
      description: e.description,
      response: "accepted",
    });
  });
  toast(t("mailview.added"), { label: t("common.showInCalendar"), run: () => navigate({ scope: "personal", projectId: null, tab: "calendar", item: id }) });
  return id;
}

export function IcsCard({ content }: { content: FileContent | undefined }) {
  const text = useText(content);
  const [, rerender] = useState(0);
  if (text === undefined) return <div className="ml-preview-empty" />;
  const events = text ? parseIcs(text) : [];
  if (!events.length) return <Empty icon={<CalendarDays size={22} />}>{t("mailview.icsEmpty")}</Empty>;
  return (
    <div className="ml-card-list" aria-label={t("mailview.icsTitle")}>
      {events.map((e, i) => {
        const existing = icsInCalendar(e);
        const join = teamsJoinUrl(e.description, e.location);
        return (
          <section key={e.uid ?? i} className="ml-invite">
            <div className="ml-invite-head">
              <span className="ml-invite-icon">
                <CalendarDays size={18} />
              </span>
              <div className="ml-invite-what">
                <strong className="app-ellipsis">{e.title || t("common.noSubject")}</strong>
                <span className="app-muted app-num">
                  {fmtEventRange(e.start, e.end, e.allDay)}
                </span>
                {e.location && (
                  <span className="app-muted ml-invite-loc">
                    <MapPin size={12} aria-hidden /> {e.location}
                  </span>
                )}
                {e.organizer && <span className="app-muted app-ellipsis">{e.organizer.name || e.organizer.email}</span>}
              </div>
            </div>
            {e.recurring && <p className="ml-invite-note app-muted">{t("mailview.icsRecurring")}</p>}
            {e.cancelled && <p className="ml-invite-note">{t("mailview.icsCancelled")}</p>}
            <div className="ml-invite-actions">
              {existing ? (
                <>
                  <span className="app-muted">{t("mailview.inCalendar")}</span>
                  <span className="app-spacer" />
                  <Btn variant="ghost" icon={<CalendarDays size={15} />} onClick={() => navigate({ scope: "personal", projectId: null, tab: "calendar", item: existing.id })}>
                    {t("common.showInCalendar")}
                  </Btn>
                </>
              ) : (
                <>
                  <span className="app-spacer" />
                  {!e.cancelled && (
                    <Btn variant="primary" icon={<CalendarPlus size={15} />} onClick={() => (addIcsToCalendar(e), rerender((n) => n + 1))}>
                      {t("mailview.addToCalendar")}
                    </Btn>
                  )}
                </>
              )}
              {join && !e.cancelled && <TeamsJoinButton url={join} label={t("mailview.teamsJoin")} />}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- .vcf

/** Vorhandener Kontakt mit gleicher E-Mail-Adresse */
export function vcfExisting(card: ContactPatch): Contact | undefined {
  const mails = (card.emails ?? []).map((e) => e.toLowerCase());
  if (!mails.length) return undefined;
  return getState().contacts.find((c) => c.emails.some((e) => mails.includes(e.toLowerCase())));
}

export function saveVCard(text: string): { created: string[]; updated: string[] } {
  let r = { created: [] as string[], updated: [] as string[] };
  mutate(t("mailview.contactSaved"), (d) => {
    r = importVCards(d, text, { ownerId: d.me });
  });
  const first = r.created[0] ?? r.updated[0];
  toast(r.created.length ? t("mailview.contactSaved") : t("mailview.contactUpdated"), first ? { label: t("mailview.showContact"), run: () => navigate({ scope: "personal", projectId: null, tab: "contacts", item: first }) } : undefined);
  return r;
}

export function VcfCard({ content }: { content: FileContent | undefined }) {
  const text = useText(content);
  const [, rerender] = useState(0);
  if (text === undefined) return <div className="ml-preview-empty" />;
  const cards = text ? parseVCards(text) : [];
  if (!cards.length) return <Empty icon={<Contact2 size={22} />}>{t("mailview.vcfEmpty")}</Empty>;
  return (
    <div className="ml-card-list" aria-label={t("mailview.vcfTitle")}>
      {cards.map((c, i) => {
        const existing = vcfExisting(c);
        const complete = existing && (c.emails ?? []).every((e) => existing.emails.map((x) => x.toLowerCase()).includes(e.toLowerCase())) && (c.phones ?? []).every((p) => existing.phones.includes(p));
        return (
          <section key={i} className="ml-invite ml-vcard">
            <div className="ml-invite-head">
              <span className="ml-invite-icon">
                <Contact2 size={18} />
              </span>
              <div className="ml-invite-what">
                <strong className="app-ellipsis">{c.name}</strong>
                {(c.jobTitle || c.organization) && <span className="app-muted app-ellipsis">{[c.jobTitle, c.organization].filter(Boolean).join(" · ")}</span>}
                {(c.emails ?? []).map((e) => (
                  <span key={e} className="app-ellipsis">
                    {e}
                  </span>
                ))}
                {(c.phones ?? []).map((p) => (
                  <span key={p} className="app-num">
                    {p}
                  </span>
                ))}
                {c.address && <span className="app-muted">{c.address}</span>}
              </div>
            </div>
            <div className="ml-invite-actions">
              {existing && <span className="app-muted">{t("mailview.contactExists")}</span>}
              <span className="app-spacer" />
              {existing && (
                <Btn variant="ghost" icon={<Contact2 size={15} />} onClick={() => navigate({ scope: "personal", projectId: null, tab: "contacts", item: existing.id })}>
                  {t("mailview.showContact")}
                </Btn>
              )}
              {!complete && (
                <Btn variant={existing ? "default" : "primary"} icon={<UserPlus size={15} />} onClick={() => (saveVCard(cardText(text ?? "", i)), rerender((n) => n + 1))}>
                  {existing ? t("mailview.updateContact") : t("mailview.saveContact")}
                </Btn>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** n-te Karte einer .vcf-Datei als eigener Text (nur diesen Kontakt speichern) */
function cardText(text: string, index: number): string {
  const all = text.replace(/\r\n|\r/g, "\n").match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) ?? [];
  return all[index] ?? text;
}

/**
 * Termin (.ics, webcal:) bzw. Kontaktkarte (.vcf), mit der Windows berg:work als Standard-App aufgerufen hat (#248,
 * features/shell/shell.ts): dieselben Karten wie an Mailanhängen. Hier (nicht in einer eigenen Datei), damit kein
 * weiterer Chunk entsteht (scripts/bundle-budget.mjs).
 */
export function ShellFileDialog({ request, onClose }: { request: { kind: "ics" | "vcf"; name: string; text: string }; onClose: () => void }) {
  const content = { type: "text" as const, text: request.text };
  return (
    <Dialog title={request.name} onClose={onClose} width={520} footer={<Btn onClick={onClose}>{t("common.close")}</Btn>}>
      {request.kind === "ics" ? <IcsCard content={content} /> : <VcfCard content={content} />}
    </Dialog>
  );
}
