import { expect, it } from "vitest";
import type { Scan } from "../diff/index.ts";
import { blockersIn } from "./dev-diff.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";

it("rolls back the renames a scan runs, so the diff can run them again", async () => {
  const tx = emptyDatabase();
  const rename = 'alter type "app"."mood" rename to "mood_old";';
  const scans: Scan[] = [
    { walk: "rename", sql: rename },
    { walk: "drop", object: { type: "type", names: [`"app"."mood_old"`], args: [] } },
  ];

  await expect(blockersIn(tx, [], scans)).resolves.toStrictEqual([]);

  expect(tx.executed).toStrictEqual([
    "savepoint smonn_db_scan",
    rename,
    "rollback to savepoint smonn_db_scan",
    "release savepoint smonn_db_scan",
  ]);
});
