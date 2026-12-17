import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { catalogBuilder, type Catalog, type CatalogBuilder } from "../catalog/index.ts";
import { introspect } from "../introspect/index.ts";
import { bareDiff as diff } from "./bare-sql.test-helper.ts";
import { plain } from "./indexes.test-helper.ts";

const db = useTestDatabase();

beforeEach(async () => {
  await db.driver.execute("drop schema public cascade; create schema public");
});

/** Tables `public.t` and `public.u` with integer columns `a` and `b`, then what `build` adds. */
function tables(build: (builder: CatalogBuilder) => void): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  for (const table of ["t", "u"]) {
    builder.table("public", table);
    for (const column of ["a", "b"]) {
      builder.column("public", table, column, { type: "integer", notNull: true });
    }
  }
  build(builder);
  return builder.build();
}

/** Builds `from` on Postgres, applies the diff to `to`, and introspects the result. */
async function applied(from: Catalog, to: Catalog): Promise<Catalog> {
  await db.driver.execute(diff(await introspect(db.driver), from));
  await db.driver.execute(diff(from, to));
  return introspect(db.driver);
}

describe("derived renames against Postgres", () => {
  it("drops and adds an index whose new name a dropped unique constraint holds", async () => {
    const from = tables((builder) => {
      builder.index("public", "t", "i", plain("a"));
      builder.unique("public", "t", "k", { columns: ["b"], nullsNotDistinct: false });
    });
    const to = tables((builder) => {
      builder.index("public", "t", "k", plain("a"));
    });

    expect(await applied(from, to)).toStrictEqual(to);
  });

  it("drops and adds an index whose new name another table's dropped index holds", async () => {
    const from = tables((builder) => {
      builder.index("public", "t", "i", plain("a"));
      builder.index("public", "u", "k", plain("a"));
    });
    const to = tables((builder) => {
      builder.index("public", "t", "k", plain("a"));
    });

    expect(await applied(from, to)).toStrictEqual(to);
  });

  it("drops and adds a unique whose new name a dropped foreign key on its table holds", async () => {
    const from = tables((builder) => {
      builder.unique("public", "u", "u_a_key", { columns: ["a"], nullsNotDistinct: false });
      builder.unique("public", "t", "t_a_key", { columns: ["a"], nullsNotDistinct: false });
      builder.foreignKey("public", "t", "k", {
        columns: ["b"],
        target: { schema: "public", table: "u", columns: ["a"] },
        onDelete: "no action",
        onUpdate: "no action",
        match: "simple",
        deferrable: "not deferrable",
      });
    });
    const to = tables((builder) => {
      builder.unique("public", "u", "u_a_key", { columns: ["a"], nullsNotDistinct: false });
      builder.unique("public", "t", "k", { columns: ["a"], nullsNotDistinct: false });
    });

    expect(await applied(from, to)).toStrictEqual(to);
  });
});
