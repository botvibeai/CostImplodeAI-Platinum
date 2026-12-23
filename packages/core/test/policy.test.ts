import { describe, expect, it } from "vitest";
import {
  AUTO_MODEL,
  CiError,
  effectiveMode,
  effectiveWorkspaceMode,
  frontierReference,
  planRoute,
  selectTierCandidates,
  type CatalogModel,
  type ProviderId,
} from "@ci/core";

function m(
  modelId: string,
  overrides: Partial<CatalogModel> & { provider?: ProviderId } = {},
): CatalogModel {
  return {
    provider: "native1api",
    modelId,
    displayName: modelId,
    inputUsdPerMtok: 1,
    outputUsdPerMtok: 2,
    cachedInputUsdPerMtok: null,
    contextWindow: 128_000,
    maxOutput: null,
    capabilities: { tools: true, structuredOutput: true, reasoning: false, vision: false },
    nonSla: false,
    pricingKnown: true,
    ...overrides,
  };
}

const primaryTierCatalog: CatalogModel[] = [
  m("econ-a", { inputUsdPerMtok: 0.1, outputUsdPerMtok: 0.2, contextWindow: 32_000 }),
  m("econ-b", { inputUsdPerMtok: 0.2, outputUsdPerMtok: 0.4, contextWindow: 32_000 }),
  m("mid-a", { inputUsdPerMtok: 1, outputUsdPerMtok: 2 }),
  m("mid-b", { inputUsdPerMtok: 2, outputUsdPerMtok: 4 }),
  m("mid-c", { inputUsdPerMtok: 3, outputUsdPerMtok: 6 }),
  m("mid-d", { inputUsdPerMtok: 4, outputUsdPerMtok: 8 }),
  m("top-a", { inputUsdPerMtok: 10, outputUsdPerMtok: 30, contextWindow: 200_000 }),
  m("top-b", { inputUsdPerMtok: 15, outputUsdPerMtok: 60, contextWindow: 200_000 }),
  m("small-ctx", { inputUsdPerMtok: 0.05, outputUsdPerMtok: 0.1, contextWindow: 8_000 }),
  m("free-one", { inputUsdPerMtok: 0, outputUsdPerMtok: 0, nonSla: true }),
  m("unknown-price", { inputUsdPerMtok: null, outputUsdPerMtok: null, pricingKnown: false }),
];

const backupTierCatalog: CatalogModel[] = [
  m("econ-a", {
    provider: "cometapi",
    inputUsdPerMtok: 0.1,
    outputUsdPerMtok: 0.2,
    contextWindow: 32_000,
  }),
  m("bk-econ", {
    provider: "cometapi",
    inputUsdPerMtok: 0.15,
    outputUsdPerMtok: 0.3,
    contextWindow: 32_000,
  }),
  m("bk-mid", { provider: "cometapi", inputUsdPerMtok: 1.5, outputUsdPerMtok: 3 }),
  m("bk-top", {
    provider: "cometapi",
    inputUsdPerMtok: 12,
    outputUsdPerMtok: 50,
    contextWindow: 200_000,
  }),
];

const bothKeys = { native1api: true, cometapi: true };
const primaryOnly = { native1api: true, cometapi: false };
const backupOnly = { native1api: false, cometapi: true };
const noKeys = { native1api: false, cometapi: false };

function routeError(fn: () => unknown): CiError {
  try {
    fn();
  } catch (error) {
    if (error instanceof CiError) return error;
    throw error;
  }
  throw new Error("Expected a CiError");
}

