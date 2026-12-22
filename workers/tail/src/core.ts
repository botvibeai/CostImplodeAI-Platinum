import {
  newId,
  redactString,
  type TailBatchV1,
  type TailException,
  type TailLogLine,
  type TailRecordV1,
} from "@ci/core";

/** The parts of a Cloudflare Tail `TraceItem` this Worker reads. */
export interface TraceItemLike {
  scriptName?: string;
  outcome?: string;
  eventTimestamp?: number;
  colo?: string;
  event?: {
    request?: { url?: string; method?: string };
    response?: { status?: number };
  };
  logs?: Array<{ timestamp?: number; level?: string; message?: unknown[] }>;
  exceptions?: Array<{ name?: string; message?: string; timestamp?: number }>;
}

export const MAX_LOG_LINES = 20;
export const MAX_LOG_TEXT = 500;

function stringifyMessage(message: unknown): string {
  if (typeof message === "string") return message;
  if (message instanceof Error) return `${message.name}: ${message.message}`;
  if (message === undefined) return "undefined";
  if (typeof message === "bigint") return message.toString();
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(message, (_key, value: unknown) => {
      if (value !== null && typeof value === "object") {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }
      if (typeof value === "bigint") return value.toString();
      return value;
    });
    return json ?? String(message);
  } catch {
    return "[unserializable]";
  }
}

function clipRedacted(text: string, limit: number): string {
  return redactString(text).slice(0, limit);
}

/**
 * Turn one Tail trace item into a cleaned record:
 * - query string is dropped from the path, headers are never copied
 * - log lines and exception messages are redacted and length-limited
 */
export function cleanTraceItem(item: TraceItemLike, nowMs: number): TailRecordV1 {
  const script =
    typeof item.scriptName === "string" && item.scriptName.length > 0
      ? item.scriptName.slice(0, 64)
      : "unknown";
  const outcome =
    typeof item.outcome === "string" && item.outcome.length > 0
      ? item.outcome.slice(0, 32)
      : "unknown";
  const ts = typeof item.eventTimestamp === "number" ? item.eventTimestamp : nowMs;
  const method =
    typeof item.event?.request?.method === "string"
      ? item.event.request.method.slice(0, 12)
      : null;

  let path: string | null = null;
  const url = item.event?.request?.url;
  if (typeof url === "string") {
    try {
      path = new URL(url).pathname.slice(0, 200);
    } catch {
      path = null;
    }
  }

  const status =
    typeof item.event?.response?.status === "number"
      ? item.event.response.status
      : null;

  const rawLogs = Array.isArray(item.logs) ? item.logs : [];
  const logs: TailLogLine[] = rawLogs.slice(0, MAX_LOG_LINES).map((entry) => {
    const parts = Array.isArray(entry.message) ? entry.message : [entry.message];
    return {
      ts: typeof entry.timestamp === "number" ? entry.timestamp : ts,
      level: typeof entry.level === "string" ? entry.level.slice(0, 16) : "log",
      text: clipRedacted(parts.map(stringifyMessage).join(" "), MAX_LOG_TEXT),
    };
  });

  const rawExceptions = Array.isArray(item.exceptions) ? item.exceptions : [];
  const exceptions: TailException[] = rawExceptions.slice(0, 10).map((exception) => ({
    name: (typeof exception.name === "string" ? exception.name : "Error").slice(0, 100),
    message: clipRedacted(
      typeof exception.message === "string" ? exception.message : "",
      MAX_LOG_TEXT,
    ),
  }));

  return {
    v: 1,
    script,
    outcome,
    ts,
    method,
    path,
    colo: typeof item.colo === "string" ? item.colo.slice(0, 8) : null,
    status,
    logs,
    exceptions,
  };
}

export function buildTailBatch(records: TailRecordV1[], nowMs: number): TailBatchV1 {
  return { v: 1, batchId: newId("tb"), sentAt: nowMs, records };
}

export interface TailForwardDeps {
  ingestUrl: string;
  token: string;
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

/** POST the cleaned batch to the Gateway ingest path. Failures return false; never throws. */
export async function forwardTailBatch(
  deps: TailForwardDeps,
  batch: TailBatchV1,
): Promise<boolean> {
  if (!deps.token || !deps.ingestUrl) return false;
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const response = await fetchImpl(deps.ingestUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-ci-tail-token": deps.token,
      },
      body: JSON.stringify(batch),
    });
    return response.ok;
  } catch {
    return false;
  }
}
