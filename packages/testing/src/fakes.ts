import type {
  AnalyticsEngineDataset,
  KVListResult,
  KVNamespace,
  QueueProducer,
  R2Bucket,
  R2ObjectBody,
} from "@ci/cf";

/** In-memory KV namespace with TTL support. Values are always strings. */
export function createFakeKV(): KVNamespace & { readonly size: number } {
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  const nowMs = () => Date.now();
  const alive = (entry: { expiresAt: number | null } | undefined): boolean =>
    entry !== undefined && (entry.expiresAt === null || entry.expiresAt > nowMs());

  const api = {
    get size() {
      return store.size;
    },
    async get<T = unknown>(
      key: string,
      type?: "text" | "json",
    ): Promise<string | T | null> {
      const entry = store.get(key);
      if (!alive(entry) || entry === undefined) return null;
      return type === "json" ? (JSON.parse(entry.value) as T) : entry.value;
    },
    async put(
      key: string,
      value: string,
      options?: { expiration?: number; expirationTtl?: number },
    ): Promise<void> {
      let expiresAt: number | null = null;
      if (options?.expiration !== undefined) {
        expiresAt = options.expiration * 1000;
      } else if (options?.expirationTtl !== undefined) {
        expiresAt = nowMs() + options.expirationTtl * 1000;
      }
      store.set(key, { value, expiresAt });
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    async list(options?: {
      prefix?: string;
      limit?: number;
      cursor?: string;
    }): Promise<KVListResult> {
      const prefix = options?.prefix ?? "";
      const all = [...store.entries()]
        .filter(([key, entry]) => key.startsWith(prefix) && alive(entry))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const start = options?.cursor ? Number(options.cursor) : 0;
      const limit = options?.limit ?? 1000;
      const page = all.slice(start, start + limit);
      const next = start + page.length;
      const complete = next >= all.length;
      return {
        keys: page.map(([name, entry]) => ({
          name,
          expiration: entry.expiresAt ? Math.floor(entry.expiresAt / 1000) : undefined,
        })),
        list_complete: complete,
        ...(complete ? {} : { cursor: String(next) }),
      };
    },
  };
  return api as unknown as KVNamespace & { readonly size: number };
}

/** In-memory Queue producer that records sent messages. */
export function createFakeQueue<Body = unknown>(): QueueProducer<Body> & {
  messages: Body[];
} {
  const messages: Body[] = [];
  return {
    messages,
    async send(body: Body) {
      messages.push(body);
    },
    async sendBatch(batch: Array<{ body: Body }>) {
      for (const item of batch) messages.push(item.body);
    },
  };
}

/** In-memory R2 bucket. */
export function createFakeR2(): R2Bucket & { readonly keys: string[] } {
  const store = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const encoder = new TextEncoder();
  return {
    get keys() {
      return [...store.keys()].sort();
    },
    async put(key, value, options) {
      const bytes =
        typeof value === "string"
          ? encoder.encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      store.set(key, {
        bytes,
        contentType: options?.httpMetadata?.contentType ?? "application/octet-stream",
      });
    },
    async get(key): Promise<R2ObjectBody | null> {
      const entry = store.get(key);
      if (!entry) return null;
      const text = new TextDecoder().decode(entry.bytes);
      return {
        key,
        size: entry.bytes.byteLength,
        async text() {
          return text;
        },
        async json<T = unknown>() {
          return JSON.parse(text) as T;
        },
      };
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const objects = [...store.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, options?.limit ?? 1000)
        .map(([key, entry]) => ({ key, size: entry.bytes.byteLength }));
      return { objects };
    },
  };
}

/** In-memory Analytics Engine dataset. */
export function createFakeAnalyticsEngine(): AnalyticsEngineDataset & {
  points: Array<{
    blobs?: Array<string | null>;
    doubles?: number[];
    indexes?: Array<string>;
  }>;
} {
  const points: Array<{
    blobs?: Array<string | null>;
    doubles?: number[];
    indexes?: Array<string>;
  }> = [];
  return {
    points,
    writeDataPoint(event) {
      points.push(event);
    },
  };
}

/** In-memory Durable Object storage. */
export function createMemoryDoStorage(): {
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T = unknown>(key: string, value: T): Promise<void>;
    delete(key: string): Promise<boolean>;
  };
  data: Map<string, unknown>;
} {
  const data = new Map<string, unknown>();
  return {
    data,
    storage: {
      async get<T = unknown>(key: string): Promise<T | undefined> {
        return structuredClone(data.get(key)) as T | undefined;
      },
      async put<T = unknown>(key: string, value: T): Promise<void> {
        data.set(key, structuredClone(value));
      },
      async delete(key: string): Promise<boolean> {
        return data.delete(key);
      },
    },
  };
}

/** Execution context for tests. */
export function createTestContext(): {
  ctx: { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };
  pending: Promise<unknown>[];
} {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    ctx: {
      waitUntil(promise: Promise<unknown>) {
        pending.push(promise);
      },
      passThroughOnException() {},
    },
  };
}
