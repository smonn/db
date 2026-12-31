import {
  elementText,
  floatElementText,
  floatText,
  formatArrayLiteral,
  formatTimestamp,
  parseArrayLiteral,
  parseBytea,
  parseDate,
  parseTimestamp,
  type ArrayValue,
} from "../../runtime/internal/index.ts";

/** postgres.js's `PostgresType` with every field present, as postgres.js v4 makes each optional. */
type ValueType<T> = {
  readonly to: number;
  readonly from: number[];
  readonly serialize: (value: T) => unknown;
  readonly parse: (text: string) => T;
};

const bigint: ValueType<bigint> = {
  to: 20,
  from: [20],
  serialize: (value) => value.toString(),
  parse: BigInt,
};

const float: ValueType<number> = {
  to: 701,
  from: [700, 701],
  serialize: floatText,
  parse: Number,
};

const date: ValueType<string> = {
  to: 1082,
  from: [1082],
  serialize: (value) => value,
  parse: parseDate,
};

// A string passes through for Postgres to read, which is how postgresJsDriver sends a Date.
const timestamp: ValueType<Date> = {
  to: 1114,
  from: [1114],
  serialize: (value: Date | string) => (typeof value === "string" ? value : formatTimestamp(value)),
  parse: parseTimestamp,
};

// A string passes through too. A number reads as postgres.js's own timestamptz serializer reads it.
const timestamptz: ValueType<Date> = {
  to: 1184,
  from: [1184],
  serialize: (value: Date | string | number) =>
    typeof value === "string"
      ? value
      : formatTimestamp(value instanceof Date ? value : new Date(value)),
  parse: parseTimestamp,
};

const bytea: ValueType<Uint8Array> = {
  to: 17,
  from: [17],
  serialize: (value) => `\\x${Buffer.from(value).toString("hex")}`,
  parse: parseBytea,
};

type ArrayType<T> = ValueType<ArrayValue<T>>;

const arrayParamPositions = new WeakMap<readonly unknown[], number>();

export function withArrayParamPosition(
  value: readonly unknown[],
  position: number,
): readonly unknown[] {
  // A distinct array identity lets one value fill several params, even in overlapping queries.
  const param = new Proxy(value, {});
  arrayParamPositions.set(param, position);
  return param;
}

// Array text a query layer already wrote passes through; a JS array is written here, once
// Postgres has typed the param it fills. postgres.js loads only the array types a database adds, so
// these stay in place for every built-in array.
function arrayType<T>(
  oids: readonly [number, ...number[]],
  parseElement: (text: string) => T,
  { formatElement = elementText, delimiter = "," } = {},
): ArrayType<T> {
  return {
    to: oids[0],
    from: [...oids],
    serialize: (value: readonly unknown[] | string) => {
      if (typeof value === "string") return value;
      try {
        return formatArrayLiteral(value, formatElement, delimiter);
      } catch (cause) {
        const position = arrayParamPositions.get(value);
        if (position === undefined) throw cause;
        throw new Error(`Param $${position}: ${String(cause)}`, { cause });
      }
    },
    parse: (text: string) => parseArrayLiteral(text, parseElement, delimiter),
  };
}

const asText = (text: string): string => text;

// The built-in array types, by OID, whose elements read as text: every one but those below.
const textArrayOids = [
  1009, 143, 210, 270, 271, 272, 273, 629, 651, 719, 775, 791, 1002, 1003, 1006, 1008, 1010, 1011,
  1012, 1013, 1014, 1015, 1017, 1018, 1019, 1027, 1034, 1040, 1041, 1183, 1187, 1231, 1263, 1270,
  1561, 1563, 2201, 2207, 2208, 2209, 2210, 2211, 2287, 2949, 2951, 3221, 3643, 3644, 3645, 3735,
  3770, 3905, 3907, 3909, 3911, 3913, 3927, 4073, 4090, 4097, 4192, 5039, 6150, 6151, 6152, 6153,
  6155, 6157,
] as const;

