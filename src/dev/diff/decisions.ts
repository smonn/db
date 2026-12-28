import { enumTypes } from "./enums.ts";
import { enumSwaps } from "./enum-swap.ts";
import { rebuiltColumns, retypedColumns } from "./rebuilt.ts";
import type { Catalogs, Decided } from "./steps.ts";
import { replacedTypes } from "./type-handling.ts";

/** Settles, once per diff, what every action on a swapped, replaced, retyped, or rebuilt object carries. */
export function decide({ from, to }: Catalogs): Decided {
  const catalogs = { from, to };
  const swaps = enumSwaps(catalogs);
  const retypes = retypedColumns(catalogs, swaps, enumTypes(from, to));
  return {
    from,
    to,
    swaps,
    replaced: replacedTypes(catalogs, swaps),
    retypes,
    rebuilt: rebuiltColumns(catalogs, retypes),
  };
}