describe("modes", () => {
  it("applies the operator master switch over the workspace mode", () => {
    expect(effectiveMode("normal", "auto")).toBe("auto");
    expect(effectiveMode("normal", "cometapi_only")).toBe("cometapi_only");
    expect(effectiveMode("force_native1api_only", "auto")).toBe("native1api_only");
    expect(effectiveMode("force_native1api_only", "cometapi_only")).toBe("native1api_only");
    expect(effectiveMode("force_cometapi_only", "auto")).toBe("cometapi_only");
    expect(effectiveMode("force_cometapi_only", "native1api_only")).toBe("cometapi_only");
  });

  it("enforces the two-key rule for Auto", () => {
    expect(effectiveWorkspaceMode("auto", bothKeys)).toBe("auto");
    expect(effectiveWorkspaceMode("auto", primaryOnly)).toBe("native1api_only");
    expect(effectiveWorkspaceMode("auto", backupOnly)).toBe("cometapi_only");
    expect(effectiveWorkspaceMode("auto", noKeys)).toBe("auto");
    expect(effectiveWorkspaceMode("cometapi_only", primaryOnly)).toBe("cometapi_only");
    expect(effectiveWorkspaceMode("native1api_only", backupOnly)).toBe("native1api_only");
  });
});

describe("auto tiers", () => {
  it("picks the frontier reference as the most expensive paid model with known price", () => {
    expect(frontierReference(primaryTierCatalog)?.modelId).toBe("top-b");
  });

  it("ignores non-SLA and unknown-price models for the frontier reference", () => {
    const catalog = [
      m("free-big", { inputUsdPerMtok: 0, outputUsdPerMtok: 0, nonSla: true, contextWindow: 999_999 }),
      m("sentinel", { inputUsdPerMtok: 999, outputUsdPerMtok: 999, pricingKnown: false }),
      m("paid", { inputUsdPerMtok: 1, outputUsdPerMtok: 1, contextWindow: 8_000 }),
    ];
    expect(frontierReference(catalog)?.modelId).toBe("paid");
    expect(frontierReference([m("free", { nonSla: true, pricingKnown: false })])).toBeNull();
  });

  it("breaks price ties by model id", () => {
    const catalog = [
      m("b-model", { inputUsdPerMtok: 5, outputUsdPerMtok: 5 }),
      m("a-model", { inputUsdPerMtok: 5, outputUsdPerMtok: 5 }),
    ];
    expect(frontierReference(catalog)?.modelId).toBe("a-model");
  });

  it("selects tier candidates by price band and minimum context", () => {
    expect(selectTierCandidates("economy", primaryTierCatalog).map((x) => x.modelId)).toEqual([
      "econ-a",
      "econ-b",
      "mid-a",
    ]);
    // Balanced needs 64k+ context, so the 32k economy models drop out. The middle half
    // of the six remaining models is mid-b, mid-c, mid-d, and top-a.
    expect(selectTierCandidates("balanced", primaryTierCatalog).map((x) => x.modelId)).toEqual([
      "mid-b",
      "mid-c",
      "mid-d",
      "top-a",
    ]);
    expect(selectTierCandidates("frontier", primaryTierCatalog).map((x) => x.modelId)).toEqual([
      "top-b",
      "top-a",
    ]);
  });

  it("never returns non-SLA, unknown-price, or small-context models", () => {
    const ids = [
      ...selectTierCandidates("economy", primaryTierCatalog),
      ...selectTierCandidates("balanced", primaryTierCatalog),
      ...selectTierCandidates("frontier", primaryTierCatalog),
    ].map((x) => x.modelId);
    expect(ids).not.toContain("free-one");
    expect(ids).not.toContain("unknown-price");
    expect(ids).not.toContain("small-ctx");
    // top-a has 200k context and is paid, so it is fine for every tier it qualified for.
    expect(selectTierCandidates("frontier", [m("short-top", { contextWindow: 100_000 })])).toEqual([]);
  });

  it("never returns non-chat models such as decisions-only models", () => {
    const catalog = [
      m("decisions", {
        inputUsdPerMtok: 0.1,
        outputUsdPerMtok: 0.1,
        contextWindow: 131_000,
        capabilities: {
          tools: false,
          structuredOutput: false,
          reasoning: false,
          vision: false,
          chat: false,
        },
      }),
      m("chat-model", { inputUsdPerMtok: 1, outputUsdPerMtok: 2 }),
    ];
    expect(selectTierCandidates("economy", catalog).map((x) => x.modelId)).toEqual(["chat-model"]);
  });

  it("prefers listed model ids when they are eligible, and falls back to the band otherwise", () => {
    expect(
      selectTierCandidates("balanced", primaryTierCatalog, ["mid-c", "missing"]).map((x) => x.modelId),
    ).toEqual(["mid-c"]);
    expect(
      selectTierCandidates("balanced", primaryTierCatalog, ["small-ctx", "free-one"]).map(
        (x) => x.modelId,
      ),
    ).toEqual(["mid-b", "mid-c", "mid-d", "top-a"]);
  });

  it("handles small catalogs and empty catalogs", () => {
    const three = [
      m("a", { inputUsdPerMtok: 0.1, outputUsdPerMtok: 0.2 }),
      m("b", { inputUsdPerMtok: 1, outputUsdPerMtok: 2 }),
      m("c", { inputUsdPerMtok: 2, outputUsdPerMtok: 4 }),
    ];
    // With fewer than four eligible models, the whole sorted list is the band.
    expect(selectTierCandidates("balanced", three).map((x) => x.modelId)).toEqual(["a", "b", "c"]);
    // The 32k economy models are too small for the balanced tier.
    expect(selectTierCandidates("balanced", primaryTierCatalog.slice(0, 3)).map((x) => x.modelId)).toEqual([
      "mid-a",
    ]);
    expect(selectTierCandidates("balanced", [])).toEqual([]);
  });
});

