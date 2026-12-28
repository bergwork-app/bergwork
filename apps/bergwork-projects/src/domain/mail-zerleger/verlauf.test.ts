// Vertragstests für Zuordnung und Verlauf (zerleger-brief.md): Florians Beispiel mit zwei Zwischenmails, mehrfach
// zitierte Zwischenmail, Zeit ohne Zone, Absender nur mit Namen, Abzweig/Herkunft über References, Hop nur über Zitat,
// geteilte Kopie und Original, 200 Nachrichten.

import { describe, expect, it } from "vitest";
import type { MailMessage } from "../types";
import { baueVerlauf, kette, ordneZu, threadTitel, zerlege, zerlegeMail } from "./index";
import { schnellster, tempoIt } from "../../testing/tempo";

const ICH = { name: "Ich Selbst", email: "ich@buero.example" };
const A = { name: "Anna Albers", email: "anna@a.example" };
const B = { name: "Bernd Berger", email: "bernd@b.example" };

let n = 0;
function mail(p: Partial<MailMessage> & Pick<MailMessage, "from" | "to" | "subject" | "body" | "date">): MailMessage {
  n++;
  return { id: p.id ?? `m${n}`, mailboxId: "mb", folderId: "f", conversationId: p.conversationId ?? "c1", direction: p.from.email === ICH.email ? "out" : "in", cc: [], read: true, done: false, flagged: false, attachments: [], ...p };
}

