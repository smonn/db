import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { defineDatabase, defineTable } from "../../runtime/definition/index.ts";
import { parseMigration, readCommitted, writeMigration } from "../../runtime/internal/index.ts";
import { sql } from "../../runtime/query/index.ts";
import { commit } from "./commit.ts";
import { generate, type GenerateResult } from "./generate.ts";
import { memoryFileSystem, type MemoryFileSystem } from "./memory-file-system.test-helper.ts";

const db = useTestDatabase();

const MIGRATIONS = "db/migrations";

// The whole message: the fix is on the Dev database first, and a reset names what it wipes.
function refusal(change: string, blocker: string): string {
  return `the Dev database didn't catch up, so it was left as it was: Unmodeled objects on the Dev database block what the catch-up drops or retypes:
  table column public.lines.total, ${change}:
    ${blocker}
Generate never uses CASCADE or alters an Unmodeled object. Drop or change each one on the Dev database, then rerun generate, or run smonndb reset, which discards them.`;
}

const lines = defineDatabase({
  public: {
    lines: defineTable((c) => ({ price: c.integer().notNull(), total: c.integer() })),
  },
});
const derived = defineDatabase({
  public: {
    lines: defineTable(
      (c) => ({ total: c.integer().generatedAs(), price: c.integer().notNull() }),
      (t) => ({ generated: { total: sql`${t.price} * 2` } }),
    ),
  },
});
const withoutTotal = defineDatabase({
  public: { lines: defineTable((c) => ({ price: c.integer().notNull() })) },
});

const REBUILD =
  "-- hazard: data_loss\nalter table public.lines drop column total;\nalter table public.lines add column total integer generated always as (price * 2) stored;\n";
const DROP = "-- hazard: data_loss\nalter table public.lines drop column total;\n";

const cases = [
  {
    name: "rebuilds a column",
    target: derived,
    pulled: REBUILD,
    dependent: "alter table public.lines add constraint positive check (total > 0)",
    message: refusal("which it rebuilds", "table constraint positive on public.lines"),
    replay: refusal("dropped in 000002-change.sql", "table constraint positive on public.lines"),
  },
  {
    name: "drops a column",
    target: withoutTotal,
    pulled: DROP,
    dependent: "create view public.totals as select total from public.lines",
    message: refusal("which it drops", "view public.totals"),
    replay: refusal("dropped in 000002-change.sql", "view public.totals"),
  },
] as const;

beforeEach(async () => {
  await db.driver.execute(
    "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
  );
});

function generateWith(
  fileSystem: MemoryFileSystem,
  definition: Parameters<typeof generate>[0]["definition"],
): Promise<GenerateResult> {
  return generate({
    driver: db.driver,
    connect: db.connect,
    fileSystem,
    definition,
    migrations: MIGRATIONS,
  });
}

async function devState(): Promise<unknown[]> {
  const { rows } = await db.driver.query(
    `select 'column' as kind, column_name::text || ' ' || coalesce(generation_expression, '') as name from information_schema.columns where table_name = 'lines'
     union all select 'check', conname::text from pg_constraint where conname = 'positive'
     union all select 'view', viewname::text from pg_views where viewname = 'totals'
     union all select 'migration', filename from smonn_db.migrations
     union all select 'current', hash from smonn_db.current
     order by 1, 2`,
  );
  return rows;
}

describe.each(cases)(
  "a catch-up that $name with an Unmodeled dependent on the Dev database",
  (c) => {
    it("refuses on the diff path, names the dependent, and leaves the Dev database as it was", async () => {
      const fileSystem = memoryFileSystem();
      await generateWith(fileSystem, lines);
      await db.driver.execute(c.dependent);
      const before = await devState();

      const result = generateWith(fileSystem, c.target);

      await expect(result).rejects.toHaveProperty("message", c.message);
      expect(await devState()).toStrictEqual(before);
    });

    it("refuses on the replay path, names the dependent, and leaves the Dev database as it was", async () => {
      const fileSystem = memoryFileSystem();
      await generateWith(fileSystem, lines);
      await commit({
        driver: db.driver,
        fileSystem,
        migrations: MIGRATIONS,
        slug: "create",
        accept: [],
      });
      await db.driver.execute(c.dependent);
      const chain = (await readCommitted(fileSystem, MIGRATIONS)).map((file) =>
        parseMigration(file),
      );
      const pulled = await writeMigration("000002-change.sql", chain.at(-1)?.hash, c.pulled);
      fileSystem.files.set(`${MIGRATIONS}/000002-change.sql`, pulled.content);
      const before = await devState();

      const result = generateWith(fileSystem, c.target);

      await expect(result).rejects.toHaveProperty("message", c.replay);
      expect(await devState()).toStrictEqual(before);
    });
  },
);

