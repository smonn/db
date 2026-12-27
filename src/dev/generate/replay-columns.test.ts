import { expect, it, vi } from "vitest";
import type { DriverRow } from "../../runtime/ports/index.ts";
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

async function captured(candidate: DriverRow, columns: DriverRow[]) {
  const dev = emptyDatabase();
  const shadow = emptyDatabase();
  const devQuery = vi.spyOn(dev, "query").mockResolvedValueOnce({
    rows: [{ ddl: true, builtin_text: true, clear_current: true, ...candidate }],
    count: 1,
  });
  const shadowQuery = vi.spyOn(shadow, "query").mockResolvedValueOnce({
    rows: columns,
    count: columns.length,
  });
  const protection = await protectedColumns(dev, shadow, "smonn_db");
  if (protection === undefined) throw new Error("expected a protection from the candidate");
  return { devQuery, shadowQuery, shadow, protection };
}

function column(publicPath: boolean): DriverRow {
  return { original, blocker, attrelid: null, attnum: null, public_path: publicPath };
}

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
