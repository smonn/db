import { expect, it } from "vitest";
import { catalogBuilder } from "./catalog.ts";

it("refuses an enum, domain, or domain check whose parent it hasn't added, naming it", () => {
  const builder = catalogBuilder();
  const code = { base: "text", default: null, defaultVolatile: false, notNull: false };
  expect(() => {
    builder.enumType("app", "mood", { labels: ["a"] });
  }).toThrow(`schema "app" isn't in the catalog`);
  expect(() => {
    builder.domain("app", "code", code);
  }).toThrow(`schema "app" isn't in the catalog`);
  builder.schema("app");
  expect(() => {
    builder.domainCheck("app", "code", "short", { expression: "length(VALUE) < 9" });
  }).toThrow(`domain "app"."code" isn't in the catalog`);
});

it("refuses an index whose key or included column it hasn't added, naming it", () => {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.table("public", "users");
  builder.column("public", "users", "id", { type: "integer", notNull: true });
  const add = (column: string, include: string[]) => () => {
    builder.index("public", "users", "i", {
      unique: false,
      method: "btree",
      keys: [{ column, descending: false, nullsFirst: false }],
      include,
      where: undefined,
      nullsNotDistinct: false,
      reads: [column, ...include],
    });
  };
  expect(add("gone", [])).toThrow(`column "public"."users"."gone" isn't in the catalog`);
  expect(add("id", ["lost"])).toThrow(`column "public"."users"."lost" isn't in the catalog`);
});
