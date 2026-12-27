import { expect, it } from "vitest";
import { DEFAULT_TRACKING_SCHEMA, trackingSchema } from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import { refuseReplayBlockers } from "./replay-blockers.ts";

it("creates no Shadow when nothing on the Dev database blocks its own diff", async () => {
  const tx = emptyDatabase();
  const driver: Driver = {
    ...tx,
    transaction: (fn) => fn(tx),
    session: () => Promise.reject(new Error("unexpected session")),
  };
  const opened: string[] = [];

  await refuseReplayBlockers(
    {
      driver,
      connect: (database) => {
        opened.push(database);
        return Promise.reject(new Error("unexpected connection"));
      },
      shadowOptions: {},
      replayBlockers: undefined,
      shadow: new Map(),
      declared: [],
      tracking: trackingSchema(DEFAULT_TRACKING_SCHEMA),
    },
    [],
  );

  expect(opened).toStrictEqual([]);
  expect(tx.executed.filter((script) => script.includes("database"))).toStrictEqual([]);
});
