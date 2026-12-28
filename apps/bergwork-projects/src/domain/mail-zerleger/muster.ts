// Mustertabellen des Zerlegers: Kopfschlüssel, Trennzeilen, Zitatköpfe („On … wrote:“), Grußformeln, Handy-Signaturen,
// Rechtshinweise – in allen gängigen Sprachen. Jede Regex hier läuft nur auf begrenzt langen Zeilenstücken (≤ 300
// Zeichen, siehe zeilen.ts), damit auch ungünstige Eingaben linear bleiben.
// i18n-ignore-start (Daten: Wörter fremder Mail-Programme, kein UI-Text)

export type KopfFeld = "von" | "an" | "cc" | "bcc" | "datum" | "betreff" | "sonst";

const KOPF_WOERTER: Record<KopfFeld, string[]> = {
  von: ["发件人", "發件人", "寄件者", "寄件人", "差出人", "보낸 사람", "보낸사람", "von", "from", "de", "da", "van", "od", "kimden", "gönderen", "från", "fra", "frá", "lähettäjä", "feladó", "от", "absender", "afzender", "remitente", "mittente", "expéditeur", "odesílatel"],
  an: ["收件人", "收件者", "宛先", "받는 사람", "받는사람", "an", "to", "à", "a", "pour", "para", "aan", "do", "kime", "alıcı", "komu", "till", "til", "vastaanottaja", "címzett", "кому", "empfänger", "destinataire", "destinatario", "destinatário", "ontvanger", "adresat", "příjemce"],
  cc: ["抄送", "副本", "참조", "cc", "kopie", "kopie (cc)", "kopie an", "copie à", "copie", "dw", "bilgi", "kopia", "kopio", "másolatot kap", "másolat", "копия", "cópia", "copia", "c.c."],
  bcc: ["bcc", "blindkopie", "cci", "ccn", "cco", "udw", "gizli", "skrytá kopie", "bkopia", "piilokopio", "titkos másolat", "скрытая копия"],
  datum: ["发送时间", "發送時間", "寄件日期", "发件日期", "日期", "送信日時", "日時", "보낸 날짜", "날짜", "gesendet", "gesendet am", "sent", "date", "datum", "envoyé", "envoyé le", "date d'envoi", "inviato", "inviato il", "data", "enviado", "enviado el", "enviada em", "enviado em", "fecha", "verzonden", "verzonden op", "wysłano", "wysłane", "gönderildi", "gönderilme", "tarih", "odesláno", "skickat", "sendt", "lähetetty", "päivämäärä", "elküldve", "dátum", "отправлено", "дата", "sent at", "send time"],
  betreff: ["主题", "主題", "件名", "제목", "betreff", "subject", "objet", "sujet", "oggetto", "asunto", "onderwerp", "temat", "konu", "předmět", "ämne", "emne", "aihe", "tárgy", "тема", "assunto", "betr", "betr.", "subj", "ogg"],
  sonst: ["wichtigkeit", "importance", "priorität", "priority", "anlagen", "anlage", "attachments", "attachment", "anhang", "anhänge", "reply-to", "antwort an", "antworten an", "kategorien", "categories", "sensitivity", "vertraulichkeit", "im auftrag von", "on behalf of", "gesendet von", "sent by", "message-id", "in-reply-to", "references", "organization", "organisation", "x-mailer", "user-agent", "mime-version", "content-type", "return-path", "wann", "when", "wo", "where", "ort", "location", "pièces jointes", "allegati", "datos adjuntos", "bijlagen", "załączniki", "ekler", "přílohy", "bifogade filer", "vedhæftede filer", "liitteet", "mellékletek", "вложения", "importancia", "priorità", "priorytet", "önem"],
};

const FELD_VON = new Map<string, KopfFeld>();
for (const [feld, woerter] of Object.entries(KOPF_WOERTER) as [KopfFeld, string[]][]) for (const w of woerter) if (!FELD_VON.has(w)) FELD_VON.set(w, feld);
/** längster Schlüssel (in Zeichen), begrenzt die Suche nach dem Doppelpunkt */
const KOPF_MAX = Math.max(...[...FELD_VON.keys()].map((k) => k.length));

