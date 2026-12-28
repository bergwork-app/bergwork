// Beispieldaten der Darstellung „Verlauf“ (`?seed=verlauf`, docs/MAIL-VERLAUF.md Abschnitt 16): die Daten des
// Standardbüros plus Threads, wie sie echte Postfächer zeigen – Outlook-Antworten (Kopfblock Von/Gesendet/An/Betreff,
// `divRplyFwdMsg`), Gmail-Zitate, eine iPhone-Weiterleitung, „>“-Zitate, Signaturen und ein Rechtshinweis, Zwischenmails
// (Florians Beispiel), Hops über References, eine Gruppenmail mit „Allen antworten“ und „Nur an mich“, ein langer Thread,
// eine Termin-Einladung und eine Lesebestätigung. Alle Namen und Adressen sind erfunden (Domains *.example).
// Zweisprachig wie die übrigen Beispieldaten: Texte deutsch bzw. englisch, Namen und Orte bleiben (deutsches Büro).
// Eigene Variante, damit die übrigen Demo-Ansichten und die Bild-Baseline der klassischen Darstellung gleich bleiben.

import type { Address, Attachment, FileContent, ID, MailMessage, State } from "../domain/types";
import { at, pastBase, workday } from "../domain/dates";
import { folderId } from "../domain/mail";
import type { Lang } from "../i18n";

type Stil = "outlook" | "outlook-neu" | "gmail" | "apple" | "gt" | "text";

interface Spec {
  id: ID;
  conv: ID;
  box: ID;
  from: Address;
  to: Address[];
  cc?: Address[];
  bcc?: Address[];
  subject: string;
  /** eigener Text (Absätze durch Leerzeilen) */
  text: string;
  sig?: string;
  hinweis?: string;
  date: string;
  /** zitiert bzw. weitergeleitet: Nachricht (auch eine, die nicht im Postfach liegt) */
  zitat?: Built;
  fwd?: boolean;
  stil: Stil;
  read?: boolean;
  done?: boolean;
  attachments?: Attachment[];
  refs?: string[];
  inReplyTo?: ID;
  /** nur als Zitat bekannt (Zwischenmail) – kommt nicht ins Postfach */
  nurZitat?: boolean;
  folder?: ID;
}

interface Built {
  spec: Spec;
  html: string;
  text: string;
  imid: string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const who = (a: Address) => `${a.name} <${a.email}>`;
const whoHtml = (a: Address) => `${esc(a.name)} &lt;<a href="mailto:${esc(a.email)}">${esc(a.email)}</a>&gt;`;
const paras = (text: string) => text.trim().split(/\n{2,}/);

export function withVerlaufDemo(s: State, lang: Lang): State {
  const en = lang === "en";
  const T = (de: string, eng: string) => (en ? eng : de);
  const { W, atDay } = (() => {
    const base = pastBase();
    return { W: (o: number) => workday(o, base), atDay: (d: number, time: string) => at(d, time, base) };
  })();
  const D = s.company.domain;
  const me = s.people.find((p) => p.id === s.me)!;
  const ME: Address = { name: me.name, email: me.email };
  const P = (id: ID): Address => {
    const p = s.people.find((x) => x.id === id)!;
    return { name: p.name, email: p.email };
  };
  const C = (id: ID): Address => {
    const c = s.contacts.find((x) => x.id === id)!;
    return { name: c.name, email: c.emails[0]! };
  };
  const contact = (id: ID, name: string, organization: string, email: string, jobTitle: string) => {
    if (!s.contacts.some((c) => c.id === id)) s.contacts.push({ id, name, organization, emails: [email], phones: [], status: "confirmed", projectIds: [], source: "manual", createdAt: atDay(-60, "09:00"), jobTitle });
    return C(id);
  };
  const RUF = contact("c-v-ruf", "Jonas Ruf", "Statikbüro Ruf", "j.ruf@statik-ruf.example", T("Tragwerksplanung", "Structural engineer"));
  const WOLF = { name: "Notariat Dr. Wolf", email: "kanzlei@notar-wolf.example" };
  const BUCH = { name: T("Buchhaltung Wohnbau Seeblick", "Accounts Wohnbau Seeblick"), email: "buchhaltung@wohnbau-seeblick.example" };
  const MAIER = C("c-maier");
  const LENZ = C("c-lenz");
  const SAUTER = C("c-sauter");
  const FELD = C("c-feld");
  const HUBER = C("c-huber");
  const SOMMER = C("c-sommer");
  const VOGT = C("c-vogt");
  const AMT = C("c-amt");
  const JANA = P("u-jana");
  const LUKAS = P("u-lukas");
  const MIRA = P("u-mira");
  const A = "mb-alex";
  // Die Anfrage der Standarddaten zur Halle wird hier zum ganzen Thread (sonst stünde sie doppelt in der Liste)
  s.mails = s.mails.filter((m) => m.conversationId !== "conv-maier-anfrage");

  // ------------------------------------------------------------ Kopfzeilen wie die Programme sie schreiben

  const date = (iso: string) => new Date(iso);
  const outlookDate = (iso: string) =>
    en
      ? new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date(iso)).replace(" at ", " ")
      : `${new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date(iso))} ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(date(iso))}`;
  const gmailDate = (iso: string) =>
    en
      ? `${new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(date(iso))} at ${new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(date(iso))}`
      : `${new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(date(iso))} um ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(date(iso))} Uhr`;
  const appleDate = (iso: string) =>
    en
      ? `${new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" }).format(date(iso))} at ${new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(date(iso))} CET`
      : `${new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long", year: "numeric" }).format(date(iso))} um ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date(iso))} MEZ`;
  const shortDate = (iso: string) =>
    en ? `${new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date(iso))} ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(date(iso))}` : `${new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date(iso))} um ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(date(iso))}`;

