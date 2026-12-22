import type { AnalyticsEngineDataset, ExecutionContext } from "@ci/cf";
import {
  buildTailBatch,
  cleanTraceItem,
  forwardTailBatch,
  type TraceItemLike,
} from "./core";

export interface TailEnv {
  /** Analytics Engine dataset `ci_primary_metrics`. */
  METRICS: AnalyticsEngineDataset;
  /** `https://api.costimplodeai.com/__internal/ingest` */
  INGEST_URL: string;
  /** Shared secret with the Gateway ingest path. */
  TAIL_INGEST_TOKEN: string;
}

/**
 * Tail Worker: flight recorder for every `ci-primary-*` Worker.
 * 1. Counts go to Analytics Engine (one point per trace item).
 * 2. Cleaned detail is POSTed to the Gateway ingest path via ctx.waitUntil.
 * A failed forward never fails or slows a request.
 */
export default {
  async tail(
    events: TraceItemLike[],
    env: TailEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    const now = Date.now();
    const records = events.map((item) => cleanTraceItem(item, now));

    for (const record of records) {
      try {
        env.METRICS.writeDataPoint({
          blobs: [record.script, record.outcome, (record.path ?? "").slice(0, 96)],
          doubles: [1],
          indexes: [record.script.slice(0, 32)],
        });
      } catch {
        // Metrics are best effort.
      }
    }

    if (records.length === 0) return;
    const batch = buildTailBatch(records, now);
    ctx.waitUntil(
      forwardTailBatch(
        {
          ingestUrl: env.INGEST_URL,
          token: env.TAIL_INGEST_TOKEN ?? "",
        },
        batch,
      ).then(
        () => undefined,
        () => undefined,
      ),
    );
  },
};
