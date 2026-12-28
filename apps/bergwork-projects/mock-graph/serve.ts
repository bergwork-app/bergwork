// Mock-Graph-Server als lokaler HTTP-Server (Web-Vorschau mit `?graphMock=http://127.0.0.1:4545`, Dev Proxy,
// Tauri-Ende-zu-Ende-Tests). Start: `npx vite-node mock-graph/serve.ts -- --port 4545 [--personal] [--origin https://graph.microsoft.com]
// [--no-consent [--nur-konto]] [--admin] [--alles] [--fresh]` (ohne Admin-Zustimmung, dazu streng wie Microsofts
// Standardrichtlinie; angemeldet als Globaler Admin; alles der einen Liste erteilt; ohne Bergwork-Einrichtung)`
// Die Anmeldung läuft wie bei Entra: /{tenant}/oauth2/v2.0/authorize (leitet sofort mit Code zurück) und /token (PKCE).

import http from "node:http";
import { createMockGraph, type MockGraph } from "../src/graph/mock/server";
import { createValidator } from "../src/graph/mock/openapi";
import { buero, teamControl } from "./buero";
import { zweiteEinrichtung } from "./zweite-einrichtung";

export interface ServeOptions {
  port?: number;
  personal?: boolean;
  /** Adresse in nextLink/deltaLink (hinter Dev Proxy: https://graph.microsoft.com) */
  origin?: string;
  validate?: boolean;
  /** ohne Admin-Zustimmung starten (bis `/{tenant}/v2.0/adminconsent`) */
  noConsent?: boolean;
  /** dazu Microsofts Standardrichtlinie: ohne Admin-Zustimmung nur das Konto (`--nur-konto`) */
  nurKonto?: boolean;
  /** angemeldete Person ist Globaler Administrator (`--admin`) */
  admin?: boolean;
  /** schon alles der einen Liste erteilt, auch TeamMember.ReadWrite.All, Channel.Delete.All, Sites.Manage.All (`--alles`) */
  alles?: boolean;
  /** Unternehmen ohne Bergwork-Einrichtung */
  fresh?: boolean;
  /** wie Florians Büro: Einrichtung in einer Bibliothek ohne Team, Alex verbunden, aber nicht im Firmenteam (mock-graph/buero.ts) */
  buero?: boolean;
  /** dazu: Einrichtung ohne Firmenteam („Ohne Team“ gewählt) */
  ohneTeam?: boolean;
  /** Tobias hat selbst eingerichtet, Jana vorher auf einer anderen SharePoint-Seite (mock-graph/zweite-einrichtung.ts) */
  zweiteEinrichtung?: boolean;
  /** OneNote antwortet so viel später (ms, #307) */
  oneNoteDelayMs?: number;
}

