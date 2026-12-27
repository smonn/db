// PROTOTYPE, never merged. A scratch database, and one function that runs a cell on it.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import postgres, { type Sql } from "postgres";
import {
  postgresJsConnection,
  postgresJsDriver,
  postgresJsTypes,
} from "../../src/adapters/postgres-js/index.ts";
import type { Driver } from "../../src/runtime/ports/index.ts";
import {
  kinds,
  offered,
  tables,
  tablesDdl,
  twin,
  typesDdl,
  type Kind,
  type Sample,
  type Use,
} from "./kinds.ts";
import type { Build, Input } from "./statements.ts";

/**
 * postgres.js writes a domain's param differently once it has loaded the domain, so each cell runs
 * on a client that loaded its types before these domains existed, on one that loaded them after,
 * and on one that also infers param types.
 */
const modes = ["stale", "loaded", "infer"] as const;
type Mode = (typeof modes)[number];

export type Bench = {
  readonly drivers: Readonly<Record<Mode, Driver>>;
  /** Raw SQL past the builder, for seeds and expected answers. */
  readonly raw: (text: string) => Promise<readonly Record<string, unknown>[]>;
};

const quoted = (key: string): string => `"${tables.t.columnNames[key]}"`;
const nullRow = 100;

function seeds(kind: Kind): string[] {
  const { samples } = kind;
  const at = (index: number): string => samples[index % samples.length]?.sql ?? "null";
  const [a, b] = [quoted(kind.key), quoted(twin(kind.key))];
  return samples.flatMap((_sample, index) => [
    `update public.t set ${a} = ${at(index)}, ${b} = ${at(index + (index % 2))} where id = ${index + 1}`,
    `update public.u set ${a} = ${at(index + 1)} where id = ${index + 1}`,
  ]);
}

export async function withBench(run: (bench: Bench) => Promise<void>): Promise<void> {
  const serverUrl = process.env["DATABASE_URL"];
  if (serverUrl === undefined)
    throw new Error("Run `node scripts/test-db.ts` from the repo root first");
  const name = `prototype_wipe_me_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(serverUrl, { max: 1 });
  await admin.unsafe(`create database ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const open = (options: { infer?: boolean } = {}): Sql =>
    postgres(url.href, {
      max: 1,
      onnotice: () => {},
      types: postgresJsTypes,
      connection: postgresJsConnection,
      ...options,
    }) as unknown as Sql;
  const stale = open();
  const plain = postgres(url.href, { max: 1 });
  const clients: Sql[] = [stale, plain as unknown as Sql];
  try {
    // Meeting an unknown type makes postgres.js load the database's types, before the domains exist.
    await stale.unsafe("create type public.met as enum ('a')").simple();
    await stale.unsafe("create table public.meets (m public.met)").simple();
    await stale.unsafe("insert into public.meets values ($1)", ["a"]);
    await plain.unsafe(`${typesDdl};\n${tablesDdl}`).simple();
    const ids = [...Array(7).keys()].map((index) => `(${index + 1})`).join(", ");
    await plain.unsafe(`insert into public.t (id) values ${ids}, (${nullRow})`).simple();
    await plain.unsafe(`insert into public.u (id) values ${ids}`).simple();
    await plain.unsafe(kinds.flatMap(seeds).join(";\n")).simple();
    const [loaded, infer] = [open(), open({ infer: true })];
    clients.push(loaded, infer);
    for (const client of [loaded, infer]) {
      await client.unsafe("select $1::type_lib.dom_enum", ["ok"]);
    }
    await run({
      drivers: {
        stale: postgresJsDriver(stale),
        loaded: postgresJsDriver(loaded),
        infer: postgresJsDriver(infer),
      },
      raw: async (text) => plain.unsafe(text),
    });
  } finally {
    await Promise.all(clients.map((client) => client.end({ timeout: 0 })));
    await admin.unsafe(`drop database ${name} with (force)`);
    await admin.end();
  }
}

type Probe = {
  readonly input: Input;
  /** Runs before the statement, for a use that needs a row to change. */
  readonly before?: string;
  /** What raw SQL on the base types answers, or the value a read must yield. */
  readonly expected: string | { readonly value: unknown };
};

const nullSample = (kind: Kind): Sample => ({ value: null, sql: `null::${kind.type}` });

