import { describe, expect, it } from "vitest";
import { postgresJsConnect } from "./connect.ts";
import { testServerUrl, useTestDatabase } from "./test-database.test-helper.ts";

const db = useTestDatabase();

// A failed statement aborts the transaction, and Postgres answers `commit` with the tag ROLLBACK
// instead of an error (#871).
describe("postgresJsDriver when fn catches a SQL error inside a transaction", () => {
  it("rejects and commits nothing", async () => {
    await db.driver.execute("create table caught (id int primary key)");
    const failed = db.driver.transaction(async (tx) => {
      await tx.query("insert into caught values (1)");
      await tx.query("insert into caught values (1)").catch(() => {});
    });
    await expect(failed).rejects.toThrow(
      "transaction rolled back at commit: a failed statement inside it aborted the transaction",
    );
    expect((await db.driver.query("select id from caught")).rows).toStrictEqual([]);
  });

  it("leaves a one-connection pool usable", async () => {
    const pool = db.ownPool({ max: 1 });
    const failed = pool.transaction(async (tx) => {
      await tx.query("select 1 / 0").catch(() => {});
    });
    await expect(failed).rejects.toThrow("transaction rolled back at commit");
    expect((await pool.query("select 1 as n")).rows).toStrictEqual([{ n: 1 }]);
  });

  it("commits when fn rolls back to a savepoint after the error", async () => {
    await db.driver.execute("create table savepointed (id int primary key)");
    await db.driver.transaction(async (tx) => {
      await tx.query("insert into savepointed values (1)");
      await tx.execute("savepoint attempt");
      await tx.query("insert into savepointed values (1)").catch(() => {});
      await tx.execute("rollback to savepoint attempt");
    });
    expect((await db.driver.query("select id from savepointed")).rows).toStrictEqual([{ id: 1 }]);
  });

  it("sends no rollback after the rolled-back commit", async () => {
    const notices: unknown[] = [];
    const connection = await postgresJsConnect(testServerUrl(), {
      max: 1,
      onnotice: (notice) => {
        notices.push(notice["message"]);
      },
    })(db.name);
    try {
      const failed = connection.driver.transaction((tx) =>
        tx.query("select 1 / 0").catch(() => {}),
      );
      await expect(failed).rejects.toThrow("transaction rolled back at commit");
      expect(notices).toStrictEqual([]);
    } finally {
      await connection.close();
    }
  });
});
