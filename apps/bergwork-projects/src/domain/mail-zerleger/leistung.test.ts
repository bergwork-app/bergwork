// Zeitmessung (nur mit ZERLEGER_LEISTUNG=1 oder `npm run test:tempo`, auf ruhiger Maschine: `heavy --exclusive`):
// 5-MB-Mails in unter 200 ms, Verlauf über 200 Nachrichten in unter 30 ms. Bestes von fünf Läufen je Fall.

import { describe, expect } from "vitest";
import type { MailMessage } from "../types";
import { baueVerlauf, zerlege, zerlegeMail } from "./index";
import { schnellster, STRENG, tempoIt } from "../../testing/tempo";

declare const process: { env: Record<string, string | undefined> };

function gmailKette(): string {
  const bild = `<img src="data:image/png;base64,${"A".repeat(1_000_000)}">`;
  let html = "<div>Neu</div>";
  for (let i = 0; i < 20; i++) html += `<div class="gmail_quote"><div class="gmail_attr">Am Mo., 23. Nov. 2026 um 10:${String(i).padStart(2, "0")} Uhr schrieb P${i} &lt;p${i}@example.com&gt;:<br></div><blockquote class="gmail_quote"><div>Text ${i}</div>${i % 5 === 0 ? bild : ""}`;
  return html + "</blockquote></div>".repeat(20) + "<p>Zeile mit Inhalt</p>".repeat(40_000);
}

function outlookKette(): string {
  let html = "<html><head><style>p.MsoNormal{margin:0}</style></head><body>";
  const absatz = '<p class="MsoNormal">Sehr geehrte Damen und Herren, anbei die Unterlagen zur Besprechung.<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p>';
  for (let i = 0; i < 20; i++) {
    html += absatz.repeat(1700);
    html += `<div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b>Von:</b> Max Muster &lt;max@example.com&gt;<br><b>Gesendet:</b> Montag, 23. November 2026 10:${String(i).padStart(2, "0")}<br><b>An:</b> Eva Beispiel &lt;eva@example.org&gt;<br><b>Betreff:</b> AW: Unterlagen<o:p></o:p></p></div></div>`;
  }
  return html + "</body></html>";
}

function newsletter(): string {
  const zelle = '<td style="padding:4px;font-family:Arial"><a href="https://example.com/x?id=1234567890">Angebot der Woche</a> &ndash; nur heute &amp; morgen</td>';
  return `<html><body>${`<table><tr>${zelle.repeat(8)}</tr></table>`.repeat(5000)}</body></html>`;
}

function klartext(): string {
  let t = "Antwort oben.\n\n";
  for (let d = 1; d <= 20; d++) t += `${">".repeat(d - 1)}${d > 1 ? " " : ""}Am 23.11.2026 um 10:${String(d).padStart(2, "0")} schrieb P${d} <p${d}@example.com>:\n${`${">".repeat(d)} Zeile mit zitiertem Inhalt, die etwas länger ist als üblich.\n`.repeat(3000)}\n`;
  return t;
}

describe.skipIf(!process.env.ZERLEGER_LEISTUNG && !STRENG)("Leistung (heavy --exclusive)", () => {
  tempoIt("5-MB-Mails in unter 200 ms", (t) => {
    const faelle: [string, { html?: string; text?: string }][] = [
      ["Gmail-Kette, Tiefe 20, Bilder", { html: gmailKette() }],
      ["Outlook-Kette, Tiefe 20", { html: outlookKette() }],
      ["Newsletter ohne Zitat", { html: newsletter() }],
      ["Klartext, „>“-Tiefe 20", { text: klartext() }],
    ];
    for (const [name, e] of faelle) {
      const groesse = (e.html ?? e.text ?? "").length;
      zerlege(e);
      const wert = schnellster(() => zerlege(e), 5);
      console.log(`${name}: ${(groesse / 1e6).toFixed(1)} MB, ${wert.ms.toFixed(1)} ms`);
      expect(groesse).toBeGreaterThan(4_000_000);
      t.unter(name, wert, 200);
    }
  });

  tempoIt("Verlauf über 200 Nachrichten in unter 30 ms", (t) => {
    const A = { name: "Anna", email: "anna@example.com" };
    const B = { name: "Bernd", email: "bernd@example.org" };
    const thread: MailMessage[] = [];
    let body = "Start.";
    for (let i = 0; i < 200; i++) {
      const date = new Date(Date.parse("2026-11-01T08:00:00Z") + i * 3600_000).toISOString();
      const von = i % 2 ? A : B;
      thread.push({ id: `l${i}`, mailboxId: "m", folderId: "f", conversationId: "L", direction: "in", from: von, to: [i % 2 ? B : A], cc: [], subject: "AW: Projekt", body, date, read: true, done: false, flagged: false, attachments: [] });
      body = `Antwort ${i}.\n\nVon: ${von.name} <${von.email}>\nGesendet: ${date}\nAn: x\nBetreff: AW: Projekt\n\n${body}`.slice(0, 20_000);
    }
    for (const m of thread) zerlegeMail(m);
    const wert = schnellster(() => baueVerlauf(thread, thread, zerlegeMail), 5);
    console.log(`baueVerlauf 200 Nachrichten: ${wert.ms.toFixed(2)} ms`);
    t.unter("baueVerlauf 200 Nachrichten", wert, 30);
  });
});
