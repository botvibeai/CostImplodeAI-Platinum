import { describe, expect, it } from "vitest";
import {
  buildUpstreamChatBody,
  chatCompletionsUrl,
  COMETAPI_AFFILIATE_DISCLOSURE,
  modelsUrl,
  PROVIDERS,
  providerAuthHeaders,
} from "@ci/providers";

describe("provider endpoints", () => {
  it("defines Native1API as the primary gateway without an affiliate link", () => {
    expect(PROVIDERS.native1api.baseUrl).toBe("https://native1api.com/v1");
    expect(PROVIDERS.native1api.signupUrl).toBe("https://native1api.com");
    expect(PROVIDERS.native1api.signupUrl).not.toContain("ref=");
    expect(PROVIDERS.native1api.affiliate).toBe(false);
    expect(PROVIDERS.native1api.label).toBe("Native1API");
  });

  it("defines CometAPI as the backup gateway with the owner's affiliate link", () => {
    expect(PROVIDERS.cometapi.baseUrl).toBe("https://api.cometapi.com/v1");
    expect(PROVIDERS.cometapi.signupUrl).toBe("https://www.cometapi.com/?ref=ciaiv1");
    expect(PROVIDERS.cometapi.affiliate).toBe(true);
    expect(PROVIDERS.cometapi.label).toBe("CometAPI");
    expect(COMETAPI_AFFILIATE_DISCLOSURE).toContain("Affiliate link");
  });

  it("builds models and chat completion URLs", () => {
    expect(modelsUrl("native1api")).toBe("https://native1api.com/v1/models");
    expect(modelsUrl("cometapi")).toBe("https://api.cometapi.com/v1/models");
    expect(chatCompletionsUrl("native1api")).toBe("https://native1api.com/v1/chat/completions");
    expect(chatCompletionsUrl("cometapi")).toBe("https://api.cometapi.com/v1/chat/completions");
  });

  it("builds bearer auth headers", () => {
    expect(providerAuthHeaders("secret-key")).toEqual({ Authorization: "Bearer secret-key" });
    expect(providerAuthHeaders("secret-key", true)).toEqual({
      Authorization: "Bearer secret-key",
      "Content-Type": "application/json",
    });
  });

  it("sets the resolved model in a copy of the client body", () => {
    const original = { model: "aetherius/auto", messages: [{ role: "user", content: "hi" }], stream: true };
    const upstream = buildUpstreamChatBody(original, "gpt-x");
    expect(upstream).toEqual({ ...original, model: "gpt-x" });
    expect(original.model).toBe("aetherius/auto");
    expect(upstream).not.toBe(original);
  });
});