describe("planRoute with an explicit model", () => {
  const catalogs = {
    native1api: [m("m1"), m("m2")],
    cometapi: [m("m1", { provider: "cometapi" }), m("m3", { provider: "cometapi" })],
  };

  it("routes primary first, backup second in Auto mode", () => {
    const plan = planRoute({ requestedModel: "m1", mode: "auto", keys: bothKeys, catalogs });
    expect(plan.tier).toBeNull();
    expect(plan.baselineModel).toBe("m1");
    expect(plan.candidates).toEqual([
      { provider: "native1api", model: "m1", lane: "primary" },
      { provider: "cometapi", model: "m1", lane: "backup" },
    ]);
  });

  it("uses the backup lane when only CometAPI lists the model", () => {
    const plan = planRoute({ requestedModel: "m3", mode: "auto", keys: bothKeys, catalogs });
    expect(plan.candidates).toEqual([{ provider: "cometapi", model: "m3", lane: "backup" }]);
  });

  it("skips the backup candidate without a CometAPI key", () => {
    const plan = planRoute({ requestedModel: "m1", mode: "auto", keys: primaryOnly, catalogs });
    expect(plan.candidates).toEqual([{ provider: "native1api", model: "m1", lane: "primary" }]);
    expect(routeError(() => planRoute({ requestedModel: "m3", mode: "auto", keys: primaryOnly, catalogs })).code).toBe(
      "backup_key_missing",
    );
  });

  it("uses CometAPI first (sticky) while Native1API is cooling", () => {
    const plan = planRoute({
      requestedModel: "m1",
      mode: "auto",
      keys: bothKeys,
      catalogs,
      cooldowns: { native1api: true },
    });
    expect(plan.candidates).toEqual([{ provider: "cometapi", model: "m1", lane: "backup" }]);
  });

  it("still tries Native1API while cooling when CometAPI cannot serve the model", () => {
    const plan = planRoute({
      requestedModel: "m2",
      mode: "auto",
      keys: bothKeys,
      catalogs,
      cooldowns: { native1api: true },
    });
    expect(plan.candidates).toEqual([{ provider: "native1api", model: "m2", lane: "primary" }]);
  });

  it("reports missing keys instead of choosing a lane without a key", () => {
    expect(routeError(() => planRoute({ requestedModel: "m1", mode: "auto", keys: noKeys, catalogs })).code).toBe(
      "provider_key_missing",
    );
    expect(routeError(() => planRoute({ requestedModel: "m3", mode: "auto", keys: noKeys, catalogs })).code).toBe(
      "backup_key_missing",
    );
  });

  it("never falls back to the other lane in a forced mode", () => {
    expect(
      planRoute({ requestedModel: "m1", mode: "native1api_only", keys: bothKeys, catalogs }).candidates,
    ).toEqual([{ provider: "native1api", model: "m1", lane: "primary" }]);
    expect(
      routeError(() =>
        planRoute({ requestedModel: "m3", mode: "native1api_only", keys: bothKeys, catalogs }),
      ).code,
    ).toBe("model_not_found");
    expect(
      routeError(() =>
        planRoute({ requestedModel: "m1", mode: "native1api_only", keys: backupOnly, catalogs }),
      ).code,
    ).toBe("provider_key_missing");
    // A forced lane ignores cooldown flags.
    expect(
      planRoute({
        requestedModel: "m1",
        mode: "native1api_only",
        keys: bothKeys,
        catalogs,
        cooldowns: { native1api: true },
      }).candidates,
    ).toEqual([{ provider: "native1api", model: "m1", lane: "primary" }]);
  });

  it("routes the CometAPI-only mode to the backup lane and checks its key", () => {
    expect(
      planRoute({ requestedModel: "m3", mode: "cometapi_only", keys: bothKeys, catalogs }).candidates,
    ).toEqual([{ provider: "cometapi", model: "m3", lane: "backup" }]);
    expect(
      routeError(() =>
        planRoute({ requestedModel: "m2", mode: "cometapi_only", keys: bothKeys, catalogs }),
      ).code,
    ).toBe("model_not_found");
    expect(
      routeError(() =>
        planRoute({ requestedModel: "m3", mode: "cometapi_only", keys: primaryOnly, catalogs }),
      ).code,
    ).toBe("backup_key_missing");
  });

  it("rejects an unknown model with model_not_found", () => {
    const error = routeError(() =>
      planRoute({ requestedModel: "nope", mode: "auto", keys: bothKeys, catalogs }),
    );
    expect(error.code).toBe("model_not_found");
    expect(error.status).toBe(404);
    expect(error.param).toBe("model");
  });
});

