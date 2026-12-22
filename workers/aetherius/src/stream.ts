import type { TokenUsage } from "@ci/core";
import { redactString } from "@ci/core";
import { inspectSseChunk } from "@ci/providers";
import { extractUsageFromRecord } from "./usage";

/** Incremental SSE parser. Collects `data:` payloads from complete events. */
export class SseAccumulator {
  private buffer = "";
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): string[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this.drain();
  }

  finish(): string[] {
    this.buffer += this.decoder.decode();
    const payloads = this.drain();
    const tail = this.buffer.trim();
    this.buffer = "";
    if (tail.length > 0) payloads.push(...dataFromBlock(tail));
    return payloads;
  }

  private drain(): string[] {
    this.buffer = this.buffer.replace(/\r\n/g, "\n");
    const payloads: string[] = [];
    let index = this.buffer.indexOf("\n\n");
    while (index !== -1) {
      const block = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      payloads.push(...dataFromBlock(block));
      index = this.buffer.indexOf("\n\n");
    }
    return payloads;
  }
}

function dataFromBlock(block: string): string[] {
  const lines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) {
      lines.push(line.slice(5).replace(/^ /, ""));
    }
  }
  return lines.length > 0 ? [lines.join("\n")] : [];
}

export interface StreamGateFailure {
  reason: "timeout" | "stream_broken" | "soft_error" | "insufficient_balance";
  /** Fragment without the provider label, e.g. "timed out before any content." */
  message: string;
  cool: boolean;
}

export interface StreamOutcome {
  outcome: "ok" | "stream_interrupted" | "client_cancelled";
  usage: TokenUsage;
  cachedPromptTokens: number;
}

export type StreamGateResult =
  | { kind: "failed"; failure: StreamGateFailure }
  | {
      kind: "committed";
      body: ReadableStream<Uint8Array>;
      done: Promise<StreamOutcome>;
    };

export interface StreamGateParams {
  response: Response;
  /** Abort the upstream fetch (stops provider work). */
  abort: () => void;
  /** Absolute time (ms) by which the first real content must arrive. */
  firstByteDeadlineAt: number;
  /** Max silence (ms) between chunks after commit. */
  stallMs: number;
  now: () => number;
}

type DeadlineResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "timeout" }
  | { kind: "error" };

