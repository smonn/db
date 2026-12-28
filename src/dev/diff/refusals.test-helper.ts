import type { Catalogs } from "./plan.ts";
import { diff } from "./diff.ts";

/** Throws the first refusal of the diff, worded as generate's Shadow diff or its catch-up does. */
export function refuseTypeChanges(
  { from, to }: Catalogs,
  against: "shadow" | "dev" = "shadow",
): void {
  const [refusal] = diff(from, to).refusals;
  if (refusal === undefined) return;
  const { reason, byHand } = refusal;
  throw new Error(
    against === "shadow" ? `${reason}. Generate wrote no migration: ${byHand}` : reason,
  );
}
