import { describe, expect, it } from "vitest";
import { createFakeKV, createTestDb } from "@ci/testing";
import { CiError } from "@ci/core";
import { listProviderModels, type FetchLike } from "@ci/providers";
import { aadFor, decryptProviderKey, encryptProviderKey, fromBase64, importKek, toBase64 } from "../src/crypto";
import { VaultCore } from "../src/service";

const KEK_BASE64 = toBase64(new Uint8Array(32).fill(7));
const MODELS_BODY = {
  object: "list",
  data: [
    {
      id: "model-a",
      pricing: { input_per_million: 1, output_per_million: 2 },
      context_window: 32_000,
    },
    { id: "free/model-b", pricing: { input_per_million: 0, output_per_million: 0 } },
  ],
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function makeVault(fetchImpl: FetchLike, now = () => 1_000) {
  const db = createTestDb();
  for (const id of ["ws_1", "ws_2"]) {
    await db
      .prepare(
        "INSERT INTO workspaces (id, name, slug, plan, status, public_stats_enabled, created_at) VALUES (?, ?, ?, 'free', 'active', 1, 1)",
      )
      .bind(id, id, id)
      .run();
  }
  const kv = createFakeKV();
  const kekPromise = importKek(KEK_BASE64);
  let corePromise: Promise<VaultCore> | null = null;
  const core = async () =>
    (corePromise ??= kekPromise.then((kek) => new VaultCore({ db, configKv: kv, kek, fetchImpl, now })));
  return { db, kv, core };
}

function expectCiError(fn: () => Promise<unknown>, code: string): Promise<CiError> {
  return fn().then(
    () => {
      throw new Error("Expected a CiError");
    },
    (error: unknown) => {
      if (error instanceof CiError) {
        expect(error.code).toBe(code);
        return error;
      }
      throw error;
    },
  );
}

describe("vault crypto", () => {
  it("round-trips base64 and rejects bad input", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    expect(toBase64(new Uint8Array([102]))).toBe("Zg==");
    expect(() => fromBase64("abc")).toThrow();
    expect(() => fromBase64("!!!!")).toThrow();
  });

  it("rejects a KEK with the wrong size or encoding", async () => {
    await expect(importKek(toBase64(new Uint8Array(16)))).rejects.toThrow(/32 bytes/);
    await expect(importKek("not base64!")).rejects.toThrow(/base64/);
    await expect(importKek(KEK_BASE64)).resolves.toBeDefined();
  });

  it("encrypts with a fresh DEK and IV each time and decrypts only with the right KEK and AAD", async () => {
    const kek = await importKek(KEK_BASE64);
    const a = await encryptProviderKey("n1-secret-key-1234", kek, aadFor("ws_1", "native1api"));
    const b = await encryptProviderKey("n1-secret-key-1234", kek, aadFor("ws_1", "native1api"));
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.wrappedDek).not.toBe(b.wrappedDek);
    expect(await decryptProviderKey(a, kek, "ws_1:native1api")).toBe("n1-secret-key-1234");

    // A row copied into another workspace fails to decrypt (AAD mismatch).
    await expect(decryptProviderKey(a, kek, "ws_2:native1api")).rejects.toThrow();
    // Another provider column fails too.
    await expect(decryptProviderKey(a, kek, "ws_1:cometapi")).rejects.toThrow();
    // Another KEK fails.
    const otherKek = await importKek(toBase64(new Uint8Array(32).fill(9)));
    await expect(decryptProviderKey(a, otherKek, "ws_1:native1api")).rejects.toThrow();
  });
});

