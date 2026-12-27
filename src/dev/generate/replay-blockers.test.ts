import { expect, it, vi } from "vitest";
import { DEFAULT_TRACKING_SCHEMA, trackingSchema } from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import { refuseReplayBlockers, type ReplayBlockersTarget } from "./replay-blockers.ts";

function replayTarget(tx = emptyDatabase()): ReplayBlockersTarget {
  const driver: Driver = {
    ...tx,
    transaction: (fn) => fn(tx),
    session: () => Promise.reject(new Error("unexpected session")),
  };
  return {
    driver,
    connect: vi.fn<ReplayBlockersTarget["connect"]>(() =>
      Promise.reject(new Error("unexpected connection")),
    ),
    shadowOptions: {},
    replayBlockers: [],
    shadow: new Map(),
    declared: [],
    tracking: trackingSchema(DEFAULT_TRACKING_SCHEMA),
  };
}

it("creates no Shadow when nothing on the Dev database blocks its own diff", async () => {
  const tx = emptyDatabase();
  const target = replayTarget(tx);

  await refuseReplayBlockers(target, []);

  expect(target.connect).not.toHaveBeenCalled();
  expect(tx.executed.filter((script) => script.includes("database"))).toStrictEqual([]);
});

it("surfaces an endpoint scan rollback error when replay already has a blocker", async () => {
  const failure = new Error("scan rollback failed");
  const tx = emptyDatabase();
  const execute = vi
    .spyOn(tx, "execute")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(failure);
  await expect(
    refuseReplayBlockers(
      {
        ...replayTarget(tx),
        replayBlockers: [
          {
            original: "public.users.email",
            target: "table column public.users.email, which replay replaces",
            blocker: "column comment",
          },
        ],
      },
      [],
    ),
  ).rejects.toBe(failure);
  expect(execute).toHaveBeenLastCalledWith("rollback to savepoint smonn_db_scan");
});
