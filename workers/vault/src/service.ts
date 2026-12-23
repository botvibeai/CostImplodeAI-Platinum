import type { D1Database, KVNamespace } from "@ci/cf";
import {
  CiError,
  normalizeCatalog,
  redactString,
  type ModelCatalog,
  type ProviderId,
} from "@ci/core";
import {
  listProviderModels,
  PROVIDERS,
  type FetchLike,
} from "@ci/providers";
import { aadFor, decryptProviderKey, encryptProviderKey } from "./crypto";

export const PROVIDER_IDS: readonly ProviderId[] = ["native1api", "cometapi"];

const CATALOG_CHUNK = 100;
const MAX_ERROR_LENGTH = 300;

export interface VaultDeps {
  db: D1Database;
  configKv: KVNamespace;
  kek: CryptoKey;
  fetchImpl?: FetchLike;
  now?: () => number;
}

export interface ProviderStatus {
  provider: ProviderId;
  status: "verified" | "failed" | "missing";
  keyHint: string | null;
  verifiedAt: number | null;
  lastError: string | null;
}

export interface ProviderKeyResult extends ProviderStatus {
  modelCount: number;
  catalogFetchedAt: number | null;
}

interface CredentialRow {
  workspace_id: string;
  provider: ProviderId;
  ciphertext: string;
  iv: string;
  wrapped_dek: string;
  dek_iv: string;
  key_hint: string;
  status: "verified" | "failed";
  verified_at: number | null;
  last_error: string | null;
}

function assertProvider(provider: string): asserts provider is ProviderId {
  if (provider !== "native1api" && provider !== "cometapi") {
    throw new CiError("invalid_request", 'provider must be "native1api" or "cometapi".', {
      param: "provider",
    });
  }
}

function labelFor(provider: ProviderId): string {
  return PROVIDERS[provider].label;
}

function keyHint(apiKey: string): string {
  return apiKey.slice(-4);
}

function clipError(text: string): string {
  return redactString(text).replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_LENGTH);
}

/**
 * Vault core: saves provider keys with envelope encryption, verifies them
 * against the provider's `/models` endpoint, and refreshes the catalog.
 * Never returns or logs a raw key except through `decryptProviderKey`.
 */
export class VaultCore {
  private readonly now: () => number;
  private readonly fetchImpl: FetchLike | undefined;

  constructor(private readonly deps: VaultDeps) {
    this.now = deps.now ?? Date.now;
    this.fetchImpl = deps.fetchImpl;
  }

  async saveProviderKey(
    workspaceId: string,
    provider: ProviderId,
    apiKey: string,
  ): Promise<ProviderKeyResult> {
    assertProvider(provider);
    if (typeof workspaceId !== "string" || workspaceId.length === 0) {
      throw new CiError("invalid_request", "workspaceId is required.", {
        param: "workspaceId",
      });
    }
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (key.length < 8 || /\s/.test(key)) {
      throw new CiError(
        "invalid_request",
        "api_key must be a provider API key with no spaces.",
        { param: "api_key" },
      );
    }

    const now = this.now();
    const encrypted = await encryptProviderKey(
      key,
      this.deps.kek,
      aadFor(workspaceId, provider),
    );

    await this.deps.db
      .prepare(
        `INSERT INTO provider_credentials
           (workspace_id, provider, ciphertext, iv, wrapped_dek, dek_iv, kek_version,
            key_hint, status, verified_at, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'failed', NULL, 'Pending verification', ?, ?)
         ON CONFLICT(workspace_id, provider) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           wrapped_dek = excluded.wrapped_dek,
           dek_iv = excluded.dek_iv,
           kek_version = 1,
           key_hint = excluded.key_hint,
           status = 'failed',
           verified_at = NULL,
           last_error = 'Pending verification',
           updated_at = excluded.updated_at`,
      )
      .bind(
        workspaceId,
        provider,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.wrappedDek,
        encrypted.dekIv,
        keyHint(key),
        now,
        now,
      )
      .run();

    return this.verifyWithKey(workspaceId, provider, key, keyHint(key));
  }

  /** Verify again using the stored key and refresh that provider's catalog. */
  async verifyProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<ProviderKeyResult> {
    assertProvider(provider);
    const row = await this.loadRow(workspaceId, provider);
    if (!row) {
      throw new CiError(
        "provider_key_missing",
        `No ${labelFor(provider)} key is saved for this workspace.`,
      );
    }
    let key: string;
    try {
      key = await decryptProviderKey(
        {
          ciphertext: row.ciphertext,
          iv: row.iv,
          wrappedDek: row.wrapped_dek,
          dekIv: row.dek_iv,
        },
        this.deps.kek,
        aadFor(workspaceId, provider),
      );
    } catch {
      const message = "Stored provider key could not be decrypted.";
      await this.markFailed(workspaceId, provider, message);
      return {
        provider,
        status: "failed",
        keyHint: row.key_hint,
        verifiedAt: null,
        lastError: message,
        modelCount: 0,
        catalogFetchedAt: null,
      };
    }
    return this.verifyWithKey(workspaceId, provider, key, row.key_hint);
  }

  /** Decrypt in memory for the Router's upstream call. Internal use only. */
  async decryptProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<string> {
    assertProvider(provider);
    const row = await this.loadRow(workspaceId, provider);
    if (!row) {
      throw new CiError(
        "provider_key_missing",
        `No ${labelFor(provider)} key is saved for this workspace.`,
      );
    }
    if (row.status !== "verified") {
      throw new CiError(
        "provider_key_invalid",
        `The ${labelFor(provider)} key is not verified. Save or verify it again.`,
      );
    }
    try {
      return await decryptProviderKey(
        {
          ciphertext: row.ciphertext,
          iv: row.iv,
          wrappedDek: row.wrapped_dek,
          dekIv: row.dek_iv,
        },
        this.deps.kek,
        aadFor(workspaceId, provider),
      );
    } catch {
      throw new CiError(
        "internal_error",
        "Stored provider key could not be decrypted.",
      );
    }
  }