export function serveMockGraph(options: ServeOptions = {}): Promise<{ mock: MockGraph; url: string; close(): Promise<void> }> {
  const port = options.port ?? 4545;
  const origin = options.origin ?? `http://127.0.0.1:${port}`;
  const mock = createMockGraph({ kind: options.personal ? "personal" : "work", origin, validate: options.validate === false ? undefined : createValidator(), adminConsent: !options.noConsent, nurKonto: options.nurKonto, admin: options.admin, optionalConsent: options.alles, datenConsent: options.alles, fresh: options.fresh, oneNoteDelayMs: options.oneNoteDelayMs });
  if (options.buero) buero(mock, { ohneTeam: options.ohneTeam });
  if (options.zweiteEinrichtung) zweiteEinrichtung(mock);
  let slow: { match: RegExp; ms: number } | null = null;
  const server = http.createServer(async (req, res) => {
    // Web-Vorschau ruft den Mock aus dem Browser auf
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type, prefer, if-match, client-request-id, range");
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader("access-control-expose-headers", "etag, retry-after, location, request-id, content-range");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
    // Langsame Ablage für Tests (tests/hintergrund.spec.ts): `POST /$bergwork-slow?match=<RegExp>&ms=<n>` verzögert jede
    // Anfrage, deren Adresse oder Inhalt (auch in $batch) passt; ohne `match` aus
    if (req.url?.startsWith("/$bergwork-slow")) {
      const q = new URL(req.url, "http://x").searchParams;
      slow = q.get("match") ? { match: new RegExp(q.get("match")!), ms: Number(q.get("ms") ?? 3000) } : null;
      res.writeHead(204).end();
      return;
    }
    // Fehler einspeisen (tests/mail-unklar.spec.ts): `POST /$bergwork-inject` mit { method?, path (RegExp-Text), status,
    // after?, times?, retryAfter? } – `after`: erst ausführen, dann den Fehler melden (Antwort verloren)
    // `DELETE /$bergwork-inject`: alle noch offenen eingeschleusten Fehler zurücknehmen (tests/gruppenchat-unklar.spec.ts)
    if (req.url?.startsWith("/$bergwork-inject") && req.method === "DELETE") {
      mock.clearInjections();
      res.writeHead(204).end();
      return;
    }
    if (req.url?.startsWith("/$bergwork-inject") && req.method === "POST" && body) {
      const i = JSON.parse(body.toString("utf8")) as { method?: string; path: string; status: number; after?: boolean; times?: number; header?: string; retryAfter?: number };
      mock.inject({ method: i.method, path: new RegExp(i.path), status: i.status, after: i.after, times: i.times, header: i.header, retryAfter: i.retryAfter });
      res.writeHead(204).end();
      return;
    }
    // Gesendete Kopie erst nach `ms` auffindbar (Postausgang, Suche; zugestellt wird sofort): `POST /$bergwork-gesendet?ms=<n>`
    if (req.url?.startsWith("/$bergwork-gesendet") && req.method === "POST") {
      mock.gesendetVerzoegern(Number(new URL(req.url, "http://x").searchParams.get("ms") ?? 0));
      res.writeHead(204).end();
      return;
    }
    // Abrufe der Download-Adressen (#366, tests/punktwolke-online-366.spec.ts): `GET /$bergwork-downloads`
    if (req.url?.startsWith("/$bergwork-downloads")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mock.downloads));
      return;
    }
    // Teammitglied aufnehmen/entfernen (tests/voraussetzungen.spec.ts): `POST /$bergwork-team?add=<adresse>|remove=<adresse>`
    if (req.url?.startsWith("/$bergwork-team")) {
      res.writeHead(teamControl(mock, new URL(req.url, "http://x")) ? 204 : 404).end();
      return;
    }
    // Außenwirkung (domain/aussen.ts, tests/termin-einladungen.spec.ts): `GET /$bergwork-post` = was Exchange an andere
    // verschickt hätte (Einladung/Aktualisierung/Absage), `DELETE` leert die Liste – nur Mock-Nachbildung
    if (req.url?.startsWith("/$bergwork-post")) {
      if (req.method === "DELETE") mock.clearPost();
      // dazu alle schreibenden Kalender-Aufrufe (POST/PATCH/DELETE …/events) seit dem Start
      const writes = mock.allRequests().filter((r) => /\/events/.test(r.path) && r.method !== "GET").map((r) => ({ method: r.method, path: r.path, attendees: ((r.body as { attendees?: { emailAddress?: { address?: string } }[] } | undefined)?.attendees ?? []).map((a) => a.emailAddress?.address) }));
      // Gruppenchats (tests/gruppenchat-unklar.spec.ts): Themen der Chats im Mandanten und Zahl der Anlage-Aufrufe
      const chats = [...mock.tenant.chats.values()].map((c) => ({ topic: (c.topic as string | null | undefined) ?? null }));
      const chatCreates = mock.allRequests().filter((r) => r.method === "POST" && r.path.split("?")[0] === "/chats").length;
      // Gruppenchat-Suche (mit client-request-id) und Chat-Abgleich (ohne) getrennt, je mit Status
      const lists = mock.allRequests().filter((r) => r.method === "GET" && r.path.startsWith("/me/chats"));
      const chatLists = lists.map((r) => ({ search: !!r.headers?.["client-request-id"], status: r.status }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ post: mock.post(), writes, chats, chatCreates, chatLists }));
      return;
    }
    // Postfach eines Empfängers lesen (tests/signatur-287.spec.ts): `GET /$bergwork-inbox?address=<adresse>` = was dort
    // angekommen ist (ohne Entwürfe), mit Text und Anhängen – nur Mock-Nachbildung
    if (req.url?.startsWith("/$bergwork-inbox") && req.method === "GET") {
      const address = new URL(req.url, "http://x").searchParams.get("address") ?? "";
      const box = mock.mailbox(address);
      const mails = box ? [...box.messages.values()].filter((m) => !m.isDraft).map((m) => ({ subject: m.subject, body: m.body, attachments: (m._attachments ?? []).map((a) => ({ name: a.name, isInline: !!a.isInline, contentId: a.contentId ?? null })) })) : [];
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mails));
      return;
    }
    // Mail von außen zustellen (tests/termin-einladungen.spec.ts): `POST /$bergwork-receive?to=<adresse>` mit
    // { subject, from, to?, cc? }
    if (req.url?.startsWith("/$bergwork-receive") && req.method === "POST") {
      const to = new URL(req.url, "http://x").searchParams.get("to") ?? "";
      mock.receive(to, JSON.parse(body?.toString("utf8") ?? "{}"));
      res.writeHead(204).end();
      return;
    }
    // Termin im Kalender eines Kollegen (tests/frei-gebucht.spec.ts): `POST /$bergwork-event?owner=<adresse>` mit
    // { subject, start, end (ISO, UTC), showAs } – wie in dessen Outlook angelegt, ohne Einladung
    if (req.url?.startsWith("/$bergwork-event") && req.method === "POST" && body) {
      const owner = new URL(req.url, "http://x").searchParams.get("owner") ?? "";
      const e = JSON.parse(body.toString("utf8")) as { subject: string; start: string; end: string; showAs?: string };
      const id = `AAMkAD-evt-${Math.random().toString(36).slice(2, 10)}`;
      const at = (iso: string) => ({ dateTime: new Date(iso).toISOString().replace(/Z$/, ""), timeZone: "UTC" });
      mock.mailbox(owner).events.set(id, { id, subject: e.subject, start: at(e.start), end: at(e.end), isAllDay: false, type: "singleInstance", showAs: e.showAs ?? "busy", isOrganizer: true, changeKey: "x", isCancelled: false, attendees: [] });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id }));
      return;
    }
    // Kalenderfreigabe eines Kollegen (tests/ms-pruefen.spec.ts): `POST /$bergwork-calendar?owner=<adresse>&access=denied|limited|none|read|edit|ohneExchange`
    // (`denied` = nur Frei/Gebucht, `none` = auch Frei/Gebucht verweigert)
    if (req.url?.startsWith("/$bergwork-calendar")) {
      const q = new URL(req.url, "http://x").searchParams;
      const access = q.get("access") as "denied" | "limited" | "none" | "read" | "edit" | "ohneExchange" | null;
      const owner = q.get("owner");
      // `ohneExchange`: Konto ohne Exchange-Postfach (Cloud-Admin), Kalender 404 MailboxNotEnabledForRESTAPI
      if (owner && access === "ohneExchange") mock.ohneExchange(owner);
      else if (owner && access) mock.mailbox(owner).calendarAccess = access;
      res.writeHead(owner && access ? 204 : 400).end();
      return;
    }
    // OneNote-Seite einspielen (tests/notizen-290.spec.ts): `POST /$bergwork-onenote` mit { title, html, resources: [{ key,
    // mime, b64 }], inkml? } – Ressourcen als {{key}} im HTML
    if (req.url?.startsWith("/$bergwork-onenote") && body) {
      const page = mock.oneNotePage(JSON.parse(body.toString("utf8")));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(page));
      return;
    }
    // HTML-Mail einspielen (scripts/perf-mailbody.mjs): `POST /$bergwork-mail` mit { subject, from, html, inline: [{ name,
    // contentId, contentType, contentBytes }] } – wie eine Planner-Benachrichtigung (rein eingebettete Bilder, hasAttachments false)
    if (req.url?.startsWith("/$bergwork-mail") && body) {
      const m = JSON.parse(body.toString("utf8")) as { subject: string; from: string; html: string; /** Eingang (ISO), Standard jetzt */ date?: string; inline?: { name: string; contentId: string; contentType: string; contentBytes: string }[] };
      const msg = mock.receive(mock.seed.me, { subject: m.subject, from: m.from });
      msg.body = { contentType: "html", content: m.html };
      msg.hasAttachments = false;
      if (m.date) msg.receivedDateTime = msg.sentDateTime = m.date;
      for (const a of m.inline ?? []) msg._attachments.push({ id: `AAMkAD-att-${Math.random().toString(36).slice(2, 10)}`, name: a.name, contentType: a.contentType, size: Math.floor((a.contentBytes.length * 3) / 4), isInline: true, contentId: a.contentId, _content: a.contentBytes });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: msg.id }));
      return;
    }
    if (slow && slow.match.test(`${req.url} ${body?.toString("utf8") ?? ""}`)) await new Promise((r) => setTimeout(r, slow!.ms));
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const response = await mock.handle(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers, body }));
    const out: Record<string, string> = {};
    response.headers.forEach((v, k) => (out[k] = v));
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({
        mock,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      }),
    ),
  );
}

// Direkt gestartet: dauerhaft laufen lassen
const argv = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
// vite-node gibt den Skriptnamen nicht in argv weiter (nur die Argumente nach `--`): Start mit `--port` erkennen
if (argv.some((a) => a.endsWith("serve.ts")) || argv.includes("--port")) {
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  void serveMockGraph({ port: Number(arg("port") ?? 4545), personal: argv.includes("--personal"), origin: arg("origin"), noConsent: argv.includes("--no-consent"), nurKonto: argv.includes("--nur-konto"), admin: argv.includes("--admin"), alles: argv.includes("--alles"), fresh: argv.includes("--fresh"), buero: argv.includes("--buero"), ohneTeam: argv.includes("--ohne-team"), zweiteEinrichtung: argv.includes("--zweite-einrichtung"), oneNoteDelayMs: Number(arg("onenote-delay") ?? 0) || undefined }).then(({ url, mock }) => {
    console.log(`Mock-Graph läuft auf ${url} (${mock.seed.me}); Token: POST ${url}/mock/login`);
  });
}
