import {
  rpcCall,
  type D1Database,
} from "@ci/cf";
import {
  createFakeKV,
  createFakeQueue,
  createMemoryDoStorage,
  createTestDb,
} from "@ci/testing";
import {
  CiError,
  type AutoTier,
  type CatalogModel,
  type GatewayMode,
  type ProviderId,
  type RequestEventV1,
} from "@ci/core";
import type { FetchLike } from "@ci/providers";
import { RouterCore, type HandleOutput } from "../src/router";
import type {
  ControlStateView,
  RouteEnvelope,
  VaultRpc,
  WorkspaceRpc,
} from "../src/types";
import { WorkspaceStateCore } from "../../state/src/workspace";

export const T0 = Date.parse("2026-12-22T12:00:00Z");

export function model(
  provider: ProviderId,
  modelId: string,
  inputUsdPerMtok: number,
  outputUsdPerMtok: number,
  contextWindow = 128_000,
  extra: Partial<CatalogModel> = {},
): CatalogModel {
  return {
    provider,
    modelId,
    displayName: modelId,
    inputUsdPerMtok,
    outputUsdPerMtok,
    cachedInputUsdPerMtok: null,
    contextWindow,
    maxOutput: null,
    capabilities: { tools: true, structuredOutput: true, reasoning: false, vision: false },
    nonSla: false,
    pricingKnown: true,
    ...extra,
  };
}

export const PRIMARY_MODELS: CatalogModel[] = [
  model("native1api", "econ-a", 0.1, 0.2, 32_000),
  model("native1api", "mid-a", 1, 2),
  model("native1api", "mid-b", 2, 4),
  model("native1api", "mid-c", 3, 6),
  model("native1api", "mid-d", 4, 8),
  model("native1api", "top-a", 10, 30, 200_000),
  model("native1api", "top-b", 15, 60, 200_000),
  model("native1api", "free-one", 0, 0, 128_000, { nonSla: true }),
  model("native1api", "mystery", 0, 0, 128_000, {
    pricingKnown: false,
    inputUsdPerMtok: null,
    outputUsdPerMtok: null,
  }),
];

export const BACKUP_MODELS: CatalogModel[] = [
  model("cometapi", "econ-a", 0.1, 0.2, 32_000),
  model("cometapi", "bk-econ", 0.15, 0.3, 32_000),
  model("cometapi", "bk-mid", 1.5, 3),
  model("cometapi", "bk-top", 12, 50, 200_000),
  model("cometapi", "mid-a", 1, 2),
];

export interface ProviderCall {
  provider: ProviderId;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal | null;
}

export type ProviderHandler = (call: ProviderCall) => Response | Promise<Response>;

export interface HarnessOptions {
  workspaceId?: string;
  control?: Partial<ControlStateView>;
  verified?: Partial<Record<ProviderId, boolean>>;
  workspaceMode?: GatewayMode;
  cacheEnabled?: boolean;
  firstByteMs?: number;
  stallMs?: number;
  useD1Catalog?: boolean;
  emitEvents?: boolean;
}

export function completion(content = "Hello!", usage: Record<string, unknown> = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }): Response {
  return Response.json({
    id: "chatcmpl-1",
    object: "chat.completion",
    model: "upstream",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });
}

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
  error: (message: string): string => `data: ${JSON.stringify({ error: { message } })}\n\n`,
};

function workspaceRpc(core: WorkspaceStateCore): WorkspaceRpc {
  return {
    getSummary: (input) => rpcCall(() => core.getSummary(input)),
    recordSpend: (input) => rpcCall(() => core.recordSpend(input)),
    admitFreeRequest: (input) => rpcCall(() => core.admitFreeRequest(input)),
    noteFreeRateLimit: (input) => rpcCall(() => core.noteFreeRateLimit(input)),
    noteFailure: (input) => rpcCall(() => core.noteFailure(input)),
    noteSuccess: (input) => rpcCall(() => core.noteSuccess(input)),
  };
}