describe("VaultCore.saveProviderKey", () => {
  it("stores the key encrypted, verifies it, refreshes the catalog in D1 and KV", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push(String(input));
      if (String(input) === "https://native1api.com/api/public/models") {
        return jsonResponse({ models: [] });
      }
      if (String(input) === "https://api.apinex.bond/api/public/models") {
        return jsonResponse({ models: [] });
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer n1-secret-key-1234");
      return jsonResponse(MODELS_BODY);
    };
    const { db, kv, core } = await makeVault(fetchImpl);
    const vault = await core();

    const result = await vault.saveProviderKey("ws_1", "native1api", "  n1-secret-key-1234  ");
    expect(result).toMatchObject({
      provider: "native1api",
      status: "verified",
      keyHint: "1234",
      verifiedAt: 1_000,
      lastError: null,
      modelCount: 2,
      catalogFetchedAt: 1_000,
    });
    expect(calls).toEqual([
      "https://native1api.com/v1/models",
      "https://native1api.com/api/public/models",
      "https://api.apinex.bond/api/public/models",
    ]);

    const row = await db
      .prepare("SELECT * FROM provider_credentials WHERE workspace_id = ? AND provider = ?")
      .bind("ws_1", "native1api")
      .first<Record<string, unknown>>();
    expect(row).not.toBeNull();
    expect(row!.status).toBe("verified");
    expect(row!.key_hint).toBe("1234");
    expect(JSON.stringify(row)).not.toContain("n1-secret-key-1234");

    const catalogRows = await db
      .prepare("SELECT provider, model_id, non_sla, capabilities FROM provider_catalog ORDER BY model_id")
      .bind()
      .all<{ provider: string; model_id: string; non_sla: number; capabilities: string }>();
    expect(catalogRows.results.map((r) => r.model_id)).toEqual(["free/model-b", "model-a"]);
    expect(catalogRows.results[0]!.non_sla).toBe(1);
    expect(catalogRows.results[1]!.non_sla).toBe(0);
    expect(JSON.parse(catalogRows.results[1]!.capabilities)).toEqual({
      tools: false,
      structuredOutput: false,
      reasoning: false,
      vision: false,
    });

    const cached = await kv.get<{ provider: string; models: unknown[] }>("catalog:native1api", "json");
    expect(cached?.provider).toBe("native1api");
    expect(cached?.models).toHaveLength(2);

    expect(await vault.decryptProviderKey("ws_1", "native1api")).toBe("n1-secret-key-1234");
  });

  it("replaces an existing key and refreshes the catalog to the new model list", async () => {
    let body: unknown = MODELS_BODY;
    const { db, core } = await makeVault(async () => jsonResponse(body));
    const vault = await core();
    await vault.saveProviderKey("ws_1", "native1api", "first-key-0001");
    body = { data: [{ id: "model-c", pricing: { input_per_million: 1, output_per_million: 1 }, context_window: 64000 }] };

    const result = await vault.saveProviderKey("ws_1", "native1api", "second-key-0002");
    expect(result.status).toBe("verified");
    expect(result.keyHint).toBe("0002");
    expect(await vault.decryptProviderKey("ws_1", "native1api")).toBe("second-key-0002");

    const rows = await db.prepare("SELECT model_id FROM provider_catalog").bind().all<{ model_id: string }>();
    expect(rows.results.map((r) => r.model_id)).toEqual(["model-c"]);
    const count = await db
      .prepare("SELECT COUNT(*) AS n FROM provider_credentials")
      .bind()
      .first<number>("n");
    expect(count).toBe(1);
  });

  it("keeps a failed key stored as failed with a redacted reason, and it cannot be used", async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse("invalid key sk-abcdef1234567890 rejected", 401);
    const { db, core } = await makeVault(fetchImpl);
    const vault = await core();

    const result = await vault.saveProviderKey("ws_1", "cometapi", "cm-bad-key-9999");
    expect(result.status).toBe("failed");
    expect(result.verifiedAt).toBeNull();
    expect(result.lastError).toContain("HTTP 401");
    expect(result.lastError).not.toContain("sk-abcdef1234567890");
    expect(result.lastError).toContain("sk-[REDACTED]");
    expect(result.modelCount).toBe(0);

    const row = await db
      .prepare("SELECT status, last_error FROM provider_credentials WHERE workspace_id = ? AND provider = ?")
      .bind("ws_1", "cometapi")
      .first<{ status: string; last_error: string }>();
    expect(row).toEqual({ status: "failed", last_error: result.lastError });

    await expectCiError(() => vault.decryptProviderKey("ws_1", "cometapi"), "provider_key_invalid");
  });

  it("reports network failures as failed verification without throwing", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("network down");
    };
    const { core } = await makeVault(fetchImpl);
    const result = await (await core()).saveProviderKey("ws_1", "native1api", "n1-key-12345678");
    expect(result.status).toBe("failed");
    expect(result.lastError).toContain("network down");
  });

  it("validates provider and key input", async () => {
    const { core } = await makeVault(async () => jsonResponse(MODELS_BODY));
    const vault = await core();
    await expectCiError(
      () => vault.saveProviderKey("ws_1", "other" as never, "n1-key-12345678"),
      "invalid_request",
    );
    await expectCiError(() => vault.saveProviderKey("ws_1", "native1api", "short"), "invalid_request");
    await expectCiError(
      () => vault.saveProviderKey("ws_1", "native1api", "has spaces in key"),
      "invalid_request",
    );
    await expectCiError(() => vault.saveProviderKey("", "native1api", "n1-key-12345678"), "invalid_request");
  });
});

