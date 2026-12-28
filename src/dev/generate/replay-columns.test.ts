import { afterEach, expect, it, vi } from "vitest";
import { trackingSchema } from "../../runtime/internal/index.ts";
import type { DriverRow, Session } from "../../runtime/ports/index.ts";
import { catalogBuilder } from "../catalog/index.ts";
import * as introspection from "../introspect/index.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import {
  checkpoint,
  markerBlockers,
  protectedColumns,
  type ReplayBlocker,
} from "./replay-columns.ts";

const original = "public.users.email";
const blocker = "column comment 'contact address'";
const file = { filename: "current.sql", body: "alter table public.users add column label text;" };
const tracking = trackingSchema("smonn_db");
const declared = [{ kind: "table", schema: "public", name: "people", was: "users" }] as const;

afterEach(() => vi.restoreAllMocks());

async function captured(candidate: DriverRow, columns: DriverRow[]) {
  const dev = emptyDatabase();
  const shadow: Session = {
    ...emptyDatabase(),
    transaction: () => Promise.reject(new Error("unexpected alignment")),
  };
  const devQuery = vi.spyOn(dev, "query").mockResolvedValueOnce({
    rows: [{ ddl: true, builtin_text: true, clear_current: true, ...candidate }],
    count: 1,
  });
  const shadowQuery = vi.spyOn(shadow, "query").mockResolvedValueOnce({
    rows: columns,
    count: columns.length,
  });
  const protection = await protectedColumns(dev, shadow, tracking, declared);
  if (protection === undefined) throw new Error("expected a protection from the candidate");
  return { devQuery, shadowQuery, shadow, protection };
}

function column(publicPath: boolean): DriverRow {
  return { original, blocker, attrelid: null, attnum: null, public_path: publicPath };
}

function prefixWithView(table: string) {
  const catalog = catalogBuilder();
  catalog.schema("public");
  catalog.table("public", table);
  vi.spyOn(introspection, "introspect").mockResolvedValueOnce(catalog.build());
  const dev = emptyDatabase();
  vi.spyOn(dev, "query").mockResolvedValueOnce({ rows: [{ view_rename: 0 }], count: 1 });
  return dev;
}

it("does not open a rename transaction when the prefix already has the new name", async () => {
  const dev = prefixWithView("people");
  const shadow: Session = {
    ...emptyDatabase(),
    transaction: () => Promise.reject(new Error("unexpected alignment")),
  };

  await expect(protectedColumns(dev, shadow, tracking, declared)).resolves.toMatchObject({
    columns: [],
  });
});

it("surfaces a failed rollback after comparing views at the prefix", async () => {
  const dev = prefixWithView("users");
  const failure = new Error("prefix rollback failed");
  const shadow: Session = {
    ...emptyDatabase(),
    transaction: async (fn) => {
      try {
        return await fn(shadow);
      } catch (error) {
        throw new AggregateError([error, failure], "rollback failed", { cause: error });
      }
    },
  };

  await expect(protectedColumns(dev, shadow, tracking, declared)).rejects.toMatchObject({
    errors: [expect.any(Error), failure],
  });
  expect(shadow).toMatchObject({ executed: ['alter table "public"."users" rename to "people";'] });
});

it.each([
  {
    candidate: { builtin_text: false },
    publicPath: true,
    body: "create table public.notes (label text);",
  },
  {
    candidate: {},
    publicPath: false,
    body: "create table notes (label text);",
  },
])("reports an unproven checkpoint for $body", async ({ candidate, publicPath, body }) => {
  const { protection, shadow, shadowQuery } = await captured(candidate, [column(publicPath)]);
  const blocked: ReplayBlocker[] = [];

  await checkpoint(shadow, protection, { ...file, body }, blocked);

  expect(blocked).toStrictEqual([
    {
      original,
      blocker,
      target: `table column ${original}, cannot prove it survives current.sql on Dev`,
    },
  ]);
  expect(shadowQuery).toHaveBeenCalledTimes(1);
});

it("skips Dev proof queries when the prefix owns all candidate blockers", async () => {
  const { protection, shadow, devQuery } = await captured({}, []);
  const blocked: ReplayBlocker[] = [];

  await checkpoint(shadow, protection, file, blocked);

  expect(blocked).toStrictEqual([]);
  expect(devQuery).toHaveBeenCalledTimes(1);
});

it("allows clearing Current when there is no pending migration to record", async () => {
  const { protection } = await captured({ record_migration: false }, [column(true)]);

  expect(markerBlockers(protection, undefined, false)).toStrictEqual([]);
});
