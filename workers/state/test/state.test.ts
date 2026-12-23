import { describe, expect, it } from "vitest";
import { createFakeKV, createMemoryDoStorage, createTestDb } from "@ci/testing";
import { CiError } from "@ci/core";
import { ControlPlaneCore } from "../src/control";
import { WorkspaceStateCore } from "../src/workspace";

const T0 = Date.parse("2026-12-22T12:00:00Z");

async function expectCiError(fn: () => Promise<unknown>, code: string): Promise<CiError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof CiError) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error("Expected a CiError");
}

describe("ControlPlaneCore", () => {
  it("starts in standby with the normal master mode", async () => {
    const core = new ControlPlaneCore(createMemoryDoStorage().storage, createTestDb(), createFakeKV(), () => T0);
    expect(await core.getControl()).toEqual({
      launchState: "standby",
      masterMode: "normal",
      maintenanceMessage: "",
      updatedAt: null,
      updatedBy: null,
    });
  });

  it("flips launch state, writes the KV display copy and an audit row", async () => {
    const db = createTestDb();
    const kv = createFakeKV();
    const storage = createMemoryDoStorage();
    let now = T0;
    const core = new ControlPlaneCore(storage.storage, db, kv, () => now);

    const live = await core.setLaunchState({ launchState: "live", actor: "admin" });
    expect(live.launchState).toBe("live");
    expect(live.updatedAt).toBe(T0);
    expect(live.updatedBy).toBe("admin");

    const display = await kv.get<Record<string, unknown>>("control", "json");
    expect(display).toEqual({
      launch_state: "live",
      master_mode: "normal",
      maintenance_message: "",
      updated_at: T0,
    });

    now = T0 + 1000;
    const maintenance = await core.setLaunchState({
      launchState: "maintenance",
      actor: "admin",
      message: "  Back in 10 minutes  ",
    });
    expect(maintenance.maintenanceMessage).toBe("Back in 10 minutes");
    expect((await kv.get<{ maintenance_message: string }>("control", "json"))?.maintenance_message).toBe(
      "Back in 10 minutes",
    );

    // Leaving maintenance clears the message.
    const standby = await core.setLaunchState({ launchState: "standby", actor: "operator" });
    expect(standby.maintenanceMessage).toBe("");
    expect(standby.updatedBy).toBe("operator");

    const audit = await db
      .prepare("SELECT actor, action, target, detail FROM audit_log ORDER BY ts ASC")
      .bind()
      .all<{ actor: string; action: string; target: string; detail: string }>();
    expect(audit.results).toHaveLength(3);
    expect(audit.results[0]).toMatchObject({ actor: "admin", action: "control.launch", target: "control" });
    expect(JSON.parse(audit.results[1]!.detail)).toEqual({
      launch_state: "maintenance",
      maintenance_message: "Back in 10 minutes",
    });

    // State persists across a fresh instance (same DO storage).
    const reloaded = new ControlPlaneCore(storage.storage, db, kv, () => now);
    expect(await reloaded.getControl()).toMatchObject({
      launchState: "standby",
      masterMode: "normal",
      updatedBy: "operator",
    });
  });

  it("sets the master mode and validates input", async () => {
    const db = createTestDb();
    const kv = createFakeKV();
    const core = new ControlPlaneCore(createMemoryDoStorage().storage, db, kv, () => T0);

    const forced = await core.setMasterMode({ masterMode: "force_cometapi_only", actor: "admin" });
    expect(forced.masterMode).toBe("force_cometapi_only");
    expect((await kv.get<{ master_mode: string }>("control", "json"))?.master_mode).toBe(
      "force_cometapi_only",
    );
    expect(
      await db.prepare("SELECT action FROM audit_log").bind().first<string>("action"),
    ).toBe("control.master_mode");

    await expectCiError(
      () => core.setLaunchState({ launchState: "open" as never, actor: "admin" }),
      "invalid_request",
    );
    await expectCiError(
      () => core.setMasterMode({ masterMode: "force_both" as never, actor: "admin" }),
      "invalid_request",
    );
    await expectCiError(
      () => core.setLaunchState({ launchState: "live", actor: "  " }),
      "invalid_request",
    );
    await expectCiError(
      () => core.setLaunchState({ launchState: "maintenance", actor: "admin", message: "x".repeat(501) }),
      "invalid_request",
    );
    // Failed calls did not change state.
    expect(await core.getControl()).toMatchObject({ launchState: "standby", masterMode: "force_cometapi_only" });
  });

  it("still changes state when the KV display write fails", async () => {
    const failingKv = createFakeKV();
    failingKv.put = async () => {
      throw new Error("KV down");
    };
    const core = new ControlPlaneCore(createMemoryDoStorage().storage, createTestDb(), failingKv, () => T0);
    const live = await core.setLaunchState({ launchState: "live", actor: "admin" });
    expect(live.launchState).toBe("live");
  });
});

