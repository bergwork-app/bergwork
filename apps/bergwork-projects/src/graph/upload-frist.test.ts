// #309 Nachbesserung a) (Wache 19:14): nur eine Ebene wiederholt, ein Stück höchstens ~3 min samt Wiederholungen –
// vorher bis 12 PUT à 260 s (~52 min). Ein hängendes Stück endet spätestens an der Grenze mit „ließ sich nicht
// hochladen“; die Schlange läuft danach weiter.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as exec from "./exec";
import { Exec, sendChunks, Stop, type ExecContext } from "./exec";
import type { GraphResponse, GraphTransport } from "./types";

afterEach(() => void vi.useRealTimers());

describe("Stück-Upload: Zeitgrenze", () => {
  it("hängendes Stück (schon kleinste Größe) endet spätestens nach 3 min, ohne Wiederholung im Transport", async () => {
    vi.useFakeTimers();
    const puts: { retries?: number; timeoutMs?: number }[] = [];
    const t: GraphTransport = {
      request: async <T,>() => ({ status: 200, headers: {}, body: { id: "me" } }) as GraphResponse<T>,
      // hängt: keine Antwort, kein Ende
      uploadChunk: (_u: string, _b: Uint8Array, _h: Record<string, string>, o?: { retries?: number; timeoutMs?: number }) => {
        puts.push(o ?? {});
        return new Promise<GraphResponse>(() => undefined);
      },
      uploadStatus: async () => ({ status: 405, headers: {}, body: null }),
    };
    const x = new Exec({ t } as unknown as ExecContext);
    let out: unknown = "läuft";
    void sendChunks(x, "https://upload.example/s1", new Uint8Array(300_000), "Plan.pdf", "mail").then(
      () => (out = "fertig"),
      (e: unknown) => (out = e),
    );
    await vi.advanceTimersByTimeAsync(170_000);
    expect(out).toBe("läuft");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(out).toBeInstanceOf(Stop);
    expect((out as Stop).result).toEqual({ status: "failed", text: "„Plan.pdf“ ließ sich nicht hochladen." });
    expect(puts.length).toBeGreaterThan(0);
    expect(puts.every((o) => o.retries === 0 && (o.timeoutMs ?? Infinity) <= 180_000)).toBe(true);
  });

  it("langsame Leitung (5 kB/s): Stück reißt die Frist, halbe Stückgröße bis 320 KiB – der Upload kommt durch", async () => {
    vi.useFakeTimers();
    const line = slowLine(5_000);
    const out = run(line, 1_048_576);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(out.value).toBe("fertig");
    expect(line.got()).toBe(1_048_576);
    // erst das ganze 1 MB (Frist gerissen), dann 320 KiB je Stück
    expect(line.sizes()).toEqual([1_048_576, 327_680, 327_680, 327_680, 65_536]);
  });

  it("stehende Leitung: auch das kleinste Stück reißt die Frist – endet mit „ließ sich nicht hochladen“", async () => {
    vi.useFakeTimers();
    const line = slowLine(0);
    const out = run(line, 1_048_576);
    await vi.advanceTimersByTimeAsync(350_000);
    expect(out.value).toBe("läuft");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(out.value).toBeInstanceOf(Stop);
    expect((out.value as Stop).result).toEqual({ status: "failed", text: "„Plan.pdf“ ließ sich nicht hochladen." });
    // 1 MB, dann 320 KiB – jeweils bis zur Frist von 3 min
    expect(line.sizes()).toEqual([1_048_576, 327_680]);
  });

  it("Frist des ganzen Uploads nach Größe: jedes Stück knapp in der Stückfrist, zusammen zu lang – endet an der Gesamtfrist", async () => {
    vi.useFakeTimers();
    // 1,9 kB/s: 320 KiB in 172 s (unter 3 min), größere Stücke reißen die Stückfrist
    const line = slowLine(1_900);
    const size = 3_145_728;
    // 3 MB, 1,25 MB, 640 KiB reißen die Stückfrist (je 3 min), dann 10 Stücke à 320 KiB – zusammen über der Gesamtfrist
    const limit = (exec as { uploadDeadline?: (n: number) => number }).uploadDeadline?.(size) ?? 0;
    expect(limit).toBe(600_000 + 1536 * 1000);
    const out = run(line, size);
    await vi.advanceTimersByTimeAsync(limit - 1000);
    expect(out.value).toBe("läuft");
    await vi.advanceTimersByTimeAsync(2000);
    expect(out.value).toBeInstanceOf(Stop);
    expect((out.value as Stop).result).toEqual({ status: "failed", text: "„Plan.pdf“ ließ sich nicht hochladen." });
    expect(line.got()).toBeLessThan(size);
  });
});

/**
 * Leitung mit `bps` Bytes je Sekunde (0 = steht) und Upload-Sitzung wie OneDrive: ein Stück kommt an, wenn es ganz
 * durch ist; der Transport bricht nach `timeoutMs` ab (Status 0); Stand per GET mit `nextExpectedRanges`
 */
function slowLine(bps: number) {
  let got = 0;
  const sizes: number[] = [];
  const t: GraphTransport = {
    request: async <T,>() => ({ status: 200, headers: {}, body: { id: "me" } }) as GraphResponse<T>,
    uploadChunk: (_u: string, bytes: Uint8Array, headers: Record<string, string>, o?: { timeoutMs?: number }) => {
      sizes.push(bytes.length);
      const [from, , total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(headers["content-range"]!)!.slice(1).map(Number) as [number, number, number];
      const needs = bps ? (bytes.length / bps) * 1000 : Infinity;
      const limit = o?.timeoutMs ?? 120_000;
      return new Promise<GraphResponse>((r) => {
        if (needs > limit) return void setTimeout(() => r({ status: 0, headers: {}, body: { error: { code: "timeout" } } }), limit);
        setTimeout(() => {
          if (from !== got) return r({ status: 416, headers: {}, body: { error: { code: "InvalidRange" } } });
          got += bytes.length;
          r(got >= total ? { status: 201, headers: {}, body: { id: "datei" } } : { status: 202, headers: {}, body: { nextExpectedRanges: [`${got}-`] } });
        }, needs);
      });
    },
    uploadStatus: async () => ({ status: 200, headers: {}, body: { nextExpectedRanges: [`${got}-`] } }),
  };
  return { t, got: () => got, sizes: () => sizes };
}

function run(line: { t: GraphTransport }, size: number) {
  const out: { value: unknown } = { value: "läuft" };
  void sendChunks(new Exec({ t: line.t } as unknown as ExecContext), "https://upload.example/s1", new Uint8Array(size), "Plan.pdf", "aufgaben").then(
    () => (out.value = "fertig"),
    (e: unknown) => (out.value = e),
  );
  return out;
}
