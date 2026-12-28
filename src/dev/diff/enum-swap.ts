import { quoteIdentifier } from "../../runtime/internal/index.ts";
import { parentOf, qualified } from "../catalog/index.ts";
import { REWRITE } from "./hazards.ts";
import { alterColumn } from "./statements.ts";
import type { Steps, SwapTarget } from "./steps.ts";

/** The statements of a swap beside `create enum`, which creates the new type. */
export const SWAP_STEPS: Steps<keyof SwapTarget> = {
  // The old type only changes name while its columns move off it, so no app code sees it.
  "rename enum aside": {
    render: (type, { from }, { swap }) =>
      `alter type ${qualified(type, from)} rename to ${quoteIdentifier(swap.aside)};`,
    hazards: () => [],
  },
  "drop enum aside": {
    render: (type, { from }, { swap }) =>
      `drop type ${quoteIdentifier(parentOf(from, type).name)}.${quoteIdentifier(swap.aside)};`,
    hazards: () => [],
  },
  // No cast joins two enums, but text reaches both. `retypeClause` writes the same cast for a retype.
  "swap retype": {
    render: (column, { to }) => {
      const { type } = column.payload;
      return `${alterColumn(column, to)} type ${type} using ${quoteIdentifier(column.name)}::text::${type};`;
    },
    // A row holding a removed label fails the statement, but ADR-0023 flags it as data loss.
    hazards: ({ swap }) => (swap.removesLabel ? ["data_loss", ...REWRITE] : REWRITE),
  },
};
