import { expect, it, vi } from "vitest";
import { UnmodeledBlockerError } from "../../runtime/errors/index.ts";
import {
  DEFAULT_TRACKING_SCHEMA,
  parseMigration,
  trackingSchema,
  writeMigration,
} from "../../runtime/internal/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { replayInShadow } from "./replay-in-shadow.ts";

function database() {
  const query = vi.fn<Driver["query"]>().mockResolvedValue({ rows: [], count: 0 });
  const execute = vi.fn<Driver["execute"]>().mockResolvedValue(undefined);
  const driver: Driver = {
    query,
    execute,
    transaction: (fn) => fn(driver),
    session: (fn) => fn(driver),
  };
  return { ...driver, query, execute };
}

const tracking = trackingSchema(DEFAULT_TRACKING_SCHEMA);

it("names the committed file when a dependency blocks its Shadow replay", async () => {
  const shadow = database();
  const filename = "000001-drop-email.sql";
  const migration = parseMigration(
    await writeMigration(filename, undefined, "alter table public.users drop column email;"),
  );
  const failure = Object.assign(
    new Error("cannot drop column email because other objects depend on it"),
    {
      code: "2BP01",
      detail: "view public.contacts depends on column email",
    },
  );
  shadow.query.mockResolvedValueOnce({ rows: [{ locked: true }], count: 1 });
  shadow.execute.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);

  const replay = replayInShadow(shadow, database(), tracking, {
    chain: [migration],
    prefix: 1,
    declared: [],
  });

  await expect(replay).rejects.toThrow(UnmodeledBlockerError);
  await expect(replay).rejects.toThrow(`${filename} rolled back.`);
  await expect(replay).rejects.toHaveProperty("cause", failure);
  expect(shadow.execute).toHaveBeenLastCalledWith(migration.body);
});

it("captures before replay at prefix zero and checks column slots only for nonempty Current", async () => {
  const shadow = database();
  const dev = database();
  const original = "public.users.email";
  const blocker = "column comment 'contact address'";
  dev.query.mockResolvedValueOnce({
    rows: [{ clear_current: true, record_current: true }],
    count: 1,
  });
  shadow.query
    .mockResolvedValueOnce({ rows: [{ locked: true }], count: 1 })
    .mockResolvedValueOnce({ rows: [{ original, blocker, attrelid: 42, attnum: 1 }], count: 1 });

  const checkCurrent = await replayInShadow(shadow, dev, tracking, {
    chain: [],
    prefix: 0,
    declared: [],
  });

  await expect(checkCurrent("")).resolves.toStrictEqual([]);
  expect(shadow.query).toHaveBeenCalledTimes(2);
  await expect(checkCurrent("alter table public.users drop column email;")).resolves.toStrictEqual([
    { original, blocker, target: `table column ${original}, dropped in current.sql` },
  ]);
});
