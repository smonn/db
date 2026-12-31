import { expectTypeOf } from "vitest";
import type { ColumnRef, OnConflict, Orderable } from "./index.ts";
import {
  defineDomain,
  defineEnum,
  defineTable,
  type BaseFactories,
  type Enum,
  type Columns,
  type Domain,
  type ScalarClass,
  type SqlClass,
} from "../definition/index.ts";

export const mood: Enum<readonly ["sad", "a,b"]> = defineEnum(["sad", "a,b"]);

type Values = {
  text: string;
  number: number;
  bigint: bigint;
  numeric: string;
  boolean: boolean;
  uuid: string;
  date: string;
  time: Date;
  jsonb: boolean | number[];
  bytea: Uint8Array;
  enum: (typeof mood.labels)[number];
};

// Each SQL class shares the same two ordered values so different types can match in a join.
const samples: { [K in keyof Values]: readonly [Values[K], Values[K]] } = {
  text: ["alpha", "beta"],
  number: [1, 2],
  bigint: [1n, 2n],
  numeric: ["1.00", "2.00"],
  boolean: [false, true],
  uuid: ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
  date: ["2024-02-28", "2024-02-29"],
  time: [new Date("2024-02-28T00:00:00Z"), new Date("2024-02-29T00:00:00Z")],
  jsonb: [false, [1, 2]],
  bytea: [new Uint8Array([0, 255]), new Uint8Array([92, 34])],
  enum: mood.labels,
};

type Base = keyof BaseFactories;
type Flags<K extends Base> = ReturnType<BaseFactories[K]>["~types"];
type Family<K extends Base> = {
  [F in keyof Values]: Values[F] extends Flags<K>["value"] ? F : never;
}[keyof Values];

type Spec<K extends Base> = {
  make: (c: BaseFactories) => ReturnType<BaseFactories[K]>;
  group: Flags<K>["sqlClass"];
  family: Family<K>;
};

const bases = {
  text: { make: (c) => c.text(), group: "text", family: "text" },
  varchar: { make: (c) => c.varchar(20), group: "text", family: "text" },
  smallint: { make: (c) => c.smallint(), group: "number", family: "number" },
  integer: { make: (c) => c.integer(), group: "number", family: "number" },
  bigint: { make: (c) => c.bigint(), group: "number", family: "bigint" },
  numeric: { make: (c) => c.numeric(6, 2), group: "number", family: "numeric" },
  real: { make: (c) => c.real(), group: "number", family: "number" },
  doublePrecision: { make: (c) => c.doublePrecision(), group: "number", family: "number" },
  boolean: { make: (c) => c.boolean(), group: "boolean", family: "boolean" },
  uuid: { make: (c) => c.uuid(), group: "uuid", family: "uuid" },
  date: { make: (c) => c.date(), group: "time", family: "date" },
  timestamp: { make: (c) => c.timestamp(), group: "time", family: "time" },
  timestamptz: { make: (c) => c.timestamptz(), group: "time", family: "time" },
  json: { make: (c) => c.json<Values["jsonb"]>(), group: "json", family: "jsonb" },
  jsonb: { make: (c) => c.jsonb<Values["jsonb"]>(), group: "jsonb", family: "jsonb" },
  bytea: { make: (c) => c.bytea(), group: "bytea", family: "bytea" },
  enum: { make: (c) => c.enum(mood), group: "enum", family: "enum" },
} satisfies { [K in Base]: Spec<K> };

type Named<S extends SqlClass> = Columns[string] & {
  readonly "~types": { readonly sqlClass: S; readonly identityMode: undefined };
};

type Sample = Values[keyof Values] | { box: Values[keyof Values] };
type Value = Sample | (Sample | null)[];

export type Case<S extends SqlClass = SqlClass> = {
  readonly key: string;
  readonly group: S;
  readonly family: string;
  readonly type: string;
  readonly low: Value;
  readonly high: Value;
  readonly element?: Sample;
  readonly column: { name(key: string): Named<S> };
};

export type Comparable = Exclude<SqlClass, "json" | "json[]">;

export function hasComparison(kind: Case): kind is Case<Comparable> {
  return kind.group !== "json" && kind.group !== "json[]";
}

export const domains: Record<string, Domain> = {};

type Factory = {
  make: Parameters<typeof defineDomain<unknown, ScalarClass>>[0];
  group: ScalarClass;
  family: keyof Values;
};

