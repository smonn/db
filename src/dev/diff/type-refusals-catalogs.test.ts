import { describe, expect, it } from "vitest";
import { catalogBuilder, type Catalog, type CatalogBuilder } from "../catalog/index.ts";
import { diff } from "./diff.ts";
import { relabeled } from "./enums.test-helper.ts";
import type { Refusal } from "./type-refusals.ts";

const DOMAIN = { base: "text", default: null, defaultVolatile: false, notNull: false };

/** `public.mood` (a, b, c), and a table `users` with a column of it, then whatever `more` adds. */
function world(more: (builder: CatalogBuilder) => void): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.enumType("public", "mood", { labels: ["a", "b", "c"] });
  builder.table("public", "users");
  builder.column("public", "users", "mood", { type: "public.mood", notNull: false });
  more(builder);
  return builder.build();
}

function refusalsOf(from: Catalog, to: Catalog): readonly Refusal[] {
  return diff(from, to).refusals;
}

function swap(more: (builder: CatalogBuilder) => void): [Catalog, Catalog] {
  const from = world(more);
  return [from, relabeled(from, ["c", "b", "a"])];
}

/** A column `feeling` of the enum, stored and generated from a constant. */
function storedFeeling(builder: CatalogBuilder): void {
  builder.column("public", "users", "feeling", { type: "public.mood", notNull: false });
  builder.columnGenerated("public", "users", "feeling", {
    expression: "'a'::public.mood",
    storage: "stored",
    reads: [],
  });
}

const UNDER_DOMAIN: Refusal = {
  reason: `Generate can't remove or reorder a label of the enum "public"."mood" while a domain depends on it: "public"."code". Postgres can't move a domain to a new type, so the swap couldn't drop the old one`,
  byHand:
    "write this one by hand, dropping each domain before the swap and creating it again after, or drop the domains in an earlier migration.",
};

const UNDER_COLUMN: Refusal = {
  reason: `Generate can't remove or reorder a label of the enum "public"."mood" while a stored generated column has its type: "public"."users"."feeling". Postgres can't retype a generated column with USING, which the swap needs`,
  byHand:
    "write this one by hand, dropping each column before the swap and adding it again after, or drop the columns in an earlier migration.",
};

function withTable(): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.table("public", "x");
  return builder.build();
}

function withDomain(): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.domain("public", "x", DOMAIN);
  return builder.build();
}

describe("the diff's refusals beside an enum swap", () => {
  it("leaves a virtual generated column of the enum, which computes on read", () => {
    const [from, to] = swap((builder) => {
      builder.column("public", "users", "feeling", { type: "public.mood", notNull: false });
      builder.columnGenerated("public", "users", "feeling", {
        expression: "mood",
        storage: "virtual",
        reads: ["mood"],
      });
    });

    expect(refusalsOf(from, to)).toStrictEqual([]);
  });

  it("refuses a stored generated column of the enum", () => {
    expect(refusalsOf(...swap(storedFeeling))).toStrictEqual([UNDER_COLUMN]);
  });

  it("leaves a stored generated column that reads a column the swap retypes, which the diff rebuilds", () => {
    const [from, to] = swap((builder) => {
      builder.column("public", "users", "feeling", { type: "public.mood", notNull: false });
      builder.columnGenerated("public", "users", "feeling", {
        expression: "mood",
        storage: "stored",
        reads: ["mood"],
      });
    });

    const { sql, refusals } = diff(from, to);

    expect(refusals).toStrictEqual([]);
    expect(sql).toContain(`alter table "public"."users" drop column "feeling";`);
    expect(sql).toContain(
      `alter table "public"."users" add column "feeling" public.mood generated always as (mood) stored;`,
    );
  });

  it("leaves a domain over another type that stays", () => {
    const [from, to] = swap((builder) => {
      builder.domain("public", "code", DOMAIN);
    });

    expect(refusalsOf(from, to)).toStrictEqual([]);
  });

  it("refuses a domain over the enum that stays", () => {
    const [from, to] = swap((builder) => {
      builder.domain("public", "code", { ...DOMAIN, base: "public.mood" });
    });

    expect(refusalsOf(from, to)).toStrictEqual([UNDER_DOMAIN]);
  });
});

describe("the diff's refusals of a name that changes kind", () => {
  it("leaves a table that a domain replaces, and a domain that a table replaces", () => {
    expect(refusalsOf(withTable(), withDomain())).toStrictEqual([]);
    expect(refusalsOf(withDomain(), withTable())).toStrictEqual([]);
  });

  it.each([
    ["enum", "domain", "a domain"],
    ["domain", "enum", "an enum"],
  ] as const)("refuses the %s that becomes the %s of its name", (was, now, article) => {
    expect(refusalsOf(kindOf(was), kindOf(now))).toStrictEqual([
      {
        reason: `Generate can't replace the ${was} "public"."x" with ${article} of the same name in one migration: each column of the type keeps the name, so it would need a retype through text that generate writes only for an enum whose labels change`,
        byHand: `remove the ${was} from the Definition and commit that migration, then add the ${now}.`,
      },
    ]);
  });
});

function kindOf(kind: "enum" | "domain"): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  if (kind === "enum") builder.enumType("public", "x", { labels: ["a"] });
  else builder.domain("public", "x", DOMAIN);
  return builder.build();
}

function domainOver(base: string): Catalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.domain("public", "x", { ...DOMAIN, base });
  return builder.build();
}

const NEW_BASE: Refusal = {
  reason: `Generate can't change the base type of the domain "public"."x" from text to integer: Postgres has no ALTER DOMAIN for it`,
  byHand:
    "write this one by hand, retyping each column off the domain, dropping it, and creating it again over the new base, or give the new domain another name.",
};

describe("the diff's refusal of a domain's new base type", () => {
  it("names the domain, both bases, and the migration to write by hand", () => {
    expect(refusalsOf(domainOver("text"), domainOver("integer"))).toStrictEqual([NEW_BASE]);
  });
});

describe("the diff's refusals together", () => {
  // Generate throws the first, so the order decides which message the user reads.
  it("lists a type's own change, then a domain on a swapped enum, then a column of it", () => {
    const from = world((builder) => {
      storedFeeling(builder);
      builder.domain("public", "code", { ...DOMAIN, base: "public.mood" });
      builder.domain("public", "x", DOMAIN);
    });
    const to = world((builder) => {
      storedFeeling(builder);
      builder.domain("public", "code", { ...DOMAIN, base: "public.mood" });
      builder.domain("public", "x", { ...DOMAIN, base: "integer" });
    });

    expect(refusalsOf(from, relabeled(to, ["c", "b", "a"]))).toStrictEqual([
      NEW_BASE,
      UNDER_DOMAIN,
      UNDER_COLUMN,
    ]);
  });
});
