import {
  CiError,
  computeCooldownSeconds,
  isCooling,
  minuteBucket,
  nextFailureCount,
  roundUsd,
  utcDay,
  utcMonth,
  type GatewayMode,
  type ProviderId,
} from "@ci/core";
import type { DoStorageLike } from "./control";

export const DEFAULT_RPM_LIMIT = 120;
const MAX_RPM_LIMIT = 10_000;
const MAX_CAP_USD = 1_000_000;
const MAX_MONTHLY_REQUEST_LIMIT = 100_000_000;
const MAX_TRACKED_KEYS = 200;
const KEY_USAGE_RETENTION_MS = 7 * 86_400_000;

export interface WorkspaceSettings {
  mode: GatewayMode;
  dailyCapUsd: number | null;
  monthlyCapUsd: number | null;
  rpmLimit: number;
  monthlyRequestLimit: number | null;
  cacheEnabled: boolean;
  semanticCacheEnabled: boolean;
}

export interface ProviderCooldown {
  provider: ProviderId;
  failures: number;
  cooldownUntil: number | null;
  lastFailureAt: number | null;
}

export interface CooldownView extends ProviderCooldown {
  cooling: boolean;
}

export interface WorkspaceCounters {
  day: string;
  month: string;
  dayRequests: number;
  daySpentUsd: number;
  monthRequests: number;
  monthSpentUsd: number;
  minute: number;
  minuteCount: number;
}

/** Free-model usage. Free pools are shared and rate-limited per account. */
export interface FreeUsage {
  day: string;
  dayCount: number;
  minute: number;
  minuteCount: number;
  /** Set after an upstream free-model 429. Auto skips free until this time. */
  blockedUntil: number | null;
}

export type FreeAdmitResult =
  | { allowed: true }
  | { allowed: false; reason: "rpm" | "rpd" | "cooldown"; retryAfterSeconds: number | null };

/** APInex free-tier RPM per account (all keys and IPs share it). See docs/pricing/apinex.md. */
export const FREE_RPM_LIMIT = 15;
/** Lowest active-subscription free-model RPD (600 per UTC day). Paid models do not count toward RPD. */
export const FREE_RPD_LIMIT = 600;
const FREE_DEFAULT_COOLDOWN_SECONDS = 60;

export interface WorkspaceStateData {
  workspaceId: string;
  settings: WorkspaceSettings;
  counters: WorkspaceCounters;
  cooldowns: Record<ProviderId, ProviderCooldown>;
  keyUsage: Record<string, number>;
  freeUsage: FreeUsage;
  updatedAt: number | null;
}

export interface SettingsPatch {
  now: number;
  mode?: GatewayMode;
  dailyCapUsd?: number | null;
  monthlyCapUsd?: number | null;
  rpmLimit?: number;
  monthlyRequestLimit?: number | null;
  cacheEnabled?: boolean;
  semanticCacheEnabled?: boolean;
}

export interface AdmitInput {
  now: number;
  keyId: string;
  /** Plan request cap for the workspace's plan; a workspace override wins. */
  planMonthlyRequests: number;
}

export type AdmitResult =
  | { allowed: true }
  | {
      allowed: false;
      code: "plan_limit_reached" | "budget_exceeded" | "rate_limited";
      message: string;
      retryAfterSeconds: number | null;
    };

export interface WorkspaceSummary {
  workspaceId: string;
  settings: WorkspaceSettings;
  counters: WorkspaceCounters;
  cooldowns: Record<ProviderId, CooldownView>;
  keyUsage: Record<string, number>;
  updatedAt: number | null;
}

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  mode: "auto",
  dailyCapUsd: null,
  monthlyCapUsd: null,
  rpmLimit: DEFAULT_RPM_LIMIT,
  monthlyRequestLimit: null,
  cacheEnabled: true,
  semanticCacheEnabled: false,
};

const STORAGE_KEY = "workspace";
const MODES: readonly GatewayMode[] = ["auto", "native1api_only", "cometapi_only"];

function defaultCooldown(provider: ProviderId): ProviderCooldown {
  return { provider, failures: 0, cooldownUntil: null, lastFailureAt: null };
}

function emptyCounters(now: number): WorkspaceCounters {
  return {
    day: utcDay(now),
    month: utcMonth(now),
    dayRequests: 0,
    daySpentUsd: 0,
    monthRequests: 0,
    monthSpentUsd: 0,
    minute: minuteBucket(now),
    minuteCount: 0,
  };
}

function emptyFreeUsage(now: number): FreeUsage {
  return {
    day: utcDay(now),
    dayCount: 0,
    minute: minuteBucket(now),
    minuteCount: 0,
    blockedUntil: null,
  };
}

