import { describe, expect, it } from "vitest";
import { catalogBuilder, type Catalog } from "../catalog/index.ts";
import { bareDiff } from "./bare-sql.test-helper.ts";
import { refuseTypeChanges } from "./refusals.test-helper.ts";

/** What `expect(...).toThrow` calls, so a void call isn't an arrow function's result. */
function refusing(from: Catalog, to: Catalog): () => void {
  return () => {
    refuseTypeChanges({ from, to });
  };
}

type Code = {
  readonly type: string;
  readonly storage?: "stored" | "virtual";
  /** The type of a `label` column that `code` reads. */
  readonly label?: string;
};

/**
 * `public.mood` and a table `users` with a column `code` of `type`, generated with `storage` when
 * given from its `label`.
 */
function withCode({ type, storage, label = "text" }: Code): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.enumType("public", "mood", { labels: ["a", "b", "c"] });
  builder.table("public", "users");
  builder.column("public", "users", "label", { type: label, notNull: false });
  builder.column("public", "users", "code", { type, notNull: false });
  if (storage !== undefined) {
    builder.columnGenerated("public", "users", "code", {
      expression: "label",
      storage,
      reads: ["label"],
    });
  }
  return builder.build();
}

describe("refuseTypeChanges for a retype with USING", () => {
  it("rebuilds a stored generated column retyped from text to an enum", () => {
    const from = withCode({ type: "text", storage: "stored" });
    const to = withCode({ type: "public.mood", storage: "stored" });

    expect(refusing(from, to)).not.toThrow();
    expect(bareDiff(from, to).trim().split("\n\n")).toStrictEqual([
      `alter table "public"."users" drop column "code";`,
      `alter table "public"."users" add column "code" public.mood generated always as (label) stored;`,
    ]);
  });

  it.each<[string, Code, Code]>([
    ["a plain column", { type: "text" }, { type: "public.mood" }],
    [
      "a column the Definition makes plain, which loses its expression first",
      { type: "text", storage: "stored" },
      { type: "public.mood" },
    ],
    [
      "a column the Definition makes generated, which the diff rebuilds",
      { type: "text" },
      { type: "public.mood", storage: "stored" },
    ],
    [
      "a retype that needs no USING",
      { type: "text", storage: "stored" },
      { type: "character varying(9)", storage: "stored" },
    ],
    [
      "a column that reads a column the migration retypes, which the diff rebuilds",
      { type: "text", storage: "stored" },
      { type: "public.mood", storage: "stored", label: "public.mood" },
    ],
  ])("leaves %s", (_name, before, after) => {
    expect(refusing(withCode(before), withCode(after))).not.toThrow();
  });
});
