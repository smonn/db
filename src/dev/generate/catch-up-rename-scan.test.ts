import { describe, expect, it } from "vitest";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { UnmodeledBlockerError } from "../../runtime/internal/index.ts";
import { generate } from "./generate.ts";
import { generateOptions } from "./generate-options.test-helper.ts";
import { memoryFileSystem } from "./memory-file-system.test-helper.ts";
import { useGenerateDatabase } from "./test-database.test-helper.ts";

const db = useGenerateDatabase();

const lines = defineDatabase({
  public: { lines: defineTable((c) => ({ price: c.integer(), total: c.integer() })) },
});

const cases = [
  {
    name: "renames a table and drops its column",
    change: "table column public.items.total, which it drops",
    target: defineDatabase({
      public: {
        items: defineTable(
          (c) => ({ price: c.integer() }),
          () => ({ renamedFrom: "lines" }),
        ),
      },
    }),
    select: "select * from public.items",
    kept: [{ price: 1 }],
  },
  {
    name: "renames and retypes a column",
    change: "table column public.lines.sum, which it retypes",
    target: defineDatabase({
      public: {
        lines: defineTable((c) => ({
          price: c.integer(),
          sum: c.bigint().renamedFrom("total"),
        })),
      },
    }),
    select: "select * from public.lines",
    kept: [{ price: 1, sum: 2n }],
  },
];

describe.each(cases)("a Dev diff that $name", ({ change, target, select, kept }) => {
  it("catches up and keeps the data when nothing blocks it", async () => {
    const fileSystem = memoryFileSystem();
    await generate(generateOptions(db, fileSystem, lines));
    await db.driver.execute("insert into public.lines values (1, 2)");

    const { devDatabase } = await generate(generateOptions(db, fileSystem, target));

    expect(devDatabase.kind).toBe("diffed");
    expect((await db.driver.query(select)).rows).toStrictEqual(kept);
  });

  it("names the view that blocks it", async () => {
    const fileSystem = memoryFileSystem();
    await generate(generateOptions(db, fileSystem, lines));
    await db.driver.execute("create view public.totals as select total from public.lines");

    const result = generate(generateOptions(db, fileSystem, target));

    // The cause is what `--json` reports as `unmodeled_blocker`.
    await expect(result).rejects.toHaveProperty("cause", expect.any(UnmodeledBlockerError));
    await expect(result).rejects.toThrow(`${change}:\n    view public.totals`);
  });
});
