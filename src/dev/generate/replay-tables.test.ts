import { expect, it, vi } from "vitest";
import { emptyDatabase } from "./recorded-queryable.test-helper.ts";
import { replayTable } from "./replay-tables.ts";

it("cannot prove a table with no rows in the catalog lookup", async () => {
  const dev = emptyDatabase();

  await expect(replayTable(dev, "public", "users")).resolves.toBeUndefined();
});

it.each([true, false])("preserves column identity with writable set to %s", async (writable) => {
  const dev = emptyDatabase();
  vi.spyOn(dev, "query").mockResolvedValue({
    rows: [{ attname: "email", atttypid: 25, original: "public.users.email", writable }],
    count: 1,
  });

  await expect(replayTable(dev, "public", "users")).resolves.toStrictEqual({
    columns: new Map([["email", { type: 25, original: "public.users.email" }]]),
    writable,
  });
});
