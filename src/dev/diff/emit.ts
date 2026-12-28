import { hazardsOf, render } from "./actions.ts";
import type { Action, Plan } from "./steps.ts";
import { renameHints } from "./hints.ts";
import type { Hazard } from "./hazards.ts";
import { order } from "./phases.ts";
import { scansOf, type Scan } from "./scans.ts";
import { refusalsOf, type Refusal } from "./type-refusals.ts";

export type Diff = {
  /** Each statement follows one `-- hazard: <kind>` comment per Hazard it carries. */
  readonly sql: string;
  readonly hazards: readonly Hazard[];
  /** Renames the Definition could declare, for a drop and an add that look like one (ADR-0024). */
  readonly hints: readonly string[];
  /** What the SQL drops or retypes, for generate's scan for Unmodeled blockers (ADR-0025). */
  readonly scans: readonly Scan[];
  /** The changes the SQL can't make, first to report first. A hand-edited migration may make them. */
  readonly refusals: readonly Refusal[];
};

/** Orders the actions and renders each, with the Hazards it carries and the scans it needs. */
export function emit(actions: readonly Action[], plan: Plan): Diff {
  const hazards: Hazard[] = [];
  const ordered = order(actions);
  const sql = ordered
    .map((action) => {
      const statement = render(action, plan);
      const kinds = hazardsOf(action, plan);
      hazards.push(...kinds.map((kind) => ({ kind, statement })));
      return `${kinds.map((kind) => `-- hazard: ${kind}\n`).join("")}${statement}\n`;
    })
    .join("\n");
  return {
    sql,
    hazards,
    scans: scansOf(ordered, plan),
    refusals: refusalsOf(plan),
    hints: renameHints(plan.from, plan.to),
  };
}
