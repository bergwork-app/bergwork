// mailto:-Links (RFC 6068), wenn berg:work Standard-Mail-App ist (#248): Empfänger im Pfad und in `to=`, dazu `cc`,
// `bcc`, `subject`, `body`. Prozentkodierung UTF-8; „+“ bleibt „+“ (RFC 6068, kein Formular-Kodieren).

import type { Address } from "./types";

export interface MailtoParts {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** „Name <a@b>“, „a@b“; mehrere mit Komma/Semikolon */
function addresses(text: string): Address[] {
  return text
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(x);
      return m ? { name: m[1]!.replace(/^"|"$/g, "").trim(), email: m[2]! } : { name: "", email: x };
    })
    .filter((a) => /^[^@\s]+@[^@\s]+$/.test(a.email));
}

export function parseMailto(url: string): MailtoParts | null {
  if (!/^mailto:/i.test(url)) return null;
  const rest = url.slice(7);
  const q = rest.indexOf("?");
  const path = q < 0 ? rest : rest.slice(0, q);
  const out: MailtoParts = { to: addresses(decode(path)), cc: [], bcc: [], subject: "", body: "" };
  if (q >= 0)
    for (const pair of rest.slice(q + 1).split("&")) {
      const eq = pair.indexOf("=");
      const key = decode(eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
      const value = decode(eq < 0 ? "" : pair.slice(eq + 1));
      if (key === "to") out.to.push(...addresses(value));
      else if (key === "cc") out.cc.push(...addresses(value));
      else if (key === "bcc") out.bcc.push(...addresses(value));
      else if (key === "subject") out.subject = value;
      else if (key === "body") out.body = value.replace(/\r\n/g, "\n");
    }
  return out;
}

/** webcal:// bzw. webcals:// → https:// (Kalenderabo als .ics laden) */
export function webcalToHttps(url: string): string | null {
  const m = /^webcals?:\/\/(.+)$/i.exec(url);
  return m ? `https://${m[1]}` : null;
}