/**
 * Kopfschlüssel am Zeilenanfang („Von:“, „*From:*“, „De :“, „Von:\t“). `s` ist der linksbündige, normalisierte Inhalt
 * (Kleinbuchstaben nicht nötig). Ergebnis: Feld und Stelle des Werts in `s`.
 */
export function kopfSchluessel(s: string): { feld: KopfFeld; wert: number; wort: string } | null {
  let i = 0;
  while (i < 2 && s.charCodeAt(i) === 42 /* * */) i++;
  const start = i;
  const grenze = Math.min(s.length, start + KOPF_MAX + 4);
  let colon = -1;
  for (let j = start; j < grenze; j++) {
    const c = s.charCodeAt(j);
    if (c === 58 /* : */ || c === 0xff1a) {
      colon = j;
      break;
    }
  }
  if (colon <= start) return null;
  let endWort = colon;
  while (endWort > start && (s.charCodeAt(endWort - 1) === 32 || s.charCodeAt(endWort - 1) === 42)) endWort--;
  if (colon - endWort > 3) return null;
  const wort = s.slice(start, endWort).toLowerCase().replace(/\s+/g, " ");
  const feld = FELD_VON.get(wort);
  if (!feld) return null;
  let w = colon + 1;
  while (w < s.length && (s.charCodeAt(w) === 32 || s.charCodeAt(w) === 42 || s.charCodeAt(w) === 9)) w++;
  return { feld, wert: w, wort };
}

