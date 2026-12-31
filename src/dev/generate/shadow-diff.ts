import { UnmodeledBlockerError, type TrackingSchema } from "../../runtime/internal/index.ts";
import type { Connect, Driver, Queryable } from "../../runtime/ports/index.ts";
import { namesOf, type Catalog, type CatalogDefinition, type Rename } from "../catalog/index.ts";
import { diff, type Diff } from "../diff/index.ts";
import { introspect } from "../introspect/index.ts";
import { withShadowDatabases, type ShadowOptions } from "../shadow/index.ts";
import { unmodeledBlockers } from "./blockers.ts";
import { replayInShadow, type ReplayBlockers, type ShadowPlan } from "./replay-in-shadow.ts";
import { renameInShadow, withRenames } from "./shadow-renames.ts";
import { leftoverAfter, verifyInShadow, type ShadowAfter } from "./verify.ts";

export type ShadowDiffOptions = {
  /** The Dev database, which creates and drops the Shadow and Definition databases. */
  readonly driver: Driver;
  readonly connect: Connect;
  /** Where to start observing the verified chain for Dev-only losses. */
  readonly plan: ShadowPlan;
  readonly definition: CatalogDefinition;
  readonly tracking: TrackingSchema;
  readonly shadowOptions: ShadowOptions;
  /** A hand-edited Current migration body: the Shadow runs it instead of the generated SQL. */
  readonly edited?: string | undefined;
};

export type ShadowDiff = Diff & {
  readonly replayBlockers: ReplayBlockers;
  /** With `edited`, the differences from the Definition that the edit leaves, as a message. */
  readonly leftover?: string | undefined;
  /**
   * The Shadow's catalog with the Committed migrations and the Current migration applied: what
   * the files describe, which the Dev database's catch-up diffs against (#777).
   */
  readonly shadow: Catalog;
};

/**
 * Replays the Committed migrations into the Shadow database, builds the Definition into the
 * Definition database, and diffs the two. A non-empty diff is scanned for Unmodeled blockers, which
 * throw before verification (ADR-0025), then verified in the Shadow (ADR-0013).
 * With a hand edit, the edit runs instead: a SQL error throws, and a leftover difference returns.
 * Either way the Shadow ends holding the Current migration.
 */
export function diffInShadow(options: ShadowDiffOptions): Promise<ShadowDiff> {
  const { driver, connect, plan, definition, tracking } = options;
  return withShadowDatabases(
    driver,
    connect,
    async (databases) => {
      const finishReplay = await replayInShadow(databases.shadow, driver, tracking, {
        ...plan,
        declared: definition.renames,
      });
      await databases.definition.execute(
        await definitionSql(databases.definition, definition.catalog),
      );
      const target = await introspect(databases.definition, tracking);
      const renamed = await renameInShadow(databases.shadow, definition.renames, tracking);
      const { catalog, renames } = renamed;
      const result = diff(catalog, target, renames);
      const finish = async ({ shadow, resolved, leftover }: ShadowAfter): Promise<ShadowDiff> => {
        // A committed cast can change the Hazard comments without changing the statements.
        const generated = resolved === undefined ? result : diff(catalog, resolved, renames);
        const replayBlockers = await finishReplay(options.edited ?? generated.sql);
        return { ...generated, shadow, leftover, replayBlockers };
      };
      if (options.edited !== undefined) {
        const after = await leftoverAfter(databases.shadow, options.edited, target, {
          tracking,
          handEdited: true,
        });
        return finish(after);
      }
      await refuseUnreadIndexes(definition.catalog, target, {
        shadow: databases.shadow,
        ...renamed,
      });
      const [refusal] = result.refusals;
      if (refusal !== undefined) {
        throw new Error(`${refusal.reason}. Generate wrote no migration: ${refusal.byHand}`);
      }
      // With no renames of its own this only rolls back: the scan runs them.
      const blockers = await withRenames(databases.shadow, [], (tx) =>
        unmodeledBlockers(tx, renames, result.scans),
      );
      if (blockers !== undefined) throw new UnmodeledBlockerError(blockers);
      return finish(await verifyInShadow(databases.shadow, result.sql, target, tracking));
    },
    options.shadowOptions,
  );
}

