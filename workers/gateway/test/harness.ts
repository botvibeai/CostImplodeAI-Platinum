import { rpcCall, type D1Database } from "@ci/cf";
import {
  createFakeKV,
  createFakeQueue,
  createFakeR2,
  createMemoryDoStorage,
  createTestDb,
} from "@ci/testing";
import {
  CiError,
  type GatewayMode,
  type LaunchState,
  type MasterMode,
  type ProviderId,
  type RequestEventV1,
} from "@ci/core";
import { ControlPlaneCore } from "../../state/src/control";
import { WorkspaceStateCore } from "../../state/src/workspace";
import { VaultCore } from "../../vault/src/service";
import { importKek, toBase64 } from "../../vault/src/crypto";
import { RouterCore } from "../../aetherius/src/router";
import { handleRequestEvent } from "../../async/src/ingest";
import { handleTailBatch } from "../../async/src/logs";
import { createGatewayApp } from "../src/app";
import type {
  ControlRpc,
  GatewayDeps,
  RouteEnvelope,
  VaultRpc,
  WorkspaceStub,
} from "../src/types";

export const T0 = Date.parse("2026-12-22T12:00:00Z");
export const ADMIN_TOKEN = "admin-token-for-tests-0123456789";
export const TAIL_TOKEN = "tail-token-for-tests-9876543210";
const KEK_BASE64 = toBase64(new Uint8Array(32).fill(7));

export const NATIVE_MODELS_BODY = {
  object: "list",
  data: [
    { id: "econ-a", pricing: { input_per_million: 0.1, output_per_million: 0.2 }, context_window: 32_000 },
    { id: "mid-a", pricing: { input_per_million: 1, output_per_million: 2 }, context_window: 128_000 },
    { id: "mid-b", pricing: { input_per_million: 2, output_per_million: 4 }, context_window: 128_000 },
    { id: "top-a", pricing: { input_per_million: 10, output_per_million: 30 }, context_window: 200_000 },
    { id: "top-b", pricing: { input_per_million: 15, output_per_million: 60 }, context_window: 200_000 },
    { id: "free-one", pricing: { input_per_million: 0, output_per_million: 0 }, context_window: 128_000 },
  ],
};

export const COMET_MODELS_BODY = {
  object: "list",
  data: [
    { id: "econ-a", pricing: { input_per_million: 0.1, output_per_million: 0.2 }, context_window: 32_000 },
    { id: "bk-mid", pricing: { input_per_million: 1.5, output_per_million: 3 }, context_window: 128_000 },
    { id: "bk-top", pricing: { input_per_million: 12, output_per_million: 50 }, context_window: 200_000 },
    { id: "mid-a", pricing: { input_per_million: 1, output_per_million: 2 }, context_window: 128_000 },
    { id: "comet-only", pricing: { input_per_million: 0.5, output_per_million: 1 }, context_window: 64_000 },
  ],
};

export interface ProviderCall {
  provider: ProviderId;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal | null;
}

export type ProviderHandler = (call: ProviderCall) => Response | Promise<Response>;

export function completion(
  content = "Hello from the gateway!",
  usage: Record<string, unknown> = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
): Response {
  return Response.json({
    id: "chatcmpl-1",
    object: "chat.completion",
    model: "upstream",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });
}

export const sse = {
  role: (): string => `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n`,
  content: (text: string): string => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  done: "data: [DONE]\n\n",
  usage: (prompt = 1000, completionTokens = 500, reasoning = 0): string =>
    `data: ${JSON.stringify({
      choices: [],
      usage: {
        prompt_tokens: prompt,
        completion_tokens: completionTokens,
        ...(reasoning > 0 ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
      },
    })}\n\n`,
};

export function sseResponse(
  chunks: string[],
  options: { failAt?: number; hangAfter?: number; delayMs?: number } = {},
): Response {
  const encoder = new TextEncoder();
  const ticking = options.failAt !== undefined || options.hangAfter !== undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (let index = 0; index < chunks.length; index++) {
        if (options.hangAfter !== undefined && index > options.hangAfter) return;
        if (ticking || options.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));
        }
        if (options.failAt === index) {
          controller.error(new Error("upstream broke"));
          return;
        }
        controller.enqueue(encoder.encode(chunks[index]!));
      }
      if (options.hangAfter === undefined) controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

