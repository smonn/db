import type { Catalogs } from "./steps.ts";
import { diff } from "./diff.ts";

/** Throws the first refusal of the diff, worded as generate's Shadow or Dev diff words it. */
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
