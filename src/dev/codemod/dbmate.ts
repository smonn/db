import { migrationSqlTokens, quoteIdentifier } from "../../runtime/internal/index.ts";
import type { Driver, Queryable } from "../../runtime/ports/index.ts";
import type { EjectAdapter, EncodedFile, ImportAdapter, ReplayStep } from "./format.ts";

const MIGRATION_FILENAME = /^(\d+)[^\n]*\.sql$/u;
// dbmate's Go regex uses ASCII whitespace and starts lines only after LF.
const MARKER = /(?:^|\n)--[ \t\n\f\r]*migrate:(up|down)(?=[ \t\n\f\r]|$)([^\n]*)/u;

export function isDbmateMigration(filename: string): boolean {
  return MIGRATION_FILENAME.test(filename);
}

export const dbmateImport: ImportAdapter = {
  decode(files) {
    const versions = new Set<string>();
    const losses: string[] = [];
    const contents = new Map(files.map(({ filename, content }) => [filename, content]));
    const steps = files
      .map(({ filename }) => filename)
      .toSorted()
      .flatMap((filename) => {
        const version = MIGRATION_FILENAME.exec(filename)?.[1];
        if (version === undefined) return [];
        if (versions.has(version))
          throw new Error(`${filename}: duplicate dbmate version ${version}`);
        versions.add(version);
        const content = contents.get(filename)!;
        if (content.includes("\r\n")) losses.push(`${filename}: CRLF normalized to LF.`);
        const sql = content.replace(/^\uFEFF/u, "");
        return decodeSections(filename, version, sql, losses);
      });
    return { steps, losses };
  },
};

function decodeSections(filename: string, version: string, sql: string, losses: string[]) {
  const markers = [...sql.matchAll(new RegExp(MARKER, "gu"))];
  if (markers.length === 0)
    throw new Error(`${filename}: missing migrate:up and migrate:down markers`);
  const preamble = sql.slice(0, markers[0]!.index);
  if (preamble.split("\n").some((line) => !/^[ \t\f\r]*(?:--[^\n]*)?$/u.test(line))) {
    throw new Error(`${filename}: SQL before the first marker`);
  }
  if (preamble.includes("--"))
    losses.push(`${filename}: comments above the first marker are discarded.`);

  const steps: (ReplayStep & { version: string })[] = [];
  for (let index = 0; index < markers.length; index += 2) {
    const up = section(filename, markers, index, "up");
    const down = section(filename, markers, index + 1, "down");
    steps.push({
      filename,
      version,
      body: forwardSql(filename, sql.slice(up.start, up.end)),
      noTransaction: up.noTransaction,
    });
    if (sql.slice(down.start, down.end).trim() !== "") {
      losses.push(`${filename}: down section ${steps.length} is discarded.`);
    }
  }
  return steps;
}

