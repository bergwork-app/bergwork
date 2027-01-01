// berg:work Projects on a Mac with a simulated Microsoft 365 (apps/bergwork-projects/mock-graph): sign-in that survives a
// restart, nothing lost on Cmd+Q or when the process is killed, a mail with an attachment that leaves exactly once, a guest
// who hears nothing without a confirmation. The app is changed through its own local interface and used through its window.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const MOCK = 4545, RELAY = 4546, API = 47931;
const TOKEN = `bwp_${"t".repeat(43)}`;
const LONG = "LONG".repeat(750);
const KEYCHAIN = path.join(os.tmpdir(), "acceptance.keychain-db"), PASSWORD = "acceptance";
const GUEST = "guest@extern.example", CLIENT = "client@extern.example";

export async function acceptProjects({ idle, buttons, program, out, step, shot, tree, ui, until, pids, ended, quit, update, run, uiOf }) {
  const data = mkdtempSync(path.join(os.tmpdir(), "projects-data-"));
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, "api.json"), JSON.stringify({ enabled: true, port: API }));
  writeFileSync(path.join(data, "api-clients.json"), JSON.stringify([{ id: "caccept", name: "Acceptance", scopes: ["read", "write"], confirm: "none", hash: createHash("sha256").update(TOKEN).digest("hex"), createdAt: new Date().toISOString(), paired: false }]), { mode: 0o600 });

  if (update) {
    writeFileSync(path.join(data, "update.json"), JSON.stringify({ channel: "test" }));
    // A keychain of its own. Without an Apple account the new version is another program to macOS (crates/bergwork-mac/src/keychain.rs)
    for (const args of [["create-keychain", "-p", PASSWORD, KEYCHAIN], ["set-keychain-settings", KEYCHAIN], ["unlock-keychain", "-p", PASSWORD, KEYCHAIN], ["list-keychains", "-d", "user", "-s", KEYCHAIN], ["default-keychain", "-d", "user", "-s", KEYCHAIN]]) run("/usr/bin/security", args);
  }

  // The connection to "Microsoft" with a switch
  let online = true, authorization = "";
  const relay = http.createServer(async (request, response) => {
    if (!online) return void request.socket.destroy();
    const parts = [];
    for await (const part of request) parts.push(part);
    // Sign-ins of a company are some 3000 characters long, the simulated one is short: this fills it up for the app
    const signIn = request.url.includes("/oauth2/v2.0/token");
    const body = signIn ? Buffer.from(Buffer.concat(parts).toString().replace(LONG, "")) : Buffer.concat(parts);
    if (request.headers.authorization) authorization = request.headers.authorization;
    const next = http.request({ host: "127.0.0.1", port: MOCK, method: request.method, path: request.url, headers: { ...request.headers, host: `127.0.0.1:${MOCK}`, ...(signIn ? { "content-length": String(body.length) } : {}) } }, async (answer) => {
      if (!signIn) { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); return; }
      const back = [];
      for await (const part of answer) back.push(part);
      const tokens = JSON.parse(Buffer.concat(back).toString());
      if (tokens.refresh_token) tokens.refresh_token += LONG;
      response.writeHead(answer.statusCode, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(tokens));
    });
    next.on("error", () => response.writeHead(502).end());
    next.end(body);
  }).listen(RELAY, "127.0.0.1");
  const server = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(MOCK), "--origin", `http://127.0.0.1:${RELAY}`],
    { cwd: "apps/bergwork-projects", detached: true, stdio: ["ignore", openSync(path.join(out, "projects-mock.log"), "w"), "inherit"] });
  const sent = async () => (await (await fetch(`http://127.0.0.1:${MOCK}/$bergwork-post`)).json()).post ?? [];
  const about = async (word) => (await sent()).filter((one) => JSON.stringify(one).includes(word));

  const env = { ...process.env, BERGWORK_DATA_DIR: data, BERGWORK_GRAPH_MOCK: `http://127.0.0.1:${RELAY}`, BERGWORK_AUTH_AUTO_FOLLOW: "1", BERGWORK_API_PORT: String(API) };
  const log = openSync(path.join(out, "projects-app.log"), "a");
  const start = async () => {
    spawn(program, [], { env, detached: true, stdio: ["ignore", log, log] }).unref();
    await until("the window", () => pids().length && ui("windows"), 60);
    await until("the local interface", () => fetch(`http://127.0.0.1:${API}/api/v1/health`).then((r) => r.ok, () => false), 90);
  };
  const api = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${API}/api/v1${url}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const list = (value) => (Array.isArray(value) ? value : Object.values(value).find(Array.isArray) ?? []);
  const has = async (url, word) => list(await api("GET", url)).filter((one) => JSON.stringify(one).includes(word)).length;
  const seen = (text) => { try { ui("wait", text, 0); return true; } catch { return false; } };
  const press = (text) => { try { ui("wait", `=${text}`, 0); ui("click", `=${text}`); return true; } catch { return false; } };
  const kill = async () => { for (const pid of pids()) process.kill(pid, "SIGKILL"); await ended(); };
  const signedIn = () => until("signed in after the restart", async () => (await has("/mails", "subject")) > 0 && !seen("Sign in with Microsoft 365"), 60);

  try {
    await step("simulated Microsoft 365", () => until("the simulated server", () => fetch(`http://127.0.0.1:${MOCK}/v1.0/$bergwork-mock`).then((r) => r.ok, () => false), 90));
    await step("sign in", async () => {
      await start();
      ui("click", "Get started");
      ui("click", "Sign in with Microsoft 365");
      await until("the app after the set-up", async () => {
        if (seen("Undo") && !seen("Step ") && !seen("Skip the tour") && (await has("/mails", "subject")) > 0) return true;
        for (const name of ["Skip the tour", "Join", "Apply", "Next", "Continue", "Skip"]) if (press(name)) { await sleep(700); break; }
        return false;
      }, 180);
      if (!authorization) throw new Error("No request carried a sign-in");
    });
    await sleep(8000); shot("signed-in"); tree("signed-in");
    if (update) {
      const projectId = list(await api("GET", "/projects"))[0].id, title = `Before the update ${Date.now() % 1e6}`;
      await api("POST", "/tasks", { projectId, title, assigneeIds: ["me"] });
      await update();
      await step("macOS does not ask for the keychain password after the update", async () => {
        const asks = () => { const agent = run("/usr/bin/pgrep", ["-x", "SecurityAgent"], { ok: true }).split("\n")[0]; if (!agent) return false; try { uiOf(agent, "wait", "keychain", 0); return true; } catch { return false; } };
        for (let n = 0; n < 15; n += 1) { if (asks()) { shot("keychain"); throw new Error("macOS asks for the password"); } await sleep(1000); }
        shot("no-question");
      });
      const kept = async (when) => {
        await until("the local interface", () => fetch(`http://127.0.0.1:${API}/api/v1/health`).then((r) => r.ok), 90);
        await signedIn();
        const count = await has("/tasks", title);
        if (count !== 1) throw new Error(`${when}: the task is there ${count} times`);
      };
      await step("account and data are still there after the update", () => kept("after the update"));
      await step("quit and start the new version again", async () => { await quit(); await start(); await kept("after the restart"); });
      await step("quit", quit);
      return;
    }
    await step("rests when nobody touches it", async () => { await sleep(20_000); await idle(); });
    await step("window buttons in place", buttons);

    await step("print a mail through the dialog of the system", async () => {
      press("Got it"); press("Skip the tour");
      ui("click", "=Mail"); await sleep(1500); ui("click", "Georg Maier"); await sleep(4000); shot("mail"); tree("mail");
      if (!press("Message actions")) ui("click", "=More actions", 2);
      await sleep(1000); ui("click", "=Print"); await sleep(7000); shot("print"); tree("print");
      ui("wait", "=Cancel", 10); ui("key", "esc"); await sleep(2500); shot("after-print");
      if (!seen("Undo") || !seen("Georg Maier")) throw new Error("The window is not as before after printing");
    });

    const mark = Date.now() % 1e6;
    const day = new Date(Date.now() + 3 * 864e5); day.setUTCHours(9, 0, 0, 0);
    const later = (hours) => new Date(+day + hours * 36e5).toISOString();
    await step("still signed in after Cmd+Q and restart", async () => { await quit(); await start(); await signedIn(); });

    const projectId = list(await api("GET", "/projects"))[0].id;
    await step("a change followed at once by Cmd+Q is kept", async () => {
      await api("POST", "/tasks", { projectId, title: `Quit task ${mark}`, assigneeIds: ["me"] });
      await quit(); await start(); await signedIn();
      if ((await has("/tasks", `Quit task ${mark}`)) !== 1) throw new Error("The task is gone");
    });
    await step("a change is kept when the process is killed 2 s later", async () => {
      await api("POST", "/tasks", { projectId, title: `Kill task ${mark}`, assigneeIds: ["me"] });
      await sleep(2000); await kill(); await start(); await signedIn();
      if ((await has("/tasks", `Kill task ${mark}`)) !== 1) throw new Error("The task is gone");
    });

    const mails = list(await api("GET", "/mails"));
    const source = mails.find((mail) => mail.attachments > 0 || mail.attachments === true || mail.attachments?.length);
    if (!source) throw new Error("No mail with an attachment to forward");
    const mail = async (subject) => {
      const draft = await api("POST", "/mails/drafts", { replyToMailId: source.latestMailId, replyMode: "forward", to: [CLIENT], subject, body: "Forwarded by the acceptance." });
      // Another program that sends: the app asks the person first
      const sending = api("POST", `/mails/drafts/${encodeURIComponent(draft.id ?? draft.draft?.id ?? draft.mail?.id)}/send`);
      sending.catch(() => {});
      // `ui` stops this process while it works, so it must not wait itself: the request would never leave
      await until("the question of the app", () => seen("wants to make a change"), 30); ui("click", "=Allow");
      await sending;
    };
    await step("a mail leaves exactly once", async () => {
      await mail(`Once ${mark}`);
      await until("the mail at the server", async () => (await about(`Once ${mark}`)).length, 120);
      await sleep(45_000);
      const count = (await about(`Once ${mark}`)).length;
      if (count !== 1) throw new Error(`The mail left ${count} times`);
    });
    await step("a mail sent offline before quitting leaves exactly once after the restart", async () => {
      online = false; await sleep(1000);
      await mail(`Offline ${mark}`);
      await sleep(12_000); await quit();
      if ((await about(`Offline ${mark}`)).length) throw new Error("The mail left without a connection");
      online = true; await start(); await signedIn();
      await until("the mail at the server", async () => (await about(`Offline ${mark}`)).length, 150);
      await sleep(45_000);
      const count = (await about(`Offline ${mark}`)).length;
      if (count !== 1) throw new Error(`The mail left ${count} times`);
    });

    await step("a guest hears of an appointment only after a confirmation, also after a restart", async () => {
      const title = `Guest ${mark}`;
      const event = await api("POST", "/events", { title, start: later(0), end: later(1), addresses: [GUEST] });
      await until("the question", () => seen("Send invitation to"), 60); shot("invitation");
      if ((await about(title)).length) throw new Error("The invitation left before the confirmation");
      ui("click", "=Send");
      await until("the invitation", async () => (await about(title)).length === 1, 150);
      await sleep(5000);
      online = false; await sleep(1000);
      await api("PATCH", `/events/${encodeURIComponent(event.id ?? event.event?.id)}`, { start: later(2), end: later(3) });
      await sleep(4000); shot("offline-change"); await kill();
      online = true; await start(); await signedIn();
      await until("the question after the restart", () => seen("Send update to"), 150); shot("question-again");
      await sleep(10_000);
      if ((await about(title)).length !== 1) throw new Error("The guest was told without a confirmation");
      ui("click", "=Send");
      await until("the update", async () => (await about(title)).length === 2, 150);
      await sleep(20_000);
      if ((await about(title)).length !== 2) throw new Error(`The guest got ${(await about(title)).length} messages instead of two`);
    });
    await step("quit", quit);
  } finally {
    writeFileSync(path.join(out, "projects-sent.json"), JSON.stringify(await sent().catch(() => null), null, 1));
    relay.close(); relay.closeAllConnections();
    try { process.kill(-server.pid, "SIGKILL"); } catch { /* ended already */ }
  }
}
