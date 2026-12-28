// @vitest-environment happy-dom
// #392: Der Schutz selbst (testing/gelesen.ts). Rotproben: Bereich im Abo weggelassen, in einem Selektor versteckt, im
// `useMemo` vergessen, im Vergleich eines `memo` übergangen, erst nach einem Klick gelesen.
import { createElement as h, memo, useMemo, useState } from "react";
import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { State } from "../domain/types";
import { seed } from "../domain/seed";
import { openCountOf, progressOf } from "../domain/selectors";
import { getState, useAppState, useSelect, useStateOf, useStateOhne } from "../store/store";
import { pruefeAbos, type Schritt } from "./gelesen";

const stand = () => seed("standard", "de");
const pruefe = (Ansicht: () => ReturnType<typeof h> | null, schritte: Schritt[] = [{ name: "gefüllt" }]) => pruefeAbos(() => h(Ansicht), stand, schritte);
const bereiche = (liste: string[]) => [...new Set(liste.map((x) => x.split(" – ")[0]))];

it("ganzer Zustand bzw. passendes Abo: keine Lücke", async () => {
  const Ganz = () => h("p", null, useAppState().people.length, useAppState().tasks.length);
  expect(await pruefe(Ganz)).toMatchObject({ luecken: [], veraltet: [], gelesen: ["people", "tasks"] });
  const Eng = () => {
    const s = useStateOf((x) => [x.people, x.tasks]);
    return h("p", null, s.people.length, s.tasks.length);
  };
  expect((await pruefe(Eng)).luecken).toEqual([]);
});

it("Rotprobe: Bereich im Abo weggelassen – direkt gelesen und über einen Selektor", async () => {
  const Direkt = () => {
    const s = useStateOf((x) => [x.people]);
    return h("p", null, s.people.length, s.tasks.length);
  };
  expect(bereiche((await pruefe(Direkt)).luecken)).toEqual(["tasks"]);
  const Selektor = () => {
    const s = useStateOhne(["tasks"]);
    return h("p", null, s.projects.map((p) => progressOf(s, p.id).percent).join());
  };
  expect(bereiche((await pruefe(Selektor)).luecken)).toContain("tasks");
  const Offen = () => {
    const s = useStateOhne(["mails"]);
    return h("p", null, s.projects.map((p) => openCountOf(s, p.id, "company").total).join());
  };
  expect(bereiche((await pruefe(Offen)).luecken)).toContain("mails");
});

it("Rotprobe: Kind liest den Stand am Abo vorbei", async () => {
  const Kind = memo(function Kind() {
    return h("i", null, getState().events.length);
  });
  const Ansicht = () => h("p", null, useStateOf((x) => [x.people]).people.length, h(Kind));
  expect((await pruefe(Ansicht)).luecken.join()).toMatch(/events – Kind/);
});

it("Rotprobe: Abhängigkeit im `useMemo` bzw. im Vergleich eines `memo` vergessen", async () => {
  const Gemerkt = () => {
    const s = useAppState();
    const n = useMemo(() => s.tasks.length + s.people.length, [s.people]);
    return h("p", null, n);
  };
  expect(bereiche((await pruefe(Gemerkt)).luecken)).toEqual(["tasks"]);
  const Karte = memo(
    ({ s }: { s: State }) => h("i", null, s.projects.length, s.contacts.length),
    (a, b) => a.s.projects === b.s.projects,
  );
  const Liste = () => h(Karte, { s: useAppState() });
  expect(bereiche((await pruefe(Liste)).luecken)).toEqual(["contacts"]);
});

it("Rotprobe: seltener Weg, erst nach einem Klick gelesen", async () => {
  const Ansicht = () => {
    const [auf, setAuf] = useState(false);
    const s = useStateOf((x) => [x.people]);
    return h("p", null, s.people.length, h("button", { onClick: () => setAuf(true) }, "Einzelheiten"), auf && s.events.length);
  };
  expect((await pruefe(Ansicht)).luecken).toEqual([]);
  const mit = await pruefe(Ansicht, [{ name: "gefüllt" }, { name: "geöffnet", tue: () => void fireEvent.click(screen.getByRole("button")) }]);
  expect(mit.luecken).toHaveLength(1);
  expect(mit.luecken[0]).toMatch(/^events – .*\[geöffnet\]$/);
});

it("feldweise: ein Abo auf ein Feld reicht für dieses Feld, nicht für ein anderes", async () => {
  const mitKonto = (): State => ({ ...stand(), graph: { pending: 2, lastSync: "2026-12-24T08:00:00.000Z" } });
  const Feld = () => h("p", null, useSelect((s) => s.graph?.lastSync ?? ""));
  expect((await pruefeAbos(() => h(Feld), mitKonto, [{ name: "Feld" }]).catch((e: Error) => e.message)) as unknown).toMatch(/nichts gelesen/);
  const Falsch = () => {
    const s = useStateOf((x) => [x.graph?.lastSync, x.people]);
    return h("p", null, s.people.length, s.graph?.lastSync, s.graph?.pending);
  };
  // Konto weg (`graph?`): `lastSync` wird undefined, das Abo weckt
  expect(bereiche((await pruefeAbos(() => h(Falsch), mitKonto, [{ name: "Feld" }])).luecken)).toEqual(["graph.pending"]);
});

