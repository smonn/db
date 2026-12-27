// PROTOTYPE, never merged. One Definition with a column of every kind the builder can produce.
import { column, type Columns } from "../../src/runtime/definition/column.ts";
import { factories } from "../../src/runtime/definition/factories.ts";
import {
  defineDatabase,
  defineDomain,
  defineEnum,
  defineTable,
  type BaseFactories,
  type Codec,
  type Domain,
  type ScalarClass,
  type SqlClass,
  type Table,
} from "../../src/runtime/definition/index.ts";
import type { ColumnRef } from "../../src/runtime/query/index.ts";

/** A value as the Row holds it, and the literal Postgres reads it from, written by hand. */
export type Sample = { readonly value: unknown; readonly sql: string };

type BaseName = keyof BaseFactories;
type FreshOf<N extends BaseName> = ReturnType<BaseFactories[N]>;

type Spec<N extends BaseName> = {
  readonly make: (c: BaseFactories) => FreshOf<N>;
  readonly sqlClass: FreshOf<N>["~types"]["sqlClass"];
  /** Ascending as Postgres sorts them, but no check relies on that. */
  readonly samples: readonly (readonly [value: FreshOf<N>["~types"]["value"], text: string])[];
};

const mood = defineEnum(["sad", "ok", 'so, "glad"'] as const);

/** A factory missing here is a compile error, and `kinds` throws for it at run time too. */
const bases: { readonly [N in BaseName]: Spec<N> } = {
  text: {
    make: (c) => c.text(),
    sqlClass: "text",
    samples: [
      ["", ""],
      ["NULL", "NULL"],
      ['a "b", {c}\\', 'a "b", {c}\\'],
      ["true", "true"],
    ],
  },
  varchar: {
    make: (c) => c.varchar(40),
    sqlClass: "text",
    samples: [
      ["", ""],
      ["it's a", "it's a"],
      [" pad ", " pad "],
    ],
  },
  smallint: {
    make: (c) => c.smallint(),
    sqlClass: "number",
    samples: [
      [-3, "-3"],
      [0, "0"],
      [7, "7"],
    ],
  },
  integer: {
    make: (c) => c.integer(),
    sqlClass: "number",
    samples: [
      [-3, "-3"],
      [0, "0"],
      [70000, "70000"],
    ],
  },
  bigint: {
    make: (c) => c.bigint(),
    sqlClass: "number",
    samples: [
      [9n, "9"],
      [10n, "10"],
      [9007199254740993n, "9007199254740993"],
    ],
  },
  numeric: {
    make: (c) => c.numeric(12, 2),
    sqlClass: "number",
    samples: [
      ["-1.50", "-1.50"],
      ["9.00", "9.00"],
      ["10.25", "10.25"],
    ],
  },
  real: {
    make: (c) => c.real(),
    sqlClass: "number",
    samples: [
      [-0.5, "-0.5"],
      [1.5, "1.5"],
      [1e10, "1e10"],
    ],
  },
  doublePrecision: {
    make: (c) => c.doublePrecision(),
    sqlClass: "number",
    samples: [
      [-0.1, "-0.1"],
      [9, "9"],
      [10.5, "10.5"],
    ],
  },
  boolean: {
    make: (c) => c.boolean(),
    sqlClass: "boolean",
    samples: [
      [false, "f"],
      [true, "t"],
    ],
  },
  uuid: {
    make: (c) => c.uuid(),
    sqlClass: "uuid",
    samples: [
      ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000001"],
      ["ffffffff-0000-4000-8000-000000000001", "ffffffff-0000-4000-8000-000000000001"],
    ],
  },
  date: {
    make: (c) => c.date(),
    sqlClass: "time",
    samples: [
      ["1999-12-31", "1999-12-31"],
      ["2024-02-29", "2024-02-29"],
    ],
  },
  timestamp: {
    make: (c) => c.timestamp(),
    sqlClass: "time",
    samples: [
      [new Date("1999-12-31T23:59:59.123Z"), "1999-12-31 23:59:59.123"],
      [new Date("2024-02-29T12:00:00Z"), "2024-02-29 12:00:00"],
    ],
  },
  timestamptz: {
    make: (c) => c.timestamptz(),
    sqlClass: "time",
    samples: [
      [new Date("1999-12-31T23:59:59.123Z"), "1999-12-31 23:59:59.123+00"],
      [new Date("2024-02-29T12:00:00Z"), "2024-02-29 12:00:00+00"],
    ],
  },
  jsonb: {
    make: (c) => c.jsonb(),
    sqlClass: "jsonb",
    samples: [
      ['a "b"', '"a \\"b\\""'],
      ["true", '"true"'],
      [42, "42"],
      [false, "false"],
      [true, "true"],
      [[1, "two", null], '[1, "two", null]'],
      [{ a: [1, { b: null }] }, '{"a": [1, {"b": null}]}'],
    ],
  },
  bytea: {
    make: (c) => c.bytea(),
    sqlClass: "bytea",
    samples: [
      [new Uint8Array([0, 255]), "\\x00ff"],
      [new Uint8Array([92, 34]), "\\x5c22"],
    ],
  },
  enum: {
    make: (c) => c.enum(mood),
    sqlClass: "enum",
    samples: [
      ["sad", "sad"],
      ["ok", "ok"],
      ['so, "glad"', 'so, "glad"'],
    ],
  },
};

