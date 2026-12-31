import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { postgresJsDriver } from "./driver.ts";
import { postgresJsConnection, postgresJsTypes } from "./value-types.ts";

const url = "postgres://localhost:1/none";

describe("postgresJsDriver without postgresJsTypes", () => {
  it("refuses a client created without them, naming the export", () => {
    const sql = postgres(url);
    expect(() => postgresJsDriver(sql)).toThrow("postgresJsTypes");
  });

  it("refuses a client whose array parser isn't postgresJsTypes'", () => {
    const sql = postgres(url, {
      types: {
        ...postgresJsTypes,
        textArray: { ...postgresJsTypes.textArray, parse: (text: string) => [text] },
      },
      connection: postgresJsConnection,
    });
    expect(() => postgresJsDriver(sql)).toThrow("postgresJsTypes");
  });

  it.each([
    "bigint",
    "date",
    "timestamp",
    "timestamptz",
    "bytea",
    "numberArray",
    "floatArray",
    "booleanArray",
    "jsonArray",
    "bigintArray",
    "dateArray",
    "timestampArray",
    "timestamptzArray",
    "byteaArray",
    "boxArray",
  ] as const)("refuses a client whose %s parser isn't postgresJsTypes'", (name) => {
    const sql = postgres(url, {
      types: { ...postgresJsTypes, [name]: { ...postgresJsTypes[name], parse: String } },
      connection: postgresJsConnection,
    });
    expect(() => postgresJsDriver(sql)).toThrow("postgresJsTypes");
  });

  it("refuses a client where one OID of an array type has another parser", () => {
    const sql = postgres(url, {
      types: {
        ...postgresJsTypes,
        // The int2 array shares numberArray with other OIDs, which keep its parser.
        otherInt2Array: {
          to: 1005,
          from: [1005],
          serialize: String,
          parse: (text: string) => text,
        },
      },
      connection: postgresJsConnection,
    });
    expect(() => postgresJsDriver(sql)).toThrow("postgresJsTypes");
  });

  it.each([700, 701])("refuses a client with another parser for float OID %s", (oid) => {
    const sql = postgres(url, {
      types: {
        ...postgresJsTypes,
        otherFloat: { to: oid, from: [oid], parse: String },
      },
      connection: postgresJsConnection,
    });
    expect(() => postgresJsDriver(sql)).toThrow("postgresJsTypes");
  });
});

describe("postgresJsDriver without postgresJsConnection", () => {
  const message =
    "postgresJsDriver needs a client created with postgres(url, { connection: postgresJsConnection }), which sets DateStyle=ISO";

  it("refuses a client created without it, naming the export", () => {
    const sql = postgres(url, { types: postgresJsTypes });
    expect(() => postgresJsDriver(sql)).toThrow(message);
  });

  it("refuses a client whose URL sets another DateStyle", () => {
    const sql = postgres(`${url}?datestyle=SQL`, {
      types: postgresJsTypes,
      connection: postgresJsConnection,
    });
    expect(() => postgresJsDriver(sql)).toThrow(message);
  });

  it("accepts a client that sets a bytea_output, since bytea reads in either format", () => {
    const sql = postgres(url, {
      types: postgresJsTypes,
      connection: { ...postgresJsConnection, bytea_output: "escape" },
    });
    expect(() => postgresJsDriver(sql)).not.toThrow();
  });

  it("accepts the settings in any case and with a date order", () => {
    const sql = postgres(url, {
      types: postgresJsTypes,
      connection: { datestyle: "iso, dmy" },
    });
    expect(() => postgresJsDriver(sql)).not.toThrow();
  });

  it("accepts the date order before the style", () => {
    const sql = postgres(url, {
      types: postgresJsTypes,
      connection: { DateStyle: "DMY, ISO" },
    });
    expect(() => postgresJsDriver(sql)).not.toThrow();
  });
});
