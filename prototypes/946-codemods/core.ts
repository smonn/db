export type Migration = {
  readonly name: string;
  readonly forward: string;
  readonly transactional: boolean;
  readonly applied: boolean;
};

export type DbmateMigration = Migration & { readonly down: string };

export type Plan = {
  readonly files: readonly Migration[];
  readonly appliedKeys: readonly string[];
  readonly losses: readonly string[];
};

export const dbmateHistory: readonly DbmateMigration[] = [
  { name: "20260101010101-a.sql", forward: "create table a (id int)", down: "drop table a", transactional: true, applied: true },
  { name: "20260101010102-b.sql", forward: "create index concurrently b on a (id)", down: "", transactional: false, applied: false },
];

export function plan(files: readonly Migration[], losses: readonly string[]): Plan {
  return { files, appliedKeys: files.filter((file) => file.applied).map((file) => file.name.split("-")[0]!), losses };
}