/** Every operand one cell runs with. */
export function probes(kind: Kind, use: Use, writeId = 1): readonly Probe[] {
  const [a, b] = [quoted(kind.key), quoted(twin(kind.key))];
  const based = (sql: string): string => `(${sql})::${kind.baseType}`;
  const where = (predicate: string): string =>
    `select id from public.t where ${predicate} order by id`;
  const read = (predicate: string, operand?: unknown): Probe => ({
    input: { id: 0, operand },
    expected: where(predicate),
  });
  const write = (set: (sample: Sample) => string | undefined): Probe[] =>
    [...kind.samples, nullSample(kind)].map((sample) => {
      const before = set(sample);
      return {
        input: { id: writeId, operand: sample.value },
        ...(before === undefined ? {} : { before }),
        // By text, since a domain over an enum has no equality of its own.
        expected: `select id from public.w where id = ${writeId} and ${a}::text is not distinct from (${sample.sql})::text`,
      };
    });
  const lists = kind.samples.map((_sample, index) => kind.samples.slice(index)).concat([[]]);
  const listSql = (list: readonly Sample[]): string =>
    `array[${list.map(({ sql }) => based(sql)).join(", ")}]::${kind.baseType}[]`;
  const values = kind.samples.map((sample, index) => ({
    input: { id: index + 1 },
    expected: { value: sample.value },
  }));
  switch (use) {
    case "insert":
      return write(() => undefined);
    case "updateSet":
    case "doUpdate":
      // The row starts with a value, so writing NULL has something to change.
      return write(
        () => `insert into public.w (id, ${a}) values (${writeId}, ${kind.samples[1]?.sql})`,
      );
    case "doUpdateColumn":
      return write(({ sql }) => `insert into public.w (id, ${b}) values (${writeId}, ${sql})`);
    case "eq":
      return kind.samples.map(({ value, sql }) => read(`${based(a)} = ${based(sql)}`, value));
    case "lt":
      return kind.samples.map(({ value, sql }) => read(`${based(a)} < ${based(sql)}`, value));
    case "eqColumn":
      return [read(`${based(a)} = ${based(b)}`)];
    case "ltColumn":
      return [read(`${based(a)} < ${based(b)}`)];
    case "joinOn":
      return [
        {
          input: { id: 0 },
          expected: `select t.id, u.id as other from public.t join public.u on ${based(`t.${a}`)} = ${based(`u.${a}`)} order by t.id, u.id`,
        },
      ];
    case "in":
      return lists.map((list) =>
        read(
          `${based(a)} = any(${listSql(list)})`,
          list.map(({ value }) => value),
        ),
      );
    case "notIn":
      return lists.map((list) =>
        read(
          `${based(a)} <> all(${listSql(list)})`,
          list.map(({ value }) => value),
        ),
      );
    case "includes":
      return kind.elements.map(({ value, sql }) =>
        read(`(${sql})::${kind.elementType} = any(${based(a)})`, value),
      );
    case "like":
    case "ilike":
      return ["%a%", "%TRUE%", "", "%\\\\"].map((pattern) =>
        read(`${based(a)} ${use} '${pattern}'`, pattern),
      );
    case "isNull":
      return [read(`${a} is null`)];
    case "orderBy":
      return [{ input: { id: 0 }, expected: `select id from public.t order by ${based(a)}, id` }];
    case "select":
    case "returning":
      return [...values, { input: { id: nullRow }, expected: { value: null } }];
  }
}

export type Cell =
  | { readonly status: "not offered" }
  | {
      readonly status: "ok" | "refused by Postgres" | "refused by the builder" | "wrong value";
      readonly text: string;
      readonly params: readonly unknown[];
      readonly runs: number;
      readonly failures: readonly string[];
      /** Postgres refuses the same thing written by hand on the base type. */
      readonly inherent: boolean;
    };

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
const rowsOf = (rows: readonly unknown[]): unknown[] => rows.map((row) => ({ ...(row as object) }));

export async function runCell(bench: Bench, build: Build, kind: Kind, use: Use): Promise<Cell> {
  if (!offered(kind, use)) return { status: "not offered" };
  const all = probes(kind, use);
  const shown = { text: "", params: [] as readonly unknown[] };
  const failures: string[] = [];
  let [status, runs, inherent]: [
    "ok" | "refused by Postgres" | "refused by the builder" | "wrong value",
    number,
    boolean,
  ] = ["ok", 0, false];
  const fail = (as: typeof status, why: string): void => {
    if (status === "ok") status = as;
    failures.push(why);
  };
  for (const mode of modes) {
    for (const { input, before, expected } of all) {
      runs += 1;
      await bench.raw("delete from public.w");
      if (before !== undefined) await bench.raw(before);
      let statement;
      try {
        const built = build(kind, use, input);
        statement = { ...built.toSql(), decode: built.decode };
      } catch (error) {
        fail("refused by the builder", `${mode}: ${message(error)}`);
        continue;
      }
      if (shown.text === "")
        Object.assign(shown, { text: statement.text, params: statement.params });
      let rows;
      try {
        ({ rows } = await bench.drivers[mode].query(statement.text, statement.params));
      } catch (error) {
        fail("refused by Postgres", `${mode}: ${message(error)}`);
        if (typeof expected === "string") {
          inherent = await bench.raw(expected).then(
            () => false,
            () => true,
          );
        }
        continue;
      }
      if (typeof expected === "string") {
        const answer = rowsOf(await bench.raw(expected));
        const writes = before !== undefined || use === "insert";
        const right = writes ? answer.length === 1 : isDeepStrictEqual(rowsOf(rows), answer);
        if (!right) {
          fail(
            "wrong value",
            `${mode}: ${show(input.operand)} gave ${show(rowsOf(rows))}, not ${show(answer)}`,
          );
        }
      } else {
        try {
          const got = rows[0]?.["v"];
          const value =
            got === null || statement.decode === undefined ? got : statement.decode(got);
          if (!isDeepStrictEqual(value, expected.value)) {
            fail("wrong value", `${mode}: read ${show(value)}, not ${show(expected.value)}`);
          }
        } catch (error) {
          fail("wrong value", `${mode}: ${message(error)}`);
        }
      }
    }
  }
  return { status, ...shown, runs, failures, inherent };
}

export function show(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return `${item}n`;
      return item instanceof Uint8Array ? `bytes(${[...item].join(" ")})` : item;
    }) ?? "undefined"
  );
}
