import { beforeAll, describe, expect, it } from "vitest";
import { defineDatabase, defineDomain, defineTable } from "../definition/index.ts";
import { createClient, from, insert } from "./index.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";

const testDatabase = useTestDatabase();

const blob = defineDomain((c) => c.bytea());
const blobs = defineTable((c) => ({
  id: c.integer().notNull(),
  bytes: c.bytea(),
  list: c.bytea().array(),
  domains: c.domain(blob).array(),
}));
const db = defineDatabase({ public: { blob, blobs } });

const every = Uint8Array.from({ length: 256 }, (_, index) => index);
const row = {
  id: 1,
  bytes: every,
  list: [every, Uint8Array.of(0x5c, 0x5c), null, new Uint8Array()],
  domains: [every, Uint8Array.of(0x5c, 0x22, 0x2c), null, new Uint8Array()],
};

beforeAll(async () => {
  await testDatabase.driver.execute(
    "create domain public.blob as bytea; create table public.blobs (id integer not null, bytes bytea, list bytea[], domains public.blob[])",
  );
  await createClient(testDatabase.driver).run(insert(db.public.blobs).values(row));
});

// A pooler such as PgBouncer may drop a bytea_output startup parameter, so the database's own
// setting decides the format. A domain array reads as array text through the query layer.
describe.each(["hex", "escape"])("with bytea_output %s", (output) => {
  it("reads bytea, bytea[], and an array of a domain over bytea back as written", async () => {
    const rows = await testDatabase.driver.transaction(async (tx) => {
      await tx.execute(`set local bytea_output = ${output}`);
      return createClient(tx).all(from(db.public.blobs));
    });

    expect(rows).toStrictEqual([row]);
  });
});
