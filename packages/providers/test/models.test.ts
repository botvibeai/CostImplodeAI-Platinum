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
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input) === "https://native1api.com/api/public/models") {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      return new Response(JSON.stringify(payload), { status: 200 });
    };
    const result = await listProviderModels("native1api", "test-key", fetchImpl);
    expect(result).toEqual({ ok: true, status: 200, body: payload });
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe("https://native1api.com/v1/models");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(calls[0]!.init?.headers).toEqual({ Authorization: "Bearer test-key" });
    expect(calls[1]!.url).toBe("https://native1api.com/api/public/models");
    expect(calls[2]!.url).toBe("https://api.apinex.bond/api/public/models");
    expect(calls[2]!.init?.headers).toBeUndefined();
  });

  it("merges Native1API public catalog prices and context into the model list", async () => {
    const calls: Call[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input) === "https://native1api.com/api/public/models") {
        return new Response(
          JSON.stringify({
            models: [
              {
                id: "m1",
                name: "Model One",
                provider: "Jev Group",
                inputDollarsPer1M: 1,
                outputDollarsPer1M: 2,
                contextWindow: "1M",
              },
              {
                id: "not-in-key-list",
                name: "Other",
                inputDollarsPer1M: 9,
                outputDollarsPer1M: 9,
                contextWindow: "64K",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ object: "list", data: [{ id: "m1" }, { id: "m2" }] }),
        { status: 200 },
      );
    };

    const result = await listProviderModels("native1api", "test-key", fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.body).toEqual({
      object: "list",
      data: [
        {
          id: "m1",
          name: "Model One",
          provider: "Jev Group",
          contextWindow: "1M",
          inputDollarsPer1M: 1,
          outputDollarsPer1M: 2,
        },
        { id: "m2" },
      ],
    });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.url).toBe("https://native1api.com/api/public/models");
    expect(calls[1]!.init?.headers).toBeUndefined();
    expect(calls[2]!.url).toBe("https://api.apinex.bond/api/public/models");
  });

  it("copies free-model weights from the APInex supply catalog onto Native1API free models only", async () => {
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      if (url === "https://native1api.com/v1/models") {
        return new Response(JSON.stringify({ object: "list", data: [{ id: "free/a" }, { id: "paid-b" }] }), { status: 200 });
      }
      if (url === "https://native1api.com/api/public/models") {
        return new Response(
          JSON.stringify({
            models: [
              { id: "free/a", provider: "Free", inputDollarsPer1M: 0, outputDollarsPer1M: 0, contextWindow: "1M", weight: null, levelWeight: true },
              { id: "paid-b", provider: "DeepSeek", inputDollarsPer1M: 0.25, outputDollarsPer1M: 0.25, contextWindow: "1M" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.apinex.bond/api/public/models") {
        return new Response(
          JSON.stringify({
            models: [
              { id: "free/a", weight: 4, subscriptionWeight: 3, allowFree: true },
              { id: "paid-b", weight: 2, subscriptionWeight: 2, allowFree: true },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected url ${url}`);
    };
    const result = await listProviderModels("native1api", "test-key", fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const body = result.body as { data: Array<Record<string, unknown>> };
    expect(body.data[0]).toMatchObject({
      id: "free/a",
      weight: 4,
      subscriptionWeight: 3,
      allowFree: true,
      contextWindow: "1M",
    });
    // Paid models have no weight; supply weights are never copied onto them.
    expect(body.data[1]).toMatchObject({ id: "paid-b", contextWindow: "1M" });
    expect(body.data[1]!.weight).toBeUndefined();
    expect(body.data[1]!.allowFree).toBeUndefined();
  });

  it("keeps the /v1/models list when the Native1API public catalog fails", async () => {
    const payload = { object: "list", data: [{ id: "m1" }] };
    const fetchImpl: FetchLike = async (input) =>
      String(input) === "https://native1api.com/api/public/models"
        ? new Response("nope", { status: 500 })
        : new Response(JSON.stringify(payload), { status: 200 });
    const result = await listProviderModels("native1api", "test-key", fetchImpl);
    expect(result).toEqual({ ok: true, status: 200, body: payload });
  });

  it("merges CometAPI public catalog prices, context, and model type into the model list", async () => {
    const calls: Call[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input) === "https://api.cometapi.com/api/models") {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: "m1",
                name: "Model One",
                provider: "OpenAI",
                model_type: "text",
                context_length: "1M",
                pricing: { currency: "USD / M Tokens", input: 0.5, output: 2 },
              },
              {
                id: "not-in-key-list",
                name: "Other",
                provider: "OpenAI",
                model_type: "text",
                context_length: "64K",
                pricing: { input: 9, output: 9 },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ object: "list", data: [{ id: "m1" }, { id: "m2" }] }),
        { status: 200 },
      );
    };

    const result = await listProviderModels("cometapi", "test-key", fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.body).toEqual({
      object: "list",
      data: [
        {
          id: "m1",
          name: "Model One",
          provider: "OpenAI",
          model_type: "text",
          context_length: "1M",
          pricing: { currency: "USD / M Tokens", input: 0.5, output: 2 },
        },
        { id: "m2" },
      ],
    });
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.cometapi.com/v1/models",
      "https://api.cometapi.com/api/models",
    ]);
    expect(calls[1]!.init?.headers).toBeUndefined();
  });

  it("keeps the /v1/models list when the CometAPI public catalog fails", async () => {
    const payload = { object: "list", data: [{ id: "m1" }] };
    const fetchImpl: FetchLike = async (input) =>
      String(input) === "https://api.cometapi.com/api/models"
        ? new Response("nope", { status: 500 })
        : new Response(JSON.stringify(payload), { status: 200 });
    const result = await listProviderModels("cometapi", "test-key", fetchImpl);
    expect(result).toEqual({ ok: true, status: 200, body: payload });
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
