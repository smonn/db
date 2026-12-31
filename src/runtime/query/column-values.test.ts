import { describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../definition/index.ts";
import { from, insert, update, type Client } from "./index.ts";
import { cases, checkTypes, type Case, type Comparable } from "./column-cases.test-helper.ts";
import {
  comparablePairs,
  expectedRightsByLeft,
  pairs,
  selectSamples,
  tables,
  useColumnFixture,
  type SampleTable,
} from "./column-fixture.test-helper.ts";
import { expectedPredicateNames, predicates } from "./column-predicates.test-helper.ts";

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

async function readsFor(client: Client, samples: SampleTable, kind: Case) {
  const { statement, rows } = selectSamples(kind);
  expect(await client.all(statement)).toStrictEqual(rows);
  await Promise.all(
    predicates(kind).map(async ([use, match, ids]) => {
      const selected = from(samples)
        .where((r) => {
          const predicate = match(r.a);
          if (predicate === undefined) throw new Error(`${kind.key} lacks ${use}`);
          return predicate;
        })
        .orderBy((r) => r.id.asc())
        .pick("id");
      expect({ [use]: await client.all(selected) }).toStrictEqual({
        [use]: ids.map((id) => ({ id })),
      });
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

it.each(cases)("registers every predicate for $key", (kind) => {
  expect(
    predicates(kind)
      .map(([use]) => use)
      .toSorted(),
  ).toStrictEqual(expectedPredicateNames(kind.group).toSorted());
});

it("gives each column a distinct key and checks the types of its predicates and assignments", () => {
  checkTypes();
  expect(new Set(cases.map((kind) => kind.key)).size).toBe(cases.length);
});

it("registers every ordered pair in each SQL class", () => {
  const actual = Map.groupBy(pairs, ({ left }) => left.key);
  const rightsByLeft = new Map(
    [...actual].map(([key, entries]) => [key, entries.map(({ right }) => right.key).toSorted()]),
  );
  expect(rightsByLeft).toStrictEqual(expectedRightsByLeft());
});

function comparisons(samples: SampleTable<Comparable>) {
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
        .orderBy((a, b) => [a.id.asc(), b.id.asc()])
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

it.each(comparablePairs.filter((pair) => pair.refused))(
  "rejects $left.key with $right.key during construction",
  ({ left, right }) => {
    const { samples } = tables(left, right);
    const { equal, less, join } = comparisons(samples);
    expect(join).toThrow(error);
    expect(equal).toThrow(error);
    expect(less).toThrow(error);
  },
);

it.each(refused.filter((pair) => pair.assign))(
  "rejects assigning $right.key to $left.key",
  ({ left, right }) => {
    const { writes } = tables(left, right);
    expect(() => assignColumn(writes, 1)).toThrow(error);
  },
);

it.concurrent.each(comparablePairs.filter((pair) => !pair.refused))(
  "runs $left.key with $right.key",
  async ({ left, right }) => {
    const { samples } = tables(left, right);
    const { equal, less, join } = comparisons(samples);
    await Promise.all(
      clients.map(async ({ client }) => {
        expect(await client.all(equal())).toStrictEqual([{ id: 1 }]);
        expect(await client.all(less())).toStrictEqual([{ id: 2 }]);
        expect(await client.all(join())).toStrictEqual([
          { id: 1, other: 1 },
          { id: 1, other: 2 },
          { id: 2, other: 4 },
          { id: 4, other: 1 },
          { id: 4, other: 2 },
        ]);
      }),
    );
  },
);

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

const defaultJsonbText = () =>
  defineTable((c) => ({
    id: c.integer().primaryKey(),
    a: c.jsonb().name("jsonb_plain"),
    b: c.text().name("other_text_plain"),
  }));

describe.each(clients)("default JSONB with text ($mode)", ({ client }) => {
  const { samples, writes } = defineDatabase({
    public: { samples: defaultJsonbText(), writes: defaultJsonbText() },
  }).public;

  it.each([
    [
      "eq",
      () =>
        from(samples)
          // @ts-expect-error -- Postgres has no jsonb = text operator.
          .where((r) => r.a.eq(r.b))
          .pick("id"),
      "=",
    ],
    [
      "lt",
      () =>
        from(samples)
          // @ts-expect-error -- Postgres has no jsonb < text operator.
          .where((r) => r.a.lt(r.b))
          .pick("id"),
      "<",
    ],
    [
      "join",
      () =>
        from(samples)
          // @ts-expect-error -- A join compares the same incompatible classes.
          .innerJoin(samples, (a, b) => a.a.eq(b.b))
          .select((a) => ({ id: a.id })),
      "=",
    ],
  ] as const)("expects Postgres to reject %s", async (_operation, statement, operator) => {
    await expect(client.all(statement())).rejects.toMatchObject({
      code: "42883",
      message: `operator does not exist: jsonb ${operator} text`,
    });
  });

  it("expects Postgres to reject doUpdate", async () => {
    const id = ++nextId;
    await client.run(insert(writes).values({ id, b: "alpha" }));
    const statement = insert(writes)
      .values({ id })
      .onConflict((r) => [r.id])
      .doUpdate((r) => ({ a: r.b }));
    await expect(client.run(statement)).rejects.toMatchObject({ code: "42804" });
  });
});
