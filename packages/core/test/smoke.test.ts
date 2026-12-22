import { describe, expect, it } from "vitest";
import { PLATFORM } from "@ci/core";

describe("tooling", () => {
  it("resolves the @ci/core workspace package", () => {
    expect(PLATFORM).toBe("CostImplodeAI Platinum");
  });
});
