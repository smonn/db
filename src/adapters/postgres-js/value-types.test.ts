import { describe, expect, it } from "vitest";
import { useTestDatabase } from "./test-database.test-helper.ts";

const db = useTestDatabase();

describe("postgresJsTypes floats", () => {
  it.each([false, true])("binds signed float zeros with infer: %s", async (infer) => {
    const driver = db.ownPool({ infer });
    const { rows } = await driver.query(
      "select $1::real as real, $2::double precision as double, $3::real as positive",
      [-0, -0, 0],
    );
    expect(rows).toStrictEqual([{ real: -0, double: -0, positive: 0 }]);
  });

  it.each([false, true])("binds signed float array elements with infer: %s", async (infer) => {
    const driver = db.ownPool({ infer });
    const { rows } = await driver.query(
      "select $1::real[] as real, $2::double precision[] as double",
      [[-0, 0, null], [[-0, "-0", 0, null]]],
    );
    expect(rows).toStrictEqual([{ real: [-0, 0, null], double: [[-0, -0, 0, null]] }]);
  });

  it("keeps zero in non-float parameters", async () => {
    const { rows } = await db.driver.query(
      `select $1::text as scalar, $2::text[] as texts, $3::integer[] as ints,
        $4::numeric[] as decimals, $5::jsonb as json, $6::jsonb[] as jsons`,
      [-0, [-0], [-0], [-0], [-0], [-0]],
    );
    expect(rows).toStrictEqual([
      { scalar: "0", texts: ["0"], ints: [0], decimals: ["0"], json: [0], jsons: [0] },
    ]);
  });

  it("names the invalid element in a float array parameter", async () => {
    await expect(db.driver.query("select $1::real[]", [[Symbol("x")]])).rejects.toThrow(
      "Param $1: TypeError: An array element is a symbol",
    );
  });
});

describe("postgresJsTypes timestamps", () => {
  it("reads BC and five-digit years as Dates", async () => {
    const { rows } = await db.driver.query(`
      select '0044-03-15 12:00:00.5 BC'::timestamp as bc,
        '10000-01-01 00:00:00'::timestamp as far,
        '0044-03-15 12:00:00.5+00 BC'::timestamptz as bctz,
        '10000-01-01 00:00:00+00'::timestamptz as fartz
    `);
    expect(rows).toStrictEqual([
      {
        bc: new Date("-000043-03-15T12:00:00.500Z"),
        far: new Date("+010000-01-01T00:00:00Z"),
        bctz: new Date("-000043-03-15T12:00:00.500Z"),
        fartz: new Date("+010000-01-01T00:00:00Z"),
      },
    ]);
  });

  it("reads a timestamptz whose zone offset has seconds", async () => {
    const rows = await db.driver.transaction(async (tx) => {
      await tx.execute("set local time zone 'Asia/Tokyo'");
      return (await tx.query("select '1850-01-01 00:00:00+00'::timestamptz as lmt")).rows;
    });
    expect(rows).toStrictEqual([{ lmt: new Date("1850-01-01T00:00:00Z") }]);
  });

  it.each([
    ["-03:30", "2024-01-01 00:00:00+00", new Date("2024-01-01T00:00:00Z")],
    // The local time is past a Date's range; the instant is 30 minutes inside it.
    ["+01:00", "275760-09-12 23:30:00+00", new Date(8.64e15 - 30 * 60 * 1000)],
  ])("reads a timestamptz in zone %s", async (zone, literal, expected) => {
    const rows = await db.driver.transaction(async (tx) => {
      await tx.execute(`set local time zone interval '${zone}'`);
      return (await tx.query(`select '${literal}'::timestamptz as tz`)).rows;
    });
    expect(rows).toStrictEqual([{ tz: expected }]);
  });

  it("writes BC and five-digit-year Dates back unchanged in any session zone", async () => {
    await db.driver.execute("create table extremes (n int, ts timestamp, tz timestamptz)");
    const bc = new Date("-000043-03-15T12:00:00.500Z");
    const far = new Date("+010000-01-01T00:00:00Z");
    const rows = await db.driver.transaction(async (tx) => {
      await tx.execute("set local time zone 'Asia/Tokyo'");
      await tx.query("insert into extremes values (1, $1, $2), (2, $3, $4)", [bc, bc, far, far]);
      return (await tx.query("select ts, tz from extremes order by n")).rows;
    });
    expect(rows).toStrictEqual([
      { ts: bc, tz: bc },
      { ts: far, tz: far },
    ]);
  });

  it("sends a Date as UTC text where Postgres infers no timestamp type", async () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const bc = new Date("-000043-03-15T12:00:00.500Z");
    const rows = await db.driver.transaction(async (tx) => {
      await tx.execute("set local time zone 'Asia/Tokyo'");
      const sql =
        "select $1 as at, $1::text::timestamptz as atBack, $2 as bc, $2::text::timestamptz as bcBack";
      return (await tx.query(sql, [at, bc])).rows;
    });
    expect(rows).toStrictEqual([
      {
        at: "2026-01-01 00:00:00.000+00",
        atback: at,
        bc: "0044-03-15 12:00:00.500+00 BC",
        bcback: bc,
      },
    ]);
  });

  it("passes a string param to a timestamp or timestamptz through as Postgres text", async () => {
    const { rows } = await db.driver.query("select $1::timestamp as ts, $2::timestamptz as tz", [
      "2024-02-29 12:34:56.789",
      "2024-02-29T12:34:56.789Z",
    ]);
    expect(rows).toStrictEqual([
      { ts: new Date("2024-02-29T12:34:56.789Z"), tz: new Date("2024-02-29T12:34:56.789Z") },
    ]);
  });

  it("reads an offset-less string bound to a timestamptz in the session zone", async () => {
    const rows = await db.driver.transaction(async (tx) => {
      await tx.execute("set local time zone 'Asia/Tokyo'");
      return (await tx.query("select $1::timestamptz as tz", ["2026-01-01"])).rows;
    });
    expect(rows).toStrictEqual([{ tz: new Date("2025-12-31T15:00:00Z") }]);
  });

  it.each([
    ["'infinity'::timestamp", "infinity"],
    ["'-infinity'::timestamp", "-infinity"],
    ["'infinity'::timestamptz", "infinity"],
    ["'294276-12-31 23:59:59'::timestamp", "294276-12-31 23:59:59"],
  ])("refuses to read %s, naming the value", async (literal, text) => {
    await expect(db.driver.query(`select ${literal} as t`)).rejects.toThrow(
      `Can't read timestamp "${text}" as a Date`,
    );
  });
});

