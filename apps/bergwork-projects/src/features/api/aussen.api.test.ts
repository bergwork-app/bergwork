// Außenwirkung über die Schnittstelle (domain/aussen.ts): Mail senden und Teams-Nachrichten von außen nur mit
// Bestätigung in der App – auch wenn der Zugang sonst nichts bestätigen lässt („confirm: none“).

import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "../../domain/seed";
import type { State } from "../../domain/types";
import { OPS, type ApiClient, type ConfirmRequest, type OpContext } from "./ops";
import { handleRest } from "./rest";

function setup(answer: boolean, client: Partial<ApiClient> = {}) {
  let s: State = seed();
  s.signedIn = true;
  const confirms: ConfirmRequest[] = [];
  const ctx: OpContext = {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none", ...client },
    state: () => s,
    mutate: (_label, fn) => void (s = produce(s, fn)),
    confirm: async (r) => {
      confirms.push(r);
      return answer;
    },
    now: () => new Date("2026-11-11T10:00:00"),
  };
  return { ctx, confirms, state: () => s };
}
const rest = (ctx: OpContext, method: string, path: string, body?: unknown) => handleRest(ctx, { method, path: `/api/v1${path}`, query: "", headers: {}, body: body === undefined ? "" : JSON.stringify(body) });

describe("Schnittstelle: Außenwirkung nur mit Bestätigung", () => {
  it("Mail senden, Chat-Nachrichten: gekennzeichnet", () => {
    expect(OPS.filter((o) => o.aussen).map((o) => o.name).sort()).toEqual(["chat_forward", "chat_resend", "chat_send", "mail_send"]);
  });

  it("mail_send mit „confirm: none“: Rückfrage in der App; abgelehnt = nichts gesendet", async () => {
    const { ctx, confirms, state } = setup(false);
    const draft = state().mails.find((m) => m.isDraft && m.to.length)!;
    const r = await rest(ctx, "POST", `/mails/drafts/${draft.id}/send`);
    expect(r.status).toBe(403);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]!.detail).toContain(draft.to[0]!.email);
    expect(state().mails.find((m) => m.id === draft.id)!.isDraft).toBe(true);
  });

  it("bestätigt: läuft weiter (keine Ablehnung)", async () => {
    const { ctx, confirms, state } = setup(true);
    const draft = state().mails.find((m) => m.isDraft && m.to.length)!;
    const r = await rest(ctx, "POST", `/mails/drafts/${draft.id}/send`);
    expect(r.status).not.toBe(403);
    expect(confirms).toHaveLength(1);
  });
});
