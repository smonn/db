import { describe, expect, it } from "vitest";
import {
  catalogBuilder,
  type Catalog,
  type CatalogBuilder,
  type Fact,
  type Key,
} from "../catalog/index.ts";
import { diff } from "./diff.ts";
import { asideName, enumSwaps } from "./enum-swap.ts";
import type { Catalogs, Swap } from "./steps.ts";
import { TYPE_STEPS } from "./type-steps.ts";

type EnumFact = Extract<Fact, { readonly kind: "enum" }>;

const isEnum = (fact: Fact): fact is EnumFact => fact.kind === "enum";

function enumNamed(catalog: Catalog, name: string): EnumFact {
  return [...catalog.values()].filter((fact) => isEnum(fact)).find((fact) => fact.name === name)!;
}

const FROM = ["a", "b", "c"];
const TO = ["c", "b", "a"];

/** Each of `enums` (schema, name) holding `labels`, with its schema. */
function enumsWith(enums: readonly [string, string][], labels: readonly string[]): Catalog {
  const builder: CatalogBuilder = catalogBuilder();
  for (const schema of new Set(enums.map(([inSchema]) => inSchema))) builder.schema(schema);
  for (const [schema, name] of enums) builder.enumType(schema, name, { labels });
  return builder.build();
}

const asides = (enums: readonly [string, string][]): string[] =>
  [...enumSwaps({ from: enumsWith(enums, FROM), to: enumsWith(enums, TO) }).values()].map(
    (swap) => swap.aside,
  );

describe("the aside of each enum swap", () => {
  it("gives two names that shorten to one aside different ones in a schema", () => {
    const base = "m".repeat(60);

    expect(
      asides([
        ["public", `${base}x`],
        ["public", `${base}y`],
      ]),
    ).toStrictEqual([`${"m".repeat(59)}_old`, `${"m".repeat(58)}_old1`]);
  });

  it("lets two schemas each use the same aside", () => {
    expect(
      asides([
        ["one", "mood"],
        ["two", "mood"],
      ]),
    ).toStrictEqual(["mood_old", "mood_old"]);
  });
});

/** The swap of `public.mood` from `a, b, c` to `c, b, a`. */
function moodSwap(): { swap: Swap; catalogs: Catalogs } {
  const catalogs = {
    from: enumsWith([["public", "mood"]], FROM),
    to: enumsWith([["public", "mood"]], TO),
  };
  return { swap: [...enumSwaps(catalogs).values()][0]!, catalogs };
}

describe("asideName", () => {
  it("avoids a name its own schema holds, but not one another schema holds", () => {
    const builder = catalogBuilder();
    builder.schema("one");
    builder.schema("two");
    builder.enumType("one", "mood", { labels: FROM });
    builder.table("one", "mood_old");
    builder.enumType("two", "feeling", { labels: FROM });
    builder.table("one", "feeling_old");
    const catalog = builder.build();

    expect(asideName(enumNamed(catalog, "mood"), [catalog], [])).toBe("mood_old1");
    expect(asideName(enumNamed(catalog, "feeling"), [catalog], [])).toBe("feeling_old");
  });

  it("starts from _old when the catalogs lack the type's schema", () => {
    expect(asideName(moodSwap().swap.before, [catalogBuilder().build()], [])).toBe("mood_old");
  });
});

/** A catalog that counts the walks over it. Finding the enum swaps is one walk of `from`. */
class WalkedCatalog extends Map<Key, Fact> {
  walks = 0;

  override [Symbol.iterator](): MapIterator<[Key, Fact]> {
    this.walks += 1;
    return super[Symbol.iterator]();
  }
}

/**
 * `count` enums holding `labels`, each the type of a column of `public.t` that has a default and
 * that a generated column reads.
 */
function enumColumns(count: number, labels: readonly string[]): WalkedCatalog {
  const builder = catalogBuilder();
  builder.schema("public");
  builder.table("public", "t");
  for (let index = 0; index < count; index += 1) {
    builder.enumType("public", `mood${index}`, { labels });
    const type = `public.mood${index}`;
    builder.column("public", "t", `c${index}`, { type, notNull: false });
    builder.columnDefault("public", "t", `c${index}`, { expression: "'a'", volatile: false });
    builder.column("public", "t", `g${index}`, { type: "text", notNull: false });
    builder.columnGenerated("public", "t", `g${index}`, {
      expression: `(c${index})`,
      storage: "stored",
      reads: [`c${index}`],
    });
  }
  return new WalkedCatalog(builder.build());
}

/** How often one diff of `count` columns walks each catalog, with the enum labels changed to `to`. */
function walks(count: number, to: readonly string[]): number[] {
  const catalogs = [enumColumns(count, FROM), enumColumns(count, to)] as const;
  diff(...catalogs);
  return catalogs.map((catalog) => catalog.walks);
}

describe("the work of one diff", () => {
  it.each([
    ["kept", FROM],
    ["swapped", TO],
  ])("walks the catalogs no more often for more columns, with every enum %s", (_name, to) => {
    expect(walks(8, to)).toStrictEqual(walks(2, to));
  });
});

describe("the steps that rename a swapped type aside and drop it", () => {
  it("carry no hazard", () => {
    const { swap, catalogs } = moodSwap();

    expect(
      TYPE_STEPS["rename type aside"].hazards(
        { kind: "rename type aside", fact: swap.before, aside: swap.aside },
        catalogs,
      ),
    ).toStrictEqual([]);
    expect(
      TYPE_STEPS["drop type aside"].hazards(
        { kind: "drop type aside", fact: swap.before, aside: swap.aside },
        catalogs,
      ),
    ).toStrictEqual([]);
  });
});
