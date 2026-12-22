import { describe, expect, it } from "vitest";
import { listProviderModels, type FetchLike } from "@ci/providers";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(response: Response | Error, calls: Call[] = []): FetchLike {
  return async (input, init) => {
    calls.push({ url: String(input), init });
    if (response instanceof Error) throw response;
    return response;
  };
}

describe("listProviderModels", () => {
  it("calls the provider models URL with bearer auth and returns the parsed body", async () => {
    const calls: Call[] = [];
    const payload = { object: "list", data: [{ id: "m1" }] };
    const result = await listProviderModels(
      "native1api",
      "test-key",
      fakeFetch(new Response(JSON.stringify(payload), { status: 200 }), calls),
    );
    expect(result).toEqual({ ok: true, status: 200, body: payload });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://native1api.com/v1/models");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(calls[0]!.init?.headers).toEqual({ Authorization: "Bearer test-key" });
  });

  it("returns the error text on a non-2xx response", async () => {
    const result = await listProviderModels(
      "cometapi",
      "bad-key",
      fakeFetch(new Response('{"error":"bad key"}', { status: 401 })),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(401);
    expect(result.message).toContain("bad key");
    expect(result.retryAfterSeconds).toBeNull();
  });

  it("reads Retry-After from a 429 response", async () => {
    const result = await listProviderModels(
      "cometapi",
      "key",
      fakeFetch(new Response("slow down", { status: 429, headers: { "Retry-After": "45" } })),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(429);
    expect(result.message).toBe("slow down");
    expect(result.retryAfterSeconds).toBe(45);
  });

  it("falls back to a status message when the error body is empty", async () => {
    const result = await listProviderModels(
      "native1api",
      "key",
      fakeFetch(new Response(null, { status: 503 })),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(503);
    expect(result.message).toBe("HTTP 503");
  });

  it("never throws on network errors or invalid JSON", async () => {
    const network = await listProviderModels(
      "native1api",
      "key",
      fakeFetch(new TypeError("boom")),
    );
    expect(network.ok).toBe(false);
    if (network.ok) throw new Error("expected failure");
    expect(network.status).toBe(0);
    expect(network.message).toBe("boom");
    expect(network.retryAfterSeconds).toBeNull();

    const badJson = await listProviderModels(
      "native1api",
      "key",
      fakeFetch(new Response("<html>oops</html>", { status: 200 })),
    );
    expect(badJson.ok).toBe(false);
    if (badJson.ok) throw new Error("expected failure");
    expect(badJson.status).toBe(0);
    expect(badJson.message.length).toBeGreaterThan(0);
  });
});