export interface RequestOptions {
  method?: string;
  token?: string | null;
  admin?: boolean;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  plan: string;
  status: string;
  public_stats_enabled: boolean;
  created_at: number;
}

export interface ClientKeyInfo {
  id: string;
  label: string;
  prefix: string;
  secret: string;
}

/**
 * Full stack in one process: Gateway app -> real RouterCore / ControlPlaneCore /
 * WorkspaceStateCore / VaultCore -> fake provider HTTP + SQLite D1 + fake KV,
 * Queue, and R2. No Cloudflare.
 */
export class GatewayHarness {
  now = T0;
  db: D1Database = createTestDb();
  configKv = createFakeKV();
  cacheKv = createFakeKV();
  logs = createFakeR2();
  queue = createFakeQueue<RequestEventV1>();
  controlStorage = createMemoryDoStorage();
  controlCore: ControlPlaneCore;
  workspaces = new Map<string, WorkspaceStateCore>();
  vaultCore: VaultCore;
  providerCalls: ProviderCall[] = [];
  providerHandlers: Partial<Record<ProviderId, ProviderHandler>> = {};
  routed: RouteEnvelope[] = [];
  routeOverride: ((envelope: RouteEnvelope) => Promise<Response>) | null = null;
  pending: Promise<unknown>[] = [];
  routerHealthResult = true;
  app!: ReturnType<typeof createGatewayApp>;
  deps!: GatewayDeps;

  static async create(): Promise<GatewayHarness> {
    const harness = new GatewayHarness();
    await harness.init();
    return harness;
  }

  constructor() {
    this.controlCore = new ControlPlaneCore(
      this.controlStorage.storage,
      this.db,
      this.configKv,
      () => this.now,
    );
    this.vaultCore = new VaultCore({
      db: this.db,
      configKv: this.configKv,
      kek: undefined as unknown as CryptoKey,
      fetchImpl: (input, init) => this.providerFetch(input, init),
      now: () => this.now,
    });
  }

  private async init(): Promise<void> {
    const kek = await importKek(KEK_BASE64);
    this.vaultCore = new VaultCore({
      db: this.db,
      configKv: this.configKv,
      kek,
      fetchImpl: (input, init) => this.providerFetch(input, init),
      now: () => this.now,
    });
    this.deps = this.buildDeps();
    this.app = createGatewayApp(this.deps);
  }

