import { describe, expect, it } from "vitest";
import { getProviderRuleOverride, normalizeCatalog, normalizeModel } from "@ci/core";

describe("normalizeCatalog", () => {
  it("accepts an OpenAI-style list with bare ids and marks pricing unknown", () => {
    const catalog = normalizeCatalog(
      { object: "list", data: [{ id: "gpt-x", object: "model" }] },
      "native1api",
      1_700_000_000_000,
    );
    expect(catalog.provider).toBe("native1api");
    expect(catalog.fetchedAt).toBe(1_700_000_000_000);
    expect(catalog.models).toHaveLength(1);
    const model = catalog.models[0]!;
    expect(model.modelId).toBe("gpt-x");
    expect(model.displayName).toBe("gpt-x");
    expect(model.pricingKnown).toBe(false);
    expect(model.inputUsdPerMtok).toBeNull();
    expect(model.outputUsdPerMtok).toBeNull();
    expect(model.contextWindow).toBeNull();
    expect(model.nonSla).toBe(false);
    expect(model.capabilities).toEqual({
      tools: false,
      structuredOutput: false,
      reasoning: false,
      vision: false,
    });
  });

  it("reads nested pricing, context, output limit, and capabilities", () => {
    const catalog = normalizeCatalog(
      {
        data: [
          {
            id: "claude-y",
            display_name: "Claude Y",
            pricing: {
              input_per_million: "3.00",
              output_per_million: "$15.00",
              cached_input_per_million: 0.3,
            },
            context_window: 200_000,
            max_output_tokens: 8192,
            capabilities: { tools: true, reasoning: true, structured_outputs: true },
            supported_parameters: ["tools", "json_schema", "vision"],
          },
        ],
      },
      "cometapi",
      5,
    );
    const model = catalog.models[0]!;
    expect(model.provider).toBe("cometapi");
    expect(model.displayName).toBe("Claude Y");
    expect(model.inputUsdPerMtok).toBe(3);
    expect(model.outputUsdPerMtok).toBe(15);
    expect(model.cachedInputUsdPerMtok).toBe(0.3);
    expect(model.contextWindow).toBe(200_000);
    expect(model.maxOutput).toBe(8192);
    expect(model.pricingKnown).toBe(true);
    expect(model.nonSla).toBe(false);
    expect(model.capabilities).toEqual({
      tools: true,
      structuredOutput: true,
      reasoning: true,
      vision: true,
    });
  });

  it("reads top-level price aliases and context_length", () => {
    const model = normalizeModel(
      { id: "m", input_price: 1.5, output_price: 6, context_length: 128_000 },
      "native1api",
    );
    expect(model).not.toBeNull();
    expect(model!.inputUsdPerMtok).toBe(1.5);
    expect(model!.outputUsdPerMtok).toBe(6);
    expect(model!.contextWindow).toBe(128_000);
    expect(model!.pricingKnown).toBe(true);
  });

  it("marks $0 models and free/ models as non-SLA", () => {
    const free = normalizeModel(
      { id: "m", pricing: { input_per_million: 0, output_per_million: "0.00" } },
      "native1api",
    );
    expect(free!.pricingKnown).toBe(true);
    expect(free!.inputUsdPerMtok).toBe(0);
    expect(free!.nonSla).toBe(true);

    const freeTier = normalizeModel({ id: "free/mystery" }, "native1api");
    expect(freeTier!.pricingKnown).toBe(false);
    expect(freeTier!.nonSla).toBe(true);
  });

  it("treats -1 sentinels as non-SLA with unknown pricing", () => {
    const model = normalizeModel(
      { id: "m", pricing: { input_per_million: -1, output_per_million: -1 } },
      "native1api",
    );
    expect(model!.nonSla).toBe(true);
    expect(model!.pricingKnown).toBe(false);
    expect(model!.inputUsdPerMtok).toBeNull();
    expect(model!.outputUsdPerMtok).toBeNull();
  });

  it("treats a missing input or output price as pricing unknown", () => {
    const model = normalizeModel(
      { id: "m", pricing: { input_per_million: 2 } },
      "native1api",
    );
    expect(model!.pricingKnown).toBe(false);
    expect(model!.inputUsdPerMtok).toBeNull();
    expect(model!.outputUsdPerMtok).toBeNull();
  });

  it("honors an explicit non_sla flag and accepts a top-level array", () => {
    const catalog = normalizeCatalog(
      [{ id: "a", non_sla: true }, { id: "b" }],
      "cometapi",
      1,
    );
    expect(catalog.models.map((m) => m.modelId)).toEqual(["a", "b"]);
    expect(catalog.models[0]!.nonSla).toBe(true);
    expect(catalog.models[1]!.nonSla).toBe(false);
  });

  it("skips entries without an id and drops duplicate ids (first wins)", () => {
    const catalog = normalizeCatalog(
      {
        models: [
          { id: "a" },
          { id: "a", display_name: "Second" },
          { display_name: "No id" },
          null,
          "bad",
        ],
      },
      "native1api",
      1,
    );
    expect(catalog.models).toHaveLength(1);
    expect(catalog.models[0]!.displayName).toBe("a");
  });

  it("reads Native1API public catalog fields and K/M context strings", () => {
    const catalog = normalizeCatalog(
      {
        data: [
          {
            id: "paid-model",
            name: "Paid Model",
            inputDollarsPer1M: 2,
            outputDollarsPer1M: 6,
            contextWindow: "1M",
          },
          {
            id: "free/example",
            name: "Free Example",
            inputDollarsPer1M: 0,
            outputDollarsPer1M: 0,
            contextWindow: "131K",
          },
        ],
      },
      "native1api",
      1,
    );
    const paid = catalog.models[0]!;
    expect(paid.displayName).toBe("Paid Model");
    expect(paid.inputUsdPerMtok).toBe(2);
    expect(paid.outputUsdPerMtok).toBe(6);
    expect(paid.contextWindow).toBe(1_000_000);
    expect(paid.pricingKnown).toBe(true);
    expect(paid.nonSla).toBe(false);
    const free = catalog.models[1]!;
    expect(free.contextWindow).toBe(131_000);
    expect(free.nonSla).toBe(true);
  });

  it("marks decisions-only models from the Jev Group provider as non-chat", () => {
    const decisions = normalizeModel(
      {
        id: "drex-v2.0",
        provider: "Jev Group",
        inputDollarsPer1M: 0.2,
        outputDollarsPer1M: 0.2,
        contextWindow: "131K",
      },
      "native1api",
    );
    expect(decisions?.capabilities.chat).toBe(false);
    expect(decisions?.pricingKnown).toBe(true);
    expect(decisions?.nonSla).toBe(false);

    const chat = normalizeModel(
      {
        id: "deepseek-v4-flash",
        provider: "DeepSeek",
        inputDollarsPer1M: 0.25,
        outputDollarsPer1M: 0.25,
        contextWindow: "1M",
      },
      "native1api",
    );
    expect(chat?.capabilities.chat).toBeUndefined();
  });

  it("marks non-chat model types from the CometAPI public catalog as non-chat", () => {
    const image = normalizeModel(
      {
        id: "flux-pro",
        model_type: "image",
        pricing: { input: 4, output: 24 },
        context_length: "4K",
      },
      "cometapi",
    );
    expect(image?.capabilities.chat).toBe(false);
    expect(image?.pricingKnown).toBe(true);
    expect(image?.contextWindow).toBe(4_000);

    const chat = normalizeModel(
      {
        id: "gpt-chat",
        model_type: "chat",
        pricing: { input: 0.1, output: 0.4 },
        context_length: "1M",
      },
      "cometapi",
    );
    expect(chat?.capabilities.chat).toBeUndefined();

    const text = normalizeModel(
      {
        id: "mimo",
        model_type: "text",
        pricing: { input: 0.435, output: 0.87 },
        context_length: "1M",
      },
      "cometapi",
    );
    expect(text?.capabilities.chat).toBeUndefined();
    expect(text?.contextWindow).toBe(1_000_000);
  });

  it("reads free-model weights and daily-free flags; paid models have no weight", () => {
    const free = normalizeModel(
      {
        id: "free/demo",
        provider: "Free",
        contextWindow: "1M",
        weight: 4,
        subscriptionWeight: 3,
        allowFree: true,
        supportsTools: true,
        supportsVision: true,
        dollarsPer1M: 0,
        outputDollarsPer1M: 0,
      },
      "native1api",
    );
    expect(free?.freeWeight).toBe(4);
    expect(free?.subscriptionWeight).toBe(3);
    expect(free?.freeDaily).toBe(true);
    expect(free?.nonSla).toBe(true);
    expect(free?.inputUsdPerMtok).toBe(0);
    expect(free?.capabilities.tools).toBe(true);
    expect(free?.capabilities.vision).toBe(true);

    const subOnly = normalizeModel(
      { id: "free/sub", weight: 6, subscriptionWeight: 3, allowFree: false, dollarsPer1M: 0, outputDollarsPer1M: 0, contextWindow: "1M" },
      "native1api",
    );
    expect(subOnly?.freeDaily).toBe(false);
    expect(subOnly?.freeWeight).toBe(6);

    const paid = normalizeModel(
      { id: "paid", provider: "DeepSeek", weight: null, subscriptionWeight: null, allowFree: true, dollarsPer1M: 0.06, outputDollarsPer1M: 0.06, contextWindow: "1M" },
      "native1api",
    );
    expect(paid?.freeWeight).toBeNull();
    expect(paid?.freeDaily).toBeNull();
    expect(paid?.inputUsdPerMtok).toBe(0.06);
    expect(paid?.outputUsdPerMtok).toBe(0.06);
    expect(paid?.nonSla).toBe(false);
  });

  it("marks media modalities and decisions-only free aliases as non-chat", () => {
    const image = normalizeModel(
      { id: "grok-imagine-2", provider: "Image", modality: "image", dollarsPer1M: 0.07, outputDollarsPer1M: 0.07, contextWindow: "Image Gen" },
      "native1api",
    );
    expect(image?.capabilities.chat).toBe(false);
    expect(image?.modality).toBe("image");

    const decision = normalizeModel(
      { id: "free/drex-v2.0", provider: "Free", modality: "decision", weight: 3, allowFree: true, dollarsPer1M: 0, outputDollarsPer1M: 0, contextWindow: "131K" },
      "native1api",
    );
    expect(decision?.capabilities.chat).toBe(false);
    expect(decision?.freeWeight).toBe(3);

    const alias = normalizeModel({ id: "free/drex-v2.0", provider: "Free", dollarsPer1M: 0, outputDollarsPer1M: 0, contextWindow: "131K" }, "native1api");
    expect(alias?.capabilities.chat).toBe(false);
  });

  it("returns an empty list for unusable payloads", () => {
    expect(normalizeCatalog(null, "native1api", 1).models).toEqual([]);
    expect(normalizeCatalog({ data: "nope" }, "native1api", 1).models).toEqual([]);
    expect(normalizeModel(42, "native1api")).toBeNull();
  });
});

describe("provider rule overrides", () => {
  it("has no overrides before the live catalog is seeded", () => {
    expect(getProviderRuleOverride("native1api", "any-model")).toBeNull();
    expect(getProviderRuleOverride("cometapi", "any-model")).toBeNull();
  });
});
