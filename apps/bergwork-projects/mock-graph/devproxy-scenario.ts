// Vollständiger Abgleich gegen https://graph.microsoft.com/v1.0 – über Microsoft Dev Proxy, der auf den lokalen Mock
// umleitet, zufällig 429/5xx einstreut, Retry-After prüft und Minimal-Berechtigungen/Best Practices auswertet.
// Start über mock-graph/devproxy-check.sh (setzt Proxy, Zertifikat, Umleitung). Ausgabe: JSON-Zusammenfassung, Exit 1 bei Fehler.

import { instantiate } from "../src/domain/templates";
import { moveMail } from "../src/domain/mail";
import { sendMail } from "../src/domain/mail-actions";
import { memoryKv } from "../src/graph/auth";
import { capabilitiesOf } from "../src/graph/capabilities";
import { startGraphSync } from "../src/graph/sync";
import { testStore } from "../src/graph/testing";
import type { GraphAuthProvider } from "../src/graph/types";
import { serveMockGraph } from "./serve";

const env = (globalThis as { process?: { env: Record<string, string | undefined>; exit(code: number): never } }).process!;
const port = Number(env.env.BERGWORK_MOCK_PORT ?? 4545);
const kind = env.env.BERGWORK_MOCK_KIND === "personal" ? "personal" : "work";

const { mock, close } = await serveMockGraph({ port, origin: "https://graph.microsoft.com", personal: kind === "personal" });
// Greift die Umleitung? Sonst abbrechen, bevor irgendein Token an das echte Graph geht.
let ping: unknown = null;
for (let i = 0; i < 10 && !(ping as { mock?: boolean } | null)?.mock; i += 1) {
  // Dev Proxy streut auch hier Fehler ein: mehrmals versuchen (ohne Token)
  ping = await fetch("https://graph.microsoft.com/v1.0/$bergwork-mock").then((r) => r.json()).catch((e) => ({ error: String(e) }));
}
if (!(ping as { mock?: boolean }).mock) {
  console.error("Umleitung auf den Mock greift nicht – Abbruch ohne Anmeldung:", JSON.stringify(ping));
  await close();
  env.exit(2);
}
const problems: string[] = [];
const check = (ok: boolean, text: string) => {
  if (!ok) problems.push(text);
};

const auth: GraphAuthProvider = {
  kind: "mock",
  getConfig: async () => ({ clientId: "mock", tenantId: "mock", authorityHost: "https://login.microsoftonline.com", graphBaseUrl: "https://graph.microsoft.com/v1.0" }),
  setConfig: async () => auth.getConfig(),
  login: async () => mock.account(),
  logout: async () => {},
  account: async () => mock.account(),
  token: async () => mock.issueToken(),
  adminConsentUrl: async () => "",
  adminConsent: async () => ({ ok: true }),
};

const store = testStore();
const sync = startGraphSync(store, { auth, kv: memoryKv(), manual: true, capabilities: capabilitiesOf(mock.account()) });

async function settle(rounds = 40) {
  for (let i = 0; i < rounds && sync.queue.size; i += 1) {
    for (const op of sync.queue.ops) op.nextAt = 0;
    await sync.flush();
  }
}

const started = Date.now();
await sync.login();
for (let i = 0; i < 5 && (!store.getState().projects.length || sync.status().error); i += 1) await sync.syncNow();
const s0 = store.getState();
console.error(`Erster Abruf: ${s0.projects.length} Projekte, ${s0.mails.length} Mails, Fehler: ${sync.status().error ?? "-"}, eingeschränkt: ${sync.status().limited.join(",") || "-"}`);
check(s0.projects.length === mock.seed.state.projects.length, `Projekte gelesen: ${s0.projects.length}/${mock.seed.state.projects.length} (${sync.status().error ?? ""})`);
check(s0.mails.length > 0 && s0.events.length > 0, "Mail/Kalender gelesen");

// Schreiben: Mail gelesen + in Projektordner, neues Projekt, Mail senden, Aufgabe ändern
const box = s0.mailboxes.find((m) => m.ownerId === s0.me)!;
const unread = s0.mails.find((m) => m.mailboxId === box.id && !m.read && m.graph) ?? s0.mails.find((m) => m.mailboxId === box.id && m.graph)!;
store.mutate("lesen", (d) => {
  const m = d.mails.find((x) => x.id === unread.id)!;
  m.read = true;
  m.flagged = true;
});
const folder = s0.mailFolders.find((f) => f.kind === "project" && f.mailboxId === box.id);
if (folder) store.mutate("verschieben", (d) => moveMail(d, unread.id, folder.id));
store.mutate("Projekt", (d) => void instantiate(d, { id: "p-devproxy", templateId: s0.templates[0]!.id, name: "Dev Proxy Probe", number: "26-099", ownerId: d.me, memberIds: [], roleContacts: {} }));
store.mutate("senden", (d) => void sendMail(d, { mailboxId: box.id, to: [{ name: "Probe", email: "probe@extern.example" }], cc: [], bcc: [], subject: "Dev-Proxy-Probe", body: "Test", attachments: [] }));
const task = s0.tasks.find((t) => t.graph && !t.deleted)!;
store.mutate("Aufgabe", (d) => void (d.tasks.find((t) => t.id === task.id)!.title = "Dev-Proxy-Titel"));
await sync.flush();
await settle();
for (let i = 0; i < 5; i += 1) {
  await sync.syncNow();
  await settle();
}

const s1 = store.getState();
check(sync.queue.size === 0, `Warteschlange leer: ${sync.queue.ops.map((o) => `${o.kind} (${o.attempts}x: ${o.error})`).join("; ")}`);
check(s1.projects.filter((p) => p.number === "26-099").length === 1, "neues Projekt genau einmal");
const t = mock.tenant;
const planTitles = [...t.plans.values()].filter((p) => p.title === "26-099 Dev Proxy Probe").length;
const todoLists = [...t.todo.values()].flatMap((u) => [...u.lists.values()]).filter((l) => l.displayName === "26-099 Dev Proxy Probe").length;
check(kind === "work" ? planTitles === 1 : todoLists === 1, `Plan/Liste genau einmal (${planTitles}/${todoLists})`);
const sentCopies = [...mock.mailbox(box.address).messages.values()].filter((m) => m.subject === "Dev-Proxy-Probe").length;
check(sentCopies === 1, `gesendete Mail genau einmal (${sentCopies})`);
const remoteMail = mock.mailbox(box.address).messages.get(unread.graph!.id);
check(remoteMail?.isRead === true && remoteMail?.flag?.flagStatus === "flagged", "Mail in Outlook gelesen + gekennzeichnet");
check(s1.tasks.find((x) => x.id === task.id)?.title === "Dev-Proxy-Titel", "Aufgabentitel übertragen");
check(s1.sync.filter((e) => /^Konflikt/.test(e.text)).length === 0, `keine Konflikte: ${s1.sync.filter((e) => /^Konflikt/.test(e.text)).map((e) => e.text).join("; ")}`);
check(mock.violations.length === 0, `OpenAPI-Verstöße: ${[...new Set(mock.violations)].join("; ")}`);

const requests = mock.allRequests();
const summary = {
  kind,
  seconds: Math.round((Date.now() - started) / 1000),
  requestsAtMock: requests.length,
  writes: requests.filter((r) => r.method !== "GET").length,
  statusAtMock: Object.fromEntries([...new Set(requests.map((r) => r.status))].map((s) => [s, requests.filter((r) => r.status === s).length])),
  problems,
};
console.log(JSON.stringify(summary, null, 2));
sync.stop();
await close();
env.exit(problems.length ? 1 : 0);
