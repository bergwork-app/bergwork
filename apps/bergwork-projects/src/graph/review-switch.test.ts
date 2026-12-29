import { afterEach, expect, it, vi } from "vitest";
import { zweiKonten } from "./test-konten";
import { batchGet } from "./util";
import { readingTransport } from "./pull";

afterEach(() => vi.unstubAllGlobals());

it("Hüllen-Drosselung für A, jetzt Kontowechsel", async () => {
  const { mock, sync, zuB, zuA } = await zweiKonten();
  mock.inject({ method: "POST", path: /^\/\$batch$/, status: 429, retryAfter: 300, times: 1 });
  await batchGet(readingTransport(sync.transport), ["/me/messages/x"]);
  mock.clearRequests();
  await zuB();
  const get = await sync.transport.request({ method: "GET", path: "/me/messages?$top=1" });

  expect(get.status).toBe(200);
  await zuA();
  expect(await sync.transport.request({ method: "GET", path: "/me/messages?$top=1" })).toMatchObject({ status: 429, notSent: true });
});

it("Eine verspätete Teilantwort von A betrifft nur das Postfach von A", async () => {
  const { createGraphHttp } = await import("./http");
  const { throttledFor } = await import("./throttle");
  let antwort!: (r: Response) => void;
  const warten = new Promise<Response>((r) => {
    antwort = r;
  });
  const a = createGraphHttp({
    baseUrl: "https://graph.microsoft.com/v1.0",
    konto: "eins",
    getToken: async () => "test",
    fetch: async () => warten,
  });
  const req = a.request({
    method: "POST",
    path: "/$batch",
    body: {
      requests: [
        { id: "brief", method: "GET", url: "/me/messages" },
        { id: "aufgabe", method: "GET", url: "/planner/tasks" },
      ],
    },
  });
  createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", konto: "zwei", getToken: async () => "test" });
  antwort(
    Response.json({
      responses: [
        { id: "aufgabe", status: 200, body: {} },
        { id: "brief", status: 429, headers: { "Retry-After": "300" } },
      ],
    }),
  );
  await req;
  expect(throttledFor("/me/messages")).toBe(0);
  createGraphHttp({ baseUrl: "https://graph.microsoft.com/v1.0", konto: "eins", getToken: async () => "test" });
  expect(throttledFor("/me/messages")).toBeGreaterThan(295000);
  expect(throttledFor("/planner/tasks")).toBe(0);
});