  const L = en ? { from: "From", sent: "Sent", to: "To", cc: "Cc", subject: "Subject", date: "Date" } : { from: "Von", sent: "Gesendet", to: "An", cc: "Cc", subject: "Betreff", date: "Datum" };

  /** Outlook-Kopfblock (Desktop: Trennlinie E1E1E1, neues Outlook/OWA: divRplyFwdMsg) */
  const outlookHead = (q: Spec, neu: boolean) => {
    const lines = [
      `<b>${L.from}:</b> ${whoHtml(q.from)}`,
      `<b>${L.sent}:</b> ${esc(outlookDate(q.date))}`,
      `<b>${L.to}:</b> ${q.to.map(whoHtml).join("; ")}`,
      ...(q.cc?.length ? [`<b>${L.cc}:</b> ${q.cc.map(whoHtml).join("; ")}`] : []),
      `<b>${L.subject}:</b> ${esc(q.subject)}`,
    ].join("<br>\n");
    return neu
      ? `<hr style="display:inline-block;width:98%" tabindex="-1">\n<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000">${lines}</font>\n<div>&nbsp;</div>\n</div>`
      : `<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm">\n<p class="MsoNormal">${lines}</p>\n</div>\n<p class="MsoNormal">&nbsp;</p>`;
  };
  const outlookHeadText = (q: Spec) =>
    [`${L.from}: ${who(q.from)}`, `${L.sent}: ${outlookDate(q.date)}`, `${L.to}: ${q.to.map(who).join("; ")}`, ...(q.cc?.length ? [`${L.cc}: ${q.cc.map(who).join("; ")}`] : []), `${L.subject}: ${q.subject}`].join("\n");

  const ownHtml = (sp: Spec, stil: Stil) => {
    const p = (t: string) => (stil === "outlook" ? `<p class="MsoNormal">${esc(t).replace(/\n/g, "<br>\n")}</p>\n<p class="MsoNormal">&nbsp;</p>` : `<div>${esc(t).replace(/\n/g, "<br>\n")}</div>\n<div><br></div>`);
    let out = paras(sp.text).map(p).join("\n");
    if (sp.sig) out += stil === "gmail" ? `\n<div><br></div>-- <br>\n<div dir="ltr" class="gmail_signature">${esc(sp.sig).replace(/\n/g, "<br>")}</div>` : `\n<div id="Signature"><p class="MsoNormal" style="color:#595959">${esc(sp.sig).replace(/\n/g, "<br>\n")}</p></div>`;
    if (sp.hinweis) out += `\n<p class="MsoNormal" style="font-size:8.0pt;color:#7F7F7F">${esc(sp.hinweis)}</p>`;
    return out;
  };
  const ownText = (sp: Spec) => `${sp.text.trim()}${sp.sig ? `\n\n${sp.stil === "gmail" ? "-- \n" : ""}${sp.sig}` : ""}${sp.hinweis ? `\n\n${sp.hinweis}` : ""}`;

  const imid = (sp: Spec) => `<${sp.id}.${sp.conv}@${sp.from.email.split("@")[1] ?? D}>`;