/** „-----Original Message-----“, „-------- Ursprüngliche Nachricht --------“, „--- Original-Nachricht ---“ … */
const ORIGINAL =
  /^[-–—=_* ]{2,}\s*(?:original message|original-nachricht|original nachricht|originalnachricht|ursprüngliche nachricht|ursprünglicher termin|original appointment|message d'origine|message original|messaggio originale|mensaje original|mensagem original|oorspronkelijk bericht|oorspronkelijke bericht|origineel bericht|wiadomość oryginalna|oryginalna wiadomość|orijinal ileti|özgün ileti|orijinal mesaj|původní zpráva|originalmeddelande|ursprungligt meddelande|opprinnelig melding|oprindelig meddelelse|alkuperäinen viesti|eredeti üzenet|исходное сообщение|оригинальное сообщение|original e-mail|ursprüngliche e-mail|reply message|antwortnachricht|oprindelig besked|原始邮件|原始郵件|元のメッセージ|원본 메시지)(?:\s*[-–—=_* ]{2,})?$/iu;

/** Weiterleitungs-Einleitung als eigene Zeile */
const WEITER_STRICH =
  /^[-–—=_* ]{2,}\s*(?:forwarded message|forwarded e-?mail|weitergeleitete nachricht|weitergeleitete e-?mail|weitergeleitete mitteilung|message transféré|message transfére|messaggio inoltrato|mensaje reenviado|mensaje reenviado por|mensagem encaminhada|mensagem reencaminhada|doorgestuurd bericht|doorgestuurde bericht|wiadomość przekazana dalej|przekazana wiadomość|iletilen ileti|iletilmiş ileti|přeposlaná zpráva|vidarebefordrat meddelande|videresendt meddelelse|videresendt melding|välitetty viesti|továbbított üzenet|пересылаемое сообщение|переадресованное сообщение|inline attachment follows|eingebetteter anhang folgt)\s*[-–—=_* ]{0,}$/i;
const WEITER_ANFANG =
  /^(?:forwarded message|weitergeleitete nachricht|message transféré|begin forwarded message|anfang der weitergeleiteten nachricht|beginn der weitergeleiteten nachricht|début du message réexpédié|début du message transféré|inizio messaggio inoltrato|inizio del messaggio inoltrato|comienzo del mensaje reenviado|inicio del mensaje reenviado|início da mensagem reencaminhada|início da mensagem encaminhada|begin doorgestuurd bericht|początek przekazywanej wiadomości|iletilen mesajın başlangıcı|začátek přeposlané zprávy|vidarebefordrat brev|start på videresendt besked|videresendt besked|välitetty viesti alkaa|továbbított levél kezdete|начало переадресованного сообщения)\s*:?$/i;
/** Lotus Notes: „----- Weitergeleitet von X/ORG am 23.11.2026 10:02 -----“, Enron „---- Forwarded by X on … ----“ */
const WEITER_LOTUS = /^[-–— ]{3,}\s*(?:weitergeleitet von|forwarded by|transféré par|inoltrato da|reenviado por|doorgestuurd door|przekazane przez|weitergeleitet durch)\s.{1,200}?[-–— ]{3,}$/i;

export type TrennArt = "original" | "weiter" | "lotus" | "unterstrich";

export function trennzeile(s: string): TrennArt | null {
  if (s.length < 3 || s.length > 260) return null;
  const c = s.charCodeAt(0);
  if (c === 95 /* _ */ && /^_{10,}$/.test(s)) return "unterstrich";
  if (c === 45 || c === 0x2013 || c === 0x2014 || c === 61 || c === 95 || c === 42 || c === 32) {
    if (ORIGINAL.test(s)) return "original";
    if (WEITER_STRICH.test(s)) return "weiter";
    if (WEITER_LOTUS.test(s)) return "lotus";
    return null;
  }
  if (WEITER_ANFANG.test(s)) return "weiter";
  return null;
}

/** Signaturtrenner „-- “ (auch „--“ ohne Leerzeichen, das viele Programme abschneiden) */
/** „-- “ (auch „—“; „- -- “ = in PGP-signierten Mails maskierter Trenner, RFC 4880 7.1) */
export const istSigTrenner = (rohZeile: string) => /^(?:- )?(?:--|—|––) ?[ \t\r]*$/.test(rohZeile.length > 8 ? "" : rohZeile);

// ---------------------------------------------------------------- Zitatköpfe („On … wrote:“, „Am … schrieb …:“)

// Wortgrenze, die auch vor Umlauten, Kyrillisch usw. gilt (\b kennt nur ASCII)
const VOR = "(?<![\\p{L}\\p{N}])";
const VERBEN = [
  "wrote", "writes", "schrieb", "schreibt", "geschrieben", "geschreven", "a écrit", "écrit", "ha scritto", "scrisse", "escribió", "escribio", "escreveu",
  "schreef", "napisał\\(a\\)", "napisała", "napisał", "napisal", "pisze", "napsal\\(a\\)", "napsala", "napsal", "yazdı", "skrev følgende", "skrev",
  "kirjoitti", "írta", "написал\\(а\\)", "написала", "написал", "написав\\(ла\\)", "написав", "пише", "писал", "đã viết", "viết", "scrive",
  "schrieben", "nous a dit", "a dit",
];
/** CJK: ohne Wortgrenze (dort steht oft direkt eine Ziffer davor) */
const VERBEN_CJK = ["写道", "寫道", "寫", "님이 작성하였습니다", "님이 작성했습니다", "님이 작성", "님이", "작성하였습니다", "작성했습니다", "작성", "のメッセージ", "からのメッセージ", "は書きました"];
/** Verb am Ende („… wrote:“) – auch mit Leerzeichen vor dem Doppelpunkt (französisch) */
const VERB_ENDE = new RegExp(`(?:${VOR}(?:${VERBEN.join("|")})|(?:${VERBEN_CJK.join("|")})|${VOR}wrote on .{1,80}?|${VOR}schrieb am .{1,80}?|${VOR}schreibt am .{1,80}?)\\s?[:：]$`, "iu");
/** Verb in der Mitte, Name danach („Am … schrieb Max Muster <max@x.de>:“) */
const VERB_MITTE = new RegExp(`${VOR}(?:schrieben|schrieb|schreibt|schreef|skrev|kirjoitti|írta)\\s.{1,160}[:：]$`, "iu");
/** typische Anfänge eines Zitatkopfs */
const KOPF_ANFANG =
  /^(?:on|am|le|il|il giorno|in data|el|em|op|den|dne|dnia|w dniu|på|pe|в|vào|at|在|quoting|zitat von|citando|cytowanie|citation de|\*|\p{L}{2,4}\.?,? \d{1,2}[ .]|\d{1,2}\.? \p{L}{3,}\.?\s\d{4}|\d{1,4}[./-]\d{1,2}[./-]\d{1,4}|\d{4}\.\s?\d{1,2}\.\s?\d{1,2}|\d{4}年|\d{1,2}:\d{2},? \d{1,2} \p{L}{3}|-{2,})(?![\p{L}])/iu;
/** Datum/Uhrzeit, dann Absender mit Adresse und Doppelpunkt (Gmail RU/JA, mail.ru, Yandex: „26.06.2014, 14:41, "X" <x@y>:“) */
const DATUM_EMAIL = /(?:(?:\d{4}|\d{1,2}[./]\d{1,2}[./]\d{2,4}).{0,60}\d{1,2}[:.]\d{2}|\d{1,2}:\d{2}.{0,20}\d{4}).{0,140}<\s*[^<>\s@]+@[^<>\s]+>\s*[:：]$/u;
/** „2016-03-03 17:21 GMT+01:00 Some One“ (Gmail, ohne Adresse und Doppelpunkt; nur mit folgenden „>“-Zeilen) */
const DATUM_NAME_OHNE = /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}(?: (?:GMT|UTC)[+-]\d{2}:\d{2})? [\p{L}][\p{L} .'-]{1,60}$/u;
/** mit Strichen gerahmt: „---- John Smith wrote ----“, „-----On 12/29/1987 17:32 PM, X wrote-----“ */
const STRICH_ZITATKOPF = new RegExp(`^-{2,}\\s*.{1,160}?${VOR}(?:wrote|schrieb|a écrit|ha scritto|escribió)\\s*:?\\s*-{2,}$`, "iu");
/** GroupWise: „>>> "Name" <x@y> 02/07/01 06:41AM >>>“ */
export const GROUPWISE = /^>>>\s.{3,200}\s>>>\s*$/;
/** „2011/4/7 Nathan <x@y.com>“ ohne Doppelpunkt (nur mit folgenden „>“-Zeilen) */
const DATUM_EMAIL_OHNE = /^\d{4}\/\d{1,2}\/\d{1,2}\s.{1,80}<[^<>\s@]+@[^<>\s]+>$/u;

/** Zeile endet wie ein Zitatkopf (für mehrzeilige Köpfe genügt die letzte Zeile) */
export const endetWieZitatkopf = (s: string) => {
  const t = s.length > 300 ? s.slice(-300) : s;
  return (
    VERB_ENDE.test(t) ||
    (VERB_MITTE.test(t) && /^(?:am|op|den|på|on)\b/i.test(t)) ||
    /^(?:quoting|zitat von|citando|cytowanie|citation de)\b.*[:：]$/i.test(t) ||
    /^\* .{3,200}\]:$/.test(t) ||
    /^on\b.{4,200}\bsent\s?:$/i.test(t) ||
    /^on\b.{6,250}\d.{0,200}\bwrote$/i.test(t) ||
    DATUM_EMAIL.test(t) ||
    STRICH_ZITATKOPF.test(t) ||
    DATUM_EMAIL_OHNE.test(t) ||
    DATUM_NAME_OHNE.test(t) ||
    GROUPWISE.test(t) ||
    (VERB_MITTE.test(t) && KOPF_ANFANG.test(t.slice(0, 40)))
  );
};
export const beginntWieZitatkopf = (s: string) => KOPF_ANFANG.test(s.slice(0, 40));
/** eigener Text und Zitatkopf in einer Zeile („reply On Wed, Apr 4, 2012 at 3:59 PM, bob wrote:“) */
export const zitatkopfMittenInZeile = (s: string) => {
  const t = s.slice(0, 200);
  if (beginntWieZitatkopf(t) || /(?<![\p{L}])(?:schrieb am|schreibt am|wrote on|hat am|a écrit le|ha scritto il)\s/iu.test(t)) return false;
  const m = /(?:[\p{L}\p{N}.,!?)]\s+|-{2,}\s*)(?:on|am|le|el|op|il)\s+\S+.{0,80}\d/iu.exec(t);
  if (!m) return false;
  // Name vorn: 1–4 großgeschriebene Wörter
  const vorn = t.slice(0, m.index + 1).trim();
  return !/^(?:[\p{Lu}][\p{L}'.-]*\s*){1,4}$/u.test(vorn);
};

/** Zitatkopf ist „stark“: Einleitungswort, Datum/Uhrzeit (Ziffern) und Verb – gilt auch ohne folgende „>“-Zeilen */
export function starkerZitatkopf(t: string): boolean {
  if (t.length > 400 || !/\d/.test(t)) return false;
  if (DATUM_EMAIL_OHNE.test(t) || DATUM_NAME_OHNE.test(t)) return false;
  if (!endetWieZitatkopf(t)) return false;
  if (STRICH_ZITATKOPF.test(t) || DATUM_EMAIL.test(t) || GROUPWISE.test(t)) return true;
  if (/^(?:on|am|le|il|il giorno|in data|el|em|op|den|dne|dnia|w dniu|på|vào|at|在)\s/i.test(t)) return /\d{1,2}[:.]\d{2}|\d{4}/.test(t);
  if (KOPF_ANFANG.test(t.slice(0, 40)) && /\d{1,2}[:.]\d{2}/.test(t) && /@|\b(?:skrev|schrieb|schreef|kirjoitti|wrote|napisał)\b/i.test(t)) return true;
  // „Max <max@x.de> schrieb am 23.11.2026 10:02:“, Gmail ohne Einleitung (PL/CZ/TR)
  if (/\b(?:schrieb am|wrote on|hat am|tarihinde|odesílatel)\b/i.test(t)) return /\d{1,2}[:.]\d{2}/.test(t);
  if (/^[a-zа-яäöüéèçñşğıčřžůý]{2,4}\.?,?\s+\d{1,2}/i.test(t) && /@/.test(t)) return /\d{1,2}[:.]\d{2}/.test(t);
  return false;
}

// ---------------------------------------------------------------- Grußformeln, Handy-Signaturen, Rechtshinweise

/** Grußformel als ganze Zeile („Mit freundlichen Grüßen“, „Best regards,“ …) */
const GRUSS =
  /^(?:mit freundlichen grüßen|mit freundlichen grüssen|mit freundlichem gruß|mit freundlichem gruss|freundliche grüße|freundliche grüsse|mit besten grüßen|mit besten grüssen|beste grüße|beste grüsse|viele grüße|viele grüsse|liebe grüße|liebe grüsse|herzliche grüße|herzliche grüsse|schöne grüße|schöne grüsse|sonnige grüße|gruß|gruss|grüße|grüsse|lg|vg|mfg|mit kollegialen grüßen|kollegiale grüße|mit herzlichen grüßen|hochachtungsvoll|bis bald|danke und grüße|danke und viele grüße|vielen dank und viele grüße|besten dank und viele grüße|best regards|kind regards|warm regards|best wishes|regards|many thanks|thanks and regards|thanks & regards|thank you|thanks|cheers|sincerely|yours sincerely|yours faithfully|yours truly|best|all the best|with best regards|with kind regards|cordialement|bien cordialement|bien à vous|salutations|meilleures salutations|cordiali saluti|distinti saluti|saluti|un saluto|saludos|saludos cordiales|un saludo|atentamente|atenciosamente|cumprimentos|met vriendelijke groet|met vriendelijke groeten|vriendelijke groet|groeten|groet|z poważaniem|pozdrawiam|pozdrowienia|saygılarımla|iyi çalışmalar|s pozdravem|s přátelským pozdravem|med vänliga hälsningar|vänliga hälsningar|hälsningar|med venlig hilsen|venlig hilsen|med vennlig hilsen|vennlig hilsen|ystävällisin terveisin|terveisin|üdvözlettel|с уважением)\s*[,.!:]*\s*$/i;
export const istGruss = (s: string) => s.length <= 60 && GRUSS.test(s);
/** Gruß mit Namen in einer Zeile („Regards, Roman“, „Viele Grüße, Max“) */
export const istGrussMitName = (s: string) => {
  if (s.length > 70) return false;
  const m = /^(.{2,40}?)[,.!]?\s+([\p{Lu}][\p{L}.'-]*(?:\s[\p{Lu}][\p{L}.'-]*){0,2})$/u.exec(s);
  return !!m && GRUSS.test(m[1]!);
};

