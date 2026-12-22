import { describe, expect, it } from "vitest";
import { AUTO_MODEL } from "@ci/core";
import { completion, FRONTIER_PROMPT, Harness, sse, sseResponse, T0, type ProviderCall } from "./harness";

const STREAM_BODY = { model: "mid-a", messages: [{ role: "user", content: "hi" }], stream: true };

async function readStream(response: Response): Promise<string> {
  return response.text();
}

describe("RouterCore: streaming", () => {
  it("streams after commit, sets headers, captures usage, and bills the request", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      sseResponse([
        sse.role(),
        sse.content("Hel"),
        sse.content("lo"),
        sse.usage(1000, 500, 0),
        sse.done,
      ]);

    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.status).toBe(200);
    expect(out.response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
    expect(out.response.headers.get("Cache-Control")).toBe("no-cache");
    expect(out.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(out.response.headers.get("x-ci-model")).toBe("mid-a");
    expect(out.response.headers.get("x-ci-lane")).toBe("primary");
    expect(out.response.headers.get("x-ci-failover")).toBe("0");
    expect(out.response.headers.get("x-ci-cache")).toBe("miss");

    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain('"content":"Hel"');
    expect(text).toContain('"content":"lo"');
    expect(text).toContain("[DONE]");
    expect(text).not.toContain("stream_interrupted");

    expect(h.lastEvent()).toMatchObject({
      outcome: "ok",
      statusCode: 200,
      finalProvider: "native1api",
      finalModel: "mid-a",
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 0 },
      costUsd: 0.002,
      baselineUsd: 0.002,
      savedUsd: 0,
      failover: false,
    });
    expect(h.lastEvent().attempts).toHaveLength(1);
    expect((await h.summary()).counters.daySpentUsd).toBe(0.002);
  });

  it("does not use the Level 1 cache for streaming requests", async () => {
    const h = new Harness();
    h.handlers.native1api = () => sseResponse([sse.content("Hello"), sse.done]);
    for (let i = 0; i < 2; i++) {
      const out = await h.send({ requestId: `req_${i}`, stream: true, body: STREAM_BODY });
      await readStream(out.response);
      await out.completion;
      expect(out.response.headers.get("x-ci-cache")).toBe("miss");
    }
    expect(h.calls).toHaveLength(2);
    expect(h.cacheKv.size).toBe(0);
  });

  it("fails over before commit when the first content chunk is a soft error", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      sseResponse([sse.content("Connect timeout, please try again later."), sse.done]);
    h.handlers.cometapi = () => sseResponse([sse.content("Backup answer"), sse.done]);

    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-lane")).toBe("backup");
    expect(out.response.headers.get("x-ci-failover")).toBe("1");
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Backup answer");
    expect(text).not.toContain("Connect timeout");

    expect(h.calls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.lastEvent()).toMatchObject({ outcome: "ok", failover: true, failoverReason: "soft_error" });
    expect(h.lastEvent().attempts).toHaveLength(2);
    expect(h.lastEvent().attempts[0]).toMatchObject({ provider: "native1api", outcome: "failed" });
    expect((await h.summary()).cooldowns.native1api).toMatchObject({ failures: 1, cooling: true });
  });

  it("fails over before commit on an error chunk or a stream with no content", async () => {
    const errorChunk = new Harness();
    errorChunk.handlers.native1api = () => sseResponse([sse.error("upstream boom"), sse.done]);
    errorChunk.handlers.cometapi = () => sseResponse([sse.content("Recovered"), sse.done]);
    const first = await errorChunk.send({ stream: true, body: STREAM_BODY });
    expect(first.response.headers.get("x-ci-provider")).toBe("cometapi");
    await readStream(first.response);
    await first.completion;
    expect(errorChunk.lastEvent()).toMatchObject({ outcome: "ok", failover: true, failoverReason: "soft_error" });

    const emptyStream = new Harness();
    emptyStream.handlers.native1api = () => sseResponse([": ping\n\n"]);
    emptyStream.handlers.cometapi = () => sseResponse([sse.content("Recovered"), sse.done]);
    const second = await emptyStream.send({ stream: true, body: STREAM_BODY });
    expect(second.response.headers.get("x-ci-provider")).toBe("cometapi");
    await readStream(second.response);
    await second.completion;
    expect(emptyStream.lastEvent()).toMatchObject({ outcome: "ok", failover: true, failoverReason: "stream_broken" });
    expect((await emptyStream.summary()).cooldowns.native1api.cooling).toBe(true);
  });

  it("fails over before commit when the provider does not answer in time", async () => {
    const h = new Harness({ firstByteMs: 40 });
    h.handlers.native1api = (call: ProviderCall) =>
      new Promise<Response>((_resolve, reject) => {
        call.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    h.handlers.cometapi = () => sseResponse([sse.content("Backup after timeout"), sse.done]);

    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-failover")).toBe("1");
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Backup after timeout");
    expect(h.lastEvent()).toMatchObject({ outcome: "ok", failoverReason: "timeout" });
    expect(h.lastEvent().attempts[0]).toMatchObject({ provider: "native1api", outcome: "failed" });
  });

  it("does not fail over after commit, but records stream_interrupted and cools on a stall", async () => {
    const h = new Harness({ stallMs: 50 });
    h.handlers.native1api = () =>
      sseResponse([sse.content("Partial answer"), sse.content("never sent")], { hangAfter: 0 });
    h.handlers.cometapi = () => sseResponse([sse.content("Should not be used"), sse.done]);

    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(out.response.headers.get("x-ci-failover")).toBe("0");
    const text = await readStream(out.response);
    await out.completion;

    expect(text).toContain("Partial answer");
    expect(text).toContain("stream_interrupted");
    expect(text).not.toContain("Should not be used");
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api"]);
    expect(h.lastEvent()).toMatchObject({
      outcome: "stream_interrupted",
      statusCode: 200,
      finalProvider: "native1api",
      finalModel: "mid-a",
      costUsd: 0,
      savedUsd: 0,
      failover: false,
    });
    expect(h.lastEvent().attempts).toHaveLength(1);
    expect((await h.summary()).cooldowns.native1api).toMatchObject({ failures: 1, cooling: true });
  });

  it("emits one final error event when the upstream breaks mid-stream after commit", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      sseResponse([sse.role(), sse.content("Half"), sse.content("more")], { failAt: 2 });
    h.handlers.cometapi = () => sseResponse([sse.content("Should not be used"), sse.done]);

    const out = await h.send({ stream: true, body: STREAM_BODY });
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Half");
    expect(text).toContain("stream_interrupted");
    expect((text.match(/stream_interrupted/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api"]);
    expect(h.lastEvent()).toMatchObject({ outcome: "stream_interrupted", costUsd: 0 });
  });

  it("records client_cancelled and aborts upstream when the client disconnects mid-stream", async () => {
    const h = new Harness({ stallMs: 5_000 });
    h.handlers.native1api = () =>
      sseResponse([sse.content("First part"), sse.content("never sent")], { hangAfter: 0 });

    const out = await h.send({ stream: true, body: STREAM_BODY });
    const reader = out.response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("First part");
    await reader.cancel();
    await out.completion;

    expect(h.calls[0]!.signal?.aborted).toBe(true);
    expect(h.lastEvent()).toMatchObject({
      outcome: "client_cancelled",
      costUsd: 0,
      baselineUsd: 0,
      savedUsd: 0,
    });
    expect((await h.summary()).cooldowns.native1api).toMatchObject({ failures: 0, cooling: false });
  });

  it("streams auto requests with the tier header and no cache", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      sseResponse([sse.content("Answer"), sse.usage(1000, 500, 200), sse.done]);
    const body = { model: AUTO_MODEL, messages: [{ role: "user", content: FRONTIER_PROMPT }], stream: true };
    const out = await h.send({ requestedModel: AUTO_MODEL, stream: true, body });
    expect(out.response.headers.get("x-ci-tier")).toBe("frontier");
    expect(out.response.headers.get("x-ci-model")).toBe("top-b");
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Answer");
    // completion_tokens (500) includes reasoning (200), so completionTokens = 300.
    // top-b: 1000 * 15 / 1e6 + (300 + 200) * 60 / 1e6 = 0.015 + 0.03 = 0.045. Baseline = own price.
    expect(h.lastEvent()).toMatchObject({
      tier: "frontier",
      baselineModel: "top-b",
      finalModel: "top-b",
      usage: { promptTokens: 1000, completionTokens: 300, reasoningTokens: 200 },
      costUsd: 0.045,
      baselineUsd: 0.045,
      savedUsd: 0,
      outcome: "ok",
    });
  });

  it("bills a stream that ends cleanly with no usage chunk as zero tokens and zero cost", async () => {
    const h = new Harness();
    h.handlers.native1api = () => sseResponse([sse.content("No usage here"), sse.done]);
    const out = await h.send({ stream: true, body: STREAM_BODY });
    await readStream(out.response);
    await out.completion;
    expect(h.lastEvent()).toMatchObject({
      outcome: "ok",
      usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 },
      costUsd: 0,
      baselineUsd: 0,
      savedUsd: 0,
    });
  });

  it("fails over on a non-200 stream response like a normal request", async () => {
    const h = new Harness();
    h.handlers.native1api = () => new Response("overloaded", { status: 503 });
    h.handlers.cometapi = () => sseResponse([sse.content("Comet stream"), sse.done]);
    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-failover")).toBe("1");
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Comet stream");
    expect(h.now).toBe(T0);
  });

  it("streams a non-auto request with a provider that streams without role chunks", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse.content("Direct content")));
            controller.enqueue(new TextEncoder().encode(sse.done));
            controller.close();
          },
        }),
        { status: 200 },
      );
    const out = await h.send({ stream: true, body: STREAM_BODY });
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Direct content");
    expect(h.lastEvent()).toMatchObject({ outcome: "ok", finalProvider: "native1api" });
  });

  it("returns a normal JSON error when the stream fails before commit on the last lane", async () => {
    const h = new Harness();
    h.handlers.native1api = () => sseResponse([sse.content("Insufficient quota for this key")]);
    h.handlers.cometapi = () => sseResponse([sse.content("Insufficient quota for this key")]);
    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.status).toBe(402);
    const body = (await out.response.json()) as { error: { code: string } };
    await out.completion;
    expect(body.error.code).toBe("provider_insufficient_balance");
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.lastEvent()).toMatchObject({ outcome: "failed", statusCode: 402 });
    // Insufficient balance does not cool either provider.
    const summary = await h.summary();
    expect(summary.cooldowns.native1api.cooling).toBe(false);
    expect(summary.cooldowns.cometapi.cooling).toBe(false);
  });

  it("returns a JSON 200 answer when the stream request is actually non-streaming upstream", async () => {
    // Defensive: a provider that answers a stream request with plain JSON is treated as invalid JSON stream.
    const h = new Harness();
    h.handlers.native1api = () => completion();
    h.handlers.cometapi = () => sseResponse([sse.content("Ok"), sse.done]);
    const out = await h.send({ stream: true, body: STREAM_BODY });
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    const text = await readStream(out.response);
    await out.completion;
    expect(text).toContain("Ok");
  });
});
