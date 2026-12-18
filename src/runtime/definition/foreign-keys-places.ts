import type { Columns } from "./column.ts";

export type Place = {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  /** The table's primary key and unique entries, one of which a composite foreign key must cover. */
  readonly keys: readonly (readonly string[])[];
};

export type Places = ReadonlyMap<unknown, readonly Place[]>;

type Tables = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** The keys of a table that a composite foreign key may point at. */
export type Keys = {
  readonly primaryKey: readonly string[];
  readonly uniques: readonly { readonly columns: readonly string[] }[];
};

function hasColumns(entry: unknown): entry is Keys & { readonly columns: Columns } {
  return (
    typeof entry === "object" &&
    entry !== null &&
    "columns" in entry &&
    "primaryKey" in entry &&
    "uniques" in entry
  );
}

export function keysOf({ primaryKey, uniques }: Keys): (readonly string[])[] {
  return [primaryKey, ...uniques.map(({ columns }) => columns)];
}

/** Records where each column value lives; `defineDatabase` is the first point where tables have names. */
export function placesOf(schemas: Tables): Places {
  const places = new Map<unknown, Place[]>();
  for (const [schema, tables] of Object.entries(schemas)) {
    for (const [table, entry] of Object.entries(tables)) {
      if (!hasColumns(entry)) continue;
      const keys = keysOf(entry);
      for (const [column, value] of Object.entries(entry.columns)) {
        places.set(value, [...(places.get(value) ?? []), { schema, table, column, keys }]);
      }
    }
  }
  return places;
}
