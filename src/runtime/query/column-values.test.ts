import { describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { from, insert, update, type Client, type ColumnRef, type Predicate } from "./index.ts";
import { cases, checkTypes, type Case } from "./column-cases.test-helper.ts";
import { tables, useColumnFixture, type SampleTable } from "./column-fixture.test-helper.ts";

const clients = useColumnFixture(useTestDatabase());

let nextId = 0;

async function writesFor(client: Client, writes: SampleTable, { low, high }: Case) {
  const id = ++nextId;
  const added = insert(writes)
    .valuesMany([
      { id, a: high },
      { id: ++nextId, a: low },
    ])
    .returning((r) => ({ v: r.a }));
  expect(await client.all(added)).toStrictEqual([{ v: high }, { v: low }]);
  const changed = update(writes)
    .set({ a: low })
    .where((r) => r.id.eq(id))
    .returning((r) => ({ v: r.a }));
  expect(await client.one(changed)).toStrictEqual({ v: low });
  const upsert = insert(writes)
    .values({ id })
    .onConflict((r) => [r.id])
    .doUpdate(() => ({ a: high }))
    .returning((r) => ({ v: r.a }));
  expect(await client.one(upsert)).toStrictEqual({ v: high });
}

type MatchRef = ColumnRef<unknown> &
  Partial<Pick<ColumnRef<unknown, "text">, "in" | "notIn" | "like" | "ilike">> &
  Partial<Pick<ColumnRef<unknown[], "text[]">, "includes">>;

function predicates({ low, high, group, element }: Case) {
  const tests: [string, (ref: MatchRef) => Predicate | undefined, number][] = [
    ["eq", (r) => r.eq(low), 2],
    ["lt", (r) => r.lt(high), 2],
    ["isNull", (r) => r.isNull(), 3],
  ];
  if (element === undefined) {
    tests.push(["in", (r) => r.in?.([low]), 2], ["notIn", (r) => r.notIn?.([low]), 1]);
  } else {
    tests.push(["includes", (r) => r.includes?.(element), 1]);
  }
  if (group === "text") {
    tests.push(["like", (r) => r.like?.("a%"), 2], ["ilike", (r) => r.ilike?.("B%"), 1]);
  }
  return tests;
}

async function readsFor(client: Client, samples: SampleTable, kind: Case) {
  const rows = await client.all(
    from(samples)
      .orderBy((r) => r.a.asc())
      .select((r) => ({ id: r.id, v: r.a })),
  );
  expect(rows).toStrictEqual([
    { id: 2, v: kind.low },
    { id: 1, v: kind.high },
    { id: 3, v: null },
  ]);
  await Promise.all(
    predicates(kind).map(async ([use, match, id]) => {
      const selected = from(samples)
        .where((r) => {
          const predicate = match(r.a);
          if (predicate === undefined) throw new Error(`${kind.key} lacks ${use}`);
          return predicate;
        })
        .pick("id");
      expect({ [use]: await client.all(selected) }).toStrictEqual({ [use]: [{ id }] });
    }),
  );
}

describe.each(clients)("$mode", ({ client }) => {
  it.each(cases)("writes and reads $key", async (kind) => {
    expect.assertions(4 + predicates(kind).length);
    const { samples, writes } = tables(kind, kind);
    await writesFor(client, writes, kind);
    await readsFor(client, samples, kind);
  });
});

it("gives each column a distinct key and checks the types of its predicates and assignments", () => {
  checkTypes();
  expect(new Set(cases.map((kind) => kind.key)).size).toBe(cases.length);
});

const pairs = cases.flatMap((left) =>
  cases
    .filter((right) => left.group === right.group)
    .map((right) => ({
      left,
      right,
      assign: left.family === right.family,
      refused: left.group.endsWith("[]") && left.type !== right.type,
    })),
);

function comparisons(samples: SampleTable) {
  return {
    equal: () =>
      from(samples)
        .where((r) => r.a.eq(r.b))
        .pick("id"),
    less: () =>
      from(samples)
        .where((r) => r.a.lt(r.b))
        .pick("id"),
    join: () =>
      from(samples)
        .innerJoin(samples, (a, b) => a.a.eq(b.b))
        .orderBy((_a, b) => b.id.asc())
        .select((a, b) => ({ id: a.id, other: b.id })),
  };
}

function assignColumn(writes: SampleTable, id: number) {
  return insert(writes)
    .values({ id })
    .onConflict((r) => [r.id])
    .doUpdate((existing) => ({ a: existing.b }))
    .returning((r) => ({ v: r.a }));
}

const refused = pairs.filter((pair) => pair.refused);
const accepted = pairs.filter((pair) => !pair.refused);
const error =
  "Postgres compares an enum, a domain over one, or an array only with the identical type";

it.each(refused)("rejects $left.key with $right.key during construction", ({ left, right }) => {
  const { samples } = tables(left, right);
  const { equal, less, join } = comparisons(samples);
  expect(join).toThrow(error);
  expect(equal).toThrow(error);
  expect(less).toThrow(error);
});

it.each(refused.filter((pair) => pair.assign))(
  "rejects assigning $right.key to $left.key",
  ({ left, right }) => {
    const { writes } = tables(left, right);
    expect(() => assignColumn(writes, 1)).toThrow(error);
  },
);

it.concurrent.each(accepted)("runs $left.key with $right.key", async ({ left, right }) => {
  const { samples } = tables(left, right);
  const { equal, less, join } = comparisons(samples);
  await Promise.all(
    clients.map(async ({ client }) => {
      expect(await client.all(equal())).toStrictEqual([{ id: 1 }]);
      expect(await client.all(less())).toStrictEqual([{ id: 2 }]);
      expect(await client.all(join())).toStrictEqual([
        { id: 1, other: 1 },
        { id: 1, other: 2 },
      ]);
    }),
  );
});

it.concurrent.each(accepted.filter((pair) => pair.assign))(
  "assigns $right.key to $left.key",
  async ({ left, right }) => {
    const { writes } = tables(left, right);
    await Promise.all(
      clients.map(async ({ client }) => {
        const id = ++nextId;
        await client.run(insert(writes).values({ id, b: right.high }));
        expect(await client.one(assignColumn(writes, id))).toStrictEqual({ v: left.high });
      }),
    );
  },
);
