// Büro-Tag (docs/BUERO-TAG.md): gemeinsame Teile der Prüfstrecke tests/buero-tag*.spec.ts.
// Ein Mock-Mandant für alle; je Person bzw. Gerät ein eigener Browser-Kontext (eigener Speicher = eigenes Gerät).
// Alle Störungen sitzen hier in den Browser-Routen, nicht im Mock: so läuft dieselbe Strecke unverändert gegen 0.1.19,
// 0.1.21 und jeden Fix-Zweig (der Mock jedes Stands bleibt, wie er ist).
//  - Büro-Takt: Abgleiche dauern lange und folgen fast lückenlos (Büro-Protokolle 24.11.: Abgleich Median 40–47 s,
//    p90 135–170 s, Pause dazwischen Median 17–21 s; Planner allein 30–55 s je Abgleich). Lesen von Planner und Ablage
//    wird je Anfrage verzögert, und eine Schleife je Gerät stößt Abgleich auf Abgleich an. BUERO_TAG_TEMPO = Anteil der
//    echten Dauer (1 = wie im Büro, Standard 0.15).
//  - Verzögertes Auflisten (eventual consistency): Neu Angelegtes (Planner-Aufgaben/-Buckets, To-Do-Aufgaben,
//    Teams-Kanäle) fehlt eine Weile in den Listen, einzeln abrufbar bleibt es – wie Planner und Teams.
//  - je Gerät: 429 mit Retry-After, Zeitüberschreitung nach Ausführung, offline.
// Nach jedem Schritt prüft `Day.check` die Invarianten auf ALLEN Geräten, nicht nur das, was der Schritt ändert.
import { expect, test, type Browser, type BrowserContext, type Page, type Route, type TestInfo } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { freePort } from "./free-port";
import { klassisch } from "./darstellung";

const env = process.env;
/** Anteil der echten Büro-Dauer (Abgleich, Pausen, Verzögerungen) */
export const TEMPO = Number(env.BUERO_TAG_TEMPO ?? 0.15);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Mock-Mandant

export interface Tenant {
  url: string;
  projectsLibrary: string;
  users: string[];
  /** Neu Angelegtes: Graph-ID → Zeitpunkt und Art (für das verzögerte Auflisten) */
  created: Map<string, { at: number; kind: Lag }>;
  /** Wie lange Neues in Listen fehlt (ms, je Art); 0 = sofort gelistet */
  lag: Record<Lag, number>;
  /** wie oft eine Liste gekürzt wurde (Beleg, dass die Verzögerung gegriffen hat), je Art */
  hidden: Record<Lag, number>;
  stop(): void;
}
export type Lag = "plannerTask" | "plannerBucket" | "todoTask" | "channel";

const mocks: ChildProcess[] = [];

/** Mock-Mandant auf freiem Port (`--fresh`: ohne berg:work-Einrichtung) */
export async function startTenant(flags: string[] = []): Promise<Tenant> {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), ...flags], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = (await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as { projectsLibrary: string; users: string[] } | null;
    if (info) {
      const stop = () => {
        try {
          process.kill(-child.pid!, "SIGTERM");
        } catch {
          child.kill();
        }
      };
      return { url: `http://127.0.0.1:${port}`, projectsLibrary: info.projectsLibrary, users: info.users, created: new Map(), lag: { plannerTask: 0, plannerBucket: 0, todoTask: 0, channel: 0 }, hidden: { plannerTask: 0, plannerBucket: 0, todoTask: 0, channel: 0 }, stop };
    }
    await sleep(300);
  }
  throw new Error(`Mock-Graph auf ${port} startet nicht`);
}

export function stopTenants() {
  for (const m of mocks.splice(0)) {
    try {
      process.kill(-m.pid!, "SIGTERM");
    } catch {
      m.kill();
    }
  }
}

