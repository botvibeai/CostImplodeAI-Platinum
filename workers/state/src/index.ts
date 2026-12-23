import { DurableObject } from "cloudflare:workers";
import {
  rpcCall,
  type D1Database,
  type KVNamespace,
  type RpcResult,
} from "@ci/cf";
import { CiError, type ProviderId } from "@ci/core";
import { ControlPlaneCore, type ControlState } from "./control";
import {
  WorkspaceStateCore,
  type AdmitInput,
  type AdmitResult,
  type CooldownView,
  type FreeAdmitResult,
  type FreeUsage,
  type SettingsPatch,
  type WorkspaceCounters,
  type WorkspaceSettings,
  type WorkspaceSummary,
} from "./workspace";

export interface StateEnv {
  DB: D1Database;
  CONFIG_KV: KVNamespace;
}

function workspaceIdOf(ctx: { id?: { name?: string } }): string {
  const name = ctx.id?.name;
  if (!name) throw new CiError("internal_error", "WorkspaceState has no workspace id");
  return name;
}

/** Singleton Durable Object (idFromName("global")): launch state and master mode. */
export class ControlPlane extends DurableObject<StateEnv> {
  private coreInstance: ControlPlaneCore | null = null;

  private core(): ControlPlaneCore {
    return (this.coreInstance ??= new ControlPlaneCore(
      this.ctx.storage,
      this.env.DB,
      this.env.CONFIG_KV ?? null,
    ));
  }

  async getControl(): Promise<RpcResult<ControlState>> {
    return rpcCall(() => this.core().getControl());
  }

  async setLaunchState(input: {
    launchState: ControlState["launchState"];
    actor: string;
    message?: string | null;
  }): Promise<RpcResult<ControlState>> {
    return rpcCall(() => this.core().setLaunchState(input));
  }

  async setMasterMode(input: {
    masterMode: ControlState["masterMode"];
    actor: string;
  }): Promise<RpcResult<ControlState>> {
    return rpcCall(() => this.core().setMasterMode(input));
  }
}

/** One Durable Object per workspace (idFromName(workspaceId)). */
export class WorkspaceState extends DurableObject<StateEnv> {
  private coreInstance: WorkspaceStateCore | null = null;

  private core(): WorkspaceStateCore {
    return (this.coreInstance ??= new WorkspaceStateCore(
      workspaceIdOf(this.ctx),
      this.ctx.storage,
    ));
  }

  async admitRequest(input: AdmitInput): Promise<RpcResult<AdmitResult>> {
    return rpcCall(() => this.core().admitRequest(input));
  }

  async recordSpend(input: { now: number; costUsd: number }): Promise<RpcResult<WorkspaceCounters>> {
    return rpcCall(() => this.core().recordSpend(input));
  }

  async admitFreeRequest(input: { now: number }): Promise<RpcResult<FreeAdmitResult>> {
    return rpcCall(() => this.core().admitFreeRequest(input));
  }

  async noteFreeRateLimit(input: {
    now: number;
    retryAfterSeconds?: number | null;
  }): Promise<RpcResult<FreeUsage>> {
    return rpcCall(() => this.core().noteFreeRateLimit(input));
  }

  async noteFailure(input: {
    now: number;
    provider: ProviderId;
    cool: boolean;
    retryAfterSeconds?: number | null;
  }): Promise<RpcResult<CooldownView>> {
    return rpcCall(() => this.core().noteFailure(input));
  }

  async noteSuccess(input: { now: number; provider: ProviderId }): Promise<RpcResult<CooldownView>> {
    return rpcCall(() => this.core().noteSuccess(input));
  }

  async getSummary(input: { now: number }): Promise<RpcResult<WorkspaceSummary>> {
    return rpcCall(() => this.core().getSummary(input));
  }

  async getCooldowns(input: { now: number }): Promise<RpcResult<Record<ProviderId, CooldownView>>> {
    return rpcCall(() => this.core().getCooldowns(input));
  }

  async setSettings(patch: SettingsPatch): Promise<RpcResult<WorkspaceSettings>> {
    return rpcCall(() => this.core().setSettings(patch));
  }
}
