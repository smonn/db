import * as fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fastCheckReplay,
  fastCheckRuns,
} from "../../adapters/postgres-js/fast-check-replay.test-helper.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { writeMigration } from "../../runtime/internal/index.ts";
import { definitionOf } from "./convergence-definition.test-helper.ts";
import { pairs, type Spec } from "./convergence-specs.test-helper.ts";
import { buildSql, documentedRefusal, leftover } from "./convergence.test-helper.ts";
import { generate } from "./generate.ts";
import { filesIn, memoryFileSystem } from "./memory-file-system.test-helper.ts";

const dev = useTestDatabase();
const expected = useTestDatabase();

async function reset(): Promise<void> {
  await dev.driver.execute(
    "drop schema if exists smonn_db cascade; drop schema public cascade; create schema public;",
  );
  await expected.driver.execute("drop schema public cascade; create schema public;");
}

beforeEach(reset);

/**
 * Commits the migration that builds `from`, generates the one to `to`, and checks that the Dev
 * database, caught up through both, matches `to` built from scratch (ADR-0013). A refusal the
 * ADRs document passes.
 */
async function converges([from, to]: [Spec, Spec]): Promise<void> {
  await reset();
  const committed = await buildSql(dev.driver, definitionOf(from));
  const fileSystem = memoryFileSystem(
    filesIn("db/migrations", [await writeMigration("000001-from.sql", undefined, committed)]),
  );
  const definition = definitionOf(to);
  try {
    await generate({
      driver: dev.driver,
      connect: dev.connect,
      fileSystem,
      definition,
      migrations: "db/migrations",
    });
  } catch (error) {
    if (documentedRefusal(error, from, to)) return;
    throw error;
  }
  await expected.driver.execute(await buildSql(expected.driver, definition));
  expect(await leftover(dev.driver, expected.driver)).toStrictEqual([]);
}

// Pull requests run these seeds, so a run repeats and stays short. The Convergence workflow sets
// FC_RUNS to run that many pairs from a fresh seed. A failure prints its seed and path: rerun with
// FC_SEED and FC_PATH set to them to replay it.
const runs = fastCheckRuns([1, 2, 3], 64);
const timeout = Math.max(...runs.map((run) => run.numRuns)) * 5_000;

describe("a generated migration between two Definitions", () => {
  it.each(runs)(
    "converges on $numRuns pairs from seed $seed",
    ({ seed, numRuns }) =>
      fc.assert(fc.asyncProperty(pairs, converges), fastCheckReplay({ seed, numRuns })),
    timeout,
  );
});