describe("planRoute with aetherius/auto", () => {
  const catalogs = { native1api: primaryTierCatalog, cometapi: backupTierCatalog };
  const hello = { messages: [{ role: "user", content: "Hello" }] };
  const proof = {
    messages: [{ role: "user", content: "Prove the theorem and derive the integral step by step." }],
  };

  it("routes economy prompts to the cheapest tier pick and matches the same model on CometAPI", () => {
    const plan = planRoute({ requestedModel: AUTO_MODEL, mode: "auto", keys: bothKeys, catalogs, prompt: hello });
    expect(plan.tier).toBe("economy");
    expect(plan.baselineModel).toBe("top-b");
    expect(plan.candidates).toEqual([
      { provider: "native1api", model: "econ-a", lane: "primary" },
      { provider: "cometapi", model: "econ-a", lane: "backup" },
    ]);
  });

  it("routes frontier prompts to the top tier and uses the backup tier pick when the primary pick is not on CometAPI", () => {
    const plan = planRoute({ requestedModel: AUTO_MODEL, mode: "auto", keys: bothKeys, catalogs, prompt: proof });
    expect(plan.tier).toBe("frontier");
    expect(plan.candidates).toEqual([
      { provider: "native1api", model: "top-b", lane: "primary" },
      { provider: "cometapi", model: "bk-top", lane: "backup" },
    ]);
  });

  it("uses the CometAPI tier seeds when those models are in the live catalog", () => {
    const seeded = [
      m("gpt-5-nano", {
        provider: "cometapi",
        inputUsdPerMtok: 0.05,
        outputUsdPerMtok: 0.4,
        contextWindow: 400_000,
      }),
      m("mimo-v2.6-pro", {
        provider: "cometapi",
        inputUsdPerMtok: 0.435,
        outputUsdPerMtok: 0.87,
        contextWindow: 1_000_000,
      }),
      m("claude-haiku-4-5-20251001", {
        provider: "cometapi",
        inputUsdPerMtok: 1,
        outputUsdPerMtok: 5,
        contextWindow: 200_000,
      }),
      m("claude-opus-4-8", {
        provider: "cometapi",
        inputUsdPerMtok: 5,
        outputUsdPerMtok: 25,
        contextWindow: 1_000_000,
      }),
    ];
    const seededCatalogs = { native1api: [], cometapi: seeded };
    const economy = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "cometapi_only",
      keys: backupOnly,
      catalogs: seededCatalogs,
      prompt: hello,
    });
    expect(economy.candidates).toEqual([
      { provider: "cometapi", model: "mimo-v2.6-pro", lane: "backup" },
    ]);
    const balanced = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "cometapi_only",
      keys: backupOnly,
      catalogs: seededCatalogs,
      promptScore: { score: 30, tier: "balanced", signals: {} as never },
    });
    expect(balanced.candidates).toEqual([
      { provider: "cometapi", model: "claude-haiku-4-5-20251001", lane: "backup" },
    ]);
    const frontier = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "cometapi_only",
      keys: backupOnly,
      catalogs: seededCatalogs,
      promptScore: { score: 90, tier: "frontier", signals: {} as never },
    });
    expect(frontier.candidates).toEqual([
      { provider: "cometapi", model: "claude-opus-4-8", lane: "backup" },
    ]);
  });

  it("uses a preferred model list when one is provided", () => {
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: bothKeys,
      catalogs,
      promptScore: { score: 30, tier: "balanced", signals: {} as never },
      preferred: { balanced: ["mid-c", "missing"] },
    });
    expect(plan.candidates).toEqual([
      { provider: "native1api", model: "mid-c", lane: "primary" },
      { provider: "cometapi", model: "bk-mid", lane: "backup" },
    ]);
  });

  it("drops the backup candidate without a CometAPI key", () => {
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: primaryOnly,
      catalogs,
      prompt: hello,
    });
    expect(plan.candidates).toEqual([{ provider: "native1api", model: "econ-a", lane: "primary" }]);
  });

  it("starts on the backup tier pick while Native1API is cooling", () => {
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: bothKeys,
      catalogs,
      prompt: hello,
      cooldowns: { native1api: true },
    });
    expect(plan.candidates).toEqual([{ provider: "cometapi", model: "econ-a", lane: "backup" }]);
  });

  it("routes to the backup lane in cometapi_only and to the primary lane in native1api_only", () => {
    const backupPlan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "cometapi_only",
      keys: backupOnly,
      catalogs,
      prompt: hello,
    });
    expect(backupPlan.candidates).toEqual([
      { provider: "cometapi", model: "econ-a", lane: "backup" },
    ]);
    const primaryPlan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "native1api_only",
      keys: primaryOnly,
      catalogs,
      prompt: hello,
    });
    expect(primaryPlan.candidates).toEqual([
      { provider: "native1api", model: "econ-a", lane: "primary" },
    ]);
    // No baseline leaks from the backup catalog.
    expect(backupPlan.baselineModel).toBe("top-b");
  });

  it("reports errors for missing keys, missing candidates, and impossible tiers", () => {
    expect(
      routeError(() =>
        planRoute({ requestedModel: AUTO_MODEL, mode: "auto", keys: noKeys, catalogs, prompt: hello }),
      ).code,
    ).toBe("provider_key_missing");
    expect(
      routeError(() =>
        planRoute({
          requestedModel: AUTO_MODEL,
          mode: "native1api_only",
          keys: backupOnly,
          catalogs,
          prompt: hello,
        }),
      ).code,
    ).toBe("provider_key_missing");
    expect(
      routeError(() =>
        planRoute({
          requestedModel: AUTO_MODEL,
          mode: "cometapi_only",
          keys: primaryOnly,
          catalogs,
          prompt: hello,
        }),
      ).code,
    ).toBe("backup_key_missing");
    expect(
      routeError(() =>
        planRoute({
          requestedModel: AUTO_MODEL,
          mode: "auto",
          keys: primaryOnly,
          catalogs: { native1api: [m("free-one", { nonSla: true })], cometapi: [] },
          prompt: hello,
        }),
      ).code,
    ).toBe("no_candidates");
    expect(
      routeError(() =>
        planRoute({
          requestedModel: AUTO_MODEL,
          mode: "native1api_only",
          keys: primaryOnly,
          catalogs: { native1api: [m("tiny", { contextWindow: 4_000 })], cometapi: [] },
          prompt: hello,
        }),
      ).code,
    ).toBe("no_candidates");
  });
});