describe("postgresJsTypes in a session that changes the output style", () => {
  it.each([
    [
      "datestyle = 'SQL, DMY'",
      "'2024-03-04 05:06:07'::timestamp",
      'timestamp "04/03/2024 05:06:07" as a Date',
    ],
    ["datestyle = 'SQL, DMY'", "'2024-03-04'::date", 'date "04/03/2024" as YYYY-MM-DD'],
  ])("with %s, refuses to read %s, naming the value", async (setting, literal, message) => {
    const read = db.driver.transaction(async (tx) => {
      await tx.execute(`set local ${setting}`);
      await tx.query(`select ${literal} as v`);
    });
    await expect(read).rejects.toThrow(`Can't read ${message}`);
  });
});

describe("postgresJsTypes bytea", () => {
  it.each(["hex", "escape"])(
    "reads bytes and an array of them with bytea_output %s",
    async (output) => {
      const { rows } = await db.driver.transaction(async (tx) => {
        await tx.execute(`set local bytea_output = ${output}`);
        return tx.query(
          String.raw`select '\x00415c0a7f80ff'::bytea as b, array['\x5c'::bytea, null, '\x'] as a`,
        );
      });
      expect(rows).toStrictEqual([
        {
          b: Uint8Array.of(0x00, 0x41, 0x5c, 0x0a, 0x7f, 0x80, 0xff),
          a: [Uint8Array.of(0x5c), null, new Uint8Array()],
        },
      ]);
    },
  );
});

describe("postgresJsTypes dates", () => {
  it("reads BC and infinite dates as Postgres writes them", async () => {
    const { rows } = await db.driver.query(
      "select '0044-03-15 BC'::date as bc, 'infinity'::date as inf, '10000-01-01'::date as far",
    );
    expect(rows).toStrictEqual([{ bc: "0044-03-15 BC", inf: "infinity", far: "10000-01-01" }]);
  });
});
