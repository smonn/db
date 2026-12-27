import { beforeAll } from "vitest";
import type { TestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import {
  defineDatabase,
  defineTable,
  type BaseFactories,
  type Table,
} from "../definition/index.ts";
import { createClient, update, type Client } from "./index.ts";
import { cases, domains, mood, type Case } from "./column-cases.test-helper.ts";

type Id = ReturnType<ReturnType<BaseFactories["integer"]>["primaryKey"]>;
type Named = ReturnType<Case["column"]["name"]>;
export type SampleTable = Table<{ id: Id; a: Named; b: Named }, "id", readonly ["id", false]>;

type Pair = { left: Case; right: Case; assign: boolean; refused: boolean };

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

export function expectedRightsByLeft(): Map<string, string[]> {
  const expected = new Map<string, string[]>();
  for (const members of Map.groupBy(cases, ({ group }) => group).values()) {
    const keys = members.map(({ key }) => key).toSorted();
    for (const left of members) expected.set(left.key, keys);
  }
  return expected;
}

// Expose just the two columns under test. Each has a twin so even a same-kind pair reads two columns.
export function tables(left: Case, right: Case): { samples: SampleTable; writes: SampleTable } {
  const table = () =>
    defineTable((c) => ({
      id: c.integer().primaryKey(),
      a: left.column.name(left.key),
      b: right.column.name(`other_${right.key}`),
    }));
  return defineDatabase({ public: { mood, ...domains, samples: table(), writes: table() } }).public;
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