describe("a catch-up that replays a pulled file dropping a Committed CHECK before a rebuild", () => {
  it("replays it, since the files built the CHECK and drop it themselves", async () => {
    const fileSystem = memoryFileSystem();
    await generateWith(fileSystem, lines);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: MIGRATIONS,
      slug: "create",
      accept: [],
    });
    await pull(
      fileSystem,
      "000002-check.sql",
      "alter table public.lines add constraint positive check (total > 0);\n",
    );
    await generateWith(fileSystem, lines);
    await pull(
      fileSystem,
      "000003-derive.sql",
      `alter table public.lines drop constraint positive;\n${REBUILD}`,
    );

    const result = await generateWith(fileSystem, derived);

    expect(result.devDatabase).toMatchObject({ kind: "replayed", files: ["000003-derive.sql"] });
  });
});

describe("a catch-up that replays a rebuild past a Committed CHECK and a Dev-only view", () => {
  it("refuses, naming only the view", async () => {
    const fileSystem = memoryFileSystem();
    await generateWith(fileSystem, lines);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: MIGRATIONS,
      slug: "create",
      accept: [],
    });
    await pull(
      fileSystem,
      "000002-check.sql",
      "alter table public.lines add constraint positive check (total > 0);\n",
    );
    await generateWith(fileSystem, lines);
    await db.driver.execute("create view public.totals as select total from public.lines");
    await pull(
      fileSystem,
      "000003-derive.sql",
      `alter table public.lines drop constraint positive;\n${REBUILD}`,
    );

    await expect(generateWith(fileSystem, derived)).rejects.toHaveProperty(
      "message",
      refusal("dropped in 000003-derive.sql", "view public.totals"),
    );
  });
});

describe("a catch-up that replays past Modeled drift with an Unmodeled dependent", () => {
  it("replays, since the files leave the drifted column alone", async () => {
    const fileSystem = memoryFileSystem();
    await generateWith(fileSystem, lines);
    await commit({
      driver: db.driver,
      fileSystem,
      migrations: MIGRATIONS,
      slug: "create",
      accept: [],
    });
    await db.driver.execute(`
      alter table public.lines add column note text;
      create view public.notes as select note from public.lines;
    `);
    await pull(
      fileSystem,
      "000002-index.sql",
      "create index lines_price on public.lines (price);\n",
    );

    const result = await generateWith(fileSystem, lines);

    expect(result.devDatabase).toMatchObject({
      kind: "replayed",
      files: ["000002-index.sql", "current.sql"],
    });
  });
});

it.each([
  {
    before: "select 1",
    expected: expect.objectContaining({ kind: "replayed", files: ["current.sql"] }) as unknown,
    view: null,
  },
  {
    before: "alter table public.lines rename to entries",
    expected: expect.stringContaining(
      "table column public.entries.total, cannot prove it survives current.sql on Dev",
    ) as unknown,
    view: "totals",
  },
])("checks ownership after running $before on Dev", async ({ before, expected, view }) => {
  const fileSystem = memoryFileSystem();
  await pull(
    fileSystem,
    "000001-create.sql",
    `
    create table public.lines(price integer not null, total integer);
    create view public.totals as select total from public.lines;
  `,
  );
  await generateWith(fileSystem, lines);
  await db.driver.execute(before);
  const target = defineDatabase({
    public: {
      entries: defineTable(
        (c) => ({ price: c.integer().notNull() }),
        () => ({ renamedFrom: "lines" }),
      ),
    },
  });
  fileSystem.files.set(
    `${MIGRATIONS}/current.sql`,
    `
    alter table if exists public.lines rename to entries;
    drop view public.totals;
    alter table public.entries drop column total;
  `,
  );

  const outcome = await generateWith(fileSystem, target).then(
    (result) => result.devDatabase,
    (error: Error) => error.message,
  );

  expect(outcome).toEqual(expected);
  expect((await db.driver.query("select to_regclass('public.totals') as view")).rows).toStrictEqual(
    [{ view }],
  );
});

async function pull(fileSystem: MemoryFileSystem, filename: string, body: string): Promise<void> {
  const chain = (await readCommitted(fileSystem, MIGRATIONS)).map((file) => parseMigration(file));
  const file = await writeMigration(filename, chain.at(-1)?.hash, body);
  fileSystem.files.set(`${MIGRATIONS}/${filename}`, file.content);
}