function variants([name, { make, group, family }]: [string, Factory]): Case[] {
  const domain = defineDomain(make);
  const domainName = `d_${name}`;
  domains[domainName] = domain;
  const { columns } = defineTable((c) => ({ plain: make(c), domain: c.domain(domain) }));
  const type = domain.base.enumType === undefined ? domain.base.sqlType : "public.mood";
  const [low, high] = samples[family];
  return Object.entries(columns).flatMap(([form, base]) => {
    const sqlType = form === "plain" ? type : `public."${domainName}"`;
    return [false, true].flatMap((coded): Case[] => {
      const key = `${name}_${form}${coded ? "_codec" : ""}`;
      const column = coded
        ? base.codec({ decode: (box) => ({ box }), encode: (value: { box: unknown }) => value.box })
        : base;
      const scalar = {
        key,
        column,
        group,
        family: coded ? `box_${family}` : family,
        type: sqlType,
        low: coded ? { box: low } : low,
        high: coded ? { box: high } : high,
      };
      return [
        scalar,
        {
          ...scalar,
          key: `${key}_array`,
          column: column.array(),
          group: `${group}[]`,
          type: `${scalar.type}[]`,
          low: [],
          high: [scalar.low, null, scalar.high],
          element: scalar.low,
        },
      ];
    });
  });
}

export const cases: readonly Case[] = Object.entries(bases).flatMap((entry) => variants(entry));

type BaseTypes = {
  [K in keyof typeof bases]: {
    group: (typeof bases)[K]["group"];
    family: (typeof bases)[K]["family"];
    value: ReturnType<(typeof bases)[K]["make"]>["~types"]["value"];
  };
}[keyof typeof bases];

type Forms<S extends SqlClass, F extends string, V> =
  | { group: S; family: F; value: V | null }
  | { group: `${S}[]`; family: F; value: (V | null)[] | null };

type Shapes<B extends BaseTypes> = B extends BaseTypes
  ? | Forms<B["group"], B["family"], B["value"]>
    | Forms<B["group"], `box_${B["family"]}`, { box: B["value"] }>
  : never;

type Shape = Shapes<BaseTypes>;
type Ref<T extends Shape> = ColumnRef<T["value"], T["group"]>;
type Update<T extends Shape> = OnConflict<{ v: T["value"] }, { v: T["group"] }, never>["doUpdate"];

type Offered<L extends Shape, R extends Shape> = {
  compare: Ref<L> extends { eq(operand: infer O): unknown }
    ? Ref<R> extends O
      ? true
      : false
    : false;
  less: Ref<L> extends { lt(operand: infer O): unknown }
    ? Ref<R> extends O
      ? true
      : false
    : false;
  assign: Update<L> extends (set: () => { v: Ref<R> }) => unknown ? true : false;
};

type Expected<L extends Shape, R extends Shape> = {
  compare: L["group"] extends Comparable & R["group"] ? true : false;
  less: L["group"] extends Comparable & R["group"] ? true : false;
  assign: L extends Pick<R, "group" | "family"> ? true : false;
};

// Domains share their base's ref type. Distribute over both sides so a single wrong pair survives.
type Mismatch<L extends Shape, R extends Shape> = L extends Shape
  ? R extends Shape
    ? Offered<L, R> extends Expected<L, R>
      ? never
      : [L, R]
    : never
  : never;

type CompareAndSort = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "asc" | "desc";
type Methods = CompareAndSort | "like" | "ilike" | "includes" | "in" | "notIn";
type Matches<S extends SqlClass> = S extends "json" | "json[]"
  ? never
  : S extends "text"
    ? CompareAndSort | "like" | "ilike" | "in" | "notIn"
    : S extends ScalarClass
      ? CompareAndSort | "in" | "notIn"
      : CompareAndSort | "includes";

export function checkTypes(): void {
  expectTypeOf<Mismatch<Shape, Shape>>().toEqualTypeOf<never>();
  expectTypeOf<{ [S in SqlClass]: Extract<keyof ColumnRef<unknown, S>, Methods> }>().toEqualTypeOf<{
    [S in SqlClass]: Matches<S>;
  }>();
  expectTypeOf<ColumnRef<unknown, "json">>().not.toExtend<Orderable>();
  expectTypeOf<ColumnRef<unknown[], "json[]">>().not.toExtend<Orderable>();
}
