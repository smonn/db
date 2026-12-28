import { expect, it } from "vitest";
import type { Scan } from "../diff/index.ts";
import { blockersIn } from "./dev-diff.ts";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";

it("runs the declared renames before a swap's aside, and rolls both back", async () => {
  const tx = emptyDatabase();
  const declared = { kind: "enum", schema: "app", name: "mood", was: "feeling" } as const;
  const aside = 'alter type "app"."mood" rename to "mood_old";';
  const scans: Scan[] = [
    { walk: "rename", sql: aside },
    { walk: "drop", object: { type: "type", names: [`"app"."mood_old"`], args: [] } },
  ];

  await expect(blockersIn(tx, [declared], scans)).resolves.toStrictEqual([]);

  expect(tx.executed).toStrictEqual([
    "savepoint smonn_db_scan",
    `alter type "app"."feeling" rename to "mood";${aside}`,
    "rollback to savepoint smonn_db_scan",
    "release savepoint smonn_db_scan",
  ]);
});