/** „Von meinem iPhone gesendet“, „Sent from my Galaxy“, „Outlook für iOS beziehen“ … */
const MOBIL =
  /^(?:von meinem .{2,40}? gesendet|gesendet von meinem .{2,40}|gesendet mit .{2,40}|gesendet von .{2,30}(?:für|for) (?:ios|android|windows)|sent from my .{2,70}|sent from .{2,30} for (?:ios|android|windows|mac)|sent from (?:yahoo mail|outlook|mail for windows|samsung|gmail|aol|proton|my mobile|mobile)\b.{0,40}|sent via .{2,40}|sent with .{2,40}|get outlook for (?:ios|android)|outlook für (?:ios|android) (?:beziehen|herunterladen)|holen sie sich outlook für (?:ios|android)|diese nachricht wurde von meinem .{2,60} gesendet\.?|envoyé de mon .{2,40}|envoyé depuis mon .{2,40}|inviato da .{2,40}|inviato dal mio .{2,40}|enviado desde mi .{2,40}|enviado do meu .{2,40}|verzonden (?:vanaf|met|van) mijn .{2,40}|wysłane z (?:mojego )?.{2,40}|.{2,30} cihazımdan gönderildi|.{2,30}['’]?(?:umdan|imden|ımdan|undan) gönderildi|odesláno z .{2,40}|skickat från min .{2,40}|sendt fra min .{2,40}|lähetetty .{2,30}(?:sta|stä|lla|llä)|elküldve .{2,30}|отправлено с .{2,40})\s*[.!]?\s*$/i;
const MOBIL_MEHR =
  /^(?:gesendet von outlook für (?:ios|android)|envoyé à partir de outlook pour (?:ios|android)|envoyé de outlook pour (?:ios|android)|inviato da outlook per (?:ios|android)|enviado de outlook para (?:ios|android)|verzonden vanuit outlook voor (?:ios|android)|sent from \S{2,24}(?: (?:for|on) \S{2,20})?|von meinem \S.{1,40}|enviado desde \S.{1,40}|envoyé depuis \S.{1,40})$/i;
/** Vorprüfung: jede Form oben beginnt mit einem dieser Wörter oder endet auf „gönderildi“ (spart die langen Muster) */
const MOBIL_ANFANG = new Set(["von", "gesendet", "sent", "get", "outlook", "holen", "diese", "envoyé", "inviato", "enviado", "verzonden", "wysłane", "odesláno", "skickat", "sendt", "lähetetty", "elküldve", "отправлено"]);
/** Anfangsbuchstaben dieser Wörter (klein; „о“ kyrillisch) */
const MOBIL_BUCHSTABE = new Set([..."vgsohdeiwlо"].map((c) => c.charCodeAt(0)));
const mobilVorab = (s0: string) => {
  const t = s0.trimStart();
  const sp = t.indexOf(" ");
  if (sp <= 0) return false;
  if ((t.includes("ö") || t.includes("Ö")) && /gönderildi/i.test(t)) return true;
  const c0 = t.charCodeAt(0);
  if (!MOBIL_BUCHSTABE.has(c0 < 128 ? c0 | 32 : c0 === 0x41e ? 0x43e : c0)) return false;
  return MOBIL_ANFANG.has(t.slice(0, sp).toLowerCase());
};
/** Handy-Signatur (auch mit angehängtem Verweis „Get Outlook for iOS<https://aka.ms/…>“) */
export const istMobilSignatur = (s0: string) => {
  if (s0.length > 160 || !mobilVorab(s0)) return false;
  const s = (/https?:/i.test(s0) ? s0.replace(/\s*<https?:\/\/[^>]*>\s*$/i, "").replace(/\s*\(https?:\/\/[^)]*\)\s*$/i, "") : s0).trim();
  return s.length <= 120 && (MOBIL.test(s) || MOBIL_MEHR.test(s));
};

/** Rechtshinweis/Disclaimer (auf den ersten 700 Zeichen eines Absatzes) */
const HINWEIS_STARK =
  /\b(?:vertraulich|vertraulichkeit|vertrauliche|nicht der (?:richtige|beabsichtigte|vorgesehene) (?:adressat|empfänger)|irrtümlich erhalten|irrtümlich zugestellt|unbefugte weitergabe|unbefugtes kopieren|confidential|confidentiality|intended recipient|addressee only|if you have received this|received this (?:e-?mail|message|communication) in error|privileged|disclaimer|haftungsausschluss|rechtsverbindlich|rechtlich bindend|datenschutzhinweis|datenschutzinformation|informationen zum datenschutz|privacy notice|privacy policy|strictly prohibited|unauthori[sz]ed (?:use|review|disclosure|copying)|this e-?mail and any (?:files|attachments)|diese e-?mail (?:und|kann|enthält|ist)|diese nachricht (?:und|kann|enthält|ist)|ce message (?:et|est|peut)|destinataire|questo messaggio|riservat[oa]|este mensaje|mensaje es confidencial|dit bericht|vertrouwelijk|wiadomość jest|poufn|bu e-?posta|gizli|tato zpráva|důvěrn)/i;
const HINWEIS_ANFANG =
  /^(?:disclaimer|haftungsausschluss|vertraulichkeitshinweis|vertraulichkeit|confidentiality notice|confidentiality|confidential|datenschutzhinweis|datenschutz|privacy|legal notice|rechtlicher hinweis|wichtiger hinweis|important notice|notice|hinweis|avertissement|avviso|aviso|aviso legal|kennisgeving|uwaga|uyarı|upozornění|please consider the environment|bitte denken sie an die umwelt|bitte prüfen sie, ob)\b/i;
export function istHinweis(absatz: string): boolean {
  const t = absatz.length > 700 ? absatz.slice(0, 700) : absatz;
  if (HINWEIS_ANFANG.test(t) && t.length >= 60) return true;
  return t.length >= 120 && HINWEIS_STARK.test(t);
}
/** Fußzeile einer Mailingliste („__“ / „riak-users mailing list“ / „…/listinfo/…“) */
export const istListenFuss = (absatz: string) => absatz.length <= 600 && /^[_=-]{2,}\s/.test(absatz) && /mailing ?list|mailingliste|listinfo|unsubscribe|abbestellen|abmelden|list-?(?:help|archive)|additional commands/i.test(absatz);
/** Zierzeilen zwischen Hinweisen („_____“, „*****“, „-----“) */
export const istZierzeile = (s: string) => s.length >= 3 && s.length <= 120 && /^[-_*=~#. ]+$/.test(s);

/** Merkmale einer Signaturzeile (Telefon, Adresse, Web, Rechtsform …) */
const SIG_SIGNAL: RegExp[] = [
  /(?:^|\b)(?:tel|telefon|phone|fon|fax|mobil|mobile|mob|handy|cell|direct|durchwahl|t|f|m|p)\b\.?\s*[:.]?\s*\+?\(?\d[\d ()/.-]{5,}/i,
  /\+\d{1,3}[\s(]+\d[\d ()/.-]{5,}/,
  /\b0\d{2,5}[ /-]\d{3,}/,
  /[\w.+-]+@[\w-]+\.[\w.-]+/,
  /\b(?:https?:\/\/|www\.)\S+/i,
  /\b(?:gmbh|ag|kg|ohg|gbr|e\.\s?k\.|e\.\s?v\.|mbh|ug|se|ltd|inc|llc|plc|sarl|s\.a\.|s\.r\.l\.|b\.v\.|n\.v\.|sp\. z o\.o\.)\b/i,
  /\b\d{4,5}\s+[A-ZÄÖÜ][a-zäöüß]+/,
  /\b[A-ZÄÖÜ][a-zäöüß]+(?:straße|strasse|str\.|weg|platz|allee|gasse|ring|damm|ufer)\s*\d/,
  /\b(?:geschäftsführ|registergericht|amtsgericht|handelsregister|hrb|hra|ust-?id|steuernummer|sitz der gesellschaft|vorstand|aufsichtsrat)/i,
  /\b(?:dipl\.|dr\.|prof\.|b\.sc\.|m\.sc\.|ing\.|mba|ceo|cto|cfo|head of|manager|leiter|leitung|geschäftsführer|projektleiter|inhaber|director|engineer)\b/i,
];
/** Signal, das eine Kontaktzeile kennzeichnet (Telefon, Adresse, Rechtsform …) – ein Verweis allein zählt nicht */
export function kontaktSignal(zeile: string): boolean {
  if (zeile.length > 200) return false;
  for (let i = 0; i < SIG_SIGNAL.length; i++) if (i !== 4 && SIG_SIGNAL[i]!.test(zeile)) return true;
  return false;
}
export function signalZahl(zeile: string): number {
  if (zeile.length > 200) return 0;
  let n = 0;
  for (const re of SIG_SIGNAL) if (re.test(zeile)) n++;
  return n;
}

// i18n-ignore-end