it("Abo auf einen ganzen feldweise geprüften Bereich verdeckt keine andere Lücke", async () => {
  const Ansicht = () => {
    const s = useStateOf((x) => [x.setup, x.personalSetup, x.company, x.graph]);
    return h("p", null, s.company.name, s.people.length);
  };
  expect(bereiche((await pruefe(Ansicht)).luecken)).toEqual(["people"]);
});

it("verschwindet ein Teil durch die Änderung, ist das keine Lücke; was stehen bleibt, zählt weiter", async () => {
  const mitKonto = (): State => ({ ...stand(), graph: { pending: 2 } });
  const Teil = memo(function Teil({ s }: { s: State }) {
    return h("i", null, s.graph?.pending, s.tasks.length);
  });
  const Ansicht = () => {
    const s = useStateOf((x) => [x.graph]);
    return h("p", null, s.graph && h(Teil, { s }));
  };
  expect(bereiche((await pruefeAbos(() => h(Ansicht), mitKonto, [{ name: "Konto" }])).luecken)).toEqual(["tasks"]);
});

it("fehlt der ganze Bereich, darf der Baustein darüber den lesenden Rückruf weglassen; ein vergessenes Feld bleibt eine Lücke", async () => {
  const mitKonto = (): State => ({ ...stand(), graph: { pending: 2 } });
  const Teil = ({ text }: { text?: () => ReturnType<typeof h> }) => h("i", null, text?.());
  const Ansicht = ({ eng }: { eng: boolean }) => {
    const s = useStateOf((x) => (eng ? [x.people, !!x.graph] : [x.people, x.graph]));
    return h("p", null, s.people.length, h(Teil, { text: s.graph && (() => h("b", null, s.graph!.pending)) }));
  };
  const mit = (eng: boolean) => pruefeAbos(() => h(Ansicht, { eng }), mitKonto, [{ name: "Konto" }]);
  expect((await mit(false)).luecken).toEqual([]);
  expect(bereiche((await mit(true)).luecken)).toEqual(["graph.pending"]);
});

it("stürzt die Ansicht an einem fehlenden Bereich, prüft der Schutz danach weiter", async () => {
  const mitKonto = (): State => ({ ...stand(), graph: { pending: 2 } });
  const Ansicht = () => {
    const s = useStateOf((x) => [x.graph, x.people]);
    return h("p", null, s.graph!.pending, s.people.length, s.tasks.length);
  };
  const still = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const b = await pruefeAbos(() => h(Ansicht), mitKonto, [{ name: "Konto" }]);
  still.mockRestore();
  expect(bereiche(b.luecken)).toEqual(["tasks"]);
});

it("Klickweg liest einen überholten Stand: wird genannt", async () => {
  let gelesen = 0;
  const Ansicht = () => {
    const s = useStateOf((x) => [x.people]);
    return h("button", { onClick: () => void (gelesen = s.tasks.length) }, s.people.length);
  };
  const { mutate } = await import("../store/store");
  const b = await pruefe(Ansicht, [{ name: "klick", tue: () => (mutate("x", (d) => void d.tasks.pop()), void fireEvent.click(screen.getByRole("button"))) }]);
  expect(gelesen).toBeGreaterThan(0);
  expect(b.luecken).toEqual([]);
  expect(b.veraltet.join()).toMatch(/^tasks/);
});

it("Rotprobe: Menü liest einen Bereich, der die Ansicht nicht weckt", async () => {
  const mitKonto = (): State => ({ ...stand(), graph: { pending: 2, lastSync: "2026-12-24T08:00:00.000Z" } });
  const Ansicht = ({ eng }: { eng: boolean }) => {
    const s = useStateOf((x) => (eng ? [x.people, x.graph?.pending] : [x.people, x.graph?.pending, x.tasks]));
    return h("button", { onClick: () => void [s.people.length, s.tasks.length, s.graph?.pending] }, s.people.length);
  };
  const klick = () => void fireEvent.click(screen.getByRole("button"));
  const pruefeMenue = (eng: boolean) => pruefeAbos(() => h(Ansicht, { eng }), mitKonto, [{ name: "Menü", klick }]);
  const rot = await pruefeMenue(true);
  expect(rot.luecken).toEqual([]);
  expect(rot.veraltet).toHaveLength(1);
  expect(rot.veraltet[0]).toMatch(/^tasks \(.*\[Menü\]$/);
  expect(await pruefeMenue(false)).toMatchObject({ luecken: [], veraltet: [] });
  await expect(pruefeAbos(() => h(Ansicht, { eng: false }), mitKonto, [{ name: "nichts", klick: () => undefined }])).rejects.toThrow(/liest nichts/);
});

it("leerer Bereich gelesen: als ungeprüft gemeldet, nicht als in Ordnung", async () => {
  const Ansicht = () => h("p", null, String(useAppState().deletionsSeen), useAppState().people.length);
  const b = await pruefeAbos(() => h(Ansicht), () => ({ ...stand(), deletionsSeen: undefined }), [{ name: "leer" }]);
  expect(b.ungeprueft).toEqual(["deletionsSeen"]);
});
