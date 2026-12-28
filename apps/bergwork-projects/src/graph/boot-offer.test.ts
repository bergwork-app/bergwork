// #264: Der Abgleich startet erst nach dem gemalten ersten Bild (main.tsx → platform/session.ts `startAfterFirstFrame`).
// Anmeldung und Zustimmung müssen trotzdem schon im ersten Bild bedienbar sein (`offerSignIn`): die Zustimmung liest
// firstrun/Consent.tsx beim Einhängen – fehlt sie dann, bleibt sie für diese Seite weg. Und der Start läuft genau einmal,
// auch wenn die Anmeldung und der verzögerte Start gleichzeitig danach fragen.
import { afterEach, describe, expect, it, vi } from "vitest";

const login = vi.fn(async () => undefined);
const startGraphSync = vi.fn(() => ({ login, adopt: vi.fn(), refreshProject: vi.fn() }));
vi.mock("./sync", () => ({ startGraphSync, deviceBackups: () => ({}) }));
vi.mock("../platform/app-visible", () => ({ startVisibilityLeader: async () => undefined, appVisible: () => true, onAppShown: () => () => undefined }));
vi.stubEnv("VITE_GRAPH_MOCK", "http://127.0.0.1:1");

const { offerSignIn, bootGraph } = await import("./boot");
const { getMicrosoftConsent } = await import("../platform/session");

afterEach(() => vi.clearAllMocks());

describe("Microsoft-Anmeldung vor dem Abgleich (#264)", () => {
  it("vor dem ersten Bild angeboten, ohne den Abgleich zu laden; Zustimmung/Anmeldung starten ihn genau einmal", async () => {
    offerSignIn();
    const consent = getMicrosoftConsent();
    expect(consent, "Zustimmung schon vor dem Abgleich angeboten").not.toBeNull();
    expect(startGraphSync).not.toHaveBeenCalled();
    // Anmeldung aus dem ersten Bild und der verzögerte Start zugleich
    await Promise.all([consent!.consentSelf(), bootGraph(), bootGraph()]);
    expect(startGraphSync).toHaveBeenCalledTimes(1);
    expect(login).toHaveBeenCalledTimes(1);
    expect(await bootGraph()).toBe(await bootGraph());
    expect(startGraphSync).toHaveBeenCalledTimes(1);
  });
});
