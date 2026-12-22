import type { D1Database, KVNamespace } from "@ci/cf";
import { CiError, newId, type LaunchState, type MasterMode } from "@ci/core";

/** The slice of Durable Object storage used by these cores (SQLite-backed). */
export interface DoStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
}

export interface ControlState {
  launchState: LaunchState;
  masterMode: MasterMode;
  maintenanceMessage: string;
  updatedAt: number | null;
  updatedBy: string | null;
}

/** Display copy written to KV key `control`. Never used for enforcement. */
export interface ControlDisplay {
  launch_state: LaunchState;
  master_mode: MasterMode;
  maintenance_message: string;
  updated_at: number | null;
}

export const LAUNCH_STATES: readonly LaunchState[] = ["standby", "live", "maintenance"];
export const MASTER_MODES: readonly MasterMode[] = [
  "normal",
  "force_native1api_only",
  "force_cometapi_only",
];
export const CONTROL_KV_KEY = "control";
const STORAGE_KEY = "control";
const MAX_MESSAGE_LENGTH = 500;

const DEFAULT_CONTROL: ControlState = {
  launchState: "standby",
  masterMode: "normal",
  maintenanceMessage: "",
  updatedAt: null,
  updatedBy: null,
};

/**
 * ControlPlane: launch state and operator master mode.
 * The Durable Object is the source of truth; KV is a display copy only.
 */
export class ControlPlaneCore {
  private state: ControlState | null = null;
  private readonly now: () => number;

  constructor(
    private readonly storage: DoStorageLike,
    private readonly db: D1Database,
    private readonly configKv: KVNamespace | null,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  private async load(): Promise<ControlState> {
    if (!this.state) {
      const stored = await this.storage.get<Partial<ControlState>>(STORAGE_KEY);
      this.state = { ...DEFAULT_CONTROL, ...(stored ?? {}) };
    }
    return this.state;
  }

  async getControl(): Promise<ControlState> {
    return { ...(await this.load()) };
  }

  async setLaunchState(input: {
    launchState: LaunchState;
    actor: string;
    message?: string | null;
  }): Promise<ControlState> {
    if (!LAUNCH_STATES.includes(input.launchState)) {
      throw new CiError(
        "invalid_request",
        'launchState must be "standby", "live", or "maintenance".',
        { param: "launchState" },
      );
    }
    const actor = requireActor(input.actor);
    const message = typeof input.message === "string" ? input.message.trim() : "";
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw new CiError(
        "invalid_request",
        `maintenance message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`,
        { param: "message" },
      );
    }
    const current = await this.load();
    const next: ControlState = {
      ...current,
      launchState: input.launchState,
      maintenanceMessage: input.launchState === "maintenance" ? message : "",
      updatedAt: this.now(),
      updatedBy: actor,
    };
    return this.commit(next, "control.launch", {
      launch_state: next.launchState,
      maintenance_message: next.maintenanceMessage,
    });
  }

  async setMasterMode(input: {
    masterMode: MasterMode;
    actor: string;
  }): Promise<ControlState> {
    if (!MASTER_MODES.includes(input.masterMode)) {
      throw new CiError(
        "invalid_request",
        'masterMode must be "normal", "force_native1api_only", or "force_cometapi_only".',
        { param: "masterMode" },
      );
    }
    const actor = requireActor(input.actor);
    const current = await this.load();
    const next: ControlState = {
      ...current,
      masterMode: input.masterMode,
      updatedAt: this.now(),
      updatedBy: actor,
    };
    return this.commit(next, "control.master_mode", {
      master_mode: next.masterMode,
    });
  }

  private async commit(
    next: ControlState,
    action: string,
    detail: Record<string, unknown>,
  ): Promise<ControlState> {
    this.state = next;
    await this.storage.put(STORAGE_KEY, next);
    await this.db
      .prepare(
        "INSERT INTO audit_log (id, ts, actor, action, target, detail) VALUES (?, ?, ?, ?, 'control', ?)",
      )
      .bind(
        newId("aud"),
        next.updatedAt ?? this.now(),
        next.updatedBy ?? "unknown",
        action,
        JSON.stringify(detail),
      )
      .run();
    await this.writeDisplay(next);
    return { ...next };
  }

  private async writeDisplay(state: ControlState): Promise<void> {
    if (!this.configKv) return;
    const display: ControlDisplay = {
      launch_state: state.launchState,
      master_mode: state.masterMode,
      maintenance_message: state.maintenanceMessage,
      updated_at: state.updatedAt,
    };
    try {
      await this.configKv.put(CONTROL_KV_KEY, JSON.stringify(display));
    } catch {
      // KV is for display only. Enforcement always reads the Durable Object.
    }
  }
}

function requireActor(actor: unknown): string {
  if (typeof actor !== "string" || actor.trim().length === 0) {
    throw new CiError("invalid_request", "actor is required.", { param: "actor" });
  }
  return actor.trim().slice(0, 100);
}
