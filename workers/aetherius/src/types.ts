import type {
  D1Database,
  KVNamespace,
  QueueProducer,
  RpcResult,
} from "@ci/cf";
import type {
  LaunchState,
  MasterMode,
  PlanId,
  ProviderId,
  RequestEventV1,
} from "@ci/core";
import type { FetchLike } from "@ci/providers";

/** Envelope from Gateway to Router on the internal `/route` call. */
export interface RouteEnvelope {
  requestId: string;
  workspaceId: string;
  keyId: string;
  plan: PlanId;
  isPublic: boolean;
  requestedModel: string;
  body: Record<string, unknown>;
  stream: boolean;
  cacheBypass: boolean;
  colo: string | null;
}

export interface ControlStateView {
  launchState: LaunchState;
  masterMode: MasterMode;
  maintenanceMessage: string;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface CooldownView {
  provider: ProviderId;
  failures: number;
  cooldownUntil: number | null;
  lastFailureAt: number | null;
  cooling: boolean;
}

export interface WorkspaceSummaryView {
  workspaceId: string;
  settings: {
    mode: "auto" | "native1api_only" | "cometapi_only";
    cacheEnabled: boolean;
    semanticCacheEnabled: boolean;
  };
  cooldowns: Record<ProviderId, CooldownView>;
}

export interface ProviderStatusView {
  provider: ProviderId;
  status: "verified" | "failed" | "missing";
}

/** RPC surfaces the Router depends on (DO stubs and Vault service binding). */
export interface ControlRpc {
  getControl(): Promise<RpcResult<ControlStateView>>;
}

export type FreeAdmitView =
  | { allowed: true }
  | { allowed: false; reason: "rpm" | "rpd" | "cooldown"; retryAfterSeconds: number | null };

export interface WorkspaceRpc {
  getSummary(input: { now: number }): Promise<RpcResult<WorkspaceSummaryView>>;
  recordSpend(input: { now: number; costUsd: number }): Promise<RpcResult<unknown>>;
  admitFreeRequest(input: { now: number }): Promise<RpcResult<FreeAdmitView>>;
  noteFreeRateLimit(input: {
    now: number;
    retryAfterSeconds?: number | null;
  }): Promise<RpcResult<unknown>>;
  noteFailure(input: {
    now: number;
    provider: ProviderId;
    cool: boolean;
    retryAfterSeconds?: number | null;
  }): Promise<RpcResult<CooldownView>>;
  noteSuccess(input: { now: number; provider: ProviderId }): Promise<RpcResult<CooldownView>>;
}

export interface VaultRpc {
  getProviderStatus(workspaceId: string): Promise<RpcResult<ProviderStatusView[]>>;
  decryptProviderKey(workspaceId: string, provider: ProviderId): Promise<RpcResult<string>>;
}

export interface RouterDeps {
  control: ControlRpc;
  vault: VaultRpc;
  workspace: WorkspaceRpc;
  configKv: KVNamespace;
  cacheKv: KVNamespace;
  db: D1Database | null;
  events: QueueProducer<RequestEventV1> | null;
  fetchImpl: FetchLike;
  now?: () => number;
  timeouts?: { firstByteMs?: number; stallMs?: number };
  preferred?: Partial<Record<"economy" | "balanced" | "frontier", string[]>>;
}