async function readWithDeadline<T>(
  promise: Promise<T>,
  deadlineAt: number,
  now: () => number,
): Promise<DeadlineResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<DeadlineResult<T>>([
      promise.then(
        (value) => ({ kind: "ok" as const, value }),
        () => ({ kind: "error" as const }),
      ),
      new Promise<DeadlineResult<T>>((resolve) => {
        timer = setTimeout(
          () => resolve({ kind: "timeout" }),
          Math.max(deadlineAt - now(), 0),
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const ZERO_USAGE: TokenUsage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };
const INSUFFICIENT_PATTERN = /insufficient (?:quota|balance|credit)|quota (?:exceeded|exhausted)/i;

function sseErrorBytes(message: string, code: string): Uint8Array {
  const payload = JSON.stringify({
    error: { message, type: "ci_error", code, param: null },
  });
  return new TextEncoder().encode(`data: ${payload}\n\n`);
}

/**
 * Streaming commit rule (section 10.5):
 * - Hold the client response until the first real content, role, or tool-call delta.
 * - Before commit: an error event, error JSON, soft-error text, a stall past the
 *   first-byte deadline, or the stream ending returns `failed` so the Router can
 *   try the next lane. No client bytes were sent.
 * - After commit: bytes stream straight through. A stall or upstream break emits
 *   one final SSE error event and records `stream_interrupted`. Never failover.
 * - Client cancel aborts upstream and records `client_cancelled`.
 */
export async function gateUpstreamStream(
  params: StreamGateParams,
): Promise<StreamGateResult> {
  const { response, abort, firstByteDeadlineAt, stallMs, now } = params;
  const found = response.body?.getReader();
  if (!found) {
    abort();
    return {
      kind: "failed",
      failure: { reason: "stream_broken", message: "returned an empty stream.", cool: true },
    };
  }
  const reader = found;

  const accumulator = new SseAccumulator();
  const buffered: Uint8Array[] = [];
  const pendingAfterCommit: string[] = [];

  const fail = (
    reason: StreamGateFailure["reason"],
    message: string,
    cool: boolean,
  ): StreamGateResult => {
    abort();
    void reader.cancel().catch(() => undefined);
    return { kind: "failed", failure: { reason, message, cool } };
  };

  const failForErrorText = (text: string): StreamGateResult => {
    const clean = redactString(text).replace(/\s+/g, " ").slice(0, 160);
    if (INSUFFICIENT_PATTERN.test(text)) {
      return fail("insufficient_balance", "reported insufficient balance before any content.", false);
    }
    return fail("soft_error", `returned an error before any content: ${clean}`, true);
  };

  // Phase 1: read until the stream commits.
  readLoop: for (;;) {
    const result = await readWithDeadline(reader.read(), firstByteDeadlineAt, now);
    if (result.kind === "timeout") {
      return fail("timeout", "timed out before any content.", true);
    }
    if (result.kind === "error") {
      return fail("stream_broken", "failed before any content.", true);
    }
    const read = result.value;
    if (read.done) {
      for (const payload of accumulator.finish()) {
        const chunk = inspectSseChunk(payload);
        if (chunk.kind === "error") return failForErrorText(chunk.error ?? "provider error");
      }
      return fail("stream_broken", "ended before any content.", true);
    }
    if (read.value.byteLength > 0) {
      buffered.push(read.value);
      const payloads = accumulator.push(read.value);
      for (let index = 0; index < payloads.length; index++) {
        const chunk = inspectSseChunk(payloads[index]!);
        if (chunk.kind === "error") return failForErrorText(chunk.error ?? "provider error");
        if (chunk.kind === "commit") {
          pendingAfterCommit.push(...payloads.slice(index + 1));
          break readLoop;
        }
      }
    }
  }

  // Phase 2: committed. Build the client stream that forwards bytes from here on.
  let resolveDone!: (value: StreamOutcome) => void;
  const done = new Promise<StreamOutcome>((resolve) => {
    resolveDone = resolve;
  });

  let usage: TokenUsage = { ...ZERO_USAGE };
  let cachedPromptTokens = 0;
  let settled = false;
  let cancelled = false;
  let upstreamErrored = false;

  const finish = (outcome: StreamOutcome["outcome"]): void => {
    if (settled) return;
    settled = true;
    resolveDone({ outcome, usage, cachedPromptTokens });
  };

  const processPayloads = (payloads: string[]): void => {
    for (const payload of payloads) {
      const trimmed = payload.trim();
      if (trimmed.length === 0 || trimmed === "[DONE]") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== "object") continue;
      const record = parsed as Record<string, unknown>;
      if (record.error !== undefined && record.error !== null) upstreamErrored = true;
      if (record.usage !== null && typeof record.usage === "object") {
        const extracted = extractUsageFromRecord({ usage: record.usage });
        usage = extracted.usage;
        cachedPromptTokens = extracted.cachedPromptTokens;
      }
    }
  };

  if (pendingAfterCommit.length > 0) {
    processPayloads(pendingAfterCommit);
    pendingAfterCommit.length = 0;
  }

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of buffered) controller.enqueue(chunk);
      buffered.length = 0;

      const endWithError = (message: string): void => {
        try {
          controller.enqueue(sseErrorBytes(message, "stream_interrupted"));
        } catch {
          // Controller already closed by the client.
        }
        try {
          controller.close();
        } catch {
          // Already closed.
        }
        finish("stream_interrupted");
      };

      void (async () => {
        try {
          for (;;) {
            if (cancelled) {
              abort();
              finish("client_cancelled");
              return;
            }
            const result = await readWithDeadline(reader.read(), now() + stallMs, now);
            if (cancelled) {
              abort();
              finish("client_cancelled");
              return;
            }
            if (result.kind === "timeout") {
              abort();
              endWithError("Upstream stream stalled. The answer is incomplete.");
              return;
            }
            if (result.kind === "error") {
              abort();
              endWithError("Upstream stream was interrupted. The answer is incomplete.");
              return;
            }
            const read = result.value;
            if (read.done) {
              processPayloads(accumulator.finish());
              if (upstreamErrored) {
                endWithError("Upstream stream ended with an error.");
                return;
              }
              try {
                controller.close();
              } catch {
                // Already closed.
              }
              finish("ok");
              return;
            }
            processPayloads(accumulator.push(read.value));
            try {
              controller.enqueue(read.value);
            } catch {
              // Client is gone; the cancel handler records it.
            }
          }
        } catch {
          if (cancelled) {
            finish("client_cancelled");
            return;
          }
          abort();
          endWithError("Upstream stream was interrupted. The answer is incomplete.");
        }
      })();
    },
    cancel() {
      cancelled = true;
      abort();
      void reader.cancel().catch(() => undefined);
      finish("client_cancelled");
    },
  });

  return { kind: "committed", body, done };
}
