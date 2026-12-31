import { beforeAll } from "vitest";
import type { TestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import {
  defineDatabase,
  defineTable,
  type BaseFactories,
  type SqlClass,
  type Table,
} from "../definition/index.ts";
import { createClient, from, update, type Client, type Query } from "./index.ts";
import {
  cases,
  domains,
  hasComparison,
  mood,
  type Case,
  type Comparable,
} from "./column-cases.test-helper.ts";

type Id = ReturnType<ReturnType<BaseFactories["integer"]>["primaryKey"]>;
type Named<S extends SqlClass> = ReturnType<Case<S>["column"]["name"]>;
export type SampleTable<S extends SqlClass = SqlClass> = Table<
  { id: Id; a: Named<S>; b: Named<S> },
  "id",
  readonly ["id", false]
>;

type Pair<S extends SqlClass = SqlClass> = {
  left: Case<S>;
  right: Case<S>;
  assign: boolean;
  refused: boolean;
};

export const pairs: readonly Pair[] = cases.flatMap((left) =>
  cases
    .filter((right) => left.group === right.group)
    .map((right) => ({
      left,
      right,
      assign: left.family === right.family,
      refused: left.group.endsWith("[]") && left.type !== right.type,
    })),
);

export const comparablePairs: readonly Pair<Comparable>[] = pairs.filter(
  (pair): pair is Pair<Comparable> => hasComparison(pair.left) && hasComparison(pair.right),
);

export function expectedRightsByLeft(): Map<string, string[]> {
  const expected = new Map<string, string[]>();
  for (const members of Map.groupBy(cases, ({ group }) => group).values()) {
    const keys = members.map(({ key }) => key).toSorted();
    for (const left of members) expected.set(left.key, keys);
  }
  return expected;
}

// Expose just the two columns under test. Each has a twin so even a same-kind pair reads two columns.
export function tables<S extends SqlClass>(
  left: Case<S>,
  right: Case<S>,
): { samples: SampleTable<S>; writes: SampleTable<S> } {
  const table = () =>
    defineTable((c) => ({
      id: c.integer().primaryKey(),
      a: left.column.name(left.key),
      b: right.column.name(`other_${right.key}`),
    }));
  return defineDatabase({ public: { mood, ...domains, samples: table(), writes: table() } }).public;
}

type SampleRow = { id: number; v: unknown };

export function selectSamples(kind: Case): {
  statement: Query<SampleRow>;
  rows: SampleRow[];
} {
  const one = { id: 1, v: kind.high };
  const two = { id: 2, v: kind.low };
  const three = { id: 3, v: null };
  const four = { id: 4, v: kind.high };
  if (hasComparison(kind)) {
    return {
      statement: from(tables(kind, kind).samples)
        .orderBy((r) => [r.a.asc(), r.id.asc()])
        .select((r) => ({ id: r.id, v: r.a })),
      rows: [two, one, four, three],
    };
  }
  return {
    statement: from(tables(kind, kind).samples)
      .orderBy((r) => r.id.asc())
      .select((r) => ({ id: r.id, v: r.a })),
    rows: [one, two, three, four],
  };
}

const columns = cases.flatMap(({ key, type }) => [`"${key}" ${type}`, `"other_${key}" ${type}`]);
const ddl = [
  "create type public.mood as enum ('sad', 'a,b')",
  ...Object.entries(domains).map(
    ([name, { base }]) =>
      `create domain public."${name}" as ${base.enumType === undefined ? base.sqlType : "public.mood"}`,
  ),
  ...["samples", "writes"].map(
    (name) => `create table public.${name} (id integer primary key, ${columns.join(", ")})`,
  ),
  "insert into public.samples (id) values (1), (2), (3), (4)",
].join("; ");

export function useColumnFixture(database: TestDatabase): { mode: string; client: Client }[] {
  const stale = database.ownPool({ max: 1 });
  const loaded = database.ownPool({ max: 1 });
  const infer = database.ownPool({ max: 1, infer: true });

  beforeAll(async () => {
    // postgres.js loads the types on its first unknown parameter. Keep one pool on the old catalog.
    await database.driver.execute("create type public.met as enum ('a')");
    await stale.query("select $1::public.met", ["a"]);
    await database.driver.execute(ddl);
    await Promise.all(
      [loaded, infer].map((driver) => driver.query("select $1::public.d_enum", ["sad"])),
    );
    const seed = createClient(database.driver);
    await Promise.all(
      cases.map(async (kind) => {
        const { samples } = tables(kind, kind);
        await seed.run(
          update(samples)
            .set({ a: kind.high, b: kind.high })
            .where((r) => r.id.eq(1)),
        );
        await seed.run(
          update(samples)
            .set({ a: kind.low, b: kind.high })
            .where((r) => r.id.eq(2)),
        );
        await seed.run(
          update(samples)
            .set({ a: kind.high, b: kind.low })
            .where((r) => r.id.eq(4)),
        );
      }),
    );
  });

  return [
    { mode: "before domains", client: createClient(stale) },
    { mode: "after domains", client: createClient(loaded) },
    { mode: "infer", client: createClient(infer) },
  ];
}
