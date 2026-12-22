import type { D1Database, KVNamespace, RpcResult } from "@ci/cf";
import type {
  GatewayMode,
  LaunchState,
  MasterMode,
  PlanId,
  ProviderId,
} from "@ci/core";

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

export interface WorkspaceSettingsView {
  mode: GatewayMode;
  dailyCapUsd: number | null;
  monthlyCapUsd: number | null;
  rpmLimit: number;
  monthlyRequestLimit: number | null;
  cacheEnabled: boolean;
  semanticCacheEnabled: boolean;
}

export interface WorkspaceCountersView {
  day: string;
  month: string;
  dayRequests: number;
  daySpentUsd: number;
  monthRequests: number;
  monthSpentUsd: number;
  minute: number;
  minuteCount: number;
}

export interface WorkspaceSummaryView {
  workspaceId: string;
  settings: WorkspaceSettingsView;
  counters: WorkspaceCountersView;
  cooldowns: Record<ProviderId, CooldownView>;
  keyUsage: Record<string, number>;
  updatedAt: number | null;
}

export type AdmitResultView =
  | { allowed: true }
  | {
      allowed: false;
      code: "plan_limit_reached" | "budget_exceeded" | "rate_limited";
      message: string;
      retryAfterSeconds: number | null;
    };

export interface SettingsPatchView {
  now: number;
  mode?: GatewayMode;
  dailyCapUsd?: number | null;
  monthlyCapUsd?: number | null;
  rpmLimit?: number;
  monthlyRequestLimit?: number | null;
  cacheEnabled?: boolean;
  semanticCacheEnabled?: boolean;
}

export interface ProviderStatusView {
  provider: ProviderId;
  status: "verified" | "failed" | "missing";
  keyHint: string | null;
  verifiedAt: number | null;
  lastError: string | null;
}

export interface ProviderKeyResultView extends ProviderStatusView {
  modelCount: number;
  catalogFetchedAt: number | null;
}

/** ControlPlane Durable Object stub surface. */
export interface ControlRpc {
  getControl(): Promise<RpcResult<ControlStateView>>;
  setLaunchState(input: {
    launchState: LaunchState;
    actor: string;
    message?: string | null;
  }): Promise<RpcResult<ControlStateView>>;
  setMasterMode(input: {
    masterMode: MasterMode;
    actor: string;
  }): Promise<RpcResult<ControlStateView>>;
}

/** WorkspaceState Durable Object stub surface. */
export interface WorkspaceStub {
  admitRequest(input: {
    now: number;
    keyId: string;
    planMonthlyRequests: number;
  }): Promise<RpcResult<AdmitResultView>>;
  getSummary(input: { now: number }): Promise<RpcResult<WorkspaceSummaryView>>;
  setSettings(patch: SettingsPatchView): Promise<RpcResult<WorkspaceSettingsView>>;
}

export type WorkspaceNamespace = (workspaceId: string) => WorkspaceStub;

/** Vault service binding surface used by the Gateway (no decrypt method). */
export interface VaultRpc {
  saveProviderKey(
    workspaceId: string,
    provider: ProviderId,
    apiKey: string,
  ): Promise<RpcResult<ProviderKeyResultView>>;
  verifyProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<RpcResult<ProviderKeyResultView>>;
  removeProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<RpcResult<{ removed: boolean }>>;
  getProviderStatus(workspaceId: string): Promise<RpcResult<ProviderStatusView[]>>;
}

/** Everything the Gateway app needs. Injected so tests run it in-process. */
export interface GatewayDeps {
  db: D1Database;
  configKv: KVNamespace;
  cacheKv: KVNamespace;
  control: ControlRpc;
  workspace: WorkspaceNamespace;
  vault: VaultRpc;
  /** Service-binding call to the Router's `POST /route`. */
  route: (envelope: RouteEnvelope) => Promise<Response>;
  /** Service-binding call to Async's `POST /ingest` (Tail batches). */
  ingestBatch: (body: unknown) => Promise<Response>;
  /** Optional Router `/health` probe for the readiness command. */
  routerHealth?: () => Promise<boolean>;
  adminToken: string;
  tailIngestToken: string;
  now?: () => number;
  waitUntil?: (promise: Promise<unknown>) => void;
  colo?: (request: Request) => string | null;
}
