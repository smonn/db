import { describe, expect, it } from "vitest";
import { postgresJsConnect } from "./connect.ts";
import {
  backendRunning,
  terminateBackendRunning,
  testServerUrl,
  useTestDatabase,
} from "./test-database.test-helper.ts";

const db = useTestDatabase();

describe("postgresJsConnect", () => {
  it("opens a driver on the named database of the same server", async () => {
    const connection = await db.connect(db.name);
    try {
      const { rows } = await connection.driver.query("select current_database() as name");
      expect(rows).toStrictEqual([{ name: db.name }]);
    } finally {
      await connection.close();
    }
  });

  it("opens a database whose name a URL would need to escape", async () => {
    const name = `${db.name} a/b?c`;
    await db.driver.execute(`create database "${name}"`);
    try {
      const connection = await db.connect(name);
      try {
        const { rows } = await connection.driver.query("select current_database() as name");
        expect(rows).toStrictEqual([{ name }]);
      } finally {
        await connection.close();
      }
    } finally {
      await db.driver.execute(`drop database "${name}" with (force)`);
    }
  });

  it("closes a connection whose backend ended mid-statement", async () => {
    const connection = await db.connect(db.name);
    const failed = connection.driver.session((s) => s.query("select pg_sleep(30)"));
    await Promise.all([
      expect(failed).rejects.toMatchObject({ code: "57P01", severity: "FATAL" }),
      terminateBackendRunning(db.driver, "pg_sleep(30)"),
    ]);

    await connection.close();
  });

  it("closes without waiting for a running statement", async () => {
    const running = "select pg_sleep(30) as outlived";
    const connection = await db.connect(db.name);
    const failed = connection.driver.query(running);
    await Promise.all([
      expect(failed).rejects.toMatchObject({ code: "CONNECTION_DESTROYED" }),
      backendRunning(db.driver, running).then(() => connection.close()),
    ]);

    await terminateBackendRunning(db.driver, running);
  });

  it("keeps a caller's DateStyle order", async () => {
    const connect = postgresJsConnect(testServerUrl(), {
      onnotice: () => {},
      connection: { DateStyle: "ISO, DMY" },
    });
    const connection = await connect(db.name);
    try {
      const { rows } = await connection.driver.query(
        "select current_setting('datestyle') as style",
      );
      expect(rows).toStrictEqual([{ style: "ISO, DMY" }]);
    } finally {
      await connection.close();
    }
  });

  it("reads ISO dates and bytea whatever the database's DateStyle and bytea_output", async () => {
    const name = `${db.name}_styles`;
    await db.driver.execute(`create database "${name}"`);
    await db.driver.execute(`
      alter database "${name}" set datestyle = 'SQL, DMY';
      alter database "${name}" set bytea_output = 'escape';
    `);
    try {
      const connection = await db.connect(name);
      try {
        const { rows } = await connection.driver.query(
          "select '2024-03-04'::date as date, '2024-03-04 05:06:07'::timestamp as timestamp, '\\x0102ff'::bytea as bytes",
        );
        expect(rows).toStrictEqual([
          {
            date: "2024-03-04",
            timestamp: new Date("2024-03-04T05:06:07Z"),
            bytes: new Uint8Array([1, 2, 255]),
          },
        ]);
      } finally {
        await connection.close();
      }
    } finally {
      await db.driver.execute(`drop database "${name}" with (force)`);
    }
  });
});