  async providerFetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const provider: ProviderId = url.startsWith("https://api.cometapi.com")
      ? "cometapi"
      : "native1api";
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key] = value;
      }
    }
    if (method === "GET" && url.endsWith("/models")) {
      const auth = headers.Authorization ?? headers.authorization ?? "";
      if (auth.includes("bad-key")) {
        return new Response("invalid key sk-badkey1234567890 rejected", { status: 401 });
      }
      return Response.json(provider === "cometapi" ? COMET_MODELS_BODY : NATIVE_MODELS_BODY);
    }
    const call: ProviderCall = {
      provider,
      url,
      headers,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      signal: (init?.signal as AbortSignal | undefined) ?? null,
    };
    this.providerCalls.push(call);
    const handler = this.providerHandlers[provider];
    if (!handler) {
      return new Response("no fake handler for provider", { status: 500 });
    }
    return handler(call);
  }

  workspaceCore(workspaceId: string): WorkspaceStateCore {
    let core = this.workspaces.get(workspaceId);
    if (!core) {
      core = new WorkspaceStateCore(
        workspaceId,
        createMemoryDoStorage().storage,
        () => this.now,
      );
      this.workspaces.set(workspaceId, core);
    }
    return core;
  }

  workspaceStub(workspaceId: string): WorkspaceStub {
    const core = () => this.workspaceCore(workspaceId);
    return {
      admitRequest: (input) => rpcCall(() => core().admitRequest(input)),
      getSummary: (input) => rpcCall(() => core().getSummary(input)),
      setSettings: (patch) => rpcCall(() => core().setSettings(patch)),
    };
  }

  private buildDeps(): GatewayDeps {
    const control: ControlRpc = {
      getControl: () => rpcCall(() => this.controlCore.getControl()),
      setLaunchState: (input) => rpcCall(() => this.controlCore.setLaunchState(input)),
      setMasterMode: (input) => rpcCall(() => this.controlCore.setMasterMode(input)),
    };
    const vault: VaultRpc = {
      saveProviderKey: (workspaceId, provider, apiKey) =>
        rpcCall(() => this.vaultCore.saveProviderKey(workspaceId, provider, apiKey)),
      verifyProviderKey: (workspaceId, provider) =>
        rpcCall(() => this.vaultCore.verifyProviderKey(workspaceId, provider)),
      removeProviderKey: (workspaceId, provider) =>
        rpcCall(() => this.vaultCore.removeProviderKey(workspaceId, provider)),
      getProviderStatus: (workspaceId) =>
        rpcCall(() => this.vaultCore.getProviderStatus(workspaceId)),
    };

    const runRouter = async (envelope: RouteEnvelope): Promise<Response> => {
      const core = () => this.workspaceCore(envelope.workspaceId);
      const router = new RouterCore({
        control,
        workspace: {
          getSummary: (input) => rpcCall(() => core().getSummary(input)),
          recordSpend: (input) => rpcCall(() => core().recordSpend(input)),
          admitFreeRequest: (input) => rpcCall(() => core().admitFreeRequest(input)),
          noteFreeRateLimit: (input) => rpcCall(() => core().noteFreeRateLimit(input)),
          noteFailure: (input) => rpcCall(() => core().noteFailure(input)),
          noteSuccess: (input) => rpcCall(() => core().noteSuccess(input)),
        },
        vault: {
          getProviderStatus: vault.getProviderStatus,
          decryptProviderKey: (workspaceId, provider) =>
            rpcCall(() => this.vaultCore.decryptProviderKey(workspaceId, provider)),
        },
        configKv: this.configKv,
        cacheKv: this.cacheKv,
        db: this.db,
        events: this.queue,
        fetchImpl: (input, init) => this.providerFetch(input, init),
        now: () => this.now,
        timeouts: { firstByteMs: 250, stallMs: 120 },
      });
      const output = await router.handle(envelope);
      this.pending.push(output.completion.catch(() => undefined));
      return output.response;
    };

    return {
      db: this.db,
      configKv: this.configKv,
      cacheKv: this.cacheKv,
      control,
      workspace: (workspaceId) => this.workspaceStub(workspaceId),
      vault,
      route: async (envelope) => {
        this.routed.push(envelope);
        if (this.routeOverride) return this.routeOverride(envelope);
        return runRouter(envelope);
      },
      ingestBatch: async (body) => {
        try {
          const result = await handleTailBatch(this.logs, body, this.now);
          return Response.json({ ok: true, ...result });
        } catch (error) {
          if (error instanceof CiError) {
            return Response.json(error.toBody(), { status: error.status });
          }
          return Response.json({ ok: false, error: "internal_error" }, { status: 500 });
        }
      },
      routerHealth: async () => this.routerHealthResult,
      adminToken: ADMIN_TOKEN,
      tailIngestToken: TAIL_TOKEN,
      now: () => this.now,
      waitUntil: (promise) => {
        this.pending.push(promise);
      },
      colo: () => "DFW",
    };
  }

  async request(path: string, options: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.admin) {
      headers.Authorization = `Bearer ${ADMIN_TOKEN}`;
    } else if (options.token !== undefined && options.token !== null) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    let body: string | undefined;
    if (options.body !== undefined) {
      body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      headers["Content-Type"] ??= "application/json";
    }
    const method = options.method ?? (body !== undefined ? "POST" : "GET");
    return this.app.request(`https://api.costimplodeai.com${path}`, { method, headers, body });
  }

  async admin(path: string, options: RequestOptions = {}): Promise<Response> {
    return this.request(path, { ...options, admin: true });
  }

  async json<T = Record<string, unknown>>(response: Response): Promise<T> {
    return (await response.json()) as T;
  }

  async createWorkspace(name = "Test Workspace", plan = "team"): Promise<WorkspaceInfo> {
    const response = await this.admin("/admin/workspaces", { body: { name, plan } });
    if (response.status !== 201) throw new Error(`createWorkspace failed: ${response.status} ${await response.text()}`);
    const body = await this.json<{ workspace: WorkspaceInfo }>(response);
    return body.workspace;
  }

  async createClientKey(workspaceId: string, label?: string): Promise<ClientKeyInfo> {
    const response = await this.admin(`/admin/workspaces/${workspaceId}/keys`, {
      body: label === undefined ? {} : { label },
    });
    if (response.status !== 201) throw new Error(`createClientKey failed: ${response.status} ${await response.text()}`);
    const body = await this.json<{ key: { id: string; label: string; prefix: string }; secret: string }>(response);
    return { id: body.key.id, label: body.key.label, prefix: body.key.prefix, secret: body.secret };
  }

  async connectProvider(
    workspaceId: string,
    provider: ProviderId,
    apiKey = provider === "native1api" ? "n1-live-key-1234" : "cm-live-key-5678",
  ): Promise<Record<string, unknown>> {
    const response = await this.admin(`/admin/workspaces/${workspaceId}/providers/${provider}`, {
      method: "PUT",
      body: { api_key: apiKey },
    });
    const body = await this.json<{ provider?: Record<string, unknown>; error?: unknown }>(response);
    if (response.status !== 200) throw new Error(`connectProvider failed: ${JSON.stringify(body)}`);
    return body.provider ?? {};
  }

  async setMode(workspaceId: string, mode: GatewayMode): Promise<void> {
    const response = await this.admin(`/admin/workspaces/${workspaceId}/mode`, { body: { mode } });
    if (response.status !== 200) throw new Error(`setMode failed: ${response.status} ${await response.text()}`);
  }

  async setBudgets(workspaceId: string, patch: Record<string, unknown>): Promise<Response> {
    return this.admin(`/admin/workspaces/${workspaceId}/budgets`, { body: patch });
  }

  async setLaunch(state: LaunchState, message?: string): Promise<void> {
    const response = await this.admin("/admin/control/launch", {
      body: { state, ...(message !== undefined ? { message } : {}) },
    });
    if (response.status !== 200) throw new Error(`setLaunch failed: ${response.status} ${await response.text()}`);
  }

  async setMasterMode(masterMode: MasterMode): Promise<void> {
    const response = await this.admin("/admin/control/master-mode", { body: { master_mode: masterMode } });
    if (response.status !== 200) throw new Error(`setMasterMode failed: ${response.status} ${await response.text()}`);
  }

  /** Create a workspace with a client key, both provider keys verified, and launch Live. */
  async liveWorkspace(options: {
    name?: string;
    plan?: string;
    mode?: GatewayMode;
    providers?: ProviderId[];
  } = {}): Promise<{ workspace: WorkspaceInfo; key: ClientKeyInfo }> {
    const workspace = await this.createWorkspace(options.name ?? "Live Workspace", options.plan ?? "team");
    const key = await this.createClientKey(workspace.id, "default");
    const providers = options.providers ?? ["native1api", "cometapi"];
    for (const provider of providers) {
      await this.connectProvider(workspace.id, provider);
    }
    if (options.mode) await this.setMode(workspace.id, options.mode);
    await this.setLaunch("live");
    return { workspace, key };
  }

  chat(
    secret: string,
    body: Record<string, unknown> = { model: "mid-a", messages: [{ role: "user", content: "hi" }] },
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return this.request("/v1/chat/completions", { token: secret, body, headers });
  }

  /** Process every queued request_event through the Async ingest logic. */
  async flushEvents(): Promise<void> {
    const messages = this.queue.messages.splice(0);
    for (const message of messages) {
      await handleRequestEvent(this.db, message);
    }
  }

  async settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      const batch = this.pending.splice(0);
      if (batch.length > 0) await Promise.allSettled(batch);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}

export async function errorBody(response: Response): Promise<{ error: { code: string; message: string; type: string; param: string | null } }> {
  return (await response.json()) as { error: { code: string; message: string; type: string; param: string | null } };
}