function defaultData(workspaceId: string, now: number): WorkspaceStateData {
  return {
    workspaceId,
    settings: { ...DEFAULT_SETTINGS },
    counters: emptyCounters(now),
    cooldowns: {
      native1api: defaultCooldown("native1api"),
      cometapi: defaultCooldown("cometapi"),
    },
    keyUsage: {},
    freeUsage: emptyFreeUsage(now),
    updatedAt: null,
  };
}

function assertProvider(provider: string): asserts provider is ProviderId {
  if (provider !== "native1api" && provider !== "cometapi") {
    throw new CiError("invalid_request", 'provider must be "native1api" or "cometapi".', {
      param: "provider",
    });
  }
}

function assertFiniteNumber(value: unknown, name: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CiError("invalid_request", `${name} must be a finite number.`, { param: name });
  }
}

function assertCap(value: unknown, name: string): asserts value is number | null {
  if (value === null) return;
  assertFiniteNumber(value, name);
  if (value < 0 || value > MAX_CAP_USD) {
    throw new CiError("invalid_request", `${name} must be between 0 and ${MAX_CAP_USD}.`, {
      param: name,
    });
  }
}

/**
 * WorkspaceState: per-workspace settings, spend and request counters, rate
 * limiting, and provider cooldowns. One Durable Object per workspace.
 */
export class WorkspaceStateCore {
  private data: WorkspaceStateData | null = null;
  private readonly now: () => number;

  constructor(
    private readonly workspaceId: string,
    private readonly storage: DoStorageLike,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  private async load(now: number): Promise<WorkspaceStateData> {
    if (!this.data) {
      const stored = await this.storage.get<Partial<WorkspaceStateData>>(STORAGE_KEY);
      const base = defaultData(this.workspaceId, now);
      if (stored) {
        base.settings = { ...base.settings, ...(stored.settings ?? {}) };
        base.counters = { ...base.counters, ...(stored.counters ?? {}) };
        base.cooldowns = {
          native1api: { ...base.cooldowns.native1api, ...(stored.cooldowns?.native1api ?? {}) },
          cometapi: { ...base.cooldowns.cometapi, ...(stored.cooldowns?.cometapi ?? {}) },
        };
        base.keyUsage = { ...(stored.keyUsage ?? {}) };
        base.freeUsage = { ...base.freeUsage, ...(stored.freeUsage ?? {}) };
        base.updatedAt = stored.updatedAt ?? null;
      }
      this.data = base;
    }
    return this.data;
  }

  /** Roll day, month, and minute counters forward. Returns true when anything changed. */
  private roll(data: WorkspaceStateData, now: number): boolean {
    let changed = false;
    const c = data.counters;
    const day = utcDay(now);
    const month = utcMonth(now);
    const minute = minuteBucket(now);
    if (c.day !== day) {
      c.day = day;
      c.dayRequests = 0;
      c.daySpentUsd = 0;
      changed = true;
    }
    if (c.month !== month) {
      c.month = month;
      c.monthRequests = 0;
      c.monthSpentUsd = 0;
      changed = true;
    }
    if (c.minute !== minute) {
      c.minute = minute;
      c.minuteCount = 0;
      changed = true;
    }
    return changed;
  }

  private async persist(data: WorkspaceStateData, now: number): Promise<void> {
    data.updatedAt = now;
    await this.storage.put(STORAGE_KEY, data);
  }

  /** Check plan cap, budget caps, and per-minute limit; count the request when allowed. */
  async admitRequest(input: AdmitInput): Promise<AdmitResult> {
    const now = input.now;
    const data = await this.load(now);
    const rolled = this.roll(data, now);
    const s = data.settings;
    const c = data.counters;

    const requestLimit = s.monthlyRequestLimit ?? input.planMonthlyRequests;
    if (c.monthRequests >= requestLimit) {
      if (rolled) await this.persist(data, now);
      return {
        allowed: false,
        code: "plan_limit_reached",
        message: "Monthly request limit reached for this workspace plan.",
        retryAfterSeconds: null,
      };
    }
    if (s.dailyCapUsd !== null && c.daySpentUsd >= s.dailyCapUsd) {
      if (rolled) await this.persist(data, now);
      return {
        allowed: false,
        code: "budget_exceeded",
        message: "Daily spending cap reached for this workspace.",
        retryAfterSeconds: null,
      };
    }
    if (s.monthlyCapUsd !== null && c.monthSpentUsd >= s.monthlyCapUsd) {
      if (rolled) await this.persist(data, now);
      return {
        allowed: false,
        code: "budget_exceeded",
        message: "Monthly spending cap reached for this workspace.",
        retryAfterSeconds: null,
      };
    }
    if (c.minuteCount >= s.rpmLimit) {
      if (rolled) await this.persist(data, now);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((60_000 - (now % 60_000)) / 1000),
      );
      return {
        allowed: false,
        code: "rate_limited",
        message: `Rate limit reached (${s.rpmLimit} requests per minute).`,
        retryAfterSeconds,
      };
    }

    c.monthRequests += 1;
    c.dayRequests += 1;
    c.minuteCount += 1;
    if (typeof input.keyId === "string" && input.keyId.length > 0) {
      data.keyUsage[input.keyId] = now;
      this.pruneKeyUsage(data, now);
    }
    await this.persist(data, now);
    return { allowed: true };
  }