describe("WorkspaceStateCore settings and admission", () => {
  it("starts with Auto mode, 120 rpm, cache on, no caps", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    const summary = await core.getSummary({ now: T0 });
    expect(summary.settings).toEqual({
      mode: "auto",
      dailyCapUsd: null,
      monthlyCapUsd: null,
      rpmLimit: 120,
      monthlyRequestLimit: null,
      cacheEnabled: true,
      semanticCacheEnabled: false,
    });
    expect(summary.counters).toMatchObject({
      day: "2026-12-22",
      month: "2026-12",
      dayRequests: 0,
      monthRequests: 0,
    });
  });

  it("admits requests, counts them, and tracks key usage", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    const result = await core.admitRequest({ now: T0, keyId: "key_1", planMonthlyRequests: 25_000 });
    expect(result).toEqual({ allowed: true });
    await core.admitRequest({ now: T0 + 1000, keyId: "key_1", planMonthlyRequests: 25_000 });
    const summary = await core.getSummary({ now: T0 + 1000 });
    expect(summary.counters.monthRequests).toBe(2);
    expect(summary.counters.dayRequests).toBe(2);
    expect(summary.counters.minuteCount).toBe(2);
    expect(summary.keyUsage.key_1).toBe(T0 + 1000);
  });

  it("blocks at the plan request cap and honors a workspace override", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    expect((await core.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 2 })).allowed).toBe(true);
    expect((await core.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 2 })).allowed).toBe(true);
    const third = await core.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 2 });
    expect(third).toMatchObject({ allowed: false, code: "plan_limit_reached" });

    const other = new WorkspaceStateCore("ws_2", createMemoryDoStorage().storage);
    await other.setSettings({ now: T0, monthlyRequestLimit: 1 });
    expect((await other.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 25_000 })).allowed).toBe(true);
    expect(await other.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 25_000 })).toMatchObject({
      allowed: false,
      code: "plan_limit_reached",
    });
  });

  it("blocks at the daily and monthly spending caps", async () => {
    const daily = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    await daily.setSettings({ now: T0, dailyCapUsd: 0.5 });
    await daily.recordSpend({ now: T0, costUsd: 0.49 });
    expect((await daily.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 25_000 })).allowed).toBe(true);
    await daily.recordSpend({ now: T0, costUsd: 0.01 });
    expect(await daily.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 25_000 })).toMatchObject({
      allowed: false,
      code: "budget_exceeded",
    });
    // Next UTC day the daily cap resets; the monthly total stays.
    const tomorrow = Date.parse("2026-12-23T00:00:01Z");
    expect((await daily.admitRequest({ now: tomorrow, keyId: "k", planMonthlyRequests: 25_000 })).allowed).toBe(true);
    expect((await daily.getSummary({ now: tomorrow })).counters).toMatchObject({
      day: "2026-12-23",
      dayRequests: 1,
      daySpentUsd: 0,
      monthRequests: 2,
      monthSpentUsd: 0.5,
    });

    const monthly = new WorkspaceStateCore("ws_2", createMemoryDoStorage().storage);
    await monthly.setSettings({ now: T0, monthlyCapUsd: 1 });
    await monthly.recordSpend({ now: T0, costUsd: 1 });
    expect(await monthly.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 25_000 })).toMatchObject({
      allowed: false,
      code: "budget_exceeded",
      message: "Monthly spending cap reached for this workspace.",
    });
    // Next month resets both counters.
    const nextMonth = Date.parse("2027-01-01T00:00:01Z");
    expect((await monthly.admitRequest({ now: nextMonth, keyId: "k", planMonthlyRequests: 25_000 })).allowed).toBe(true);
    expect((await monthly.getSummary({ now: nextMonth })).counters).toMatchObject({
      month: "2027-01",
      monthRequests: 1,
      monthSpentUsd: 0,
      dayRequests: 1,
    });
  });

  it("enforces the per-minute limit and reports Retry-After seconds", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    await core.setSettings({ now: T0, rpmLimit: 2 });
    expect((await core.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 1000 })).allowed).toBe(true);
    expect((await core.admitRequest({ now: T0 + 1000, keyId: "k", planMonthlyRequests: 1000 })).allowed).toBe(true);
    // T0 is 12:00:00.000; at +61s we are in a new minute bucket.
    const at = T0 + 61_000;
    const allowed = await core.admitRequest({ now: at, keyId: "k", planMonthlyRequests: 1000 });
    expect(allowed).toEqual({ allowed: true });

    const blocked = new WorkspaceStateCore("ws_2", createMemoryDoStorage().storage);
    await blocked.setSettings({ now: T0, rpmLimit: 1 });
    await blocked.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 1000 });
    const denied = await blocked.admitRequest({ now: T0 + 15_000, keyId: "k", planMonthlyRequests: 1000 });
    expect(denied).toMatchObject({ allowed: false, code: "rate_limited", retryAfterSeconds: 45 });
    expect((await blocked.admitRequest({ now: T0 + 60_000, keyId: "k", planMonthlyRequests: 1000 })).allowed).toBe(true);
  });

  it("persists settings and counters across instances", async () => {
    const storage = createMemoryDoStorage();
    const first = new WorkspaceStateCore("ws_1", storage.storage);
    await first.setSettings({ now: T0, mode: "cometapi_only", dailyCapUsd: 5, rpmLimit: 30 });
    await first.admitRequest({ now: T0, keyId: "k", planMonthlyRequests: 100 });
    await first.recordSpend({ now: T0, costUsd: 0.012345 });

    const second = new WorkspaceStateCore("ws_1", storage.storage);
    const summary = await second.getSummary({ now: T0 });
    expect(summary.settings).toMatchObject({ mode: "cometapi_only", dailyCapUsd: 5, rpmLimit: 30 });
    expect(summary.counters.monthRequests).toBe(1);
    expect(summary.counters.daySpentUsd).toBe(0.012345);
    expect(summary.counters.monthSpentUsd).toBe(0.012345);
  });

  it("rejects invalid settings and keeps the previous values", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    await expectCiError(() => core.setSettings({ now: T0, mode: "both" as never }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, dailyCapUsd: -1 }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, monthlyCapUsd: Number.POSITIVE_INFINITY }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, rpmLimit: 0 }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, rpmLimit: 1.5 }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, monthlyRequestLimit: -5 }), "invalid_request");
    await expectCiError(() => core.setSettings({ now: T0, cacheEnabled: "yes" as never }), "invalid_request");
    await expectCiError(() => core.recordSpend({ now: T0, costUsd: -1 }), "invalid_request");

    // Clearing a cap works.
    const set = await core.setSettings({
      now: T0,
      dailyCapUsd: 10,
      monthlyCapUsd: 100,
      monthlyRequestLimit: 5000,
      semanticCacheEnabled: true,
    });
    expect(set).toMatchObject({
      dailyCapUsd: 10,
      monthlyCapUsd: 100,
      monthlyRequestLimit: 5000,
      semanticCacheEnabled: true,
    });
    const cleared = await core.setSettings({ now: T0, dailyCapUsd: null, monthlyRequestLimit: null });
    expect(cleared.dailyCapUsd).toBeNull();
    expect(cleared.monthlyRequestLimit).toBeNull();
    expect((await core.getSummary({ now: T0 })).settings).toMatchObject({
      dailyCapUsd: null,
      monthlyCapUsd: 100,
      monthlyRequestLimit: null,
    });
  });
});

