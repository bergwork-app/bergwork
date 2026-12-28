import { expect, it } from "vitest";
import { harness } from "./testing";
import { loadMailView } from "./mail-view";
import { replyInput } from "../domain/mail-actions";
import { copyOf } from "../domain/mail-share";
import { antwortEntwurf } from "../features/mail/verlauf/logic";
import { indexEntry } from "./mailshare";
import { parseMime } from "./mime";

const ziel = ["ida@tal.example", "till@tal.example"];
it("liest Reply-To beim Abgleich und Öffnen, auch für Verlauf und Projektkopie", async () => {
  const h = await harness();
  const own = h.sync.status().account!.email;
  const msg = h.mock.receive(own, { subject: "Rückweg", from: "post@tal.example", cc: [ziel[0]!.toUpperCase(), "cc@tal.example"] });
  msg.replyTo = [...ziel, own, ziel[1]!.toUpperCase()].map((address) => ({ emailAddress: { address } }));
  await h.pull();
  const s = h.store.getState();
  const m = s.mails.find((x) => x.graph?.id === msg.id)!;
  const copy = copyOf(s, m, "p-sonnenhain", s.me, new Date());
  for (const mail of [m, copy]) {
    expect(replyInput(s, mail, "reply").to.map((a) => a.email)).toEqual(ziel);
    const all = antwortEntwurf(s, mail, "replyAll", [m.mailboxId], new Set([own]));
    expect(all.to.map((a) => a.email)).toEqual(ziel);
    expect(all.cc.map((a) => a.email)).toEqual(["cc@tal.example"]);
    expect(replyInput(s, mail, "forward").to).toEqual([]);
  }
  expect(indexEntry(s, copy, "post.eml").replyTo).toEqual(m.replyTo);
  expect((await loadMailView(h.sync.transport, "me", msg.id)).replyTo).toEqual(m.replyTo);
});
it("liest Reply-To aus geteilten Originalen ohne Indexfeld", () => {
  expect(parseMime("Reply-To: Ida <ida@tal.example>, Till <till@tal.example>\r\n\r\nText").replyTo?.map((a) => a.email)).toEqual(ziel);
});

it("übernimmt keine andere Adresse als Absendernamen", async () => {
  const h = await harness();
  const msg = h.mock.receive(h.sync.status().account!.email, { subject: "Absender", from: "post@tal.example" });
  msg.from.emailAddress.name = "hilfe@tal.example";
  await h.pull();
  expect(h.store.getState().mails.find((x) => x.graph?.id === msg.id)?.from.name).toBe("post@tal.example");
});

it("antwortet ans eigene Postfach, wenn nur dieses als Antwortadresse steht", async () => {
  const h = await harness();
  const own = h.sync.status().account!.email;
  const msg = h.mock.receive(own, { subject: "Formular", from: "formular@tal.example" });
  msg.replyTo = [{ emailAddress: { address: own } }];
  await h.pull();
  const s = h.store.getState();
  expect(replyInput(s, s.mails.find((x) => x.graph?.id === msg.id)!, "reply").to.map((a) => a.email.toLowerCase())).toEqual([own.toLowerCase()]);
});
