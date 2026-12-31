import { describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { createClient, sql } from "./index.ts";

const db = useTestDatabase();

describe("sql array params", () => {
  it("names the param with an undefined element when the same array fills two params", async () => {
    const client = createClient(db.driver);
    const value = [1, undefined];
    const problem = "An array element is undefined";
    await expect(
      client.run(sql`select ${1}::int, ${value}::int[], ${value}::jsonb`),
    ).rejects.toMatchObject({
      message: `Param $2: TypeError: ${problem}`,
      cause: { name: "TypeError", message: problem },
    });
  });

  it("names the param with a symbol element", async () => {
    const client = createClient(db.driver);
    const problem = "An array element is a symbol";
    await expect(client.run(sql`select ${[Symbol("value")]}::text[]`)).rejects.toMatchObject({
      message: `Param $1: TypeError: ${problem}`,
      cause: { name: "TypeError", message: problem },
    });
  });

  it("names the jsonb array param with a bigint element", async () => {
    const client = createClient(db.driver);
    const problem = "Do not know how to serialize a BigInt";
    await expect(
      client.run(sql`select ${[1]}::int[], ${[2n]}::bigint[], ${[3n]}::jsonb[]`),
    ).rejects.toMatchObject({
      message: `Param $3: TypeError: ${problem}`,
      cause: { name: "TypeError", message: problem },
    });
  });
});
