import type { AutoTier, Lane, ProviderId } from "./types";

/** Telemetry schema v1. Documented in docs/telemetry-schema.md. */

export type RequestOutcome = "ok" | "failed" | "stream_interrupted" | "client_cancelled";

export interface RequestEventAttempt {
  provider: ProviderId;
  model: string;
  outcome: "ok" | "failed" | "blocked";
  status?: number | null;
  errorCode?: string | null;
  latencyMs?: number | null;
  retryAfterSec?: number | null;
}

/**
 * One finished request. Contains no prompt or answer text, no keys, and no
 * workspace names. `isPublic` is copied from the workspace flag when queued.
 */
export interface RequestEventV1 {
  id: string;
  v: 1;
  requestId: string;
  workspaceId: string;
  ts: number;
  requestedModel: string;
  tier: AutoTier | null;
  baselineModel: string | null;
  finalProvider: ProviderId | null;
  finalModel: string | null;
  lane: Lane | null;
  outcome: RequestOutcome;
  statusCode: number | null;
  usage: {
    promptTokens: number;
    completionTokens: number;
    reasoningTokens: number;
  };
  costUsd: number;
  baselineUsd: number;
  savedUsd: number;
  latencyMs: number;
  attempts: RequestEventAttempt[];
  failover: boolean;
  failoverReason: string | null;
  /** 0 none, 1 exact (Level 1), 2 semantic (Level 2), 3 prefix guard (Level 3). */
  cacheTier: 0 | 1 | 2 | 3;
  cacheHit: boolean;
  tokensSaved: number;
  isPublic: boolean;
  colo: string | null;
  meta?: Record<string, unknown> | null;
}

export interface TailLogLine {
  ts: number;
  level: string;
  text: string;
}

export interface TailException {
  name: string;
  message: string;
}

/** One cleaned log record built by the Tail Worker. Never holds headers or raw keys. */
export interface TailRecordV1 {
  v: 1;
  script: string;
  outcome: string;
  ts: number;
  method: string | null;
  path: string | null;
  colo: string | null;
  status: number | null;
  logs: TailLogLine[];
  exceptions: TailException[];
}

export interface TailBatchV1 {
  v: 1;
  batchId: string;
  sentAt: number;
  records: TailRecordV1[];
}