describe("WorkspaceStateCore cooldowns", () => {
  it("grows cooldowns per consecutive failure, honors reset hints, and resets on success", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);

    const first = await core.noteFailure({ now: T0, provider: "native1api", cool: true });
    expect(first).toMatchObject({ failures: 1, cooldownUntil: T0 + 15_000, cooling: true });
    expect((await core.getCooldowns({ now: T0 + 14_999 })).native1api.cooling).toBe(true);
    expect((await core.getCooldowns({ now: T0 + 15_000 })).native1api.cooling).toBe(false);

    const second = await core.noteFailure({ now: T0 + 20_000, provider: "native1api", cool: true });
    expect(second).toMatchObject({ failures: 2, cooldownUntil: T0 + 50_000 });

    const hinted = await core.noteFailure({
      now: T0 + 60_000,
      provider: "native1api",
      cool: true,
      retryAfterSeconds: 600,
    });
    expect(hinted).toMatchObject({ failures: 3, cooldownUntil: T0 + 660_000 });

    const cleared = await core.noteSuccess({ now: T0 + 70_000, provider: "native1api" });
    expect(cleared).toMatchObject({ failures: 0, cooldownUntil: null, cooling: false });

    // Cooldowns are per provider.
    const comet = await core.getCooldowns({ now: T0 + 70_000 });
    expect(comet.cometapi).toMatchObject({ failures: 0, cooldownUntil: null, cooling: false });
  });

  it("does not cool the provider for key and balance errors", async () => {
    const core = new WorkspaceStateCore("ws_1", createMemoryDoStorage().storage);
    const result = await core.noteFailure({ now: T0, provider: "cometapi", cool: false });
    expect(result).toMatchObject({ failures: 0, cooldownUntil: null, cooling: false });
    expect((await core.getCooldowns({ now: T0 })).cometapi.cooling).toBe(false);
  });
});

