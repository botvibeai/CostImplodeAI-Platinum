import type {
  D1Database,
  DurableObjectNamespace,
  ExecutionContext,
  Fetcher,
  KVNamespace,
} from "@ci/cf";
import { createGatewayApp } from "./app";
import type {
  ControlRpc,
  GatewayDeps,
  VaultRpc,
  WorkspaceStub,
} from "./types";

export interface GatewayEnv {
  DB: D1Database;
  CONFIG_KV: KVNamespace;
  CACHE_KV: KVNamespace;
  CONTROL: DurableObjectNamespace<ControlRpc>;
  WORKSPACE: DurableObjectNamespace<WorkspaceStub>;
  VAULT: VaultRpc;
  ROUTER: Fetcher;
  ASYNC: Fetcher;
  /** Operator bearer token. Set with `wrangler secret put ADMIN_TOKEN`. */
  ADMIN_TOKEN: string;
  /** Shared secret with the Tail Worker for `POST /__internal/ingest`. */
  TAIL_INGEST_TOKEN: string;
}

function createDeps(env: GatewayEnv, ctx: ExecutionContext): GatewayDeps {
  return {
    db: env.DB,
    configKv: env.CONFIG_KV,
    cacheKv: env.CACHE_KV,
    control: env.CONTROL.get(env.CONTROL.idFromName("global")),
    workspace: (workspaceId) => env.WORKSPACE.get(env.WORKSPACE.idFromName(workspaceId)),
    vault: env.VAULT,
    route: (envelope) =>
      env.ROUTER.fetch("https://aetherius/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(envelope),
      }),
    ingestBatch: (body) =>
      env.ASYNC.fetch("https://async/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    routerHealth: async () => {
      try {
        const response = await env.ROUTER.fetch("https://aetherius/health");
        return response.ok;
      } catch {
        return false;
      }
    },
    adminToken: env.ADMIN_TOKEN ?? "",
    tailIngestToken: env.TAIL_INGEST_TOKEN ?? "",
    waitUntil: (promise) => ctx.waitUntil(promise),
  };
}

export default {
  fetch(request: Request, env: GatewayEnv, ctx: ExecutionContext): Response | Promise<Response> {
    return createGatewayApp(createDeps(env, ctx)).fetch(request);
  },
};
