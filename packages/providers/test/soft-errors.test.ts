import { describe, expect, it } from "vitest";
import { detectSoftErrorInBody, detectSoftErrorText, inspectSseChunk } from "@ci/providers";

describe("detectSoftErrorText", () => {
  it("matches known soft-error phrases", () => {
    expect(detectSoftErrorText("Connect timeout, please try again later.")).toBe("Connect timeout");
    expect(detectSoftErrorText("Upstream connect error or service unavailable")).toBe(
      "Upstream connect error",
    );
    expect(detectSoftErrorText("Rate limit reached")).toBe("Rate limit");
    expect(detectSoftErrorText("Insufficient quota for this key")).toBe("Insufficient quota");
  });

  it("returns null for normal answers", () => {
    expect(detectSoftErrorText("The capital of France is Paris.")).toBeNull();
  });
});

describe("detectSoftErrorInBody", () => {
  it("accepts a normal completion", () => {
    expect(
      detectSoftErrorInBody({ choices: [{ message: { role: "assistant", content: "Hello!" } }] }),
    ).toBeNull();
  });

  it("accepts a tool-call completion with null content", () => {
    expect(
      detectSoftErrorInBody({
        choices: [
          { message: { role: "assistant", content: null, tool_calls: [{ id: "call_1" }] } },
        ],
      }),
    ).toBeNull();
  });

  it("does not flag a long answer that happens to mention a soft-error phrase", () => {
    const content = `Here is how our system handles errors. ${"The rate limit protects the API. ".repeat(30)}`;
    expect(detectSoftErrorInBody({ choices: [{ message: { content } }] })).toBeNull();
  });

  it("flags an error object with HTTP 200", () => {
    expect(detectSoftErrorInBody({ error: { message: "upstream boom" } })).toBe("upstream boom");
    expect(detectSoftErrorInBody({ error: { type: "overloaded" } })).toBe("overloaded");
    expect(detectSoftErrorInBody({ error: "bad" })).toBe("bad");
    expect(detectSoftErrorInBody({ error: {} })).toBe("provider_error");
  });

  it("flags a short soft-error string in the content", () => {
    expect(
      detectSoftErrorInBody({
        choices: [
          { message: { role: "assistant", content: "Connect timeout, please try again later." }, finish_reason: "stop" },
        ],
      }),
    ).toBe("Connect timeout");
  });

  it("flags empty or invalid bodies", () => {
    expect(detectSoftErrorInBody(null)).toBe("invalid_response");
    expect(detectSoftErrorInBody({ choices: [] })).toBe("empty_choices");
    expect(detectSoftErrorInBody({ choices: [{ message: { role: "assistant", content: "" } }] })).toBe(
      "empty_content",
    );
  });
});

describe("inspectSseChunk", () => {
  it("ignores DONE, empty, usage-only, and unparseable chunks", () => {
    expect(inspectSseChunk("[DONE]")).toEqual({ kind: "ignore" });
    expect(inspectSseChunk("   ")).toEqual({ kind: "ignore" });
    expect(inspectSseChunk("not json")).toEqual({ kind: "ignore" });
    expect(inspectSseChunk('{"choices":[],"usage":{"prompt_tokens":5}}')).toEqual({ kind: "ignore" });
    expect(inspectSseChunk('{"choices":[{"delta":{}}]}')).toEqual({ kind: "ignore" });
  });

  it("commits on role, content, or tool calls", () => {
    expect(inspectSseChunk('{"choices":[{"delta":{"role":"assistant"}}]}')).toEqual({ kind: "commit" });
    expect(inspectSseChunk('{"choices":[{"delta":{"content":"Hello"}}]}')).toEqual({ kind: "commit" });
    expect(inspectSseChunk('{"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}')).toEqual({
      kind: "commit",
    });
  });

  it("reports errors from error chunks and short soft-error content", () => {
    expect(inspectSseChunk('{"error":{"message":"upstream boom"}}')).toEqual({
      kind: "error",
      error: "upstream boom",
    });
    expect(inspectSseChunk('{"choices":[{"delta":{"content":"Connect timeout, please try again later."}}]}')).toEqual({
      kind: "error",
      error: "Connect timeout",
    });
  });
});
