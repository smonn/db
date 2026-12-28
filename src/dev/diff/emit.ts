import { hazardsOf, render } from "./actions.ts";
import type { Action } from "./actions.ts";
import type { Catalogs } from "./steps.ts";
import { renameHints } from "./hints.ts";
import type { Hazard } from "./hazards.ts";
import { order } from "./phases.ts";
import { scansOf, type Scan } from "./scans.ts";

export type Diff = {
  /** Each statement follows one `-- hazard: <kind>` comment per Hazard it carries. */
  readonly sql: string;
  readonly hazards: readonly Hazard[];
  /** Renames the Definition could declare, for a drop and an add that look like one (ADR-0024). */
  readonly hints: readonly string[];
  /** What the SQL drops or retypes, for generate's scan for Unmodeled blockers (ADR-0025). */
  readonly scans: readonly Scan[];
};

/** Orders the actions and renders each, with the Hazards it carries and the scans it needs. */
export function emit(actions: readonly Action[], catalogs: Catalogs): Diff {
  const hazards: Hazard[] = [];
  const ordered = order(actions);
  const sql = ordered
    .map((action) => {
      const statement = render(action, catalogs);
      const kinds = hazardsOf(action, catalogs);
      hazards.push(...kinds.map((kind) => ({ kind, statement })));
      return `${kinds.map((kind) => `-- hazard: ${kind}\n`).join("")}${statement}\n`;
    })
    .join("\n");
  return {
    sql,
    hazards,
    scans: scansOf(ordered, catalogs),
    hints: renameHints(catalogs.from, catalogs.to),
  };
}