describe("free-first auto routing", () => {
  const freeModel = (id: string, weight: number, overrides: Partial<CatalogModel> = {}) =>
    m(id, {
      inputUsdPerMtok: 0,
      outputUsdPerMtok: 0,
      nonSla: true,
      contextWindow: 1_000_000,
      freeWeight: weight,
      subscriptionWeight: 3,
      freeDaily: true,
      ...overrides,
    });
  const hello = { messages: [{ role: "user", content: "Hello" }] };
  const noChat = { tools: false, structuredOutput: false, reasoning: false, vision: false, chat: false };
  const catalogs = {
    native1api: [
      ...primaryTierCatalog,
      freeModel("free/weight-6", 6),
      freeModel("free/weight-4", 4),
      freeModel("free/weight-2", 2),
      freeModel("free/sub-only", 1, { freeDaily: false }),
      freeModel("free/no-chat", 1, { capabilities: noChat }),
      freeModel("free/short", 1, { contextWindow: 8_000 }),
      freeModel("free/no-weight", 4, { freeWeight: null }),
    ],
    cometapi: backupTierCatalog,
  };

  it("uses the lowest-weight daily-free chat model first, then the paid primary and backup", () => {
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: bothKeys,
      catalogs,
      prompt: hello,
    });
    expect(plan.tier).toBe("economy");
    expect(plan.candidates).toEqual([
      { provider: "native1api", model: "free/weight-2", lane: "primary" },
      { provider: "native1api", model: "econ-a", lane: "primary" },
      { provider: "cometapi", model: "econ-a", lane: "backup" },
    ]);
  });

  it("picks weight 4 when it is the best available and skips subscription-only, non-chat, short, and weightless free models", () => {
    const onlyW4 = {
      native1api: [
        ...primaryTierCatalog,
        freeModel("free/weight-4", 4),
        freeModel("free/sub-only", 1, { freeDaily: false }),
        freeModel("free/no-chat", 1, { capabilities: noChat }),
        freeModel("free/short", 1, { contextWindow: 8_000 }),
        freeModel("free/no-weight", 4, { freeWeight: null }),
      ],
      cometapi: backupTierCatalog,
    };
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: bothKeys,
      catalogs: onlyW4,
      prompt: hello,
    });
    expect(plan.candidates[0]).toEqual({
      provider: "native1api",
      model: "free/weight-4",
      lane: "primary",
    });
  });

  it("puts a free pick first in a forced lane, before its paid pick", () => {
    const withCometFree = {
      native1api: primaryTierCatalog,
      cometapi: [...backupTierCatalog, freeModel("free/c-w4", 4, { provider: "cometapi" })],
    };
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "cometapi_only",
      keys: backupOnly,
      catalogs: withCometFree,
      prompt: hello,
    });
    expect(plan.candidates).toEqual([
      { provider: "cometapi", model: "free/c-w4", lane: "backup" },
      { provider: "cometapi", model: "econ-a", lane: "backup" },
    ]);
  });

  it("keeps paid-only routing when no free model has a known weight", () => {
    const paidOnly = {
      native1api: [...primaryTierCatalog, freeModel("free/no-weight", 4, { freeWeight: null })],
      cometapi: backupTierCatalog,
    };
    const plan = planRoute({
      requestedModel: AUTO_MODEL,
      mode: "auto",
      keys: bothKeys,
      catalogs: paidOnly,
      prompt: hello,
    });
    expect(plan.candidates.map((c) => c.model)).toEqual(["econ-a", "econ-a"]);
  });
});
