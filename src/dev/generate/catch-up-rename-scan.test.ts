import { describe, expect, it } from "vitest";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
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
  },
];

describe.each(cases)("a Dev diff that $name", ({ change, target }) => {
  it("applies when nothing blocks it", async () => {
    const fileSystem = memoryFileSystem();
    await generate(generateOptions(db, fileSystem, lines));

    const { devDatabase } = await generate(generateOptions(db, fileSystem, target));

    expect(devDatabase.kind).toBe("diffed");
  });

  it("names the blocker under the new name", async () => {
    const fileSystem = memoryFileSystem();
    await generate(generateOptions(db, fileSystem, lines));
    await db.driver.execute("create view public.totals as select total from public.lines");

    const result = generate(generateOptions(db, fileSystem, target));

    await expect(result).rejects.toThrow(`${change}:\n    view public.totals`);
  });
});