describe("WorkspaceStateCore free-model budget", () => {
  it("allows 15 free requests per minute, then blocks with a retry hint until the next minute", async () => {
    const core = new WorkspaceStateCore("ws_free", createMemoryDoStorage().storage, () => T0);
    for (let i = 0; i < 15; i++) {
      expect(await core.admitFreeRequest({ now: T0 + i })).toEqual({ allowed: true });
    }
    const blocked = await core.admitFreeRequest({ now: T0 + 20 });
    expect(blocked.allowed).toBe(false);
    if (blocked.allowed) throw new Error("expected blocked");
    expect(blocked.reason).toBe("rpm");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(await core.admitFreeRequest({ now: T0 + 60_000 })).toEqual({ allowed: true });
  });

  it("pauses free after an upstream 429 without touching provider cooldowns", async () => {
    const core = new WorkspaceStateCore("ws_free", createMemoryDoStorage().storage, () => T0);
    await core.admitFreeRequest({ now: T0 });
    await core.noteFreeRateLimit({ now: T0, retryAfterSeconds: 30 });
    const blocked = await core.admitFreeRequest({ now: T0 + 1_000 });
    expect(blocked).toMatchObject({ allowed: false, reason: "cooldown", retryAfterSeconds: 29 });
    expect(await core.admitFreeRequest({ now: T0 + 31_000 })).toEqual({ allowed: true });
    expect((await core.getCooldowns({ now: T0 + 31_000 })).native1api.cooling).toBe(false);
  });
});