const arrays = {
  textArray: arrayType(textArrayOids, asText),
  numberArray: arrayType([1007, 1005, 1028], Number),
  floatArray: arrayType([1021, 1022], float.parse, { formatElement: floatElementText }),
  booleanArray: arrayType([1000], (text) => text === "t"),
  jsonArray: arrayType([3807, 199], (text): unknown => JSON.parse(text), {
    formatElement: (element) => JSON.stringify(element),
  }),
  bigintArray: arrayType([1016], bigint.parse),
  dateArray: arrayType([1182], date.parse),
  timestampArray: arrayType([1115], parseTimestamp),
  timestamptzArray: arrayType([1185], parseTimestamp),
  byteaArray: arrayType([1001], bytea.parse),
  // A box holds commas, so a box array is the one built-in array that splits on `;`.
  boxArray: arrayType([1020], asText, { delimiter: ";" }),
};

/**
 * The postgres.js `types` option that gives columns the Definition's value types: bigint as
 * `bigint`, date as the `YYYY-MM-DD` string (`YYYY-MM-DD BC`, `infinity`, and `-infinity` pass
 * through as Postgres writes them), timestamp and timestamptz as a `Date`, and bytea as a plain
 * `Uint8Array`. Reading a timestamp of `infinity`, `-infinity`, or past a Date's range throws.
 * Every built-in array type reads as an array of those values, with a NULL element as `null`.
 * Pass an array parameter as a plain JS array.
 * Pass it with `postgresJsConnection`: `postgres(url, { types: postgresJsTypes, connection: postgresJsConnection })`.
 */
export const postgresJsTypes: {
  readonly bigint: ValueType<bigint>;
  readonly float: ValueType<number>;
  readonly date: ValueType<string>;
  readonly timestamp: ValueType<Date>;
  readonly timestamptz: ValueType<Date>;
  readonly bytea: ValueType<Uint8Array>;
  readonly textArray: ArrayType<string>;
  readonly numberArray: ArrayType<number>;
  readonly floatArray: ArrayType<number>;
  readonly booleanArray: ArrayType<boolean>;
  readonly jsonArray: ArrayType<unknown>;
  readonly bigintArray: ArrayType<bigint>;
  readonly dateArray: ArrayType<string>;
  readonly timestampArray: ArrayType<Date>;
  readonly timestamptzArray: ArrayType<Date>;
  readonly byteaArray: ArrayType<Uint8Array>;
  readonly boxArray: ArrayType<string>;
} = { bigint, float, date, timestamp, timestamptz, bytea, ...arrays };

/**
 * The postgres.js `connection` option that `postgresJsTypes` reads by. It sends DateStyle at
 * startup, which overrides the database's and role's default. Bytea reads in either
 * `bytea_output`, so it sends none, which PgBouncer would refuse by default. `DateStyle: "ISO"`
 * names no date order, so a database-level `DMY` falls back to the server default (`MDY`). That
 * changes only how raw SQL reads an ambiguous date such as `'04/03/2024'`; spread this and set
 * `DateStyle: "ISO, DMY"` to keep the order.
 */
export const postgresJsConnection: { readonly DateStyle: "ISO" } = { DateStyle: "ISO" };

export function hasPostgresJsTypes(parsers: Record<number, unknown>): boolean {
  return Object.values(postgresJsTypes).every((type) =>
    type.from.every((oid) => parsers[oid] === type.parse),
  );
}

/**
 * Postgres reads setting names in any case and applies startup parameters in order, so a later
 * `datestyle` from the URL's query overrides an earlier `DateStyle`.
 */
export function hasPostgresJsConnection(connection: Record<string, unknown>): boolean {
  const settings = new Map(
    Object.entries(connection).map(([name, value]) => [
      name.toLowerCase(),
      String(value).toLowerCase(),
    ]),
  );
  const dateStyle = settings
    .get("datestyle")
    ?.split(",")
    .map((part) => part.trim());
  return dateStyle?.includes("iso") === true;
}
