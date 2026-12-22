const SOFT_ERROR_PATTERNS: RegExp[] = [
  /connect timeout/i,
  /please try again later/i,
  /upstream (?:connect )?error/i,
  /temporarily unavailable/i,
  /service (?:is )?unavailable/i,
  /overloaded/i,
  /rate limit/i,
  /too many requests/i,
  /insufficient (?:quota|balance|credit)/i,
  /quota (?:exceeded|exhausted)/i,
];

/** Error-like text that some providers return with HTTP 200 inside the answer. */
const SHORT_ERROR_TEXT_LIMIT = 200;

/** Returns the matched soft-error phrase, or null when the text looks like a normal answer. */
export function detectSoftErrorText(text: string): string | null {
  for (const pattern of SOFT_ERROR_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

function errorMessageFrom(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.length > 0 ? value : "provider_error";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.length > 0) {
      return record.message;
    }
    if (typeof record.type === "string" && record.type.length > 0) return record.type;
  }
  return "provider_error";
}

/**
 * Inspect a non-streaming chat completion body for failure hidden inside HTTP 200.
 * Returns a short error string, or null when the body is a valid completion.
 */
export function detectSoftErrorInBody(body: unknown): string | null {
  if (body === null || typeof body !== "object") return "invalid_response";
  const record = body as Record<string, unknown>;

  if (record.error !== undefined && record.error !== null) {
    return errorMessageFrom(record.error) ?? "provider_error";
  }

  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) return "empty_choices";
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  if (!message) return "empty_choices";

  const content = message.content;
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (trimmed.length > 0) {
      if (trimmed.length <= SHORT_ERROR_TEXT_LIMIT) {
        const soft = detectSoftErrorText(trimmed);
        if (soft) return soft;
      }
      return null;
    }
  }

  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return null;
  if (message.function_call !== undefined && message.function_call !== null) return null;
  return "empty_content";
}

export type SseChunkKind = "commit" | "error" | "ignore";

export interface SseChunkResult {
  kind: SseChunkKind;
  error?: string;
}

/**
 * Classify one SSE `data:` payload while streaming.
 * - `error`: an error object, or a short first content chunk that is a known soft error.
 * - `commit`: real output started (content, tool calls, or role). Never switch providers after this.
 * - `ignore`: `[DONE]`, empty/usage-only chunks, or unparseable lines.
 */
export function inspectSseChunk(data: string): SseChunkResult {
  const trimmed = data.trim();
  if (trimmed.length === 0 || trimmed === "[DONE]") return { kind: "ignore" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "ignore" };
  }
  if (parsed === null || typeof parsed !== "object") return { kind: "ignore" };
  const record = parsed as Record<string, unknown>;

  if (record.error !== undefined && record.error !== null) {
    return { kind: "error", error: errorMessageFrom(record.error) ?? "provider_error" };
  }

  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) return { kind: "ignore" };
  const first = choices[0] as Record<string, unknown> | undefined;
  const delta = first?.delta as Record<string, unknown> | undefined;
  if (!delta) return { kind: "ignore" };

  if (typeof delta.content === "string" && delta.content.length > 0) {
    const content = delta.content.trim();
    if (content.length > 0 && content.length <= SHORT_ERROR_TEXT_LIMIT) {
      const soft = detectSoftErrorText(content);
      if (soft) return { kind: "error", error: soft };
    }
    return { kind: "commit" };
  }
  if (
    delta.role !== undefined ||
    delta.tool_calls !== undefined ||
    delta.function_call !== undefined
  ) {
    return { kind: "commit" };
  }
  return { kind: "ignore" };
}
