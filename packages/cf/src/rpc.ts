import { CiError, type CiErrorCode } from "@ci/core";

/**
 * Workers RPC preserves only an error's message across the boundary, not custom
 * fields. Internal RPC methods therefore return `RpcResult` and never throw for
 * expected failures: callers rebuild a real `CiError` with `unwrapRpc`.
 */
export interface RpcErrorData {
  code: CiErrorCode;
  message: string;
  status: number;
  param?: string | null;
}

export type RpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: RpcErrorData };

export async function rpcCall<T>(fn: () => Promise<T>): Promise<RpcResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    if (error instanceof CiError) {
      return {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          status: error.status,
          param: error.param,
        },
      };
    }
    return {
      ok: false,
      error: {
        code: "internal_error",
        message: "Internal error",
        status: 500,
      },
    };
  }
}

export function unwrapRpc<T>(result: RpcResult<T>): T {
  if (result.ok) return result.value;
  throw new CiError(result.error.code, result.error.message, {
    status: result.error.status,
    param: result.error.param ?? null,
  });
}
