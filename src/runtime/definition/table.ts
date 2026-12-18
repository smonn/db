import type { Columns } from "./column.ts";
import type { Domain } from "./domain.ts";
import type { Enum } from "./enum.ts";
import type { ForeignKey } from "./foreign-keys.ts";
import type { Generation } from "./generations.ts";
import type { TableIndex } from "./indexes.ts";
import type { DeclaredForeignKey } from "./references.ts";
import type { KeySet } from "./table-extras.ts";
import type { UniqueConstraint } from "./table-keys.ts";

/** Where a type sits in the Database, as SQL names it. */
export type TypeName = { readonly schema: string; readonly name: string };

/** A table without its name or schema, which `defineDatabase` gives it. */
export type TableDefinition<
  C extends Columns = Columns,
  K extends string = string,
  U extends KeySet = KeySet,
> = {
  readonly columns: C;
  /** The primary key's columns in key order, empty without one. */
  readonly primaryKey: readonly K[];
  /** Type-only: every column set the table declares unique, which a conflict target must name. */
  readonly "~keys": U;
  /** The primary key's constraint name when the Definition gives one; the catalog derives it otherwise. */
  readonly primaryKeyName: string | undefined;
  /** The unique constraints over two or more columns that the second callback declares. */
  readonly uniques: readonly UniqueConstraint[];
  /** The foreign keys the second callback declares; `defineDatabase` resolves them into `Table.foreignKeys`. */
  readonly declaredForeignKeys: readonly DeclaredForeignKey[];
  /** The indexes the second callback declares; a column's `.index()` stays in its state. */
  readonly indexes: readonly TableIndex[];
  /** The expression of each column `.generatedAs()` marked, by column key; the second callback's `generated` gives it. */
  readonly generations: Readonly<Record<string, Generation>>;
  /** The SQL name the second callback's `name` gave, which wins over the casing `defineDatabase` maps keys with. */
  readonly explicitName: string | undefined;
  /** The SQL name the table had before a rename, for generate to turn into a `RENAME`. */
  readonly renamedFrom: string | undefined;
};

export type Table<
  C extends Columns = Columns,
  K extends string = string,
  U extends KeySet = KeySet,
> = TableDefinition<C, K, U> & {
  /** The SQL names, as `defineDatabase` mapped them. */
  readonly schema: string;
  readonly name: string;
  /** Each column key's SQL name. */
  readonly columnNames: Readonly<Record<string, string>>;
  /** The SQL name of each domain in the Database, by the value a column's `domainType` holds. */
  readonly domainNames: ReadonlyMap<Domain, TypeName>;
  /** The SQL name of each enum in the Database, by the value a column's `enumType` holds. */
  readonly enumNames: ReadonlyMap<Enum, TypeName>;
  /** The foreign keys its columns and second callback declare: `columns` are keys, which the SQL view names in SQL, and `target` is named in SQL, as `schema` and `name` are. */
  readonly foreignKeys: readonly ForeignKey[];
};
