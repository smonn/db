import { expect, it } from "vitest";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { factAt } from "./catalog.ts";
import { definitionCatalog } from "./definition-catalog.ts";

it("reads an identity column outside the primary key as NOT NULL, as Postgres makes it", () => {
  const t = defineTable((c) => ({ n: c.integer().identity() }));
  const catalog = definitionCatalog(defineDatabase({ public: { t } }));

  expect(factAt(catalog, "public", "t", "n")?.payload).toStrictEqual({
    type: "integer",
    notNull: true,
  });
});

it("reads a plain column named like an Object member as not generated", () => {
  const t = defineTable((c) => ({ constructor: c.text() }));
  const catalog = definitionCatalog(defineDatabase({ public: { t } }));

  expect([...catalog.keys()]).toStrictEqual(["public", "public\0t", "public\0t\0constructor"]);
});