export class Harness {
  now = T0;
  control: ControlStateView = {
    launchState: "live",
    masterMode: "normal",
    maintenanceMessage: "",
    updatedAt: null,
    updatedBy: null,
  };
  calls: ProviderCall[] = [];
  events = createFakeQueue<RequestEventV1>();
  configKv = createFakeKV();
  cacheKv = createFakeKV();
  db: D1Database = createTestDb();
  workspace: WorkspaceStateCore;
  keys: Record<ProviderId, string | null> = { native1api: "n1-key-1234", cometapi: "cm-key-5678" };
  verified: Record<ProviderId, boolean> = { native1api: true, cometapi: true };
  handlers: Partial<Record<ProviderId, ProviderHandler>> = {};
  decryptCalls = 0;
  core: RouterCore;

  constructor(options: HarnessOptions = {}) {
    this.workspace = new WorkspaceStateCore(
      options.workspaceId ?? "ws_1",
      createMemoryDoStorage().storage,
      () => this.now,
    );
    this.control = { ...this.control, ...(options.control ?? {}) };
    this.verified = { ...this.verified, ...(options.verified ?? {}) };
    void this.configKv.put("catalog:native1api", JSON.stringify({ provider: "native1api", models: PRIMARY_MODELS, fetchedAt: T0 }));
    void this.configKv.put("catalog:cometapi", JSON.stringify({ provider: "cometapi", models: BACKUP_MODELS, fetchedAt: T0 }));

    if (options.workspaceMode) {
      void this.workspace.setSettings({ now: T0, mode: options.workspaceMode });
    }
    if (options.cacheEnabled === false) {
      void this.workspace.setSettings({ now: T0, cacheEnabled: false });
    }

    const fetchImpl: FetchLike = async (input, init) => {
      const url = String(input);
      const provider: ProviderId = url.startsWith("https://api.cometapi.com") ? "cometapi" : "native1api";
      const call: ProviderCall = {
        provider,
        url,
        headers: { ...((init?.headers ?? {}) as Record<string, string>) },
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        signal: (init?.signal as AbortSignal | undefined) ?? null,
      };
      this.calls.push(call);
      const handler = this.handlers[provider];
      if (!handler) throw new TypeError(`No fake handler for ${provider}`);
      return handler(call);
    };

    const verified = this.verified;
    const keys = this.keys;
    const vault: VaultRpc = {
      getProviderStatus: async () => ({
        ok: true,
        value: (["native1api", "cometapi"] as ProviderId[]).map((provider) => ({
          provider,
          status: verified[provider] ? ("verified" as const) : ("missing" as const),
        })),
      }),
      decryptProviderKey: async (_workspaceId, provider) => {
        this.decryptCalls += 1;
        const key = keys[provider];
        if (!verified[provider] || !key) {
          return { ok: false, error: { code: "provider_key_missing", message: "No key.", status: 400, param: null } };
        }
        return { ok: true, value: key };
      },
    };

    this.core = new RouterCore({
      control: {
        getControl: async () => ({ ok: true, value: { ...this.control } }),
      },
      vault,
      workspace: workspaceRpc(this.workspace),
      configKv: this.configKv,
      cacheKv: this.cacheKv,
      db: this.db,
      events: options.emitEvents === false ? null : this.events,
      fetchImpl,
      now: () => this.now,
      timeouts: {
        firstByteMs: options.firstByteMs ?? 250,
        stallMs: options.stallMs ?? 200,
      },
    });
  }

  envelope(overrides: Partial<RouteEnvelope> = {}): RouteEnvelope {
    return {
      requestId: "req_1",
      workspaceId: "ws_1",
      keyId: "key_1",
      plan: "free",
      isPublic: true,
      requestedModel: "mid-a",
      body: { model: "mid-a", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      cacheBypass: false,
      colo: "DFW",
      ...overrides,
    };
  }

  async send(overrides: Partial<RouteEnvelope> = {}): Promise<HandleOutput> {
    return this.core.handle(this.envelope(overrides));
  }

  async summary() {
    return this.workspace.getSummary({ now: this.now });
  }

  lastEvent(): RequestEventV1 {
    const event = this.events.messages[this.events.messages.length - 1];
    if (!event) throw new Error("No event queued");
    return event;
  }
}

export async function errorCodeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof CiError) return error.code;
    throw error;
  }
  throw new Error("Expected a CiError");
}

export function balanceText(prompt: string): string {
  return `Summarize this article:\n${prompt.repeat(400)}`;
}

export const FRONTIER_PROMPT = "Prove the theorem and derive the integral step by step.";

export const TIER_NAMES: AutoTier[] = ["economy", "balanced", "frontier"];
