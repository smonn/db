import { describe, expect, it } from "vitest";
import { catalogBuilder, type Catalog, type CatalogBuilder, type Fact } from "../catalog/index.ts";
import { SWAP_STEPS } from "./enum-swap.ts";
import type { Plan, Swap } from "./plan.ts";
import { planOf } from "./plan-of.ts";
import { asideName } from "./type-fates.ts";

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

const swapsOf = (plan: Plan): Swap[] =>
  [...plan.types.values()].filter((fate) => fate.fate === "swapped");

const asides = (enums: readonly [string, string][]): string[] =>
  swapsOf(planOf(enumsWith(enums, FROM), enumsWith(enums, TO))).map((swap) => swap.aside);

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
function moodSwap(): { swap: Swap; plan: Plan } {
  const plan = planOf(enumsWith([["public", "mood"]], FROM), enumsWith([["public", "mood"]], TO));
  return { swap: swapsOf(plan)[0]!, plan };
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

describe("the swap steps that only rename or drop the old type", () => {
  it("carry no hazard", () => {
    const { swap, plan } = moodSwap();

    expect(
      SWAP_STEPS["rename enum aside"].hazards(
        { kind: "rename enum aside", fact: swap.before, swap },
        plan,
      ),
    ).toStrictEqual([]);
    expect(
      SWAP_STEPS["drop enum aside"].hazards(
        { kind: "drop enum aside", fact: swap.before, swap },
        plan,
      ),
    ).toStrictEqual([]);
  });
});
