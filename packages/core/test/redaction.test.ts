import { describe, expect, it } from "vitest";
import { redactString, redactValue } from "@ci/core";

describe("redactString", () => {
  it("redacts CostImplodeAI client keys", () => {
    expect(redactString("key ci_live_ABCDEF123456 ok")).toBe("key ci_live_[REDACTED] ok");
  });

  it("redacts bearer tokens and provider key shapes", () => {
    expect(redactString("Authorization: Bearer abcdef1234567890")).toBe(
      "Authorization: Bearer [REDACTED]",
    );
    expect(redactString("use sk-abcdef1234567890 now")).toBe("use sk-[REDACTED] now");
    expect(redactString("rk-1234567890abcdef")).toBe("rk-[REDACTED]");
  });

  it("redacts header-style and assignment-style secrets", () => {
    expect(redactString("apiKey=supersecret123&x=1")).toBe("apiKey=[REDACTED]&x=1");
    expect(redactString('{"apiKey":"mysecretvalue"}')).toBe('{"apiKey":"[REDACTED]"}');
    expect(redactString("x-admin-token: topsecret")).toBe("x-admin-token: [REDACTED]");
  });

  it("leaves ordinary prose alone", () => {
    const text = "The rate limit was hit but we retried. Summarize this ticket in JSON.";
    expect(redactString(text)).toBe(text);
    expect(redactString("task-oriented design")).toBe("task-oriented design");
  });
});

describe("redactValue", () => {
  it("redacts sensitive keys and secret-shaped strings recursively without mutating the input", () => {
    const input = {
      headers: { Authorization: "Bearer abcdef1234567890", "x-admin-token": "raw-admin" },
      body: {
        apiKey: "my-provider-key",
        model: "claude-x",
        note: "use ci_live_ABCDEFGH1234",
        temperature: 0.2,
      },
      list: ["sk-1234567890abcdef", 42, null],
    };
    const output = redactValue(input);

    expect(output.headers.Authorization).toBe("[REDACTED]");
    expect(output.headers["x-admin-token"]).toBe("[REDACTED]");
    expect(output.body.apiKey).toBe("[REDACTED]");
    expect(output.body.model).toBe("claude-x");
    expect(output.body.note).toBe("use ci_live_[REDACTED]");
    expect(output.body.temperature).toBe(0.2);
    expect(output.list).toEqual(["sk-[REDACTED]", 42, null]);

    // Original stays untouched.
    expect(input.headers.Authorization).toBe("Bearer abcdef1234567890");
    expect(input.body.apiKey).toBe("my-provider-key");
  });
});
