// #382: Der Mock muss am Token-Endpunkt antworten wie Entra – daran hängt die Desktop-Anmeldung (src-tauri/src/auth/mod.rs
// `login`/`silent_full`). Er meldete für nicht erteilte Rechte 200 mit gekürztem `scope`; Entra meldet AADSTS65001. Die
// e2e merkten es nicht, sie melden sich über `mockAuth` an. Hier: derselbe Weg wie in Rust (authorize → Code mit PKCE →
// Refresh mit der ganzen Liste → `.default`). Die echte Rust-Anmeldung gegen den Mock: `desktop_sign_in_against_the_js_mock`.
import { describe, expect, it } from "vitest";
import { createMockGraph } from "./mock/server";
import { PERSONAL_SCOPES, WORK_SCOPES } from "./scopes";

type Mock = ReturnType<typeof createMockGraph>;
interface Tokens { status: number; scope?: string; id_token?: string; refresh_token?: string; error?: string; error_description?: string }
const HOST = "http://127.0.0.1:4545";
const GLOBAL_ADMIN = "62e90394-69f5-4237-9190-012177145e10";
const oidc = (scopes: readonly string[]) => ["openid", "profile", "offline_access", ...scopes].join(" ");
const list = (r: Tokens) => (r.scope ?? "").split(" ").filter(Boolean);

async function token(mock: Mock, form: Record<string, string>): Promise<Tokens> {
  const res = await mock.handle(new Request(`${HOST}/common/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: "c", ...form }).toString() }));
  return { status: res.status, ...((await res.json()) as object) } as Tokens;
}
/** Stufe 1 wie in Rust: nur das Konto, Code mit PKCE getauscht */
async function firstStep(mock: Mock, scopes: readonly string[] = ["User.Read"]): Promise<Tokens> {
  const verifier = "v".repeat(64);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const q = new URLSearchParams({ client_id: "c", response_type: "code", redirect_uri: "http://localhost:5", scope: oidc(scopes), state: "s", code_challenge: challenge, code_challenge_method: "S256" });
  const res = await mock.handle(new Request(`${HOST}/common/oauth2/v2.0/authorize?${q}`));
  const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
  return token(mock, { grant_type: "authorization_code", code, redirect_uri: "http://localhost:5", code_verifier: verifier, scope: oidc(scopes) });
}
const refresh = (mock: Mock, first: Tokens, scopes: readonly string[]) => token(mock, { grant_type: "refresh_token", refresh_token: first.refresh_token!, scope: oidc(scopes) });
const DEFAULT = ["https://graph.microsoft.com/.default"];
const wids = (r: Tokens) => (JSON.parse(atob(r.id_token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { wids?: string[] }).wids;

describe("Token-Endpunkt des Mocks wie Entra (#382)", () => {
  it("nur das Konto erteilt (OBB): die Liste ergibt AADSTS65001 statt eines gekürzten Erfolgs, `.default` nur User.Read", async () => {
    const mock = createMockGraph({ adminConsent: false, nurKonto: true });
    const first = await firstStep(mock);
    expect([first.status, list(first)]).toEqual([200, ["User.Read"]]);
    expect(wids(first)).toBeUndefined();
    const all = await refresh(mock, first, WORK_SCOPES);
    expect([all.status, all.error]).toEqual([400, "invalid_grant"]);
    expect(all.error_description).toContain("AADSTS65001");
    expect(list(await refresh(mock, first, DEFAULT))).toEqual(["User.Read"]);
  });

  it("Globaler Admin (OBD): `wids` im ID-Token, nach /adminconsent kommt mit demselben Refresh-Token die ganze Liste", async () => {
    const mock = createMockGraph({ adminConsent: false, nurKonto: true, admin: true });
    const first = await firstStep(mock);
    expect(wids(first)).toContain(GLOBAL_ADMIN);
    expect((await refresh(mock, first, WORK_SCOPES)).status).toBe(400);
    const q = new URLSearchParams({ client_id: "c", scope: WORK_SCOPES.map((x) => `https://graph.microsoft.com/${x}`).join(" "), redirect_uri: "http://localhost:5", state: "s" });
    expect((await mock.handle(new Request(`${HOST}/t/v2.0/adminconsent?${q}`))).headers.get("location")).toContain("admin_consent=True");
    expect(list(await refresh(mock, first, WORK_SCOPES))).toEqual([...WORK_SCOPES]);
  });

  it("Altbüro (OBA): die Liste scheitert, `.default` liefert das Erteilte ohne die drei neuen Rechte", async () => {
    const mock = createMockGraph({});
    const first = await firstStep(mock);
    expect((await refresh(mock, first, WORK_SCOPES)).error_description).toContain("AADSTS65001");
    const got = list(await refresh(mock, first, DEFAULT));
    expect(got).toEqual(expect.arrayContaining(["Mail.ReadWrite", "Files.ReadWrite.All", "TeamMember.Read.All"]));
    for (const x of ["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"]) expect(got).not.toContain(x);
    // danach erneuert die App genau mit dem Erteilten
    expect((await refresh(mock, first, got)).status).toBe(200);
  });

  it("alles erteilt (OBC): die Liste kommt im ersten Anlauf; persönliches Konto ebenso mit seiner Liste", async () => {
    const mock = createMockGraph({ optionalConsent: true, datenConsent: true });
    expect(list(await refresh(mock, await firstStep(mock), WORK_SCOPES))).toEqual([...WORK_SCOPES]);
    const personal = createMockGraph({ kind: "personal" });
    const first = await firstStep(personal, PERSONAL_SCOPES);
    expect(list(first)).toEqual([...PERSONAL_SCOPES]);
    expect((await refresh(personal, first, PERSONAL_SCOPES)).status).toBe(200);
  });
});