type ShadowState = {
  readonly shadow: Driver;
  /** The Shadow's catalog with the renames run. */
  readonly catalog: Catalog;
  readonly renames: readonly Rename[];
};

/**
 * Throws when a declared index is missing from what the Definition database reads back, so
 * introspect skipped it as Unmodeled (ADR-0005), and the diff would lose it: the Shadow holds no
 * index by that name, so the diff never creates it, or the Shadow models it, so the diff drops it.
 * A Shadow index of that name that introspect also skips came from a committed hand edit, and the
 * diff leaves it alone.
 */
async function refuseUnreadIndexes(
  declared: Catalog,
  target: Catalog,
  state: ShadowState,
): Promise<void> {
  const unread = [...declared].filter(([key, fact]) => fact.kind === "index" && !target.has(key));
  // Stryker disable next-line ConditionalExpression: 1 survivor: equivalent, since no unread index refuses nothing; the check only saves a query.
  if (unread.length === 0) return;
  const names = unread.map(([, fact]) => namesOf(declared, fact));
  const held = await withRenames(state.shadow, state.renames, (tx) => shadowIndexes(tx, names));
  const skipped = unread
    .filter(([key], i) => state.catalog.has(key) || !held.has(i))
    .map(([, fact]) => `  index ${namesOf(declared, fact).join(".")}`);
  if (skipped.length === 0) return;
  throw new UnmodeledBlockerError(
    [
      "The Definition declares an index that generate reads back as Unmodeled, so it can't create or keep it:",
      ...skipped,
      "Declare it without the explicit key collation or other option that generate does not model.",
    ].join("\n"),
  );
}

/** The positions in `names` (schema, table, index each) of the indexes the Shadow holds. */
async function shadowIndexes(
  tx: Queryable,
  names: readonly (readonly string[])[],
): Promise<Set<number>> {
  const { rows } = await tx.query(
    `select w.ord - 1 as position
from jsonb_array_elements($1::text::jsonb) with ordinality as w(names, ord)
  join pg_namespace n on n.nspname = w.names ->> 0
  join pg_class c on c.relnamespace = n.oid and c.relname = w.names ->> 2
  join pg_index i on i.indexrelid = c.oid
  join pg_class t on t.oid = i.indrelid and t.relname = w.names ->> 1`,
    [JSON.stringify(names)],
  );
  return new Set(rows.map((row) => Number(row["position"])));
}

/**
 * The SQL that builds the Definition into a fresh database. It only creates, so `public`, which
 * template0 ships, stays whether or not the Definition names it, as it does in the Shadow.
 */
async function definitionSql(database: Driver, wanted: Catalog): Promise<string> {
  const existing = [...(await introspect(database))].filter(([path]) => wanted.has(path));
  return diff(new Map(existing), wanted).sql;
}

/** `strict: true` refused a hand edit that leaves a difference from the Definition (ADR-0031). */
export class StrictLeftoverError extends Error {
  /** The difference, as `GenerateResult.leftover` words it. */
  readonly leftover: string;
  readonly summary: string;

  constructor(message: string, leftover: string, summary: string = message) {
    super(message);
    this.leftover = leftover;
    this.summary = summary;
  }
}

export function strictLeftoverError(
  leftover: string,
  path: string,
  config: string,
): StrictLeftoverError {
  const heading = `current.sql leaves a difference from the Definition (strict mode, ${config})`;
  const fix = `fix the hand edit in ${path}, or set strict: false in ${config}`;
  return new StrictLeftoverError(
    `${heading}:\n${leftover}\n${fix}`,
    leftover,
    `${heading}\n${fix}`,
  );
}