describe("VaultCore status, re-verify, and remove", () => {
  it("verifies a saved key again and loads the catalog once the provider accepts it", async () => {
    let ok = false;
    const fetchImpl: FetchLike = async () =>
      ok ? jsonResponse(MODELS_BODY) : jsonResponse({ error: "bad key" }, 401);
    const { core, db } = await makeVault(fetchImpl);
    const vault = await core();

    const first = await vault.saveProviderKey("ws_1", "native1api", "n1-secret-key-1234");
    expect(first.status).toBe("failed");
    ok = true;
    const second = await vault.verifyProviderKey("ws_1", "native1api");
    expect(second.status).toBe("verified");
    expect(second.modelCount).toBe(2);
    expect(await vault.decryptProviderKey("ws_1", "native1api")).toBe("n1-secret-key-1234");

    const status = await vault.getProviderStatus("ws_1");
    expect(status).toEqual([
      { provider: "native1api", status: "verified", keyHint: "1234", verifiedAt: 1_000, lastError: null },
      { provider: "cometapi", status: "missing", keyHint: null, verifiedAt: null, lastError: null },
    ]);

    await expectCiError(() => vault.verifyProviderKey("ws_1", "cometapi"), "provider_key_missing");
    const removed = await vault.removeProviderKey("ws_1", "native1api");
    expect(removed).toEqual({ removed: true });
    expect((await vault.removeProviderKey("ws_1", "native1api")).removed).toBe(false);
    const after = await vault.getProviderStatus("ws_1");
    expect(after[0]!.status).toBe("missing");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM provider_credentials").bind().first<number>("n")).toBe(0);
  });

  it("refuses to decrypt a credential row copied to another workspace", async () => {
    const { core, db } = await makeVault(async () => jsonResponse(MODELS_BODY));
    const vault = await core();
    await vault.saveProviderKey("ws_1", "native1api", "n1-secret-key-1234");

    await db
      .prepare(
        `INSERT INTO provider_credentials
           (workspace_id, provider, ciphertext, iv, wrapped_dek, dek_iv, kek_version,
            key_hint, status, verified_at, last_error, created_at, updated_at)
         SELECT 'ws_2', provider, ciphertext, iv, wrapped_dek, dek_iv, kek_version,
                key_hint, status, verified_at, last_error, created_at, updated_at
           FROM provider_credentials WHERE workspace_id = 'ws_1' AND provider = 'native1api'`,
      )
      .bind()
      .run();

    const error = await expectCiError(() => vault.decryptProviderKey("ws_2", "native1api"), "internal_error");
    expect(error.message).not.toContain("n1-secret-key-1234");
  });
});

describe("listProviderModels error path used by Vault", () => {
  it("returns retry hints on 429", async () => {
    const result = await listProviderModels(
      "cometapi",
      "key",
      async () => new Response("slow", { status: 429, headers: { "Retry-After": "7" } }),
    );
    expect(result).toMatchObject({ ok: false, status: 429, retryAfterSeconds: 7 });
  });
});
