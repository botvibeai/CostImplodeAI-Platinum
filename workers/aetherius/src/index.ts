import type {
  D1Database,
  DurableObjectNamespace,
  ExecutionContext,
  KVNamespace,
  QueueProducer,
} from "@ci/cf";
import type { RequestEventV1 } from "@ci/core";
import type { FetchLike } from "@ci/providers";
import { RouterCore, type HandleOutput } from "./router";
import type { ControlRpc, RouteEnvelope, RouterDeps, VaultRpc, WorkspaceRpc } from "./types";

export interface RouterEnv {
  DB: D1Database;
  CONFIG_KV: KVNamespace;
  CACHE_KV: KVNamespace;
  EVENTS: QueueProducer<RequestEventV1>;
  CONTROL: DurableObjectNamespace<ControlRpc>;
  WORKSPACE: DurableObjectNamespace<WorkspaceRpc>;
  VAULT: VaultRpc;
}

export function isValidEnvelope(value: unknown): value is RouteEnvelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.requestId === "string" &&
    e.requestId.length > 0 &&
    typeof e.workspaceId === "string" &&
    e.workspaceId.length > 0 &&
    typeof e.keyId === "string" &&
    typeof e.requestedModel === "string" &&
    e.requestedModel.length > 0 &&
    typeof e.stream === "boolean" &&
    typeof e.cacheBypass === "boolean" &&
    e.body !== null &&
    typeof e.body === "object" &&
    !Array.isArray(e.body)
  );
}

function errorJson(code: string, message: string, status: number): Response {
  return new Response(
    JSON.stringify({ error: { message, type: "ci_error", code, param: null } }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function createRouterDeps(env: RouterEnv, workspaceId: string): RouterDeps {
  const fetchImpl: FetchLike = (input, init) => fetch(input, init);
  return {
    control: env.CONTROL.get(env.CONTROL.idFromName("global")),
    workspace: env.WORKSPACE.get(env.WORKSPACE.idFromName(workspaceId)),
    vault: env.VAULT,
    configKv: env.CONFIG_KV,
    cacheKv: env.CACHE_KV,
    db: env.DB,
    events: env.EVENTS,
    fetchImpl,
  };
}

export default {
  async fetch(request: Request, env: RouterEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, service: "aetherius" });
    }
    if (request.method !== "POST" || url.pathname !== "/route") {
      return errorJson("invalid_request", "Not found.", 404);
    }
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return errorJson("invalid_request", "Invalid route envelope.", 400);
    }
    if (!isValidEnvelope(payload)) {
      return errorJson("invalid_request", "Invalid route envelope.", 400);
    }

    const core = new RouterCore(createRouterDeps(env, payload.workspaceId));
    let output: HandleOutput;
    try {
      output = await core.handle(payload);
    } catch {
      return errorJson("internal_error", "Internal error.", 500);
    }
    ctx.waitUntil(output.completion.catch(() => undefined));
    return output.response;
  },
};