const TAGE = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
/** Outlook-Kopf (deutsch), Wanduhr in MEZ ohne Zone */
function kopf(von: { name: string; email: string }, an: { name: string; email: string }[], utc: string, betreff: string) {
  const d = new Date(Date.parse(utc) + 3600_000);
  const t = `${TAGE[d.getUTCDay()]}, ${d.getUTCDate()}. ${MONATE[d.getUTCMonth()]} ${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  return `Von: ${von.name} <${von.email}>\nGesendet: ${t}\nAn: ${an.map((x) => `${x.name} <${x.email}>`).join("; ")}\nBetreff: ${betreff}\n\n`;
}

const art = (v: ReturnType<typeof baueVerlauf>) => v.map((e) => (e.art === "nachricht" ? `N:${e.mail.id}` : e.art === "zwischen" ? `Z:${e.e.kopf.from?.name}` : `S:${e.richtung}:${e.nachThread}:${e.grund}`));

describe("Verlauf", () => {
  it("Florians Beispiel: zwei Zwischenmails in der richtigen Reihenfolge", () => {
    const m1 = mail({ id: "m1", from: ICH, to: [A], subject: "Neue Halle", date: "2026-11-24T08:00:00Z", body: "Hallo Anna,\nwo genau sollen wir abstecken?\nGruß" });
    const fwdAB = `Bernd, kannst du das beantworten?\n\n${kopf(ICH, [A], m1.date, "Neue Halle")}${m1.body}`;
    const antwortBA = `Anna, am Nordgiebel.\n\n${kopf(A, [B], "2026-11-24T09:05:00Z", "WG: Neue Halle")}${fwdAB}`;
    const m4 = mail({ id: "m4", from: A, to: [ICH], subject: "WG: AW: WG: Neue Halle", date: "2026-11-24T14:00:00Z", body: `Siehe Bernds Antwort unten.\n\n${kopf(B, [A], "2026-11-24T13:10:00Z", "AW: WG: Neue Halle")}${antwortBA}` });
    const v = baueVerlauf([m4, m1], [m1, m4], zerlegeMail);
    expect(art(v)).toEqual(["N:m1", "Z:Anna Albers", "Z:Bernd Berger", "N:m4"]);
    const z = v.filter((e) => e.art === "zwischen");
    // e.art: wie die Zwischenmail in der nächsten steckt; e.inhalt.eingebettet.art: was sie selbst einbettet
    expect(z.map((e) => (e.art === "zwischen" ? [e.aus, e.e.art, e.e.kopf.to[0]?.email, e.e.inhalt.eingebettet?.art] : null))).toEqual([
      ["m4", "antwort", B.email, "weiterleitung"],
      ["m4", "weiterleitung", A.email, "antwort"],
    ]);
    expect(kette(zerlegeMail(m4)).map((e) => e.kopf.from?.email)).toEqual([B.email, A.email, ICH.email]);
  });

  it("Zwischenmail in zwei späteren Nachrichten zitiert → einmal, auchIn", () => {
    const m1 = mail({ id: "x1", conversationId: "c2", from: ICH, to: [A], subject: "Angebot", date: "2026-11-20T08:00:00Z", body: "Bitte um Angebot." });
    const zwischen = `Bernd, bitte prüfen.\n\n${kopf(ICH, [A], m1.date, "Angebot")}${m1.body}`;
    const k2 = `${kopf(A, [B], "2026-11-20T09:00:00Z", "WG: Angebot")}${zwischen}`;
    const m2 = mail({ id: "x2", conversationId: "c2", from: B, to: [ICH], subject: "AW: WG: Angebot", date: "2026-11-21T08:00:00Z", body: `Angebot kommt morgen.\n\n${k2}` });
    const m3 = mail({ id: "x3", conversationId: "c2", from: B, to: [ICH], subject: "AW: WG: Angebot", date: "2026-11-22T08:00:00Z", body: `Hier das Angebot.\n\n${k2}` });
    const v = baueVerlauf([m1, m2, m3], [m1, m2, m3], zerlegeMail);
    expect(art(v)).toEqual(["N:x1", "Z:Anna Albers", "N:x2", "N:x3"]);
    const z = v.find((e) => e.art === "zwischen");
    expect(z?.art === "zwischen" && [z.aus, z.auchIn]).toEqual(["x2", ["x3"]]);
  });

  it("Zeit ohne Zone ±14 h, Absender nur mit Namen", () => {
    const m1 = mail({ id: "t1", from: A, to: [ICH], subject: "Termin", date: "2026-11-24T08:00:00Z", body: "Passt Donnerstag um 8 Uhr?" });
    const zit = (utc: string, von: string) => zerlege({ text: `Ja.\n\nVon: ${von}\nGesendet: ${kopf(A, [], utc, "").split("\n")[1]!.slice(11)}\nAn: Ich Selbst\nBetreff: Termin\n\nPasst Donnerstag um 8 Uhr?` }).eingebettet!;
    // Wanduhr 13 h daneben (Absender in Asien), nur der Name
    const e = zit("2026-11-24T20:00:00Z", "Anna Albers");
    expect(e.kopf.from).toEqual({ name: "Anna Albers", email: "" });
    expect(ordneZu(e, [m1], zerlegeMail)).toEqual({ mailId: "t1", sicher: true, gruende: ["absender", "zeit", "betreff", "text"] });
    // „Albers, Anna“ ist derselbe Name
    expect(ordneZu(zit("2026-11-24T08:00:00Z", "Albers, Anna"), [m1], zerlegeMail)?.gruende).toContain("absender");
    // 20 h daneben und anderer Text: keine Zuordnung
    const fremd = zerlege({ text: `Ja.\n\n${kopf(A, [ICH], "2026-11-25T04:00:00Z", "Termin")}Ganz anderer Inhalt hier.` }).eingebettet!;
    expect(ordneZu(fremd, [m1], zerlegeMail)).toBeNull();
    // anderer Absender: nie
    const anderer = zerlege({ text: `Ja.\n\n${kopf(B, [ICH], m1.date, "Termin")}${m1.body}` }).eingebettet!;
    expect(ordneZu(anderer, [m1], zerlegeMail)).toBeNull();
  });

  it("Abzweig über References und Herkunft im anderen Thread", () => {
    const m1 = mail({ id: "r1", conversationId: "T1", from: ICH, to: [A], subject: "Pläne", date: "2026-11-20T08:00:00Z", body: "Anbei die Pläne.", internetMessageId: "<r1@x>" });
    const m2 = mail({ id: "r2", conversationId: "T1", from: A, to: [ICH], subject: "AW: Pläne", date: "2026-11-20T09:00:00Z", body: "Danke.", internetMessageId: "<r2@x>", references: ["<r1@x>"] });
    const n1 = mail({ id: "s1", conversationId: "T2", from: A, to: [B], subject: "WG: Pläne", date: "2026-11-21T08:00:00Z", body: "Zur Info.", internetMessageId: "<s1@x>", references: ["<r1@x>"] });
    const alle = [m1, m2, n1];
    expect(art(baueVerlauf([m1, m2], alle, zerlegeMail))).toEqual(["N:r1", "S:abzweig:T2:kopf", "N:r2"]);
    const ab = baueVerlauf([m1, m2], alle, zerlegeMail)[1]!;
    expect(ab).toEqual({ art: "sprung", richtung: "abzweig", nachThread: "T2", nachMail: "s1", beiMail: "r1", grund: "kopf" });
    expect(baueVerlauf([n1], alle, zerlegeMail)).toEqual([{ art: "sprung", richtung: "herkunft", nachThread: "T1", nachMail: "r1", grund: "kopf" }, expect.objectContaining({ art: "nachricht" })]);
  });

  it("Antwort in eigener Unterhaltung (#277): beantwortete Nachricht als Karte davor, Herkunft-Zeile bleibt", () => {
    const m1 = mail({ id: "u1", conversationId: "U1", from: A, to: [ICH], subject: "Frage", date: "2026-11-20T08:00:00Z", body: "Geht das?", internetMessageId: "<u1@x>" });
    const m2 = mail({ id: "u2", conversationId: "U1", from: ICH, to: [A], subject: "AW: Frage", date: "2026-11-20T09:00:00Z", body: "Ja, geht.", internetMessageId: "<u2@x>", references: ["<u1@x>"] });
    const n1 = mail({ id: "v1", conversationId: "U2", from: A, to: [ICH], subject: "Automatische Antwort: AW: Frage", date: "2026-11-20T09:01:00Z", body: "Bin nicht da.", internetMessageId: "<v1@x>", references: ["<u1@x>", "<u2@x>"] });
    const alle = [m1, m2, n1];
    expect(art(baueVerlauf([n1], alle, zerlegeMail))).toEqual(["S:herkunft:U1:kopf", "N:u2", "N:v1"]);
    // Unterhaltung U1 bleibt: beide eigenen Karten, Abzweig nach der beantworteten
    expect(art(baueVerlauf([m1, m2], alle, zerlegeMail))).toEqual(["N:u1", "N:u2", "S:abzweig:U2:kopf"]);
  });

  it("Hop nur über Zitat (ohne References)", () => {
    const m1 = mail({ id: "q1", conversationId: "Q1", from: ICH, to: [A], subject: "Kostenschätzung", date: "2026-11-20T08:00:00Z", body: "Hier die Schätzung für Bauteil C." });
    const n1 = mail({ id: "q2", conversationId: "Q2", from: A, to: [B], subject: "WG: Kostenschätzung", date: "2026-11-21T08:00:00Z", body: `Bernd, zur Info.\n\n${kopf(ICH, [A], m1.date, "Kostenschätzung")}${m1.body}` });
    const alle = [m1, n1];
    expect(art(baueVerlauf([n1], alle, zerlegeMail))).toEqual(["S:herkunft:Q1:zitat", "N:q2"]);
    expect(art(baueVerlauf([m1], alle, zerlegeMail))).toEqual(["N:q1", "S:abzweig:Q2:zitat"]);
  });

  it("geteilte Kopie und Original nur einmal", () => {
    const o = mail({ id: "o1", from: A, to: [ICH], subject: "Info", date: "2026-11-20T08:00:00Z", body: "Text", internetMessageId: "<o1@x>" });
    const k = mail({ id: "k1", mailboxId: "share:p1", from: A, to: [ICH], subject: "Info", date: "2026-11-20T08:00:00Z", body: "Text", internetMessageId: "<o1@x>", shared: { projectId: "p1", by: "u2", at: "2026-11-20T09:00:00Z", sourceMailId: "o9" } });
    expect(art(baueVerlauf([k, o], [k, o], zerlegeMail))).toEqual(["N:o1"]);
  });

  tempoIt("200 Nachrichten in unter 30 ms (Zerlegen gemerkt)", (t) => {
    const thread: MailMessage[] = [];
    let body = "Start der Unterhaltung.";
    for (let i = 0; i < 200; i++) {
      const von = i % 2 ? A : B;
      const date = new Date(Date.parse("2026-11-01T08:00:00Z") + i * 3600_000).toISOString();
      const m = mail({ id: `p${i}`, conversationId: "P", from: von, to: [i % 2 ? B : A], subject: i ? "AW: Projekt" : "Projekt", date, body });
      thread.push(m);
      body = `Antwort ${i + 1}: weiter so.\n\n${kopf(von, m.to, date, m.subject)}${body}`.slice(0, 20_000);
    }
    for (const m of thread) zerlegeMail(m);
    baueVerlauf(thread, thread, zerlegeMail);
    // bestes von drei Läufen (die Messung soll den Verlauf messen, nicht eine Speicherbereinigung dazwischen)
    let v = baueVerlauf(thread, thread, zerlegeMail);
    const wert = schnellster(() => (v = baueVerlauf(thread, thread, zerlegeMail)));
    console.log(`baueVerlauf 200 Nachrichten: ${wert.ms.toFixed(2)} ms`);
    expect(v.filter((e) => e.art === "nachricht")).toHaveLength(200);
    expect(v.filter((e) => e.art === "zwischen")).toHaveLength(0);
    t.unter("baueVerlauf 200 Nachrichten", wert, 30);
  });
});

describe("Thread-Titel", () => {
  it("Präfixe in allen gängigen Sprachen, mehrfach", () => {
    expect(threadTitel("AW: WG: RE: Fwd: Neue Halle")).toBe("Neue Halle");
    expect(threadTitel("Antw: TR: SV: VS: R: I: RV: Doorst: Odp: YNT: Test")).toBe("Test");
    expect(threadTitel("Re[2]: RE : FW:Fwd: Angebot")).toBe("Angebot");
    expect(threadTitel("[EXTERN] AW: Plan")).toBe("Plan");
    expect(threadTitel("回复：转发: 会议")).toBe("会议");
    expect(threadTitel("Rechnung: 12345")).toBe("Rechnung: 12345");
    expect(threadTitel("Ideen für Fwd-Regeln")).toBe("Ideen für Fwd-Regeln");
    expect(threadTitel("")).toBe("");
  });
});