const missing = Object.keys(factories).filter((name) => name !== "domain" && !(name in bases));
if (missing.length > 0) throw new Error(`No kind for ${missing.join(", ")}`);

/**
 * No factory makes a `json` column, so no typed Definition reaches this kind. `codecs.ts` handles a
 * domain over it anyway (`isJsonDomain`), so it is forged here to see what that code does.
 */
const jsonBase = column({ ...factories.text().state, sqlType: "json" });

/** Any column, its flags erased: the prototype drives the builder's untyped run time. */
type Loose = Columns[string] & { array(): Loose; codec(codec: Codec<unknown, unknown>): Loose };
const loose = (made: unknown): Loose => made as Loose;

export type Kind = {
  readonly key: string;
  readonly column: Loose;
  readonly sqlClass: SqlClass;
  /** The column's SQL type, and the same with each domain replaced by its base. */
  readonly type: string;
  readonly baseType: string;
  readonly samples: readonly Sample[];
  /** An array kind's elements, which `includes` takes; a scalar's own samples. */
  readonly elements: readonly Sample[];
  readonly elementType: string;
  readonly forged: boolean;
};

/** Wraps a value, so a Codec that is skipped or runs twice shows; it throws on NULL, which it must never see. */
const boxed: Codec<unknown, unknown> = {
  decode(base) {
    if (base === null || base === undefined || isBox(base))
      throw new Error("codec decoded twice, or NULL");
    return { box: base };
  },
  encode(value) {
    if (!isBox(value)) throw new Error("codec encoded twice, or NULL");
    return value.box;
  },
};
function isBox(value: unknown): value is { box: unknown } {
  return typeof value === "object" && value !== null && "box" in value;
}

const literal = (text: string, type: string): string => `'${text.replaceAll("'", "''")}'::${type}`;
const upper = (name: string): string => `${name[0]?.toUpperCase()}${name.slice(1)}`;
const domains: Record<string, Domain> = {};

function scalar(
  name: string,
  base: unknown,
  sqlClass: ScalarClass,
  texts: Spec<"jsonb">["samples"],
): Kind[] {
  const made = loose(base);
  const sqlType = made.state.enumType === undefined ? made.state.sqlType : `"type_lib"."mood"`;
  const domain = defineDomain(() => base as FreshOf<"text">);
  domains[`dom${upper(name)}`] = domain as Domain;
  const domainType = `"type_lib"."dom_${name.replace("doublePrecision", "double_precision")}"`;
  const of = (key: string, column: Loose, type: string): Kind => {
    const samples = texts.map(([value, text]) => ({ value, sql: literal(text, type) }));
    return {
      key,
      column,
      sqlClass,
      type,
      baseType: sqlType,
      samples,
      elements: samples,
      elementType: sqlType,
      forged: name === "json",
    };
  };
  const plain = name === "json" ? [] : [of(name, made, sqlType)];
  return [...plain, of(`dom${upper(name)}`, loose(factories.domain(domain)), domainType)];
}

function withCodec(kind: Kind): Kind {
  const samples = kind.samples.map(({ value, sql }) => ({ value: { box: value }, sql }));
  return {
    ...kind,
    key: `${kind.key}Codec`,
    column: kind.column.codec(boxed),
    samples,
    elements: samples,
  };
}

