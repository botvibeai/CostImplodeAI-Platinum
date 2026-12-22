import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import { rpcCall, type D1Database, type KVNamespace, type RpcResult, type SecretsStoreSecret } from "@ci/cf";
import type { ProviderId } from "@ci/core";
import { importKek } from "./crypto";
import {
  VaultCore,
  type ProviderKeyResult,
  type ProviderStatus,
} from "./service";

export interface VaultEnv {
  DB: D1Database;
  CONFIG_KV: KVNamespace;
  /** Secrets Store binding for `ci-primary-vault-kek` (base64 of 32 random bytes). */
  VAULT_KEK: SecretsStoreSecret;
}

function createApp() {
  const app = new Hono();
  app.get("/health", (c) => c.json({ ok: true, service: "vault" }));
  return app;
}

const app = createApp();

export default {
  fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request);
  },
};

/** RPC entrypoint consumed by Gateway (save/verify/status) and Router (decrypt). */
export class VaultService extends WorkerEntrypoint<VaultEnv> {
  private core: Promise<VaultCore> | null = null;

  private getCore(): Promise<VaultCore> {
    if (!this.core) {
      this.core = (async () => {
        const kek = await importKek(await this.env.VAULT_KEK.get());
        return new VaultCore({
          db: this.env.DB,
          configKv: this.env.CONFIG_KV,
          kek,
        });
      })();
      this.core.catch(() => {
        this.core = null;
      });
    }
    return this.core;
  }

  async saveProviderKey(
    workspaceId: string,
    provider: ProviderId,
    apiKey: string,
  ): Promise<RpcResult<ProviderKeyResult>> {
    return rpcCall(async () =>
      (await this.getCore()).saveProviderKey(workspaceId, provider, apiKey),
    );
  }

  async verifyProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<RpcResult<ProviderKeyResult>> {
    return rpcCall(async () =>
      (await this.getCore()).verifyProviderKey(workspaceId, provider),
    );
  }

  async removeProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<RpcResult<{ removed: boolean }>> {
    return rpcCall(async () =>
      (await this.getCore()).removeProviderKey(workspaceId, provider),
    );
  }

  async getProviderStatus(
    workspaceId: string,
  ): Promise<RpcResult<ProviderStatus[]>> {
    return rpcCall(async () =>
      (await this.getCore()).getProviderStatus(workspaceId),
    );
  }

  /** Internal only: returns the decrypted provider key to the Router. */
  async decryptProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<RpcResult<string>> {
    return rpcCall(async () =>
      (await this.getCore()).decryptProviderKey(workspaceId, provider),
    );
  }
}
