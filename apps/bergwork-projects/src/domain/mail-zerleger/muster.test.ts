import { expect, it } from "vitest";
import { istMobilSignatur } from "./muster";
// Handy-Signaturen: die schnelle Vorprüfung (erstes Wort) darf keine Form der vollen Muster verlieren.

it("Vorprüfung verliert keine Form (ein Beispiel je Zweig beider Muster)", () => {
  const ja = ["Von meinem iPhone gesendet", "Gesendet von meinem Samsung", "Gesendet mit der GMX App", "Gesendet von Mail für Windows", "Sent from my iPhone", "Sent from Mail for Windows", "Sent from Yahoo Mail on Android", "Sent via BlackBerry", "Sent with ProtonMail", "Get Outlook for iOS", "Outlook für Android herunterladen", "Holen Sie sich Outlook für iOS", "Diese Nachricht wurde von meinem Android Mobiltelefon gesendet.", "Envoyé de mon iPhone", "Envoyé depuis mon mobile", "Inviato da iPhone", "Inviato dal mio Samsung", "Enviado desde mi iPhone", "Enviado do meu iPhone", "Verzonden vanaf mijn iPhone", "Wysłane z mojego iPhone", "Samsung cihazımdan gönderildi", "iPhone'umdan gönderildi", "Odesláno z iPhonu", "Skickat från min iPhone", "Sendt fra min iPhone", "Lähetetty iPhonesta", "Elküldve iPhone-ról", "Отправлено с iPhone", "Gesendet von Outlook für iOS", "Envoyé à partir de Outlook pour iOS", "Inviato da Outlook per Android", "Enviado de Outlook para iOS", "Verzonden vanuit Outlook voor Android", "Sent from Gmail", "Get Outlook for iOS<https://aka.ms/o0ukef>", "SENT FROM MY IPHONE", "Get Outlook for Android (HTTPS://aka.ms/x)"];
  for (const s of ja) expect(istMobilSignatur(s), s).toBe(true);
  for (const s of ["Sehr geehrte Damen und Herren,", "Sent", "Gesendet: Montag, 23. November 2026 10:02", "Von: Max Muster <max@example.com>", "Outlook"]) expect(istMobilSignatur(s), s).toBe(false);
});