function arrayOf(kind: Kind): Kind {
  const type = `${kind.type}[]`;
  const list = (items: readonly (Sample | null)[]): Sample => ({
    value: items.map((item) => (item === null ? null : item.value)),
    sql: `array[${items.map((item) => item?.sql ?? "null").join(", ")}]::${type}`,
  });
  const [first, second] = kind.samples;
  if (first === undefined || second === undefined) throw new Error(`${kind.key} needs two samples`);
  return {
    ...kind,
    key: `${kind.key}Array`,
    column: kind.column.array(),
    sqlClass: `${kind.sqlClass as ScalarClass}[]`,
    type,
    baseType: `${kind.baseType}[]`,
    samples: [
      list([]),
      list([first]),
      list([first, null, second]),
      list(kind.samples),
      list([null]),
    ],
  };
}

const scalars = [
  ...Object.entries(bases).flatMap(([name, spec]) =>
    scalar(name, spec.make(factories), spec.sqlClass, spec.samples),
  ),
  ...scalar("json", jsonBase, "jsonb", bases.jsonb.samples),
];
// One Codec per path a value can take: bare, as JSON text, through an enum's domain, and through a
// domain whose array param needs a cast.
const codecs = scalars
  .filter(({ key }) =>
    ["integer", "timestamptz", "jsonb", "domJsonb", "domEnum", "domBytea"].includes(key),
  )
  .map(withCodec);

export const kinds: readonly Kind[] = [...scalars, ...codecs].flatMap((kind) => [
  kind,
  arrayOf(kind),
]);

/** Each kind twice, so a column can be compared with another of its kind. */
export const twin = (key: string): string => `${key}Twin`;
const columns = Object.fromEntries(
  kinds.flatMap(({ key, column: made }) => [
    [key, made],
    [twin(key), made],
  ]),
);
const table = () => defineTable((c) => ({ id: c.integer().primaryKey(), ...columns }));

const database = defineDatabase(
  { typeLib: { mood, ...domains }, public: { t: table(), u: table(), w: table() } },
  { casing: "snake_case" },
);
/** `t` and `u` hold the samples to read; `w` takes the writes. */
export const tables: { readonly [K in "t" | "u" | "w"]: Table } = database.public;

export const typesDdl: string = [
  "create schema type_lib",
  `create type "type_lib"."mood" as enum ('sad', 'ok', 'so, "glad"')`,
  ...kinds
    .filter(({ key }) => key in domains)
    .map(({ type, baseType }) => `create domain ${type} as ${baseType}`),
].join(";\n");
export const tablesDdl: string = Object.values(tables)
  .map((made) => {
    const list = kinds.flatMap(({ key, type }) =>
      [key, twin(key)].map((name) => `"${made.columnNames[name]}" ${type}`),
    );
    return `create table "public"."${made.name}" ("id" integer primary key, ${list.join(", ")})`;
  })
  .join(";\n");

export const uses = [
  "insert",
  "updateSet",
  "doUpdate",
  "doUpdateColumn",
  "eq",
  "lt",
  "eqColumn",
  "ltColumn",
  "joinOn",
  "in",
  "notIn",
  "includes",
  "like",
  "ilike",
  "isNull",
  "orderBy",
  "select",
  "returning",
] as const;
export type Use = (typeof uses)[number];

type Offers<S extends SqlClass> = {
  readonly in: "in" extends keyof ColumnRef<unknown, S> ? true : false;
  readonly includes: "includes" extends keyof ColumnRef<unknown, S> ? true : false;
  readonly like: "like" extends keyof ColumnRef<unknown, S> ? true : false;
};
const scalarOffer = { in: true, includes: false, like: false } as const;
const arrayOffer = { in: false, includes: true, like: false } as const;
/** What `ColumnRef` offers each class; the compiler checks every flag against the real type. */
const offers: { readonly [S in SqlClass]: Offers<S> } = {
  text: { in: true, includes: false, like: true },
  number: scalarOffer,
  boolean: scalarOffer,
  uuid: scalarOffer,
  time: scalarOffer,
  jsonb: scalarOffer,
  bytea: scalarOffer,
  enum: scalarOffer,
  "text[]": arrayOffer,
  "number[]": arrayOffer,
  "boolean[]": arrayOffer,
  "uuid[]": arrayOffer,
  "time[]": arrayOffer,
  "jsonb[]": arrayOffer,
  "bytea[]": arrayOffer,
  "enum[]": arrayOffer,
};

export function offered({ sqlClass }: Kind, use: Use): boolean {
  if (use === "in" || use === "notIn") return offers[sqlClass].in;
  if (use === "includes") return offers[sqlClass].includes;
  if (use === "like" || use === "ilike") return offers[sqlClass].like;
  return true;
}