const tokens = new Map<string, string>();
/** Graph direkt (wie ein Blick ins echte SharePoint/Planner/Teams), als die genannte Person – ohne Störungen */
export async function graph<T = any>(t: Tenant, user: string, path: string, init: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}): Promise<T> {
  let token = tokens.get(`${t.url}|${user}`);
  if (!token) {
    const login = await fetch(`${t.url}/mock/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user }) });
    token = ((await login.json()) as { access_token: string }).access_token;
    tokens.set(`${t.url}|${user}`, token);
  }
  const res = await fetch(`${t.url}/v1.0${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(init.raw !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
    body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
  if (!res.ok) throw new Error(`Graph ${init.method ?? "GET"} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  if (!text) return undefined as T;
  // kaputtes JSON (von Hand gespeichert, BT14) als Text zurückgeben – sonst hielt readItem die unveränderte Datei für „weg“
  if (!/^\s*[[{]/.test(text)) return text as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

// ---------------------------------------------------------------- Personen und Geräte

export interface Device {
  /** z. B. „Florian (PC)“ */
  label: string;
  user: string;
  ctx: BrowserContext;
  page: Page;
  /** Graph-Anfragen, die etwas ändern, mit Antwortstatus */
  writes: { method: string; url: string; status: number; at: number }[];
  /** Hinweise/Toasts, die das Gerät gezeigt hat */
  toasts: string[];
  /** Seitenfehler (uncaught) */
  errors: string[];
  disturbances: Disturbance[];
  /** Büro-Takt an (Abgleich auf Abgleich) */
  takt: boolean;
  /** kein Netz zu Microsoft 365 (die App selbst bleibt geladen, wie die Desktop-App) */
  offline: boolean;
  /** Beobachtungen aus dem App-Protokoll (z. B. „kein Zugriff (403/404): …“), kein Fund */
  notes: Set<string>;
}

export interface Disturbance {
  /** Graph-Pfad ohne /v1.0 (bei $batch: Pfad der Teilanfrage) samt Inhalt, als RegExp */
  match: RegExp;
  method?: string;
  /** "429": Too Many Requests mit Retry-After; "timeout-after": ausgeführt, Antwort geht verloren; "slow": Antwort nach ms */
  kind: "429" | "timeout-after" | "slow";
  times: number;
  ms?: number;
}

/** Verzögerung je lesender Anfrage im Büro-Takt (ms bei TEMPO 1): Planner und Ablage sind die langsamen Teile */
const SLOW_READS: { match: RegExp; ms: number }[] = [
  { match: /\/planner\/(plans\/[^/?]+\/(tasks|buckets)|tasks\/[^/?]+\/details)/, ms: 9_000 },
  { match: /\/groups\/[^/?]+\/planner\/plans|\/planner\/plans\?/, ms: 6_000 },
  { match: /\/drives\/[^/?]+\/(items\/[^/?]+\/(children|delta)|root\/(children|delta))|\/delta\b/, ms: 2_500 },
  { match: /\/teams\/[^/?]+\/channels(\?|$)/, ms: 1_500 },
];

const LISTS: { match: RegExp; kind: Lag }[] = [
  { match: /\/planner\/plans\/[^/?]+\/tasks(\?|$)/, kind: "plannerTask" },
  { match: /\/planner\/plans\/[^/?]+\/buckets(\?|$)/, kind: "plannerBucket" },
  { match: /\/todo\/lists\/[^/?]+\/tasks(\?|$)/, kind: "todoTask" },
  { match: /\/teams\/[^/?]+\/(all)?channels(\?|$)/, kind: "channel" },
];
const CREATES: { match: RegExp; kind: Lag }[] = [
  { match: /\/planner\/tasks(\?|$)/, kind: "plannerTask" },
  { match: /\/planner\/buckets(\?|$)/, kind: "plannerBucket" },
  { match: /\/todo\/lists\/[^/?]+\/tasks(\?|$)/, kind: "todoTask" },
  { match: /\/teams\/[^/?]+\/channels(\?|$)/, kind: "channel" },
];

const rel = (t: Tenant, url: string) => url.slice(t.url.length).replace(/^\/v1\.0/, "");

/** Liste ohne das, was gerade erst angelegt wurde (Planner/Teams listen Neues verzögert) */
function hideFresh(t: Tenant, path: string, body: any): boolean {
  const list = LISTS.find((l) => l.match.test(path));
  if (!list || !t.lag[list.kind] || !Array.isArray(body?.value)) return false;
  const before = body.value.length;
  body.value = body.value.filter((x: { id?: string }) => {
    const c = x.id ? t.created.get(x.id) : undefined;
    return !c || Date.now() - c.at >= t.lag[c.kind];
  });
  if (body.value.length !== before) t.hidden[list.kind] += 1;
  return body.value.length !== before;
}

function noteCreated(t: Tenant, path: string, method: string, status: number, body: any) {
  if (method !== "POST" || status >= 300 || !body?.id) return;
  const c = CREATES.find((x) => x.match.test(path));
  if (c) t.created.set(body.id, { at: Date.now(), kind: c.kind });
}

/** Hülle bedienbar: Projektleiste bzw. im schmalen Fenster ihre Symbolleiste (#320) */
const HUELLE = ".workspace > .sidebar-slot .sidebar, .app-rail";

export async function openDevice(browser: Browser, t: Tenant, user: string, label: string): Promise<Device> {
  // BUERO_TAG_BREITE=754: halbes Büro-Fenster (1920 × 1080 bei 125 %, #320) – Projektleiste als Symbolleiste
  const ctx = await browser.newContext({ locale: "de-DE", viewport: { width: Number(process.env.BUERO_TAG_BREITE) || 1440, height: 900 } });
  await klassisch(ctx);
  const page = await ctx.newPage();
  const dev: Device = { label, user, ctx, page, writes: [], toasts: [], errors: [], disturbances: [], takt: false, offline: false, notes: new Set() };
  page.on("pageerror", (e) => dev.errors.push(String(e.message).slice(0, 300)));
  page.on("crash", () => dev.errors.push("Seite abgestürzt"));
  // verweigerte Zugriffe als Beobachtung (Herkunft von „Kein Zugriff auf …“, Ordner, die nicht entstehen)
  page.on("response", (r) => {
    if (!r.url().startsWith(t.url) || (r.status() !== 403 && !(r.status() === 404 && r.request().method() !== "GET"))) return;
    dev.notes.add(`${r.status()} ${r.request().method()} ${rel(t, r.url()).replace(/[?].*$/, "").replace(/(b!|itm|plan-|ch-)[\w-]+/g, "$1…").slice(0, 120)}`);
  });
  page.on("console", (m) => {
    const text = m.text();
    if (/kein Zugriff \(403\/404\)|Berechtigungen zurückgenommen|als gelöscht markiert|angelegt, aber noch nicht gelistet/.test(text)) dev.notes.add(text.slice(0, 200));
  });
  page.on("requestfinished", async (req) => {
    if (!req.url().startsWith(t.url) || req.method() === "GET" || req.method() === "OPTIONS") return;
    const res = await req.response().catch(() => null);
    dev.writes.push({ method: req.method(), url: rel(t, req.url()), status: res?.status() ?? 0, at: Date.now() });
  });
  await ctx.route(`${t.url}/**`, (route) => {
    if (dev.offline) return route.abort("internetdisconnected");
    if (!route.request().url().startsWith(`${t.url}/v1.0/`)) return route.fallback();
    return handle(t, dev, route);
  });
  return dev;
}

async function handle(t: Tenant, dev: Device, route: Route) {
  const req = route.request();
  const method = req.method();
  if (method === "OPTIONS") return route.fallback();
  const path = rel(t, req.url());
  const post = req.postData() ?? "";
  const batch = /^\/\$batch/.test(path);
  let subs: { id: string; method: string; url: string; body?: unknown }[] = [];
  if (batch) {
    try {
      subs = (JSON.parse(post) as { requests: typeof subs }).requests.map((r) => ({ ...r, url: r.url.startsWith("/") ? r.url : `/${r.url}` }));
    } catch {
      subs = [];
    }
  }
  const parts = batch ? subs.map((s) => ({ id: String(s.id), method: s.method, path: s.url, body: JSON.stringify(s.body ?? "") })) : [{ id: "", method, path, body: post }];
  // Störung je Gerät
  const d = dev.disturbances.find((x) => x.times > 0 && parts.some((p) => (!x.method || x.method === p.method) && x.match.test(`${p.path} ${p.body}`)));
  if (d) {
    d.times -= 1;
    if (d.kind === "429") return route.fulfill({ status: 429, headers: { "retry-after": "1", "access-control-allow-origin": "*", "access-control-expose-headers": "retry-after" }, json: { error: { code: "TooManyRequests", message: "Büro-Tag: 429" } } });
    if (d.kind === "timeout-after") {
      // ausgeführt, aber die Antwort kommt nie an (WLAN weg, Zeitüberschreitung)
      const res = await route.fetch().catch(() => null);
      if (res) await afterResponse(t, parts, batch, res.status(), await res.text().catch(() => ""));
      return route.abort("timedout");
    }
    await sleep(d.ms ?? 5_000);
  }
  // Büro-Takt: lesende Anfragen an Planner und Ablage brauchen Zeit
  if (dev.takt && TEMPO > 0) {
    const ms = Math.max(0, ...parts.filter((p) => p.method === "GET").map((p) => SLOW_READS.find((s) => s.match.test(p.path))?.ms ?? 0));
    if (ms) await sleep(ms * TEMPO * (0.6 + Math.random() * 0.8));
  }
  const watch = parts.some((p) => (p.method === "POST" && CREATES.some((c) => c.match.test(p.path))) || (p.method === "GET" && LISTS.some((l) => l.match.test(p.path))));
  if (!watch) return route.fallback();
  const res = await route.fetch().catch(() => null);
  if (!res) return route.abort("failed");
  const text = await res.text();
  const changed = await afterResponse(t, parts, batch, res.status(), text);
  return route.fulfill({ response: res, body: changed ?? text });
}

/** Neu Angelegtes merken, Listen um gerade Angelegtes kürzen; gibt den geänderten Inhalt zurück */
async function afterResponse(t: Tenant, parts: { id: string; method: string; path: string }[], batch: boolean, status: number, text: string): Promise<string | undefined> {
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  let changed = false;
  if (!batch) {
    noteCreated(t, parts[0]!.path, parts[0]!.method, status, body);
    if (parts[0]!.method === "GET") changed = hideFresh(t, parts[0]!.path, body);
  } else {
    const responses = (body?.responses ?? []) as { id: string; status: number; body?: any }[];
    for (const p of parts) {
      // Teilantworten über die ID der Teilanfrage (die App zählt ab 0, Graph ordnet die Antworten beliebig)
      const r = responses.find((x) => String(x.id) === p.id);
      if (!r) continue;
      noteCreated(t, p.path, p.method, r.status, r.body);
      if (p.method === "GET" && hideFresh(t, p.path, r.body)) changed = true;
    }
  }
  return changed ? JSON.stringify(body) : undefined;
}

/** Offline zu Microsoft 365 (Anmeldung und Graph), die App bleibt geladen. Im Browser sperrte ctx.setOffline auch den
 *  Vite-Server, nachgeladene Module scheiterten dann – das gibt es in der Desktop-App nicht */
export async function setOffline(dev: Device, on: boolean) {
  dev.offline = on;
  // wie das Betriebssystem: navigator.onLine und die Ereignisse online/offline (die App pausiert dann statt zu warten)
  await dev.page
    .evaluate((o) => {
      Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => !o });
      window.dispatchEvent(new Event(o ? "offline" : "online"));
    }, on)
    .catch(() => undefined);
}

/** Warteschlange des Geräts (Beleg, wenn etwas nicht ankommt): Art, Versuche, Pause, nächster Versuch in s */
export async function queueSummary(dev: Device): Promise<string> {
  return dev.page
    .evaluate(async () => {
      const { graphSync } = await window.__bergworkMod("graph/boot");
      const q = (graphSync() as unknown as { queue?: { ops: { kind?: string; attempts?: number; paused?: string; nextAt?: number; error?: string }[] } } | null)?.queue;
      if (!q) return "keine Warteschlange";
      return q.ops.slice(0, 8).map((o) => `${o.kind ?? "?"} Versuche ${o.attempts ?? 0}${o.paused ? ` Pause ${o.paused}` : ""} in ${Math.round(((o.nextAt ?? Date.now()) - Date.now()) / 1000)} s${o.error ? ` (${String(o.error).slice(0, 60)})` : ""}`).join("; ") || "leer";
    })
    .catch((e) => `nicht lesbar: ${String(e).slice(0, 80)}`);
}

/** Störung für die nächsten passenden Anfragen dieses Geräts (null: alle aus) */
export function disturb(dev: Device, d: Disturbance | null) {
  if (d) dev.disturbances.push(d);
  else dev.disturbances.length = 0;
}

/** Anmelden und den ersten Start durchlaufen, welcher Pfad auch kommt (Einrichten, Beitreten, Gerät dazu) */
export async function signIn(dev: Device, t: Tenant, opts: { setup?: (page: Page) => Promise<void>; join?: boolean } = {}) {
  const { page } = dev;
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(t.url)}&graphUser=${encodeURIComponent(dev.user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click({ timeout: 120_000 });
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  // zweites Gerät derselben Person: ohne Einrichtungsfenster direkt in die App
  await expect(page.locator(".fr-root").or(page.locator(HUELLE)).first()).toBeVisible({ timeout: 60_000 });
  if (opts.setup) await opts.setup(page);
  // Kollege bzw. zweites Gerät: die Einrichtung muss gefunden werden (sonst richtete er eine zweite ein)
  // (Kollege: „Du trittst … bei“; zweites Gerät derselben Person: ohne Rückfrage in die App)
  if (opts.join) {
    const joined = page.getByRole("heading", { name: /Du trittst .* bei|berg:work für / }).first().or(page.locator(HUELLE)).first();
    await expect(joined, "Einrichtung gefunden (Beitritt bzw. direkt in die App)").toBeVisible({ timeout: 60_000 });
    if (await page.getByRole("heading", { name: /noch nicht eingerichtet/ }).isVisible().catch(() => false)) throw new Error("Einrichtung nicht gefunden: „noch nicht eingerichtet“");
  }
  // Zeitgrenze statt Rundenzahl: unter Last brauchen die Schritte (Abgleich, Prüfungen) länger als 24 Runden à 500 ms
  // (Büro-Tag seit 24.11. 15:45: je Lauf ein Ablauf an dieser Stelle verloren); geprüft wird dasselbe
  const until = Date.now() + 60_000;
  for (let i = 0; Date.now() < until && (await page.locator(".fr-root").count()); i += 1) {
    const go = page.getByRole("button", { name: "Ohne Rundgang loslegen" }).first();
    if (await go.isVisible().catch(() => false)) {
      await go.click();
      continue;
    }
    // Beitreten statt Einrichten; „Später einrichten“ nur, wenn es nach langem Warten nichts anderes gibt
    if (i >= 16) {
      const later = page.getByRole("button", { name: "Später einrichten" }).first();
      if (await later.isVisible().catch(() => false)) {
        await later.click();
        continue;
      }
    }
    const next = page.locator(".fr-foot").getByRole("button", { name: /Weiter|Überspringen|Beitreten|Übernehmen/ }).first();
    if (await next.isVisible().catch(() => false)) await next.click().catch(() => undefined);
    await page.waitForTimeout(500);
  }
  const stuck = (await page.locator(".fr-root").count()) ? await page.locator(".fr-root").getByRole("heading").first().textContent().catch(() => null) : null;
  await expect(page.locator(".fr-root"), `Einrichtung geschlossen${stuck ? ` (offen: „${stuck.trim()}“)` : ""}`).toHaveCount(0);
  await expect(page.locator(HUELLE)).toBeVisible({ timeout: 30_000 });
  await calm(page);
  await watchToasts(dev);
}

/** Florian richtet die Firma ein: Hauptablage per Link, jeder Ordner ein Projekt, Firmenpostfach, Firmenteam */
export async function setupCompany(dev: Device, t: Tenant) {
  const domain = dev.user.split("@")[1]!;
  const next = (p: Page) => p.locator(".fr-foot").getByRole("button", { name: "Weiter" }).click();
  await signIn(dev, t, {
    setup: async (p: Page) => {
      await expect(p.getByRole("heading", { name: "Für eure Firma ist berg:work noch nicht eingerichtet" })).toBeVisible({ timeout: 30_000 });
      await next(p);
      await p.getByRole("textbox", { name: "Link einfügen" }).fill(t.projectsLibrary);
      await p.getByRole("button", { name: "Öffnen", exact: true }).click();
      await p.getByRole("button", { name: "Diesen Ordner verwenden" }).click();
      await expect(p.getByRole("heading", { name: "Projekte übernehmen" })).toBeVisible({ timeout: 30_000 });
      await next(p);
      await expect(p.getByRole("heading", { name: "Firmenpostfach" })).toBeVisible();
      await p.getByRole("textbox", { name: "Adresse des Firmenpostfachs" }).fill(`info@${domain}`);
      await p.getByRole("button", { name: "Prüfen" }).click();
      await next(p);
      await expect(p.getByRole("heading", { name: "Team & Rechte" })).toBeVisible();
      await p.getByRole("radio", { name: /berg:work Projects/ }).click();
    },
  });
  // Einrichtung an der Hauptablage schreiben lassen, bevor jemand beitritt
  await syncNow(dev);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const meta = (await folderChildren(t, dev.user, t.projectsLibrary).catch(() => [])).find((x) => x.name === ".bergwork");
    if (meta) {
      const kids = (await graph(t, dev.user, `/drives/${meta.parentReference!.driveId}/items/${meta.id}/children`).catch(() => ({ value: [] }))).value as { name: string }[];
      if (kids.some((k) => k.name === "einrichtung.json")) return;
    }
    await syncNow(dev).catch(() => undefined);
    await sleep(1_000);
  }
  throw new Error("Einrichtung nach 60 s nicht an der Hauptablage");
}

/** Hinweiskarten und Rundgang-Angebot wegklicken, sobald sie im Weg sind (ein Mensch klickt sie auch weg) */
export async function calm(page: Page) {
  await page.addLocatorHandler(page.locator(".tour-offer"), async () => {
    await page.locator(".tour-offer").getByRole("button", { name: /Später|Nein|Schließen/ }).first().click({ timeout: 3_000 }).catch(() => undefined);
  });
  await page.addLocatorHandler(page.locator(".tip-card"), async () => {
    const card = page.locator(".tip-card");
    await card.getByRole("button", { name: /Keine Tipps mehr|Verstanden/ }).first().click({ timeout: 3_000 }).catch(() => undefined);
  });
}

async function watchToasts(dev: Device) {
  await dev.page.exposeFunction("__bueroToast", (text: string) => dev.toasts.push(text)).catch(() => undefined);
  await installToastWatch(dev.page);
}
async function installToastWatch(page: Page) {
  await page
    .evaluate(() => {
      const w = window as unknown as { __bueroToast(t: string): void; __bueroWatch?: boolean };
      if (w.__bueroWatch) return;
      w.__bueroWatch = true;
      const seen = new WeakSet<Element>();
      const scan = () => {
        for (const el of document.querySelectorAll(".app-toast, .hw-line.is-error, .hw-line.is-warn, [role='alert']")) {
          if (seen.has(el)) continue;
          seen.add(el);
          w.__bueroToast(`${el.className}|${(el.textContent ?? "").trim().slice(0, 200)}`);
        }
      };
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
      scan();
    })
    .catch(() => undefined);
}

/** Nur den Hash wechseln: page.goto("#/…") lüde ohne ?graphMock= neu */
export async function go(page: Page, hash: string) {
  await page.evaluate((h) => (location.hash = h), hash);
}

/**
 * Höchstdauer eines Neustarts bis zur wieder bedienbaren Hülle (Seite laden, Anmelden, in der Web-Vorschau samt
 * Neubeginn). Gemessen auf Oracle, BT18 10× auf 03605e6b6 (26.11., Dauer steht in den Beobachtungen): 3,8–5,9 s,
 * Median 4,4 s; der rote 46d8ae28c brauchte rund 10,5 s. Grenze 3× Median – ein Neustart, der länger braucht, ist
 * selbst ein Fund und kein Grund, länger zu warten.
 */
export const RESTART_MS = 13_000;

/** Neustart des Programms: Seite neu laden (Speicher des Geräts bleibt). Die Dauer steht in den Beobachtungen. */
export async function restart(dev: Device) {
  const t0 = Date.now();
  const left = () => Math.max(1_000, RESTART_MS - (Date.now() - t0));
  const slow = (what: string) => `Neustart ${dev.label}: ${what} nach ${RESTART_MS / 1000} s nicht da`;
  // ohne `?seed=…`: mit Prüfdaten-Parameter ersetzte die Web-Vorschau den gespeicherten Stand (store/variant.ts)
  const u = new URL(dev.page.url());
  u.searchParams.delete("seed");
  await dev.page.goto(u.toString());
  await expect(dev.page.locator(HUELLE), slow("Hülle")).toBeVisible({ timeout: left() });
  const shown = Date.now() - t0;
  // Anmeldung wie die echte App: Rust liest das Konto beim Start aus graph-account.json (Token im Schlüsselbund) und der
  // Abgleich startet von selbst. Die Mock-Anmeldung der Vorschau hält die Sitzung nur im Speicher der Seite – ohne
  // diesen Schritt startete nach dem Neuladen kein Abgleich (nur /mock/login, Mails mit 401; Rückmeldung 24.11.)
  const restored = await dev.page
    .evaluate(async () => {
      const boot = await window.__bergworkMod("graph/boot");
      for (let i = 0; i < 50 && !boot.graphSync(); i++) await new Promise((r) => setTimeout(r, 100));
      const g = boot.graphSync();
      if (!g) return "kein Abgleich";
      if (await boot.graphAuth()?.account()) return "schon angemeldet";
      await g.login();
      return "wieder angemeldet";
    })
    .catch((e) => `Fehler: ${String(e).slice(0, 120)}`);
  if (restored.startsWith("Fehler") || restored === "kein Abgleich") dev.errors.push(`Neustart: Anmeldung nicht wiederhergestellt (${restored})`);
  // Nur Web-Vorschau: sie speichert den Zustand ohne den Modus (platform/persist.ts `saveEnvelope`, Zweig
  // `platform.kind === "web"`). Nach dem Neuladen gilt er als Beispieldaten, die erneute Anmeldung beginnt neu
  // („Neubeginn: aus-demo“) und liest alles wie beim ersten Abgleich – bis dahin steht die Verbindungsseite statt der
  // Hülle. Die Desktop-App speichert Modus und Zustand (Journal, persist.test.ts „Modus … nach dem Schnappschuss“) und
  // beginnt beim selben Konto nicht neu. Der Neustart ist erst fertig, wenn die Hülle wieder da ist (BT18 auf Oracle
  // 26.11.: Verbindungsseite 6 s, die Tab-Leiste fehlte in dieser Zeit).
  await expect
    .poll(
      () =>
        dev.page.evaluate(async () => {
          const { getState } = await window.__bergworkMod("store/store");
          const { shellReady } = await window.__bergworkMod("domain/selectors");
          const s = getState();
          return s.signedIn && shellReady(s) && !document.querySelector(".welcome") && !!document.querySelector(".sidebar, .app-rail");
        }),
      { timeout: left(), message: slow("bedienbare Hülle nach der Anmeldung") },
    )
    .toBe(true);
  const fresh = await dev.page
    .evaluate(async () => (await window.__bergworkMod("platform/applog")).recentLog().some((l) => l.includes("Neubeginn")))
    .catch(() => false);
  dev.notes.add(`Neustart: Hülle nach ${(shown / 1000).toFixed(1)} s, bedienbar nach ${((Date.now() - t0) / 1000).toFixed(1)} s (${restored}${fresh ? ", Neubeginn" : ""})`);
  await installToastWatch(dev.page);
  if (dev.takt) await startTakt(dev);
}

/** Ein Abgleich, der NACH diesem Aufruf beginnt (ein laufender wird erst abgewartet) */
export async function syncNow(dev: Device) {
  // nie endlos: ein hängender Abgleich ist selbst ein Fund (Seitenfehler-Prüfung sieht ihn nicht)
  const ms = Math.max(120_000, 600_000 * TEMPO);
  const done = await dev.page.evaluate(async (limit) => {
    const { graphSync } = await window.__bergworkMod("graph/boot");
    const g = graphSync();
    if (!g) return true;
    const run = (async () => {
      await g.syncNow();
      await g.syncNow();
      return true;
    })();
    return Promise.race([run, new Promise<boolean>((r) => setTimeout(() => r(false), limit))]);
  }, ms);
  if (!done) dev.errors.push(`Abgleich endet nicht (über ${Math.round(ms / 1000)} s)`);
}

/** Alle Geräte gleichen nacheinander ab (Runden), danach ist alles bei allen angekommen */
export async function settle(devs: Device[], rounds = 2) {
  for (let i = 0; i < rounds; i++) for (const d of devs) if (!d.page.isClosed()) await syncNow(d).catch(() => undefined);
}

/** Büro-Takt: Abgleich auf Abgleich mit kurzer Pause (wie im Büro), langsame Lesezugriffe an */
export async function startTakt(dev: Device) {
  dev.takt = true;
  const gap = Math.max(300, 19_000 * TEMPO);
  await dev.page.evaluate(async (g) => {
    const w = window as unknown as { __bueroTakt?: boolean };
    if (w.__bueroTakt) return;
    w.__bueroTakt = true;
    const { graphSync } = await window.__bergworkMod("graph/boot");
    void (async () => {
      while (w.__bueroTakt) {
        await graphSync()?.syncNow().catch(() => undefined);
        await new Promise((r) => setTimeout(r, g * (0.5 + Math.random())));
      }
    })();
  }, gap);
}
export async function stopTakt(dev: Device) {
  dev.takt = false;
  await dev.page.evaluate(() => void ((window as unknown as { __bueroTakt?: boolean }).__bueroTakt = false)).catch(() => undefined);
}

/** Zustand des Geräts lesen (nur zum Prüfen; bedient wird über die Oberfläche) */
export async function state<T>(dev: Device, pick: string): Promise<T> {
  return dev.page.evaluate(async (code) => {
    const { getState } = await window.__bergworkMod("store/store");
    const sel = await window.__bergworkMod("domain/selectors");
    return new Function("s", "sel", `return (${code})(s, sel)`)(getState(), sel);
  }, pick);
}

export const projectId = (dev: Device, name: string) => state<string | null>(dev, `(s) => s.projects.find((p) => !p.archived && p.name === ${JSON.stringify(name)})?.id ?? null`);

// ---------------------------------------------------------------- Bedienung

export const menuItem = (page: Page, text: string | RegExp) => page.locator("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']").filter({ hasText: text }).last();
export const projectRow = (page: Page, name: string) => page.locator(".sidebar .project-row").filter({ has: page.locator(".project-name", { hasText: name }) }).first();

/**
 * Projektzeile sichtbar machen: „Alle“ wie „Meine“ (alle-wie-meine) legt ein Projekt ohne Offenes in die zugeklappte
 * Gruppe „Nichts offen“ bzw. „Erledigt“ – zugeklappte Gruppen aufklappen, bevor die Zeile gesucht wird
 */
/** Volle Projektleiste: im schmalen Fenster (Symbolleiste, #320) über den obersten Knopf einblenden */
export async function showSidebar(page: Page) {
  const toggle = page.locator(".app-rail-toggle");
  if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await expect(page.locator(".app-rail-flyout .sidebar")).toBeVisible();
  }
}

export async function revealProject(page: Page, name: string) {
  await showSidebar(page);
  const row = projectRow(page, name);
  if (!(await row.isVisible().catch(() => false))) {
    const closed = page.locator('.sidebar .sidebar-group .app-group-head button[aria-expanded="false"]');
    for (let i = await closed.count(); i > 0; i--) await closed.first().click();
  }
  return row;
}

/** Projektliste „Alle“ bzw. „Meine“ */
export async function listFilter(page: Page, which: "Alle" | "Meine") {
  await showSidebar(page);
  await page.locator(".sidebar").getByRole("radio", { name: which, exact: true }).first().click();
}

/** Projekt öffnen (über die Seitenleiste „Alle“) und den Reiter wählen */
export async function openProject(page: Page, name: string, tab: "tasks" | "mail" | "files" | "calendar" | "chat" = "tasks") {
  await listFilter(page, "Alle");
  await (await revealProject(page, name)).click();
  await page.locator(`.tab[data-tab="${tab}"]`).first().click();
}

/** Neue Aufgabe in Spalte `col` (0 = erste) im Board des offenen Projekts */
export async function newTask(page: Page, title: string, col = 0) {
  const column = page.locator(".tk-board section.tk-col").nth(col);
  await column.locator(".tk-col-add").click();
  const input = page.getByRole("textbox", { name: "Titel der neuen Aufgabe" });
  await input.fill(title);
  await input.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator(".tk-card", { hasText: title })).toHaveCount(1, { timeout: 15_000 });
}

/** Play an einer Karte im Board */
export async function play(page: Page, title: string) {
  const card = page.locator(".tk-card", { hasText: title }).first();
  await card.hover();
  await card.getByRole("button", { name: "Tätigkeit starten" }).click();
  await expect(card.getByRole("button", { name: "Tätigkeit pausieren" })).toBeVisible();
}

// ---------------------------------------------------------------- Invarianten

export interface Expectation {
  /** Projekte (Name) mit Offenem dieser Person (Adresse): nie unter „Erledigt“/„Nichts offen“ */
  activeFor?: Record<string, string[]>;
  /** Aufgaben (Titel), die im Board ihres Projekts stehen müssen – bei allen Geräten */
  tasksInBoard?: { project: string; title: string; on?: string[] }[];
  /** Projektordner, die es in der Hauptablage genau einmal geben muss */
  projectFolders?: string[];
  /** Projekte (Name), die genau einen Teams-Kanal haben dürfen (kein Doppel im Team) */
  oneChannel?: string[];
  /** erlaubte Löschungen in der Ablage (Graph-Pfad als RegExp) */
  allowDelete?: RegExp[];
  /** Stempeluhr-Leiste nicht prüfen */
  noTimeBar?: boolean;
  /** Fehlermeldungen, die hier einen Grund haben (Text als RegExp) */
  allowToast?: RegExp[];
}

export interface Finding {
  step: string;
  device: string;
  rule: string;
  detail: string;
}

/** Protokoll eines Ablaufs: Schritte, Funde, Laufzeit */
export class Day {
  findings: Finding[] = [];
  steps: { name: string; ms: number; ok: boolean; error?: string }[] = [];
  private t0 = Date.now();
  constructor(
    public devices: Device[],
    public tenant: Tenant,
    private info: TestInfo,
  ) {}

  find(step: string, device: string, rule: string, detail: string) {
    this.findings.push({ step, device, rule, detail });
    expect.soft(`${rule}: ${detail}`, `[${step}] ${device}`).toBe("");
  }

  /** Ein Schritt: Fehler beim Bedienen zählen als Fund, der Ablauf läuft weiter; danach Invarianten */
  async step(name: string, fn: () => Promise<void>, expectation: Expectation | (() => Expectation) = {}) {
    const t = Date.now();
    let ok = true;
    let error: string | undefined;
    await test.step(name, async () => {
      try {
        await fn();
      } catch (e) {
        ok = false;
        error = String((e as Error).message ?? e).split("\n")[0]!.slice(0, 300);
        this.find(name, "-", "Ablauf", error);
        for (const d of this.devices) await d.page.screenshot({ path: this.info.outputPath(`${slug(name)}-${slug(d.label)}.png`) }).catch(() => undefined);
      }
      await this.check(name, typeof expectation === "function" ? expectation() : expectation);
    });
    this.steps.push({ name, ms: Date.now() - t, ok, error });
  }

  /** Erwartung, die erst nach dem Abgleich gelten muss (z. B. „sieht der Kollege es?“): Fund statt Abbruch */
  soft(step: string, device: string, rule: string, ok: boolean, detail: string) {
    if (ok) return;
    this.find(step, device, rule, detail);
    for (const d of this.devices) if (!d.page.isClosed()) void d.page.screenshot({ path: this.info.outputPath(`${slug(rule)}-${slug(d.label)}-${this.findings.length}.png`) }).catch(() => undefined);
  }

  async check(step: string, exp: Expectation) {
    for (const d of this.devices) {
      if (d.page.isClosed()) continue;
      const page = d.page;
      // 1) keine doppelten Projekte (Zustand: nicht archivierte mit gleichem Namen; Seitenleiste)
      const names = await state<string[]>(d, `(s) => s.projects.filter((p) => !p.archived).map((p) => p.name)`).catch(() => [] as string[]);
      const dupP = dups(names);
      if (dupP.length) this.find(step, d.label, "Projekt doppelt", dupP.join(", "));
      // 2) offene Projekte nie unter „Erledigt“ / „Nichts offen“
      for (const p of exp.activeFor?.[d.user] ?? []) {
        const group = await state<string | null>(d, `(s, sel) => { const p = s.projects.find((x) => !x.archived && x.name === ${JSON.stringify(p)}); return p ? sel.personalGroup(s, p.id) : null; }`).catch((e) => `Fehler: ${String(e).slice(0, 80)}`);
        if (group === "done" || group === "none" || group === null || group?.startsWith("Fehler")) this.find(step, d.label, "Projekt mit Offenem unter Erledigt", `${p} → „${group}“`);
        const dom = await sidebarGroup(page, p);
        if (dom === "done") this.find(step, d.label, "Projekt mit Offenem unter Erledigt (Seitenleiste)", p);
      }
      // 3) Buckets: kein Name doppelt je Projekt
      const bucketDups = await state<string[]>(d, `(s) => { const out = []; const by = new Map(); for (const b of s.buckets ?? []) { const k = b.projectId + "|" + String(b.name ?? "").trim().toLowerCase(); by.set(k, (by.get(k) ?? 0) + 1); } for (const [k, n] of by) if (n > 1) { const p = s.projects.find((x) => x.id === k.split("|")[0]); out.push((p?.name ?? k) + ": " + k.split("|")[1] + " ×" + n); } return out; }`).catch(() => [] as string[]);
      if (bucketDups.length) this.find(step, d.label, "Bucket doppelt", bucketDups.join("; "));
      // 4) Aufgaben im Board ihres Projekts, nicht gelöscht, genau einmal
      for (const tk of exp.tasksInBoard ?? []) {
        if (tk.on && !tk.on.includes(d.label)) continue;
        const r = await state<string>(d, `(s) => { const p = s.projects.find((x) => !x.archived && x.name === ${JSON.stringify(tk.project)}); if (!p) return "Projekt fehlt"; const ts = s.tasks.filter((x) => x.projectId === p.id && x.title === ${JSON.stringify(tk.title)}); if (!ts.length) return "fehlt"; const live = ts.filter((x) => !x.deleted); if (!live.length) return "als gelöscht markiert"; if (live.length > 1) return "doppelt (" + live.length + ")"; return s.buckets.find((b) => b.id === live[0].bucketId && b.projectId === p.id) ? "ok" : "ohne Spalte im Board"; }`).catch((e) => `Fehler: ${String(e).slice(0, 80)}`);
        if (r !== "ok") this.find(step, d.label, "Aufgabe nicht im Board", `${tk.project} › ${tk.title}: ${r}`);
      }
      // 5) Stempeluhr-Leiste (Standard an, nie ausgeschaltet)
      if (!exp.noTimeBar) {
        const cls = await page.locator(".app").first().getAttribute("class").catch(() => "");
        if (cls?.includes("no-timebar")) this.find(step, d.label, "Stempeluhr-Leiste fehlt", "unten keine Leiste, obwohl nie ausgeschaltet");
      }
      // 6) Fehlermeldungen ohne Grund, Seitenfehler
      const errs = d.toasts.filter((x) => /is-error|is-warn|alert/.test(x.split("|")[0]!) || /fehlgeschlagen|Fehler|nicht möglich|Kein Zugriff|nicht gespeichert|konnte nicht/i.test(x.split("|")[1] ?? "")).filter((x) => !(exp.allowToast ?? []).some((r) => r.test(x)));
      if (errs.length) this.find(step, d.label, "Fehlermeldung", [...new Set(errs.map((x) => x.split("|")[1]))].join(" / "));
      d.toasts.length = 0;
      if (d.errors.length) this.find(step, d.label, "Seitenfehler", d.errors.join(" / "));
      d.errors.length = 0;
      // 7) nichts gelöscht (außer ausdrücklich erlaubt)
      // eigene Hilfsdateien der App (.bergwork/ablauf-*.json, tmp) sind keine Daten; ebenso die Planner-Sperren in der Ablage
      // des Firmenteams (.bergwork/sperren/plan-*.json bzw. ablauf-*.json, #356: freigeben = löschen, wie bestand-team)
      const ownFile = (url: string) => /\.bergwork\/(ablauf-[^/]*\.json|tmp\/|sperren\/(plan|ablauf)-[^/:?]+\.json)/.test((() => { try { return decodeURIComponent(url); } catch { return url; } })());
      const deletes = d.writes.filter((w) => w.method === "DELETE" && /\/drives?\/|\/items\//.test(w.url) && !ownFile(w.url) && !(exp.allowDelete ?? []).some((r) => r.test(w.url)));
      if (deletes.length) this.find(step, d.label, "Löschung in der Ablage", deletes.map((w) => w.url.slice(0, 120)).join(" / "));
      d.writes.length = 0;
    }
    const who = this.devices[0]!.user;
    // 8) Ablage (SharePoint direkt): kein Projektordner doppelt, keine Kopie „(1)“
    if (exp.projectFolders?.length) {
      const items = await libraryFolders(this.tenant, who).catch(() => [] as string[]);
      const dup = dups(items.map((n) => n.toLowerCase()));
      if (dup.length) this.find(step, "SharePoint", "Ordner doppelt", dup.join(", "));
      const copies = items.filter((n) => / \(\d+\)$/.test(n));
      if (copies.length) this.find(step, "SharePoint", "Ordner-Kopie", copies.join(", "));
      for (const f of exp.projectFolders) if (!items.includes(f)) this.find(step, "SharePoint", "Projektordner fehlt", f);
    }
    // 9) Teams: höchstens ein Kanal je Projekt (gleicher Name = Doppel)
    if (exp.oneChannel?.length) {
      const names = await teamChannels(this.tenant, who).catch(() => [] as string[]);
      for (const p of exp.oneChannel) {
        const n = names.filter((x) => x.toLowerCase() === p.toLowerCase() || x.toLowerCase().startsWith(`${p.toLowerCase()} `)).length;
        if (n > 1) this.find(step, "Teams", "Kanal doppelt", `${p} ×${n}`);
      }
    }
  }

  /** Bericht (JSON) für die Release-Prüfung */
  report(name: string) {
    const out = { name, tempo: TEMPO, ms: Date.now() - this.t0, verzoegert: this.tenant.hidden, beobachtungen: Object.fromEntries(this.devices.map((d) => [d.label, [...d.notes]])), steps: this.steps, findings: this.findings };
    const dir = env.BUERO_TAG_OUT;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/${name}.json`, JSON.stringify(out, null, 2));
    }
    writeFileSync(this.info.outputPath(`${name}.json`), JSON.stringify(out, null, 2));
    console.log(`[büro-tag] ${name}: ${out.steps.length} Schritte, ${out.findings.length} Funde, ${Math.round(out.ms / 1000)} s, verzögert gelistet ${JSON.stringify(out.verzoegert)}`);
    for (const f of out.findings) console.log(`[büro-tag]   ✗ [${f.step}] ${f.device}: ${f.rule} – ${f.detail}`);
    for (const [d, notes] of Object.entries(out.beobachtungen)) for (const n of notes) console.log(`[büro-tag]   · ${d}: ${n}`);
    return out;
  }

  async close() {
    for (const d of this.devices) {
      await stopTakt(d);
      await d.ctx.close().catch(() => undefined);
    }
  }
}

/** Gruppe der Zeile in der Seitenleiste (nur sichtbar, wenn die Liste gerade „Meine“ zeigt) */
async function sidebarGroup(page: Page, name: string): Promise<string | null> {
  return page
    .evaluate((n) => {
      const mine = document.querySelector<HTMLElement>(".sidebar [role='radio'][aria-checked='true']")?.textContent?.trim();
      if (mine !== "Meine") return null;
      for (const row of document.querySelectorAll<HTMLElement>(".sidebar .project-row")) {
        if (row.querySelector(".project-name")?.textContent?.trim() !== n) continue;
        return row.closest<HTMLElement>(".sidebar-group")?.dataset.group ?? null;
      }
      return null;
    }, name)
    .catch(() => null);
}

const shareId = (link: string) => `u!${btoa(link).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}`;

/** Inhalt eines SharePoint-/OneDrive-Ordners per Link */
export async function folderChildren(t: Tenant, user: string, link: string): Promise<{ name: string; folder?: unknown; file?: unknown; id: string; parentReference?: { driveId: string } }[]> {
  const item = await graph(t, user, `/shares/${shareId(link)}/driveItem`);
  const list = await graph(t, user, `/drives/${item.parentReference.driveId}/items/${item.id}/children?$top=999`);
  return list.value.map((x: any) => ({ ...x, parentReference: { driveId: item.parentReference.driveId } }));
}

/** Unterordner der Hauptablage (Projekt-Bibliothek) – direkt aus dem Mock-SharePoint */
export async function libraryFolders(t: Tenant, user: string): Promise<string[]> {
  return (await folderChildren(t, user, t.projectsLibrary)).filter((x) => x.folder && !x.name.startsWith(".")).map((x) => x.name);
}

/** Kanäle des Firmenteams (alle Teams des Benutzers) */
export async function teamChannels(t: Tenant, user: string): Promise<string[]> {
  const teams = (await graph(t, user, `/me/joinedTeams`)).value as { id: string }[];
  const out: string[] = [];
  for (const tm of teams) out.push(...((await graph(t, user, `/teams/${tm.id}/channels`)).value as { displayName: string }[]).map((c) => c.displayName));
  return out;
}

/** projekt.json eines Projekts (per Projekt-ID) in der Hauptablage: Pfad und Inhalt */
export async function projectDoc(t: Tenant, user: string, id: string): Promise<{ driveId: string; itemId: string; parentId: string; text: string; doc: any } | null> {
  for (const f of await folderChildren(t, user, t.projectsLibrary)) {
    if (!f.folder) continue;
    const driveId = f.parentReference!.driveId;
    const kids = (await graph(t, user, `/drives/${driveId}/items/${f.id}/children?$top=999`)).value as { name: string; id: string; folder?: unknown }[];
    const meta = kids.find((k) => k.name === ".bergwork" && k.folder);
    const parentId = meta ? meta.id : f.id;
    const where = meta ? (await graph(t, user, `/drives/${driveId}/items/${meta.id}/children?$top=999`)).value : kids;
    const file = (where as { name: string; id: string }[]).find((k) => k.name === "projekt.json");
    if (!file) continue;
    const text = await graph<string | object>(t, user, `/drives/${driveId}/items/${file.id}/content`);
    const raw = typeof text === "string" ? text : JSON.stringify(text);
    let doc: any = null;
    try {
      doc = JSON.parse(raw);
    } catch {
      doc = null;
    }
    if (doc?.id === id || (!doc && raw.includes(id))) return { driveId, itemId: file.id, parentId, text: raw, doc };
  }
  return null;
}

/** Inhalt einer Datei über ihre ID (auch wenn sie kein gültiges JSON mehr ist); null = weg */
export async function readItem(t: Tenant, user: string, where: { driveId: string; itemId: string }): Promise<string | null> {
  const r = await graph<string | object>(t, user, `/drives/${where.driveId}/items/${where.itemId}/content`).catch(() => null);
  return r === null ? null : typeof r === "string" ? r : JSON.stringify(r);
}

/** projekt.json von außen ersetzen (anderes Gerät mit älterer App, Texteditor, SharePoint im Browser) */
export async function putProjectDoc(t: Tenant, user: string, where: { driveId: string; parentId: string }, text: string) {
  // als Text wie ein Editor (der Mock prüft application/json-Inhalte und nähme kaputtes JSON sonst nicht an)
  let ok = true;
  try {
    JSON.parse(text);
  } catch {
    ok = false;
  }
  await graph(t, user, `/drives/${where.driveId}/items/${where.parentId}:/projekt.json:/content`, { method: "PUT", raw: text, headers: { "content-type": ok ? "application/json" : "text/plain" } });
}

export function dups(xs: string[]): string[] {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const x of xs) (seen.has(x) ? out : seen).add(x);
  return [...out];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").slice(0, 60);