function forwardSql(filename: string, body: string): string {
  for (const text of migrationSqlTokens(body)) {
    if (text.includes("\r\n") && /^['"$eE]/u.test(text)) {
      throw new Error(`${filename}: CRLF in quoted SQL would change forward replay`);
    }
  }
  // The next marker consumes the LF of the final line ending.
  return body.replaceAll(/\r(?=\n|$)/gu, "");
}

function section(
  filename: string,
  markers: RegExpExecArray[],
  index: number,
  direction: "up" | "down",
) {
  const marker = markers[index];
  if (marker === undefined) throw new Error(`${filename}: missing migrate:${direction} marker`);
  const [directive, actual, options] = marker;
  if (actual !== direction || directive.slice(1).includes("\n")) {
    throw new Error(`${filename}: expected a single-line migrate:${direction} marker`);
  }
  return {
    start: marker.index + directive.length,
    end: markers[index + 1]?.index,
    noTransaction: markerTransaction(filename, options!.trim()),
  };
}

function markerTransaction(filename: string, options: string): boolean {
  let noTransaction = false;
  for (const option of options.match(/[^ \t\f\r]+/gu) ?? []) {
    if (option !== "transaction:false" && option !== "transaction:true") {
      throw new Error(`${filename}: unknown marker option ${option}`);
    }
    noTransaction = option === "transaction:false";
  }
  return noTransaction;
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

export async function dbmateTable(
  tx: Queryable,
  urlSchema: string,
): Promise<{ table: string; createSchema: string | null }> {
  const schema = urlSchema === "" ? await currentSchema(tx) : urlSchema;
  const quoted = quoteIdentifier(schema);
  const { rows } = await tx.query("select to_regnamespace($1) is null as missing", [quoted]);
  return {
    table: `${quoted}.${quoteIdentifier("schema_migrations")}`,
    createSchema: rows[0]!["missing"] === true ? quoted : null,
  };
}

async function currentSchema(tx: Queryable): Promise<string> {
  const { rows } = await tx.query("select current_schema() as schema");
  const schema = rows[0]!["schema"];
  return typeof schema === "string" ? schema : "public";
}

// PostgreSQL includes a four-byte header in varchar's type modifier.
const VERSION_COLUMN = `select exists (
  select from pg_catalog.pg_attribute
  where attrelid = $1::regclass and attname = 'version' and attgenerated = ''
    and atttypid in ('pg_catalog.text'::regtype, 'pg_catalog.varchar'::regtype)
    and (atttypmod = -1 or atttypmod >= $2 + 4)
) as compatible`;

export async function dbmateVersions(
  tx: Queryable,
  table: string,
  files: readonly Pick<EncodedFile, "version">[],
  role: "source" | "destination" = "destination",
): Promise<readonly unknown[] | undefined> {
  const { rows } = await tx.query("select to_regclass($1) is not null as present", [table]);
  if (rows[0]!["present"] !== true) return undefined;
  const width = files.reduce((max, file) => Math.max(max, file.version.length), 0);
  const column = await tx.query(VERSION_COLUMN, [table, width]);
  if (column.rows[0]!["compatible"] !== true) {
    throw new Error(`${role} table ${table} cannot preserve version strings`);
  }
  return readVersions(tx, table);
}

async function readVersions(tx: Queryable, table: string): Promise<readonly unknown[]> {
  const select = `select version from ${table} order by version`;
  return (await tx.query(select)).rows.map((row) => row["version"]);
}

export function checkDestinationVersions(
  table: string,
  versions: readonly string[],
  recorded: readonly unknown[],
): void {
  const expected = new Set<unknown>(versions);
  for (const version of recorded) {
    if (!expected.delete(version)) {
      throw new Error(`destination table ${table} has unexpected version ${String(version)}`);
    }
  }
  const missing = versions.find((version) => expected.has(version));
  if (missing !== undefined) {
    throw new Error(`destination table ${table} is missing version ${missing}`);
  }
}

export async function backfillDbmate(
  driver: Driver,
  table: string,
  {
    createSchema,
    createTable,
    insertVersions,
  }: { createSchema: string | null; createTable: boolean; insertVersions: readonly string[] },
): Promise<void> {
  if (!createTable && insertVersions.length === 0) return;
  await driver.transaction(async (tx) => {
    if (createSchema !== null) {
      const create = `create schema ${createSchema}`;
      await tx.execute(create);
    }
    if (createTable) {
      const create = `create table ${table} (version varchar primary key)`;
      await tx.execute(create);
    } else {
      const lock = `lock table ${table} in share row exclusive mode nowait`;
      await tx.execute(lock);
    }
    const insert = `insert into ${table} (version)
      select unnest($1::varchar[]) where not exists (select from ${table})`;
    const { count } = await tx.query(insert, [insertVersions]);
    if (count !== insertVersions.length) {
      throw new Error(`destination table ${table} did not accept the planned versions`);
    }
    await tx.execute("set constraints all immediate");
    checkDestinationVersions(table, insertVersions, await readVersions(tx, table));
  });
}
