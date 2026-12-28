import { columnRetype } from "./column-hazards.ts";
import { storageOf } from "./generation.ts";
import { swapOf } from "./enum-swap.ts";
import type { Handling } from "./handling.ts";
import type { FactOf } from "./statements.ts";
import type { Action } from "./steps.ts";

/** The handling of a table's column, apart from the facts under it. */
export const COLUMN_HANDLING: Handling<FactOf<"column">> = {
  parentDropCovers: true,
  drop: (fact, { from }) => [
    { kind: storageOf(from, fact) === undefined ? "drop column" : "drop generated column", fact },
  ],
  parentCreateCovers: true,
  create: (fact, { to }) => [
    { kind: storageOf(to, fact) === undefined ? "add column" : "add generated column", fact },
  ],
  replacedOnChange: false,
  alter: (before, after, catalogs) => {
    const actions: Action[] = [];
    if (before.payload.type === after.payload.type) {
      const swap = swapOf(after.payload.type, catalogs.swaps);
      if (swap !== undefined) actions.push({ kind: "swap retype", fact: after, swap });
    } else {
      const retype = columnRetype(before, after, catalogs);
      actions.push({ kind: "alter type", fact: after, before, retype });
    }
    if (before.payload.notNull !== after.payload.notNull) {
      actions.push({
        kind: after.payload.notNull ? "set not null" : "drop not null",
        fact: after,
      });
    }
    return actions;
  },
  columnsNamed: () => [],
};
