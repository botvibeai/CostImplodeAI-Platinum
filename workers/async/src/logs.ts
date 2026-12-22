import type { R2Bucket } from "@ci/cf";
import { CiError, redactValue, type TailRecordV1 } from "@ci/core";

const MAX_RECORDS = 500;
const BATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface TailIngestResult {
  stored: number;
  key: string;
}

interface ParsedBatch {
  batchId: string;
  records: unknown[];
}

function parseBatch(raw: unknown): ParsedBatch | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const batch = raw as Record<string, unknown>;
  if (batch.v !== 1) return null;
  if (typeof batch.batchId !== "string" || !BATCH_ID_PATTERN.test(batch.batchId)) return null;
  if (!Array.isArray(batch.records) || batch.records.length > MAX_RECORDS) return null;
  return { batchId: batch.batchId, records: batch.records };
}

/** `logs/YYYY/MM/DD/<timestamp>-<batchId>.jsonl` in UTC. */
export function logObjectKey(nowMs: number, batchId: string): string {
  const iso = new Date(nowMs).toISOString();
  const year = iso.slice(0, 4);
  const month = iso.slice(5, 7);
  const day = iso.slice(8, 10);
  return `logs/${year}/${month}/${day}/${nowMs}-${batchId}.jsonl`;
}

/**
 * Store one cleaned Tail batch as a JSONL object in R2. Every record is
 * redacted again as defense in depth. Kept 90 days by an R2 lifecycle rule.
 */
export async function handleTailBatch(
  r2: R2Bucket,
  raw: unknown,
  nowMs: number,
): Promise<TailIngestResult> {
  const batch = parseBatch(raw);
  if (!batch) {
    throw new CiError("invalid_request", "Invalid tail batch.", { param: "batch" });
  }
  const safeId = batch.batchId;
  const key = logObjectKey(nowMs, safeId);
  const lines = batch.records.map((record) => {
    const safe = redactValue(record) as Partial<TailRecordV1>;
    return JSON.stringify({ ...safe, v: 1 });
  });
  const body = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  await r2.put(key, body, { httpMetadata: { contentType: "application/x-ndjson" } });
  return { stored: lines.length, key };
}
