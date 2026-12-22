export const ERROR_STATUS = {
  invalid_api_key: 401,
  invalid_request: 400,
  payload_too_large: 413,
  plan_limit_reached: 429,
  rate_limited: 429,
  budget_exceeded: 402,
  model_not_found: 404,
  backup_key_missing: 400,
  provider_key_missing: 400,
  provider_key_invalid: 400,
  provider_insufficient_balance: 402,
  providers_unavailable: 503,
  no_candidates: 503,
  gateway_standby: 503,
  gateway_maintenance: 503,
  not_enabled: 501,
  internal_error: 500,
} as const;

export type CiErrorCode = keyof typeof ERROR_STATUS;

export interface CiErrorBody {
  error: {
    message: string;
    type: "ci_error";
    code: CiErrorCode;
    param: string | null;
  };
}

export interface CiErrorOptions {
  status?: number;
  param?: string | null;
  details?: Record<string, unknown>;
}

/** Error with a stable code, HTTP status, and OpenAI-compatible body. */
export class CiError extends Error {
  readonly code: CiErrorCode;
  readonly status: number;
  readonly param: string | null;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: CiErrorCode, message: string, options: CiErrorOptions = {}) {
    super(message);
    this.name = "CiError";
    this.code = code;
    this.status = options.status ?? ERROR_STATUS[code];
    this.param = options.param ?? null;
    this.details = options.details;
  }

  toBody(): CiErrorBody {
    return {
      error: {
        message: this.message,
        type: "ci_error",
        code: this.code,
        param: this.param,
      },
    };
  }
}

export function isCiError(value: unknown): value is CiError {
  return value instanceof CiError;
}
