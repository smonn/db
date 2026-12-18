import type { Columns } from "./column.ts";

export type Place = {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  /** The table's primary key, which a composite foreign key must point at. */
  readonly primaryKey: readonly string[];
};

export type Places = ReadonlyMap<unknown, readonly Place[]>;

type Tables = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

function hasColumns(
  entry: unknown,
): entry is { readonly columns: Columns; readonly primaryKey: readonly string[] } {
  return typeof entry === "object" && entry !== null && "columns" in entry && "primaryKey" in entry;
}

/** Records where each column value lives; `defineDatabase` is the first point where tables have names. */
export function placesOf(schemas: Tables): Places {
  const places = new Map<unknown, Place[]>();
  for (const [schema, tables] of Object.entries(schemas)) {
    for (const [table, entry] of Object.entries(tables)) {
      if (!hasColumns(entry)) continue;
      const { columns, primaryKey } = entry;
      for (const [column, value] of Object.entries(columns)) {
        places.set(value, [...(places.get(value) ?? []), { schema, table, column, primaryKey }]);
      }
    }
  }
  return places;
}
