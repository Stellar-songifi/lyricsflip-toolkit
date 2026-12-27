import { PvpSettlementOptions } from "../options";
import { WagerReconcilerService } from "./wager-reconciler.service";

jest.mock("../wager/wager.service", () => ({ WagerService: class {} }));

describe("WagerReconcilerService metrics", () => {
  const observations = jest.fn();
  const exhausted = jest.fn();
  const options: PvpSettlementOptions = {
    mode: "mock",
    authenticate: () => null,
    observability: {
      onReconcileSweep: observations,
      onReconcileExhausted: exhausted,
    },
  };

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [true, "success"],
    [false, "skipped"],
  ] as const)("records %s lock acquisition as %s", async (locked, outcome) => {
    const runner = {
      connect: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([{ locked }])
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
      isReleased: false,
    };
    const dataSource = { createQueryRunner: jest.fn(() => runner) };
    const wagers = {
      findNeedingAttention: jest.fn().mockResolvedValue([]),
      countNeedingAttention: jest.fn().mockResolvedValue(0),
    };
    const reconciler = new WagerReconcilerService(
      wagers as never,
      dataSource as never,
      options,
    );

    await reconciler.sweep();

    expect(observations).toHaveBeenCalledWith({
      outcome,
      durationSeconds: expect.any(Number),
      backlog: 0,
      selected: 0,
      attempted: 0,
      failed: 0,
      deferred: 0,
      completed: 0,
    });
  });

  it("records a failed sweep without throwing from the background worker", async () => {
    const runner = {
      connect: jest.fn().mockRejectedValue(new Error("database unavailable")),
      query: jest.fn(),
      release: jest.fn(),
      isReleased: false,
    };
    const reconciler = new WagerReconcilerService(
      {} as never,
      { createQueryRunner: () => runner } as never,
      options,
    );

    await expect(reconciler.sweep()).resolves.toBeUndefined();
    expect(observations).toHaveBeenCalledWith({
      outcome: "failed",
      durationSeconds: expect.any(Number),
      backlog: 0,
      selected: 0,
      attempted: 0,
      failed: 0,
      deferred: 0,
      completed: 0,
    });
  });

  it("reports a wager that exhausted its reconciliation attempts exactly once", async () => {
    const runner = {
      connect: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
      isReleased: false,
    };
    const wagers = {
      countNeedingAttention: jest.fn().mockResolvedValue(1),
      findNeedingAttention: jest
        .fn()
        .mockResolvedValue([{ id: "wager-1", status: "settling" }]),
      reconcile: jest.fn().mockResolvedValue({
        id: "wager-1",
        status: "failed",
        failureCategory: "retries_exhausted",
        failureAttempts: 8,
        failureReason: "Settlement did not land after 8 attempts",
      }),
    };
    const reconciler = new WagerReconcilerService(
      wagers as never,
      { createQueryRunner: () => runner } as never,
      options,
    );

    await reconciler.sweep();

    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(exhausted).toHaveBeenCalledWith({
      wagerId: "wager-1",
      attempts: 8,
      failureCategory: "retries_exhausted",
      failureReason: "Settlement did not land after 8 attempts",
    });
  });

  it("fires exhaustion once even when the human message changes", async () => {
    const runner = {
      connect: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
      isReleased: false,
    };
    const wagers = {
      countNeedingAttention: jest.fn().mockResolvedValue(1),
      findNeedingAttention: jest
        .fn()
        .mockResolvedValue([{ id: "wager-1", status: "settling" }]),
      reconcile: jest.fn().mockResolvedValue({
        id: "wager-1",
        status: "failed",
        failureCategory: "retries_exhausted",
        failureAttempts: 8,
        failureReason: "Gave up after repeated settlement failures",
      }),
    };
    const reconciler = new WagerReconcilerService(
      wagers as never,
      { createQueryRunner: () => runner } as never,
      options,
    );

    await reconciler.sweep();

    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(exhausted).toHaveBeenCalledWith({
      wagerId: "wager-1",
      attempts: 8,
      failureCategory: "retries_exhausted",
      failureReason: "Gave up after repeated settlement failures",
    });
  });

  it("does not increment exhaustion for an unrelated failed wager", async () => {
    const runner = {
      connect: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
      isReleased: false,
    };
    const wagers = {
      countNeedingAttention: jest.fn().mockResolvedValue(1),
      findNeedingAttention: jest
        .fn()
        .mockResolvedValue([{ id: "wager-2", status: "settling" }]),
      reconcile: jest.fn().mockResolvedValue({
        id: "wager-2",
        status: "failed",
        failureCategory: "insufficient_funds",
        failureAttempts: 1,
        failureReason: "Settlement did not land after 8 attempts",
      }),
    };
    const reconciler = new WagerReconcilerService(
      wagers as never,
      { createQueryRunner: () => runner } as never,
      options,
    );

    await reconciler.sweep();

    expect(exhausted).not.toHaveBeenCalled();
  });

  it("reports attempted, failed, deferred and completed counts for a partial sweep", async () => {
    const runner = {
      connect: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
      isReleased: false,
    };
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `wager-${i + 1}`,
      status: "settling",
    }));
    const clock = jest.spyOn(Date, "now").mockReturnValue(0);
    const reconcile = jest
      .fn()
      .mockResolvedValueOnce({ id: "wager-1", status: "settled" })
      .mockResolvedValueOnce({ id: "wager-2", status: "settled" })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ id: "wager-4", status: "settled" })
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(1000);
        throw new Error("boom");
      });
    const wagers = {
      countNeedingAttention: jest.fn().mockResolvedValue(12),
      findNeedingAttention: jest.fn().mockResolvedValue(rows),
      reconcile,
    };
    const reconciler = new WagerReconcilerService(
      wagers as never,
      { createQueryRunner: () => runner } as never,
      { ...options, reconcile: { concurrency: 1, timeBudgetSeconds: 1 } },
    );

    await reconciler.sweep();

    expect(observations).toHaveBeenCalledWith({
      outcome: "success",
      durationSeconds: expect.any(Number),
      backlog: 12,
      selected: rows.length,
      attempted: 5,
      failed: 2,
      deferred: 5,
      completed: 3,
    });
  });
});
