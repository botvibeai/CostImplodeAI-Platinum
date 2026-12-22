import { describe, expect, it } from "vitest";
import { scorePrompt, TIER_THRESHOLDS } from "@ci/core";

const user = (content: unknown) => [{ role: "user", content }];

describe("scorePrompt", () => {
  it("puts short routine prompts in economy", () => {
    expect(scorePrompt({ messages: user("Hello") })).toMatchObject({ score: 5, tier: "economy" });
    expect(scorePrompt({ messages: user("What is the capital of France?") }).tier).toBe("economy");
    expect(scorePrompt({ messages: user("Summarize this ticket in JSON: login is slow") }).tier).toBe(
      "economy",
    );
  });

  it("puts a long summary in balanced", () => {
    const text = `Summarize this article:\n${"word ".repeat(400)}`;
    const result = scorePrompt({ messages: user(text) });
    expect(result.tier).toBe("balanced");
    expect(result.signals.asksForSummary).toBe(true);
  });

  it("puts a short code block in balanced", () => {
    const result = scorePrompt({ messages: user("```ts\nconst x = 1;\n```") });
    expect(result.signals.hasCode).toBe(true);
    expect(result.tier).toBe("balanced");
  });

  it("puts a short math proof in frontier", () => {
    const result = scorePrompt({
      messages: user("Prove that the square root of 2 is irrational."),
    });
    expect(result.signals.hasMath).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(TIER_THRESHOLDS.frontier);
    expect(result.tier).toBe("frontier");
  });

  it("puts a long multi-step debug session with many tools in frontier", () => {
    const text = `${"context ".repeat(260)}\nDebug this: analyze the root cause step by step and propose a fix.`;
    const tools = Array.from({ length: 5 }, (_, index) => ({ type: "function", name: `t${index}` }));
    const result = scorePrompt({ messages: user(text), tools });
    expect(result.signals.toolCount).toBe(5);
    expect(result.signals.reasoningHits).toBeGreaterThanOrEqual(4);
    expect(result.tier).toBe("frontier");
  });

  it("counts tool use: one tool stays economy, five tools reach balanced", () => {
    const one = [{ type: "function", name: "t" }];
    const five = Array.from({ length: 5 }, (_, index) => ({ type: "function", name: `t${index}` }));
    expect(scorePrompt({ messages: user("Call the weather tool for Paris."), tools: one }).tier).toBe(
      "economy",
    );
    expect(scorePrompt({ messages: user("Use these tools."), tools: five }).tier).toBe("balanced");
  });

  it("reads text parts from array content", () => {
    const result = scorePrompt({
      messages: user([{ type: "text", text: "Prove the theorem" }]),
    });
    expect(result.signals.hasMath).toBe(true);
    expect(result.tier).toBe("frontier");
  });

  it("adds small points for structured output and long output limits", () => {
    const structured = scorePrompt({
      messages: user("Give the answer as JSON."),
      response_format: { type: "json_schema", json_schema: { name: "answer" } },
    });
    expect(structured.signals.structuredOutput).toBe(true);
    expect(structured.score).toBe(10);

    const longOutput = scorePrompt({ messages: user("Write a story."), max_tokens: 2000 });
    expect(longOutput.signals.longOutput).toBe(true);
    expect(longOutput.score).toBe(10);
  });

  it("caps the score at 100", () => {
    const text = `Summarize and prove the theorem. ${"analyze compare evaluate why debug optimize design refactor step by step ".repeat(
      80,
    )}\n\`\`\`ts\nconst x = 1;\n\`\`\`\n${"x".repeat(7000)}`;
    const messages = Array.from({ length: 20 }, () => ({ role: "user", content: text }));
    const tools = Array.from({ length: 6 }, (_, index) => ({ type: "function", name: `t${index}` }));
    const result = scorePrompt({
      messages,
      tools,
      response_format: { type: "json_schema" },
      max_tokens: 4000,
    });
    expect(result.score).toBe(100);
    expect(result.tier).toBe("frontier");
  });

  it("never throws on empty or odd input", () => {
    expect(scorePrompt({ messages: [] }).tier).toBe("economy");
    expect(scorePrompt({ messages: null }).tier).toBe("economy");
    expect(scorePrompt({ messages: [null, 42, { role: "user" }, { role: "user", content: 7 }] }).tier).toBe(
      "economy",
    );
  });
});
