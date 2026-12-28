import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_TRACKING_SCHEMA,
  trackingSchema,
  UnmodeledBlockerError,
} from "../../runtime/internal/index.ts";
import * as migrator from "../../runtime/migrator/index.ts";
import type { Driver } from "../../runtime/ports/index.ts";
import { catalogBuilder, type Rename } from "../catalog/index.ts";
import { diff } from "../diff/index.ts";
import * as shadows from "../shadow/index.ts";
import * as devDiff from "./dev-diff.ts";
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

afterEach(() => vi.restoreAllMocks());

const replayBlocker = {
  original: "public.users.email",
  target: "table column public.users.email, which replay replaces",
  blocker: "column comment 'contact address'",
};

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
        replayBlockers: [replayBlocker],
      },
      [],
    ),
  ).rejects.toBe(failure);
  expect(execute).toHaveBeenLastCalledWith("rollback to savepoint smonn_db_scan");
});

function renameScan() {
  const kept: Rename[] = [
    { kind: "table", schema: "public", name: "users", was: "people" },
    { kind: "column", schema: "public", table: "users", name: "email", was: "mail" },
    { kind: "enum", schema: "public", name: "status", was: "state" },
  ];
  const declared: Rename[] = [
    ...kept,
    { kind: "table", schema: "public", name: "contacts", was: "addresses" },
    { kind: "column", schema: "public", table: "users", name: "phone", was: "telephone" },
  ];
  const catalog = catalogBuilder();
  catalog.schema("public");
  catalog.table("public", "users");
  catalog.column("public", "users", "email", { type: "text", notNull: false });
  const shadow = catalog.build();
  const endpoint = vi
    .spyOn(devDiff, "diffToShadow")
    .mockResolvedValue({ renames: [], result: diff(shadow, shadow) });
  return { target: { ...replayTarget(), declared, shadow }, kept, endpoint };
}

it("passes every declared rename to the endpoint scan when replay found no blocker", async () => {
  const { target, endpoint } = renameScan();

  await refuseReplayBlockers(target, []);

  expect(endpoint).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ declared: target.declared }),
  );
});

it("omits table and column renames missing from the Shadow endpoint when replay found a blocker", async () => {
  const { target, kept, endpoint } = renameScan();

  await expect(
    refuseReplayBlockers({ ...target, replayBlockers: [replayBlocker] }, []),
  ).rejects.toThrow(UnmodeledBlockerError);

  expect(endpoint).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ declared: kept }),
  );
});

const duplicate = {
  target: "table column public.users.email, which it rebuilds",
  blocker: replayBlocker.blocker,
};

it("skips the applied Shadow when the endpoint scan only repeats a replay blocker", async () => {
  vi.spyOn(devDiff, "blockersIn").mockResolvedValue([duplicate]);
  const target = replayTarget();
  const replayBlockers = [
    replayBlocker,
    {
      original: "public.users.phone",
      target: "table column public.users.phone, which replay replaces",
      blocker: "column comment 'contact number'",
    },
  ];

  await expect(refuseReplayBlockers({ ...target, replayBlockers }, [])).rejects.toThrow(
    UnmodeledBlockerError,
  );
  expect(target.connect).not.toHaveBeenCalled();
});

it("reports additional Dev blockers after removing replay duplicates and file-owned blockers", async () => {
  const sameColumn = { ...duplicate, blocker: "view public.contacts" };
  const sameComment = {
    ...duplicate,
    target: "table column public.users.backup, which it rebuilds",
  };
  const owned = { ...duplicate, blocker: "view public.directory" };
  vi.spyOn(devDiff, "blockersIn")
    .mockResolvedValueOnce([duplicate, sameColumn, sameComment, owned])
    .mockResolvedValueOnce([owned])
    .mockResolvedValueOnce([duplicate, sameColumn, sameComment, owned]);
  const shadow = replayTarget().driver;
  vi.spyOn(shadows, "withShadowDatabases").mockImplementation((_driver, _connect, run) =>
    run({ shadow, definition: shadow }),
  );
  vi.spyOn(migrator, "migrate").mockResolvedValue({ applied: [] });

  await expect(
    refuseReplayBlockers({ ...replayTarget(), replayBlockers: [replayBlocker] }, []),
  ).rejects.toThrow(
    `  ${replayBlocker.target}:\n    ${replayBlocker.blocker}\n` +
      `  ${sameColumn.target}:\n    ${sameColumn.blocker}\n` +
      `  ${sameComment.target}:\n    ${sameComment.blocker}\nGenerate never uses CASCADE`,
  );
});
