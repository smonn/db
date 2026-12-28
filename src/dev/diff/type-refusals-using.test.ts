import { describe, expect, it } from "vitest";
import { catalogBuilder, type Catalog } from "../catalog/index.ts";
import { diff } from "./diff.ts";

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

describe("the diff's refusal of a retype with USING", () => {
  it("refuses a stored generated column retyped from text to an enum, naming it", () => {
    const from = withCode({ type: "text", storage: "stored" });
    const to = withCode({ type: "public.mood", storage: "stored" });

    expect(diff(from, to).refusals).toStrictEqual([
      {
        reason: `Generate can't retype the stored generated column "public"."users"."code" from text to public.mood: Postgres can't retype a generated column with USING, which a retype to an enum needs`,
        byHand:
          "write this one by hand, dropping the column and adding it again with its new type, or drop it in an earlier migration.",
      },
    ]);
  });

  it.each<[string, Code, Code]>([
    ["a plain column", { type: "text" }, { type: "public.mood" }],
    [
      "a retype that needs no USING",
      { type: "text", storage: "stored" },
      { type: "character varying(9)", storage: "stored" },
    ],
  ])("leaves %s", (_name, before, after) => {
    expect(diff(withCode(before), withCode(after)).refusals).toStrictEqual([]);
  });

  it("leaves a column the Definition makes plain, which loses its expression first", () => {
    const from = withCode({ type: "text", storage: "stored" });

    const { sql, refusals } = diff(from, withCode({ type: "public.mood" }));

    expect(refusals).toStrictEqual([]);
    expect(sql).toMatch(/"code" drop expression;[\s\S]*"code" type public\.mood using /u);
  });

  it.each<[string, Code, Code]>([
    [
      "a column the Definition makes generated",
      { type: "text" },
      { type: "public.mood", storage: "stored" },
    ],
    [
      "a column that reads a column the migration retypes",
      { type: "text", storage: "stored" },
      { type: "public.mood", storage: "stored", label: "public.mood" },
    ],
  ])("leaves %s, which the diff rebuilds", (_name, before, after) => {
    const { sql, refusals } = diff(withCode(before), withCode(after));

    expect(refusals).toStrictEqual([]);
    expect(sql).toContain(`alter table "public"."users" drop column "code";`);
    expect(sql).toContain(
      `alter table "public"."users" add column "code" public.mood generated always as (label) stored;`,
    );
  });
});
