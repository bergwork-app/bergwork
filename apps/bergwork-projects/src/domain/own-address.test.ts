// #392: Der Zwischenspeicher der eigenen Adressen hing nur an der Postfachliste: nach meiner geänderten Mailadresse
// galten Mails von mir weiter als fremd und offen.
import { expect, it, vi } from "vitest";
import { seed } from "./seed";
import { fromOwnAddress } from "./selectors";

it("meine geänderte Adresse gilt sofort; eine andere Person ändern rechnet nichts neu", () => {
  const s = seed("standard", "de");
  const mail = s.mails[0]!;
  const von = (email: string) => ({ ...mail, from: { ...mail.from!, email } });
  expect(fromOwnAddress(s, von("neu@kerbler-vermessung.example"))).toBe(false);
  const setMe = (email: string) => ({ ...s, people: s.people.map((p) => (p.id === s.me ? { ...p, email } : p)) });
  const neu = setMe("Neu@kerbler-vermessung.example");
  expect(neu.mailboxes).toBe(s.mailboxes);
  expect(fromOwnAddress(neu, von("neu@kerbler-vermessung.example"))).toBe(true);

  const postfaecher = vi.spyOn(s.mailboxes, "filter");
  const andere = { ...neu, people: neu.people.map((p) => (p.id === s.me ? p : { ...p, name: `${p.name} x` })) };
  const personen = vi.spyOn(andere.people, "find");
  for (const m of s.mails) fromOwnAddress(andere, m);
  expect(postfaecher).not.toHaveBeenCalled();
  expect(personen).toHaveBeenCalledTimes(1);
});
