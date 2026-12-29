import * as fc from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import {
  fastCheckReplay,
  fastCheckRuns,
} from "../../adapters/postgres-js/fast-check-replay.test-helper.ts";
import { useTestDatabase } from "../../adapters/postgres-js/test-database.test-helper.ts";
import { definitionOf } from "./convergence-definition.test-helper.ts";
import { cases, RUNS_PER_SEED, SEEDS } from "./convergence-pairs.test-helper.ts";
import type { Spec } from "./convergence-specs.test-helper.ts";
import {
  buildSql,
  documentedRefusal,
  filesHolding,
  leftover,
  outcomeOf,
} from "./convergence.test-helper.ts";
import { generate } from "./generate.ts";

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
 * Puts `from` in the files, as a Committed migration or as an uncommitted `current.sql` the Dev
 * database has run, generates the migration to `to`, and checks that the Dev database, caught up,
 * matches `to` built from scratch (ADR-0013). A refusal the ADRs document passes.
 */
async function converges([[from, to], uncommitted]: [[Spec, Spec], boolean]): Promise<void> {
  await reset();
  const { current, ...files } = await filesHolding(dev.driver, definitionOf(from), uncommitted);
  const definition = definitionOf(to);
  let result;
  try {
    result = await generate({ ...files, driver: dev.driver, connect: dev.connect, definition });
  } catch (error) {
    if (documentedRefusal(error, from, to)) return;
    throw error;
  }
  expect(result.devDatabase.kind).toBe(outcomeOf(current, result.sql));
  await expected.driver.execute(await buildSql(expected.driver, definition));
  expect(await leftover(dev.driver, expected.driver)).toStrictEqual([]);
}

// Pull requests run these seeds, so a run repeats and stays short. The Convergence workflow sets
// FC_RUNS to run that many pairs from a fresh seed. A failure prints its seed and path: rerun with
// FC_SEED and FC_PATH set to them to replay it.
const runs = fastCheckRuns(SEEDS, RUNS_PER_SEED);
const timeout = Math.max(...runs.map((run) => run.numRuns)) * 5_000;

describe("a generated migration between two Definitions", () => {
  it.each(runs)(
    "converges on $numRuns pairs from seed $seed",
    ({ seed, numRuns }) =>
      fc.assert(fc.property(cases, converges), fastCheckReplay({ seed, numRuns })),
    timeout,
  );
});
