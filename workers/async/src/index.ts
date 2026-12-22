import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { D1Database, MessageBatch, R2Bucket } from "@ci/cf";
import { CiError } from "@ci/core";
import { handleRequestEvent } from "./ingest";
import { handleTailBatch } from "./logs";

export interface AsyncEnv {
  DB: D1Database;
  LOGS: R2Bucket;
}

const app = new Hono<{ Bindings: AsyncEnv }>();

app.get("/health", (c) => c.json({ ok: true, service: "async" }));

app.post("/ingest", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: "invalid_json" }, 400);
  }
  try {
    const result = await handleTailBatch(c.env.LOGS, body, Date.now());
    return c.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof CiError) {
      return c.json(error.toBody(), error.status as ContentfulStatusCode);
    }
    return c.json({ ok: false, error: "internal_error" }, 500);
  }
});

/**
 * Fetch handler: `/health` and internal `POST /ingest` (Tail batches).
 * No public routes; only Gateway can reach this Worker.
 */
export default {
  fetch(request: Request, env: AsyncEnv): Response | Promise<Response> {
    return app.fetch(request, env);
  },

  /** Queue consumer for `ci-primary-events` (`request_event` messages). */
  async queue(batch: MessageBatch<unknown>, env: AsyncEnv): Promise<void> {
    for (const message of batch.messages) {
      try {
        await handleRequestEvent(env.DB, message.body);
        message.ack();
      } catch {
        // Database unavailable or other transient failure: retry later.
        // Events are idempotent, so a retry after a partial write is safe.
        message.retry();
      }
    }
  },
};