  private pruneKeyUsage(data: WorkspaceStateData, now: number): void {
    const entries = Object.entries(data.keyUsage);
    if (entries.length <= MAX_TRACKED_KEYS) {
      for (const [key, ts] of entries) {
        if (now - ts > KEY_USAGE_RETENTION_MS) delete data.keyUsage[key];
      }
      return;
    }
    entries.sort((a, b) => b[1] - a[1]);
    data.keyUsage = Object.fromEntries(entries.slice(0, MAX_TRACKED_KEYS));
  }

  async recordSpend(input: { now: number; costUsd: number }): Promise<WorkspaceCounters> {
    assertFiniteNumber(input.costUsd, "costUsd");
    if (input.costUsd < 0) {
      throw new CiError("invalid_request", "costUsd must be zero or more.", { param: "costUsd" });
    }
    const data = await this.load(input.now);
    this.roll(data, input.now);
    const cost = roundUsd(input.costUsd);
    data.counters.daySpentUsd = roundUsd(data.counters.daySpentUsd + cost);
    data.counters.monthSpentUsd = roundUsd(data.counters.monthSpentUsd + cost);
    await this.persist(data, input.now);
    return { ...data.counters };
  }

  /**
   * Free-model budget check. Free pools are shared and have a tight RPM with a
   * higher RPD. When the budget is spent the Router skips free and uses paid.
   */
  async admitFreeRequest(input: { now: number }): Promise<FreeAdmitResult> {
    const now = input.now;
    const data = await this.load(now);
    const usage = data.freeUsage;
    let changed = false;
    const day = utcDay(now);
    const minute = minuteBucket(now);
    if (usage.day !== day) {
      usage.day = day;
      usage.dayCount = 0;
      changed = true;
    }
    if (usage.minute !== minute) {
      usage.minute = minute;
      usage.minuteCount = 0;
      changed = true;
    }
    if (usage.blockedUntil !== null && now < usage.blockedUntil) {
      if (changed) await this.persist(data, now);
      return {
        allowed: false,
        reason: "cooldown",
        retryAfterSeconds: Math.max(1, Math.ceil((usage.blockedUntil - now) / 1000)),
      };
    }
    if (usage.minuteCount >= FREE_RPM_LIMIT) {
      if (changed) await this.persist(data, now);
      return {
        allowed: false,
        reason: "rpm",
        retryAfterSeconds: Math.max(1, Math.ceil((60_000 - (now % 60_000)) / 1000)),
      };
    }
    if (usage.dayCount >= FREE_RPD_LIMIT) {
      if (changed) await this.persist(data, now);
      return { allowed: false, reason: "rpd", retryAfterSeconds: null };
    }
    usage.minuteCount += 1;
    usage.dayCount += 1;
    await this.persist(data, now);
    return { allowed: true };
  }

  /** An upstream free-model 429 pauses free candidates without cooling the paid lane. */
  async noteFreeRateLimit(input: {
    now: number;
    retryAfterSeconds?: number | null;
  }): Promise<FreeUsage> {
    const data = await this.load(input.now);
    const seconds =
      typeof input.retryAfterSeconds === "number" && input.retryAfterSeconds > 0
        ? input.retryAfterSeconds
        : FREE_DEFAULT_COOLDOWN_SECONDS;
    data.freeUsage.blockedUntil = input.now + Math.ceil(seconds) * 1000;
    await this.persist(data, input.now);
    return { ...data.freeUsage };
  }

  async noteFailure(input: {
    now: number;
    provider: ProviderId;
    cool: boolean;
    retryAfterSeconds?: number | null;
  }): Promise<CooldownView> {
    assertProvider(input.provider);
    const data = await this.load(input.now);
    const row = data.cooldowns[input.provider];
    if (input.cool) {
      row.failures = nextFailureCount(row.failures);
      const seconds = computeCooldownSeconds(row.failures, input.retryAfterSeconds ?? null);
      row.cooldownUntil = input.now + seconds * 1000;
      row.lastFailureAt = input.now;
      await this.persist(data, input.now);
    }
    return { ...row, cooling: isCooling(row.cooldownUntil, input.now) };
  }

