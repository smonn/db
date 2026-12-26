import { quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Queryable } from "../../runtime/ports/index.ts";
import type { EjectAdapter, EncodedFile, ReplayStep } from "./format.ts";

const MIGRATION_FILENAME = /^(\d+)[^\n]*\.sql$/u;
// dbmate's Go regex uses ASCII whitespace and starts lines only after LF.
const MARKER = /(?:^|\n)--[ \t\n\f\r]*migrate:(?:up|down)(?=[ \t\n\f\r]|$)/u;

export function isDbmateMigration(filename: string): boolean {
  return MIGRATION_FILENAME.test(filename);
}

function encodeFile({ filename, body, noTransaction }: ReplayStep): EncodedFile {
  const version = MIGRATION_FILENAME.exec(filename)?.[1];
  if (version === undefined) throw new Error(`${filename}: dbmate would skip this filename`);
  if (MARKER.test(body)) throw new Error(`${filename}: body contains a dbmate migration marker`);
  const up = noTransaction ? "-- migrate:up transaction:false" : "-- migrate:up";
  return { filename, version, content: `${up}\n${body}\n-- migrate:down\n` };
}

export const dbmateEject: EjectAdapter = {
  encode(steps) {
    const files = steps.map((step) => encodeFile(step));
    const orderedNames = files.map(({ filename }) => filename).toSorted();
    const outOfOrder = files.find(({ filename }, index) => filename !== orderedNames[index]);
    if (outOfOrder !== undefined) {
      throw new Error(`${outOfOrder.filename}: dbmate filename order differs from replay order`);
    }
    return { files, losses: ["dbmate does not enforce the source hash chain."] };
  },
};

export async function dbmateTable(tx: Queryable, urlSchema: string): Promise<string> {
  const schema = urlSchema === "" ? await currentSchema(tx) : urlSchema;
  return `${quoteIdentifier(schema)}.${quoteIdentifier("schema_migrations")}`;
}

async function currentSchema(tx: Queryable): Promise<string> {
  const { rows } = await tx.query("select current_schema() as schema");
  const schema = rows[0]!["schema"];
  return typeof schema === "string" ? schema : "public";
}

export async function dbmateVersions(
  tx: Queryable,
  table: string,
): Promise<readonly unknown[] | undefined> {
  const { rows } = await tx.query("select to_regclass($1) is not null as present", [table]);
  if (rows[0]!["present"] !== true) return undefined;
  const select = `select version from ${table} order by version`;
  return (await tx.query(select)).rows.map((row) => row["version"]);
}