  async removeProviderKey(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<{ removed: boolean }> {
    assertProvider(provider);
    const result = await this.deps.db
      .prepare(
        "DELETE FROM provider_credentials WHERE workspace_id = ? AND provider = ?",
      )
      .bind(workspaceId, provider)
      .run();
    return { removed: (result.meta.changes ?? 0) > 0 };
  }

  async getProviderStatus(workspaceId: string): Promise<ProviderStatus[]> {
    const rows = await this.deps.db
      .prepare(
        `SELECT provider, status, key_hint, verified_at, last_error
           FROM provider_credentials WHERE workspace_id = ?`,
      )
      .bind(workspaceId)
      .all<{
        provider: ProviderId;
        status: "verified" | "failed";
        key_hint: string;
        verified_at: number | null;
        last_error: string | null;
      }>();
    const byProvider = new Map(rows.results.map((row) => [row.provider, row]));
    return PROVIDER_IDS.map((provider) => {
      const row = byProvider.get(provider);
      return row
        ? {
            provider,
            status: row.status,
            keyHint: row.key_hint,
            verifiedAt: row.verified_at,
            lastError: row.last_error,
          }
        : {
            provider,
            status: "missing" as const,
            keyHint: null,
            verifiedAt: null,
            lastError: null,
          };
    });
  }

  private async loadRow(
    workspaceId: string,
    provider: ProviderId,
  ): Promise<CredentialRow | null> {
    return this.deps.db
      .prepare(
        `SELECT workspace_id, provider, ciphertext, iv, wrapped_dek, dek_iv,
                key_hint, status, verified_at, last_error
           FROM provider_credentials WHERE workspace_id = ? AND provider = ?`,
      )
      .bind(workspaceId, provider)
      .first<CredentialRow>();
  }

  private async markFailed(
    workspaceId: string,
    provider: ProviderId,
    message: string,
  ): Promise<void> {
    await this.deps.db
      .prepare(
        `UPDATE provider_credentials
            SET status = 'failed', verified_at = NULL, last_error = ?, updated_at = ?
          WHERE workspace_id = ? AND provider = ?`,
      )
      .bind(message, this.now(), workspaceId, provider)
      .run();
  }

  private async verifyWithKey(
    workspaceId: string,
    provider: ProviderId,
    apiKey: string,
    hint: string,
  ): Promise<ProviderKeyResult> {
    const result = await listProviderModels(provider, apiKey, this.fetchImpl);
    if (!result.ok) {
      const reason =
        result.status > 0
          ? `Key check failed (HTTP ${result.status}): ${result.message}`
          : `Key check failed (network): ${result.message}`;
      const message = clipError(reason);
      await this.markFailed(workspaceId, provider, message);
      return {
        provider,
        status: "failed",
        keyHint: hint,
        verifiedAt: null,
        lastError: message,
        modelCount: 0,
        catalogFetchedAt: null,
      };
    }

    const now = this.now();
    const catalog = normalizeCatalog(result.body, provider, now);
    await this.storeCatalog(provider, catalog);
    await this.deps.db
      .prepare(
        `UPDATE provider_credentials
            SET status = 'verified', verified_at = ?, last_error = NULL, updated_at = ?
          WHERE workspace_id = ? AND provider = ?`,
      )
      .bind(now, now, workspaceId, provider)
      .run();

    return {
      provider,
      status: "verified",
      keyHint: hint,
      verifiedAt: now,
      lastError: null,
      modelCount: catalog.models.length,
      catalogFetchedAt: now,
    };
  }

  private async storeCatalog(
    provider: ProviderId,
    catalog: ModelCatalog,
  ): Promise<void> {
    const deleteStatement = this.deps.db
      .prepare("DELETE FROM provider_catalog WHERE provider = ?")
      .bind(provider);

    const insertSql = `INSERT INTO provider_catalog
        (provider, model_id, display_name, input_usd_per_mtok, output_usd_per_mtok,
         cached_input_usd_per_mtok, context_window, max_output, capabilities, cliffs,
         non_sla, raw, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`;
    const inserts = catalog.models.map((model) =>
      this.deps.db
        .prepare(insertSql)
        .bind(
          provider,
          model.modelId,
          model.displayName,
          model.inputUsdPerMtok,
          model.outputUsdPerMtok,
          model.cachedInputUsdPerMtok,
          model.contextWindow,
          model.maxOutput,
          JSON.stringify(model.capabilities),
          model.nonSla ? 1 : 0,
          JSON.stringify({
            freeWeight: model.freeWeight ?? null,
            subscriptionWeight: model.subscriptionWeight ?? null,
            freeDaily: model.freeDaily ?? null,
            modality: model.modality ?? null,
          }),
          catalog.fetchedAt,
        ),
    );

    await this.deps.db.batch([deleteStatement]);
    for (let i = 0; i < inserts.length; i += CATALOG_CHUNK) {
      await this.deps.db.batch(inserts.slice(i, i + CATALOG_CHUNK));
    }

    try {
      await this.deps.configKv.put(`catalog:${provider}`, JSON.stringify(catalog));
    } catch {
      // KV is a cache. The D1 copy is the source and the Router can refill KV.
    }
  }
}