  async noteSuccess(input: { now: number; provider: ProviderId }): Promise<CooldownView> {
    assertProvider(input.provider);
    const data = await this.load(input.now);
    const row = data.cooldowns[input.provider];
    row.failures = 0;
    row.cooldownUntil = null;
    await this.persist(data, input.now);
    return { ...row, cooling: false };
  }

  async getSummary(input: { now: number }): Promise<WorkspaceSummary> {
    const data = await this.load(input.now);
    if (this.roll(data, input.now)) await this.persist(data, input.now);
    return this.summaryOf(data, input.now);
  }

  async getCooldowns(input: { now: number }): Promise<Record<ProviderId, CooldownView>> {
    const data = await this.load(input.now);
    return {
      native1api: { ...data.cooldowns.native1api, cooling: isCooling(data.cooldowns.native1api.cooldownUntil, input.now) },
      cometapi: { ...data.cooldowns.cometapi, cooling: isCooling(data.cooldowns.cometapi.cooldownUntil, input.now) },
    };
  }

  async setSettings(patch: SettingsPatch): Promise<WorkspaceSettings> {
    if (typeof patch !== "object" || patch === null) {
      throw new CiError("invalid_request", "Settings patch must be an object.");
    }
    const data = await this.load(typeof patch.now === "number" ? patch.now : this.now());
    const next: WorkspaceSettings = { ...data.settings };

    if (patch.mode !== undefined) {
      if (!MODES.includes(patch.mode)) {
        throw new CiError(
          "invalid_request",
          'mode must be "auto", "native1api_only", or "cometapi_only".',
          { param: "mode" },
        );
      }
      next.mode = patch.mode;
    }
    if ("dailyCapUsd" in patch) {
      assertCap(patch.dailyCapUsd, "dailyCapUsd");
      next.dailyCapUsd = patch.dailyCapUsd;
    }
    if ("monthlyCapUsd" in patch) {
      assertCap(patch.monthlyCapUsd, "monthlyCapUsd");
      next.monthlyCapUsd = patch.monthlyCapUsd;
    }
    if (patch.rpmLimit !== undefined) {
      if (
        typeof patch.rpmLimit !== "number" ||
        !Number.isInteger(patch.rpmLimit) ||
        patch.rpmLimit < 1 ||
        patch.rpmLimit > MAX_RPM_LIMIT
      ) {
        throw new CiError(
          "invalid_request",
          `rpmLimit must be an integer between 1 and ${MAX_RPM_LIMIT}.`,
          { param: "rpmLimit" },
        );
      }
      next.rpmLimit = patch.rpmLimit;
    }
    if ("monthlyRequestLimit" in patch) {
      const value = patch.monthlyRequestLimit;
      if (value !== null && value !== undefined) {
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 0 ||
          value > MAX_MONTHLY_REQUEST_LIMIT
        ) {
          throw new CiError(
            "invalid_request",
            `monthlyRequestLimit must be null or an integer between 0 and ${MAX_MONTHLY_REQUEST_LIMIT}.`,
            { param: "monthlyRequestLimit" },
          );
        }
      }
      next.monthlyRequestLimit = value ?? null;
    }
    if (patch.cacheEnabled !== undefined) {
      if (typeof patch.cacheEnabled !== "boolean") {
        throw new CiError("invalid_request", "cacheEnabled must be a boolean.", {
          param: "cacheEnabled",
        });
      }
      next.cacheEnabled = patch.cacheEnabled;
    }
    if (patch.semanticCacheEnabled !== undefined) {
      if (typeof patch.semanticCacheEnabled !== "boolean") {
        throw new CiError("invalid_request", "semanticCacheEnabled must be a boolean.", {
          param: "semanticCacheEnabled",
        });
      }
      next.semanticCacheEnabled = patch.semanticCacheEnabled;
    }

    data.settings = next;
    await this.persist(data, typeof patch.now === "number" ? patch.now : this.now());
    return { ...next };
  }

  private summaryOf(data: WorkspaceStateData, now: number): WorkspaceSummary {
    return {
      workspaceId: this.workspaceId,
      settings: { ...data.settings },
      counters: { ...data.counters },
      cooldowns: {
        native1api: {
          ...data.cooldowns.native1api,
          cooling: isCooling(data.cooldowns.native1api.cooldownUntil, now),
        },
        cometapi: {
          ...data.cooldowns.cometapi,
          cooling: isCooling(data.cooldowns.cometapi.cooldownUntil, now),
        },
      },
      keyUsage: { ...data.keyUsage },
      updatedAt: data.updatedAt,
    };
  }
}
