/**
 * Minimal structural Cloudflare binding types used by the Workers and the
 * in-memory fakes. Keeps the repo free of the node-types / workers-types clash
 * and documents exactly which binding methods the code relies on.
 */
export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
  [key: string]: unknown;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface KVListResult {
  keys: Array<{ name: string; expiration?: number; metadata?: unknown }>;
  list_complete: boolean;
  cursor?: string;
}

export interface KVNamespace {
  get(key: string, type?: "text"): Promise<string | null>;
  get<T = unknown>(key: string, type: "json"): Promise<T | null>;
  put(
    key: string,
    value: string,
    options?: { expiration?: number; expirationTtl?: number; metadata?: unknown },
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
  }): Promise<KVListResult>;
}

export interface QueueMessage<Body = unknown> {
  id: string;
  timestamp: Date;
  body: Body;
  ack(): void;
  retry(): void;
}

export interface MessageBatch<Body = unknown> {
  queue: string;
  messages: QueueMessage<Body>[];
}

export interface QueueProducer<Body = unknown> {
  send(body: Body): Promise<void>;
  sendBatch(messages: Array<{ body: Body }>): Promise<void>;
}

export interface R2ObjectBody {
  key: string;
  size: number;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface R2Bucket {
  put(
    key: string,
    value: string | ArrayBuffer | Uint8Array,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  list(options?: {
    prefix?: string;
    limit?: number;
  }): Promise<{ objects: Array<{ key: string; size: number }> }>;
}

export interface Fetcher {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface AnalyticsEngineDataset {
  writeDataPoint(event: {
    blobs?: Array<string | null>;
    doubles?: number[];
    indexes?: Array<string>;
  }): void;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespace<Stub = unknown> {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub & Stub;
}

export interface SecretsStoreSecret {
  get(): Promise<string>;
}

export * from "./rpc";