  /** Nachricht bauen: eigener Teil, darunter das Zitat bzw. Weitergeleitete im Stil des Absenderprogramms */
  const build = (sp: Spec): Built => {
    const q = sp.zitat;
    let html = "";
    let text = "";
    const own = ownHtml(sp, sp.stil);
    if (sp.stil === "outlook" || sp.stil === "outlook-neu") {
      const neu = sp.stil === "outlook-neu";
      html = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style>p.MsoNormal,li.MsoNormal,div.MsoNormal{margin:0cm;font-size:11.0pt;font-family:"Aptos",sans-serif;}</style></head><body lang="${en ? "EN-US" : "DE"}" link="#467886"><div class="WordSection1">\n${own}\n${q ? `${outlookHead(q.spec, neu)}\n${inner(q.html)}` : ""}</div></body></html>`;
      text = `${ownText(sp)}${q ? `\n\n${outlookHeadText(q.spec)}\n\n${q.text}` : ""}`;
    } else if (sp.stil === "gmail") {
      const attr = en ? `On ${gmailDate(q?.spec.date ?? sp.date)} ${q ? whoHtml(q.spec.from) : ""} wrote:` : `Am ${gmailDate(q?.spec.date ?? sp.date)} schrieb ${q ? whoHtml(q.spec.from) : ""}:`;
      const fwdHead = q && sp.fwd ? `---------- ${en ? "Forwarded message" : "Weitergeleitete Nachricht"} ---------<br>${L.from}: ${whoHtml(q.spec.from)}<br>${L.date}: ${esc(gmailDate(q.spec.date))}<br>${L.subject}: ${esc(q.spec.subject)}<br>${L.to}: ${q.spec.to.map(whoHtml).join(", ")}<br>` : "";
      html = `<div dir="ltr">${own}</div>${q ? (sp.fwd ? `<br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">${fwdHead}</div><br><br>${inner(q.html)}</div>` : `<br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${attr}<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">${inner(q.html)}</blockquote></div>`) : ""}`;
      const attrText = en ? `On ${gmailDate(q?.spec.date ?? sp.date)} ${q ? who(q.spec.from) : ""} wrote:` : `Am ${gmailDate(q?.spec.date ?? sp.date)} schrieb ${q ? who(q.spec.from) : ""}:`;
      text = `${ownText(sp)}${q ? `\n\n${attrText}\n\n${q.text.split("\n").map((l) => `> ${l}`).join("\n")}` : ""}`;
    } else if (sp.stil === "apple") {
      // iPhone: „Von meinem iPhone gesendet“ als Signatur, Weitergeleitetes mit „>“ im Klartext
      const head = q ? `${en ? "Begin forwarded message:" : "Anfang der weitergeleiteten Nachricht:"}\n\n${L.from}: ${who(q.spec.from)}\n${L.date}: ${appleDate(q.spec.date)}\n${L.to}: ${q.spec.to.map(who).join(", ")}\n${L.subject}: ${q.spec.subject}\n\n${q.text}` : "";
      text = `${sp.text.trim()}\n\n${en ? "Sent from my iPhone" : "Von meinem iPhone gesendet"}${q ? `\n\n${head.split("\n").map((l, i) => (i === 0 ? l : `> ${l}`)).join("\n")}` : ""}`;
    } else if (sp.stil === "gt") {
      text = `${ownText(sp)}${q ? `\n\n${en ? `On ${shortDate(q.spec.date)}, ${q.spec.from.name} wrote:` : `Am ${shortDate(q.spec.date)} schrieb ${q.spec.from.name}:`}\n${q.text.split("\n").map((l) => (l.startsWith(">") ? `>${l}` : `> ${l}`)).join("\n")}` : ""}`;
    } else text = ownText(sp);
    return { spec: sp, html, text, imid: imid(sp) };
  };
  const inner = (html: string) => /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;

  const put = (b: Built): MailMessage => {
    const sp = b.spec;
    const out = sp.from.email === ME.email;
    const m: MailMessage = {
      id: sp.id,
      mailboxId: sp.box,
      folderId: sp.folder ?? folderId(sp.box, out ? "sent" : "inbox"),
      conversationId: sp.conv,
      direction: out || sp.from.email === `info@${D}` ? "out" : "in",
      from: sp.from,
      to: sp.to,
      cc: sp.cc ?? [],
      bcc: sp.bcc,
      subject: sp.subject,
      body: b.text,
      ...(b.html ? { html: b.html } : {}),
      date: sp.date,
      read: sp.read ?? true,
      // ältere, gelesene Nachrichten sind bearbeitet; Ungelesenes ist offen
      done: sp.done ?? (out || sp.read !== false),
      flagged: false,
      attachments: sp.attachments ?? [],
      internetMessageId: b.imid,
      references: sp.refs,
      inReplyTo: sp.inReplyTo,
    };
    s.mails.push(m);
    return m;
  };
  /** Antwortkette: jede Nachricht zitiert die vorige (References wie RFC 5322) */
  const chain = (specs: Spec[]): Built[] => {
    const out: Built[] = [];
    const refs: string[] = [];
    for (const sp of specs) {
      const prev = out.at(-1);
      const b = build({ ...sp, zitat: sp.zitat ?? (sp.nurZitat || !prev ? sp.zitat : prev) });
      if (!sp.nurZitat) {
        put({ ...b, spec: { ...b.spec, refs: sp.refs ?? (refs.length ? [...refs] : undefined), inReplyTo: sp.inReplyTo ?? prev?.spec.id } });
      }
      refs.push(b.imid);
      out.push(b);
    }
    return out;
  };
  let attN = 0;
  const att = (name: string, mime: string, size: number, content?: FileContent): Attachment => ({ id: `att-v-${(attN += 1)}`, name, mime, size, content });
  const plan = (seed: number, title: string): FileContent => ({ type: "generated", preview: "plan", seed, title });
  const pdf = (seed: number, title: string): FileContent => ({ type: "generated", preview: "pdf", seed, title });
  const photo = (seed: number): FileContent => ({ type: "generated", preview: "photo", seed });

  const SIG_ME = T("Viele Grüße\nAlex Weber\nKerbler Vermessung · Seestraße 21 · 88212 Talheim\nTel. 030 23125 014", "Kind regards\nAlex Weber\nKerbler Vermessung · Seestraße 21 · 88212 Talheim\nPhone +49 30 23125 014");
  const SIG_RUF = T("Mit freundlichen Grüßen\n\nJonas Ruf\nDipl.-Ing. (FH) · Statikbüro Ruf\nAm Bahnhof 3 · 88214 Oberried · Tel. 030 23125 002", "Best regards\n\nJonas Ruf\nDipl.-Ing. (FH) · Statikbüro Ruf\nAm Bahnhof 3 · 88214 Oberried · Phone +49 30 23125 002");
  const HINWEIS_RUF = T(
    "Diese E-Mail kann vertrauliche und/oder rechtlich geschützte Informationen enthalten. Wenn Sie nicht der richtige Adressat sind oder diese E-Mail irrtümlich erhalten haben, informieren Sie bitte sofort den Absender und vernichten Sie diese Mail. Das unerlaubte Kopieren sowie die unbefugte Weitergabe dieser Mail sind nicht gestattet.",
    "This e-mail may contain confidential and/or legally privileged information. If you are not the intended recipient or have received this e-mail in error, please notify the sender immediately and destroy this e-mail. Any unauthorised copying, disclosure or distribution of this e-mail is strictly forbidden.",
  );

  // ------------------------------------------------------------ 1 Neue Halle (5 Nachrichten, Ungelesen, Anhänge) + Hop

  const halle = T("Neue Halle – wo genau abstecken?", "New barn – where exactly to stake out?");
  const re = (x: string) => `${T("AW", "RE")}: ${x.replace(/^((AW|RE|WG|FW):\s*)+/i, "")}`;
  const fw = (x: string) => `${T("WG", "FW")}: ${x.replace(/^((AW|RE|WG|FW):\s*)+/i, "")}`;
  const h = chain([
    { id: "m-v-h1", conv: "conv-v-halle", box: A, from: MAIER, to: [ME], subject: halle, stil: "gmail", date: atDay(W(-3), "07:42"), text: T("Hallo Herr Weber,\n\nwir bauen im Frühjahr die neue Maschinenhalle hinter dem Stall. Der Statiker hat die Pläne fertig, ich hänge sie Ihnen an. Können Sie die Halle abstecken, bevor der Bagger kommt?\n\nGruß Georg Maier", "Hello Mr Weber,\n\nwe are building the new machine barn behind the stable in spring. The structural engineer has finished the drawings, I have attached them. Could you stake out the barn before the excavator arrives?\n\nRegards, Georg Maier"), attachments: [att("Hallenplan_Statik.pdf", "application/pdf", 1_820_004, plan(511, T("Hallenplan", "Barn plan"))), att("Lage_Skizze.jpg", "image/jpeg", 2_103_772, photo(23))] },
    { id: "m-v-h2", conv: "conv-v-halle", box: A, from: ME, to: [MAIER], cc: [RUF], subject: re(halle), stil: "outlook", date: atDay(W(-3), "11:05"), text: T("Hallo Herr Maier,\n\ndanke für die Pläne. Damit wir die Achsen richtig übernehmen, frage ich bei Herrn Ruf noch die Fundamentpunkte nach. Wann soll der Bagger kommen?", "Hello Mr Maier,\n\nthanks for the drawings. To make sure we take over the axes correctly, I am asking Mr Ruf for the foundation points. When is the excavator due?"), sig: SIG_ME },
    { id: "m-v-h3", conv: "conv-v-halle", box: A, from: MAIER, to: [ME], cc: [RUF], subject: re(halle), stil: "gmail", date: atDay(W(-2), "18:20"), text: T("Der Bagger ist für Mittwoch nächste Woche bestellt. Die Ecke am Stall muss genau stimmen, da wird es eng (1,50 m zur Grenze).\n\nGruß Georg Maier", "The excavator is booked for Wednesday next week. The corner by the stable has to be exact, it gets tight there (1.50 m to the boundary).\n\nRegards, Georg Maier") },
    { id: "m-v-h4", conv: "conv-v-halle", box: A, from: RUF, to: [ME, MAIER], subject: re(halle), stil: "outlook", date: atDay(W(-1), "09:14"), read: false, text: T("Hallo zusammen,\n\ndie Fundamentpunkte stehen im Plan F-02 (Anlage). Achse A bitte wie im Lageplan, Achse 1 parallel zur Stallwand. Die Ecke am Stall ist mit 1,52 m zur Grenze gerechnet.", "Hello both,\n\nthe foundation points are in drawing F-02 (attached). Please set axis A as in the site plan, axis 1 parallel to the stable wall. The stable corner is calculated at 1.52 m from the boundary."), sig: SIG_RUF, hinweis: HINWEIS_RUF, attachments: [att("Fundamentplan_F-02.pdf", "application/pdf", 640_220, plan(512, T("Fundamentplan F-02", "Foundation plan F-02")))] },
    { id: "m-v-h5", conv: "conv-v-halle", box: A, from: MAIER, to: [ME], cc: [RUF], subject: re(halle), stil: "gmail", date: atDay(W(0), "06:55"), read: false, text: T("Passt Ihnen dann Donnerstag um 8 Uhr? Ich bin ab 7 im Hof.\n\nGruß Georg Maier", "Would Thursday at 8 work for you then? I am in the yard from 7.\n\nRegards, Georg Maier") },
  ]);
  // Abzweig: Weiterleitung an die Statik mit eigenem Betreff (neue Unterhaltung in Outlook), References auf die erste
  const fundament = T("Halle Maier – Fundamentpunkte", "Maier barn – foundation points");
  const f1 = build({ id: "m-v-f1", conv: "conv-v-statik", box: A, from: ME, to: [RUF], subject: fw(fundament), stil: "outlook", date: atDay(W(-3), "11:12"), zitat: h[0], fwd: true, text: T("Hallo Herr Ruf,\n\nanbei die Pläne von Herrn Maier. Können Sie mir die Fundamentpunkte als Koordinaten schicken? Dann stecken wir direkt danach ab.", "Hello Mr Ruf,\n\nplease find Mr Maier's drawings below. Could you send me the foundation points as coordinates? Then we stake out straight from them."), sig: SIG_ME, attachments: [att("Hallenplan_Statik.pdf", "application/pdf", 1_820_004, plan(511, T("Hallenplan", "Barn plan")))] });
  put({ ...f1, spec: { ...f1.spec, refs: [h[0]!.imid], inReplyTo: "m-v-h1" } });
  const f2 = build({ id: "m-v-f2", conv: "conv-v-statik", box: A, from: RUF, to: [ME], subject: re(fundament), stil: "outlook", date: atDay(W(-3), "14:30"), zitat: f1, text: T("Hallo Herr Weber,\n\nmache ich, Sie bekommen sie morgen früh als CSV mit Lage- und Höhenbezug.", "Hello Mr Weber,\n\nwill do – you will have them tomorrow morning as a CSV with position and height reference."), sig: SIG_RUF });
  put({ ...f2, spec: { ...f2.spec, refs: [h[0]!.imid, f1.imid], inReplyTo: "m-v-f1" } });
  const f3 = build({ id: "m-v-f3", conv: "conv-v-statik", box: A, from: ME, to: [RUF], subject: re(fundament), stil: "outlook", date: atDay(W(-2), "08:10"), zitat: f2, text: T("Danke, passt.", "Thanks, that works."), sig: SIG_ME });
  put({ ...f3, spec: { ...f3.spec, refs: [h[0]!.imid, f1.imid, f2.imid], inReplyTo: "m-v-f2" } });

  // ------------------------------------------------------------ 3 Florians Beispiel: zwei Zwischenmails

  const keller = T("Sonnenhain – Höhe Kellersohle", "Sonnenhain – basement slab level");
  const k1 = build({ id: "m-v-k1", conv: "conv-v-keller", box: A, from: ME, to: [LENZ], subject: keller, stil: "outlook", date: atDay(W(-2), "10:20"), text: T("Hallo Clara,\n\nim Bodengutachten steht Grundwasser bei 509,90 m. Kann die Kellersohle bei 509,60 m bleiben? Bitte kläre das mit eurer Tragwerksplanung, bevor ich die Höhen in den Lageplan übernehme.", "Hi Clara,\n\nthe soil report puts groundwater at 509.90 m. Can the basement slab stay at 509.60 m? Please check with your structural engineer before I take the levels into the site plan."), sig: T("Gruß\nAlex", "Cheers\nAlex") });
  put(k1);
  // A (Clara) leitet an B (Nina) weiter – liegt nicht in meinem Postfach
  const k2 = build({ id: "m-v-k2", conv: "conv-v-keller-lenz", box: A, from: LENZ, to: [SAUTER], subject: fw(keller), stil: "outlook-neu", date: atDay(W(-2), "11:05"), zitat: k1, fwd: true, nurZitat: true, text: T("Hallo Nina,\n\nkannst du dir das bitte anschauen? Alex braucht die Höhe für den Lageplan.\n\nDanke dir\nClara", "Hi Nina,\n\ncould you have a look at this? Alex needs the level for the site plan.\n\nThanks\nClara") });
  // B antwortet A – liegt ebenfalls nicht in meinem Postfach
  const k3 = build({ id: "m-v-k3", conv: "conv-v-keller-lenz", box: A, from: SAUTER, to: [LENZ], subject: re(fw(keller)), stil: "outlook", date: atDay(W(-1), "15:40"), zitat: k2, nurZitat: true, text: T("Hallo Clara,\n\nbei 509,60 m liegen wir im Grundwasser und brauchen eine weiße Wanne. Mit 509,95 m kämen wir ohne aus, die Raumhöhe im Keller wird dann 2,35 m.", "Hi Clara,\n\nat 509.60 m we are in the groundwater and need a watertight basement. At 509.95 m we can do without; the basement ceiling height becomes 2.35 m."), sig: T("Viele Grüße\nNina Sauter\nIngenieurbüro Sauter", "Best wishes\nNina Sauter\nIngenieurbüro Sauter") });
  // A leitet mir die Antwort mit Kommentar weiter
  const k4 = build({ id: "m-v-k4", conv: "conv-v-keller", box: A, from: LENZ, to: [ME], subject: fw(re(fw(keller))), stil: "outlook-neu", date: atDay(W(-1), "16:02"), zitat: k3, fwd: true, read: false, text: T("Hallo Alex,\n\nsiehe Nina unten – wir gehen auf 509,95 m. Kannst du das so in den Lageplan eintragen?\n\nClara", "Hi Alex,\n\nsee Nina below – we are going with 509.95 m. Could you put that into the site plan?\n\nClara") });
  put({ ...k4, spec: { ...k4.spec, refs: [k1.imid, k2.imid, k3.imid], inReplyTo: "m-v-k1" } });

  // ------------------------------------------------------------ 5 Weiterleitungen: Outlook und iPhone

  const rechnung = T("Rückfrage Abschlagsrechnung RE-2026-0311", "Query on interim invoice RE-2026-0311");
  const b1 = build({ id: "m-v-b1", conv: "conv-v-xr", box: "mb-mira", from: BUCH, to: [{ name: "Kerbler Vermessung", email: `info@${D}` }], subject: rechnung, stil: "outlook", date: atDay(W(-2), "10:05"), nurZitat: true, text: T("Sehr geehrte Damen und Herren,\n\nbitte senden Sie uns die Rechnung zusätzlich im XRechnung-Format. Die abgerechneten Massen für Haus 3 und 4 weichen außerdem von unserem Aufmaß ab (Pos. 4.2).", "Dear Sir or Madam,\n\nplease also send us the invoice in XRechnung format. The quantities billed for houses 3 and 4 also differ from our measurement (item 4.2)."), sig: T("Mit freundlichen Grüßen\nBuchhaltung\nWohnbau Seeblick GmbH", "Kind regards\nAccounts\nWohnbau Seeblick GmbH") });
  const b2 = build({ id: "m-v-b2", conv: "conv-v-xr", box: A, from: MIRA, to: [ME], subject: fw(rechnung), stil: "outlook-neu", date: atDay(W(-1), "14:12"), zitat: b1, fwd: true, text: T("Hi Alex,\n\nkannst du die Massen in Pos. 4.2 bestätigen? Dann schicke ich die XRechnung raus.\n\nDanke, Mira", "Hi Alex,\n\ncould you confirm the quantities in item 4.2? Then I will send out the XRechnung.\n\nThanks, Mira"), attachments: [att("RE-2026-0311.pdf", "application/pdf", 182_330, pdf(911, "RE-2026-0311"))] });
  put(b2);
  const geruest = T("Kirchplatz 4 – Gerüst steht", "Kirchplatz 4 – scaffolding is up");
  const g1 = build({ id: "m-v-i1", conv: "conv-v-ios", box: "mb-lukas", from: HUBER, to: [LUKAS], subject: geruest, stil: "text", date: atDay(W(-1), "15:12"), nurZitat: true, text: T("Hallo Herr Brandt,\n\ndas Gerüst an der Westseite steht ab morgen. Sie können die Traufpunkte dann aufnehmen. Bitte vorher kurz anrufen, der Kran schwenkt bis 10 Uhr.", "Hello Mr Brandt,\n\nthe scaffolding on the west side is up from tomorrow. You can survey the eaves points then. Please call first, the crane is slewing until 10."), sig: T("Gruß\nStefan Huber\nBau Huber GmbH · Bauleitung\n0171 3920 023", "Regards\nStefan Huber\nBau Huber GmbH · site management\n0171 3920 023") });
  const g2 = build({ id: "m-v-i2", conv: "conv-v-ios", box: A, from: LUKAS, to: [ME], subject: fw(geruest), stil: "apple", date: atDay(W(0), "07:58"), zitat: g1, fwd: true, read: false, text: T("Kannst du das für Donnerstag einplanen? Ich bin bis Freitag in Oberried draußen.", "Can you plan this in for Thursday? I am out in Oberried until Friday.") });
  put(g2);

  // ------------------------------------------------------------ 7 Gruppenmail: Allen antworten (A) und Nur an mich (B)

  const bespr = T("Waldterrassen BA 2 – Baubesprechung Freitag", "Waldterrassen phase 2 – site meeting Friday");
  const w1 = build({ id: "m-v-w1", conv: "conv-v-gruppe", box: A, from: FELD, to: [ME, LENZ, HUBER], cc: [JANA], subject: bespr, stil: "outlook", date: atDay(W(-2), "09:30"), text: T("Hallo zusammen,\n\nBaubesprechung am Freitag um 10 Uhr vor Ort an Haus 5. Bitte den Schnurgerüstplan mitbringen, wir gehen die Achsen von Haus 5 und 6 gemeinsam durch.", "Hello everyone,\n\nsite meeting on Friday at 10 on site at house 5. Please bring the profile board plan; we will go through the axes of houses 5 and 6 together."), sig: T("Beste Grüße\nMarkus Feld\nWohnbau Seeblick GmbH", "Best regards\nMarkus Feld\nWohnbau Seeblick GmbH") });
  put(w1);
  const w2 = build({ id: "m-v-w2", conv: "conv-v-gruppe", box: A, from: LENZ, to: [FELD], cc: [ME, HUBER, JANA], subject: re(bespr), stil: "outlook-neu", date: atDay(W(-2), "10:15"), zitat: w1, text: T("Ich komme und bringe die Ansichten mit.\n\nClara", "I will be there and bring the elevations.\n\nClara") });
  put({ ...w2, spec: { ...w2.spec, refs: [w1.imid], inReplyTo: "m-v-w1" } });
  const w3 = build({ id: "m-v-w3", conv: "conv-v-gruppe", box: A, from: HUBER, to: [ME], subject: re(bespr), stil: "outlook", date: atDay(W(-2), "11:40"), zitat: w1, text: T("Herr Weber,\n\nkönnen wir vorher kurz telefonieren wegen Haus 6? Die Achse C passt nicht zum Gerüst, das möchte ich nicht in großer Runde klären.", "Mr Weber,\n\ncould we have a quick call beforehand about house 6? Axis C does not match the scaffolding; I would rather not sort that out in the full meeting."), sig: T("Gruß\nStefan Huber", "Regards\nStefan Huber") });
  put({ ...w3, spec: { ...w3.spec, refs: [w1.imid], inReplyTo: "m-v-w1" } });
  const w4 = build({ id: "m-v-w4", conv: "conv-v-gruppe", box: A, from: ME, to: [FELD], cc: [LENZ, HUBER, JANA], subject: re(bespr), stil: "outlook", date: atDay(W(-1), "08:30"), zitat: w2, text: T("Hallo zusammen,\n\nwir sind um 10 Uhr da, Jana bringt den Plan mit.", "Hello everyone,\n\nwe will be there at 10, Jana is bringing the plan."), sig: SIG_ME });
  put({ ...w4, spec: { ...w4.spec, refs: [w1.imid, w2.imid], inReplyTo: "m-v-w2" } });

  // ------------------------------------------------------------ Langer Thread (13 Nachrichten, „>“-Zitate vom Notariat)

  const teilung = T("Teilung Uferbogen 12 – Abstimmung Notartermin", "Division of Uferbogen 12 – arranging the notary appointment");
  const longSpecs: [Address, Address[], string, string, number, string][] = [
    [ME, [SOMMER], T("Guten Tag Frau Sommer,\n\ndie Teilungsvermessung ist abgeschlossen. Für den Notartermin brauchen Sie den Fortführungsnachweis, den schicke ich Ihnen, sobald das Amt ihn übernommen hat.", "Good afternoon Ms Sommer,\n\nthe division survey is complete. For the notary appointment you need the update record; I will send it as soon as the office has processed it."), "outlook", -14, "10:10"],
    [SOMMER, [ME], T("Vielen Dank. Wie lange dauert das beim Amt ungefähr?", "Thank you. Roughly how long does the office take?"), "gt", -14, "13:02"],
    [ME, [SOMMER], T("Erfahrungsgemäß zwei bis drei Wochen. Ich melde mich.", "Usually two to three weeks. I will be in touch."), "outlook", -14, "13:40"],
    [WOLF, [ME], T("Sehr geehrter Herr Weber,\n\nFrau Sommer hat uns mitgeteilt, dass Sie die Vermessung durchgeführt haben. Bitte senden Sie uns den Veränderungsnachweis vorab zur Prüfung.", "Dear Mr Weber,\n\nMs Sommer has told us that you carried out the survey. Please send us the change record in advance for review."), "gt", -10, "09:20"],
    [ME, [WOLF], T("Sehr geehrte Damen und Herren,\n\nder Nachweis liegt noch beim Amt. Ich schicke ihn Ihnen direkt nach Übernahme.", "Dear Sir or Madam,\n\nthe record is still with the office. I will send it to you straight after it has been processed."), "outlook", -10, "11:05"],
    [SOMMER, [ME], T("Der Notar hat uns einen Termin am 12. Dezember angeboten. Reicht das zeitlich?", "The notary has offered us an appointment on 12 December. Is that enough time?"), "gt", -8, "18:44"],
    [ME, [SOMMER], T("Das sollte passen. Ich frage beim Amt nach dem Stand.", "That should work. I will ask the office how it is going."), "outlook", -7, "08:15"],
    [AMT, [ME], T("Sehr geehrter Herr Weber,\n\ndie Übernahme ist für Ende nächster Woche eingeplant.", "Dear Mr Weber,\n\nprocessing is scheduled for the end of next week."), "outlook", -6, "10:30"],
    [ME, [SOMMER], T("Kurzer Stand: Das Amt übernimmt Ende nächster Woche, der Termin am 12. Dezember passt.", "Quick update: the office processes it at the end of next week, 12 December works."), "outlook", -6, "11:00"],
    [SOMMER, [ME], T("Prima, danke für die Rückmeldung!", "Great, thanks for letting me know!"), "gt", -6, "12:20"],
    [AMT, [ME], T("Sehr geehrter Herr Weber,\n\nder Veränderungsnachweis 2026/1204 ist übernommen und liegt bei.", "Dear Mr Weber,\n\nchange record 2026/1204 has been processed and is attached."), "outlook", -2, "14:15"],
    [ME, [WOLF], T("Sehr geehrte Damen und Herren,\n\nanbei der übernommene Veränderungsnachweis 2026/1204 für den Termin am 12. Dezember.", "Dear Sir or Madam,\n\nplease find attached the processed change record 2026/1204 for the appointment on 12 December."), "outlook", -2, "15:00"],
    [WOLF, [ME], T("Vielen Dank, ist eingegangen. Wir bereiten den Termin vor.", "Thank you, received. We are preparing the appointment."), "gt", -1, "09:40"],
  ];
  chain(longSpecs.map(([from, to, text, stil, day, time], i) => ({ id: `m-v-l${i + 1}`, conv: "conv-v-lang", box: A, from, to, subject: i ? re(teilung) : teilung, stil: stil as Stil, date: atDay(W(day), time), text, sig: from === ME ? SIG_ME : from === WOLF ? T("Mit freundlichen Grüßen\nNotariat Dr. Wolf", "Kind regards\nNotariat Dr. Wolf") : undefined, attachments: i === 10 || i === 11 ? [att("VN_2026-1204.pdf", "application/pdf", 288_440, pdf(921, "VN 2026/1204"))] : undefined })));

  // ------------------------------------------------------------ Termin-Einladung und Lesebestätigung

  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Gemeinde Seefelden//DE", "METHOD:REQUEST", "BEGIN:VEVENT", `UID:ortstermin-455@seefelden.example`, `DTSTART:${new Date(atDay(W(3), "14:00")).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`, `DTEND:${new Date(atDay(W(3), "15:00")).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`, `SUMMARY:${T("Ortstermin Flst. 455 Seefelden", "Site visit plot 455 Seefelden")}`, `LOCATION:${T("Uferbogen 12, Seefelden", "Uferbogen 12, Seefelden")}`, `ORGANIZER;CN=Petra Vogt:mailto:${VOGT.email}`, `ATTENDEE;CN=${ME.name};RSVP=TRUE:mailto:${ME.email}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const termin = T("Einladung: Ortstermin Flst. 455 Seefelden", "Invitation: site visit plot 455 Seefelden");
  const t = chain([
    { id: "m-v-t1", conv: "conv-v-termin", box: A, from: VOGT, to: [ME], cc: [SOMMER], subject: termin, stil: "outlook", date: atDay(W(-1), "13:00"), text: T("Sehr geehrter Herr Weber,\n\nwie besprochen lade ich Sie zum Ortstermin wegen der Baulast ein. Frau Sommer ist ebenfalls eingeladen.", "Dear Mr Weber,\n\nas discussed I am inviting you to the site visit about the building encumbrance. Ms Sommer is invited as well."), sig: T("Mit freundlichen Grüßen\nPetra Vogt\nGemeinde Seefelden – Bauamt", "Kind regards\nPetra Vogt\nGemeinde Seefelden – building department"), attachments: [att("invite.ics", "text/calendar", ics.length, { type: "text", text: ics })] },
    { id: "m-v-t2", conv: "conv-v-termin", box: A, from: ME, to: [VOGT], subject: `${T("Angenommen", "Accepted")}: ${termin.replace(/^[^:]+:\s*/, "")}`, stil: "text", date: atDay(W(-1), "13:40"), text: T("Ich nehme teil.", "I will attend.") },
    { id: "m-v-t3", conv: "conv-v-termin", box: A, from: VOGT, to: [ME], subject: `${T("Gelesen", "Read")}: ${T("Angenommen", "Accepted")}: ${termin.replace(/^[^:]+:\s*/, "")}`, stil: "text", date: atDay(W(-1), "14:05"), text: T(`Ihre Nachricht wurde am ${shortDate(atDay(W(-1), "14:05"))} gelesen.`, `Your message was read on ${shortDate(atDay(W(-1), "14:05"))}.`) },
  ]);
  const t4 = build({ id: "m-v-t4", conv: "conv-v-termin", box: A, from: SOMMER, to: [VOGT], cc: [ME], subject: re(termin), stil: "gt", date: atDay(W(0), "07:10"), zitat: t[0], read: false, text: T("Guten Tag Frau Vogt,\n\nich komme mit meiner Tochter. Muss Herr Brecht als Nachbar auch dabei sein?\n\nFreundliche Grüße\nErika Sommer", "Good morning Ms Vogt,\n\nI will come with my daughter. Does Mr Brecht, the neighbour, need to be there too?\n\nKind regards\nErika Sommer") });
  put({ ...t4, spec: { ...t4.spec, refs: [t[0]!.imid], inReplyTo: "m-v-t1" } });

  // ------------------------------------------------------------ Zuordnungen

  const bind = (conv: ID, projectId: ID) => {
    s.conversations[conv] = projectId;
    for (const m of s.mails.filter((x) => x.conversationId === conv)) if (m.direction === "in" && !m.isDraft) m.folderId = `${m.mailboxId}:p:${projectId}`;
  };
  bind("conv-v-keller", "p-sonnenhain");
  bind("conv-v-gruppe", "p-waldterrassen");
  bind("conv-v-lang", "p-uferbogen");
  bind("conv-v-termin", "p-uferbogen");
  bind("conv-v-ios", "p-kirchplatz");
  for (const m of s.mails) {
    const pid = s.conversations[m.conversationId];
    if (pid && m.folderId.includes(":p:") && !s.mailFolders.some((f) => f.id === m.folderId)) {
      const p = s.projects.find((x) => x.id === pid)!;
      s.mailFolders.push({ id: m.folderId, mailboxId: m.mailboxId, parentId: `${m.mailboxId}:projects`, name: p.name, kind: "project", projectId: pid });
    }
  }
  // Waldterrassen: dieselbe Unterhaltung liegt im persönlichen Postfach und in info@ (Postfach-Chip im Projekt)
  return s;
}
