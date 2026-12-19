# Prior art for codemods to and from dbmate and Graphile Migrate

Research for issue #940 (child of the v0.6 map, #939). It records facts for the grilling tickets that choose the codemod set and the command surface. It makes no decisions.

## Sources and pins

Every claim cites a file in the tool's repository, read from a clone, or an official page. Where a claim comes from code, it names the file and symbol rather than a line, since lines shift.

- **dbmate v2.39.0** (tag `v2.39.0`, commit `200a14b0c5cc75414214716e06d77e89f8c205b8`, `pkg/dbmate/version.go`): <https://github.com/amacneil/dbmate/tree/v2.39.0>. I read `main` at `10b8a43` (2026-12-13). It differs from the tag only in the schema-dump privileges option (`README.md`, `pkg/dbmate/db.go`, `pkg/driver/postgres/postgres.go`), which nothing below depends on.
- **Graphile Migrate `v2.0.0-rc.7`** (commit `2cfadbbdb8865ff86db029d04b406a6c808b52b1`, 2026-10-15, `package.json` `2.0.0-rc.7`): <https://github.com/graphile/migrate/tree/v2.0.0-rc.7>. npm's `latest` dist-tag is still `1.4.1`, and the newest version on npm is `2.0.0-rc.6` (`pnpm view graphile-migrate versions`), so `rc.7` is a Git tag only. I diffed `v1.4.1` against `rc.7`: `src/hash.ts` and `src/header.ts` are identical, and the table DDL, the `Previous`/`Hash` headers, and the "last row by filename" logic match. Differences that matter are called out below.
- Postgres docs, simple query protocol: <https://www.postgresql.org/docs/current/protocol-flow.html> (section 54.2.2.1).

I did not run either tool against a database. Everything below is read from source or docs. A claim I inferred and did not trace is marked `UNVERIFIED`.

## dbmate

### On-disk layout

- **Names.** A file counts as a migration if it matches `^(\d+).*\.sql$`. The _version_ is the leading digits, kept as a string. Duplicate versions across directories are an error. (`pkg/dbmate/db.go`: `migrationFileRegexp`, `readMigrationFiles`.) `000001-create-users.sql` is valid and has version `000001`. `dbmate new` writes `<UTC yyyymmddhhmmss>_<name>.sql` (`NewMigration`).
- **Ordering.** Files sort by whole file name as a string, not by version (`readMigrationFiles`, `sort.Slice` on `FileName`). Fixed-width names sort the same either way.
- **Directory.** `--migrations-dir` / `-d`, default `./db/migrations`, repeatable (`README.md` options list; `db.MigrationsDir` is a slice).
- **Markers.** `-- migrate:up` and `-- migrate:down`, matched by `(?m)^--\s*migrate:up(\s*$|\s+\S+)` (`pkg/dbmate/migration.go`). Both are required: a missing one raises `ErrParseMissingUp` or `ErrParseMissingDown`, and `down` before `up` is an error. An empty `down` section is accepted (the `dbmate new` template is `-- migrate:up\n\n\n-- migrate:down\n\n`).
- **Before the first marker.** Only blank lines and `--` comment lines are allowed (`statementsPrecedeMigrateBlocks`). A header comment above `-- migrate:up` is therefore legal.
- **Several sections per file.** v2.39.0 accepts repeated `up`/`down` pairs in one file (`getMigrationSectionSubstrings`; README "multiple migrations in a single file").
- **No-transaction option.** Each marker takes `key:value` options. `-- migrate:up transaction:false` runs that section outside a transaction (`parseMigrationOptions`, `Transaction()` defaults true; README "Migration Options"). It is per section, and per direction.
- **Execution.** Each section's text runs as one `tx.Exec`, in its own transaction unless `transaction:false`. The version row is inserted only after the final section (`pkg/dbmate/db.go`, `migrate`).
- **Docs and code disagree.** The README says a multi-section file "either succeeds or fails as a whole". The code opens a separate transaction per section (`doTransaction` inside the section loop) and inserts the version after the last, so a failure in section 2 leaves section 1 committed and no version row. I take the code as authoritative; I did not run it.
- **Locking.** Off by default. `--migration-lock` takes a session advisory lock (`migrationLockKey = 48372615`, `pkg/driver/postgres/postgres.go`) with a timeout, default 5 minutes. Ours is a different key (`76666326447283`, ADR-0008), so the two tools do not exclude each other.
- **Other files.** `db/schema.sql` is a `pg_dump --schema-only` plus an `INSERT INTO schema_migrations (version) VALUES ...` block (`schemaMigrationsDump`). `dbmate up` rewrites it unless `--no-dump-schema`.

### Applied-state table

- **DDL.** `create table if not exists <schema>.schema_migrations (version varchar primary key)` (`CreateMigrationsTable`). The README shows `VARCHAR(255)`; the code says `varchar`. One column. No hash, no filename, no timestamp.
- **Name and schema.** Default `schema_migrations`, set by `--migrations-table` / `DBMATE_MIGRATIONS_TABLE`, which may be `schema.table`. Without a schema, dbmate uses the first entry of the URL's `search_path`, else `current_schema()`, else `public` (`migrationsTableNameParts`).
- **Row meaning.** A row means "the file whose leading digits equal `version` has been applied". Renaming a file after its digits does nothing (README note under "Migrations").
- **Writes.** `insert ... (version) values ($1)` on apply, `delete ... where version = $1` on rollback (`InsertMigration`, `DeleteMigration`).

### When files and table disagree

All from `pkg/dbmate/db.go` (`migrate`, `Status`, `Rollback`, `appliedMigrationsWithoutFile`, `markAppliedMigrations`).

- **Pending set.** A file is pending iff its version string is absent from the table. Applied order plays no part, so a file with a lower version than applied ones is simply applied (README "Running Migrations", issue #159 linked there). `--strict` refuses that case.
- **Row with no file.** Non-strict: ignored by `up`; `status` prints `[?] <version> (file not found)` and counts it applied. `--strict` makes `status` fail and `rollback` refuse when the latest applied file is missing.
- **Edited file.** Never detected. There is no hash.
- **Empty table, files present.** Every file is pending. Pointing dbmate at an existing database without backfilling `schema_migrations` re-runs everything.
- **What an eject must leave.** A table holding exactly the leading-digit versions of the applied files (for `000001-create-users.sql`, `'000001'`). Rows may be inserted in any order; there is no foreign key.

### What import drops or keeps

| dbmate has                                                                      | Our format (ADR-0008, ADR-0020)                                   | Consequence                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `down` sections                                                                 | none; migrations are forward-only (GLOSSARY: Committed migration) | An import drops them. `UNVERIFIED`: whether the maintainer wants a warning when a down section is non-empty.                                                                                                                                                                                                                                                                                                                                    |
| Several up/down pairs per file                                                  | one file, one transaction, one tracking row                       | Import must either concatenate (one transaction, changing dbmate's per-section atomicity) or split into several of our files (one dbmate version becomes several of our rows).                                                                                                                                                                                                                                                                  |
| `transaction:false` on a section                                                | `--! no-transaction`, which allows one statement per file         | A no-transaction section beyond a single statement has no home. Postgres runs a multi-statement simple query as one implicit transaction, so `CONCURRENTLY` fails there (Postgres docs 54.2.2.1; ADR-0020 cites 25001). dbmate's README does not state a one-statement rule. `UNVERIFIED`: that dbmate's driver (`lib/pq`) uses the simple protocol for a plain `Exec`. A mixed file (transactional and no-transaction sections) must be split. |
| Timestamp versions (`20151127184807`)                                           | gapless sequence from 1, name `NNNNNN-slug.sql`                   | Import renumbers by sorted order. Our filename regex `^(\d+)-[^/]+\.sql$` (`src/runtime/internal/migration-file.ts`) needs a slug, which dbmate does not require, so a name with no text after the digits needs a made-up slug.                                                                                                                                                                                                                 |
| `version` only                                                                  | `sequence`, `filename`, `hash`, `previous_hash`, `applied_at`     | Hash and previous hash are computed from the files. `applied_at` is unknown; the column default `now()` is the only honest value.                                                                                                                                                                                                                                                                                                               |
| Applied set not a prefix of file order                                          | recorded rows must be a prefix of the chain (ADR-0008)            | A dbmate project with a late-applied low-version file cannot import its table as is.                                                                                                                                                                                                                                                                                                                                                            |
| Other drivers, `schema.sql`, `dump`/`load`, `--migrations-table`, multiple dirs | none                                                              | Out of scope for import. `UNVERIFIED`: whether a custom table name should be an import flag.                                                                                                                                                                                                                                                                                                                                                    |

### What an eject loses or must add

- **Add** `-- migrate:up` above the body and an empty `-- migrate:down` below (dbmate refuses a file without it). The `--! Previous` and `--! Hash` headers may stay as leading comments, or be stripped.
- **Add** `transaction:false` to the `up` marker for a `--! no-transaction` file.
- **Lose** the chain: dbmate never checks it, and a hand edit stops being caught.
- **Rename?** Our `000001-...` names are valid dbmate versions, so no rename is required. The result sorts and applies correctly, but a dbmate user who later runs `dbmate new` gets a 14-digit timestamp, which sorts after `000123` as a string, and `--strict` compares version strings the same way.
- **Backfill** `schema_migrations` with one row per applied file, from our `smonn_db.migrations`, as ADR-0008 already says.
- **Our own rows** (`smonn_db.migrations`, `current`) stay behind. dbmate ignores them.

## Graphile Migrate

### On-disk layout

- **Folder.** `migrations/` (setting `migrationsFolder`), with `committed/`, `current.sql` (or a `current/` folder of numbered files), and `fixtures/` for `--!include` (`README.md` sections "Usage" and "Configuration"). Config lives in `.gmrc` (JSON5), `.gmrc.js`, or `.gmrc.cjs` (`src/commands/_common.ts`).
- **Names.** `^([0-9]+)(-[-_a-zA-Z0-9]*)?\.sql$` (`src/migrationFilename.ts`). Optional zero-padded number, optional slug. `commit` writes `padStart(6, "0")` plus `-<slug>` from the message (`src/commands/commit.ts`). Our `000001-create-users.sql` matches, if the slug stays within `[-_a-zA-Z0-9]`. `UNVERIFIED`: the slug alphabet our `commit` produces; the committed filename check only requires `[^/]+`.
- **Ordering.** In rc.7, by parsed number (`getMigrationListings`). In v1.4.1, by `localeCompare` on the file name (`git show v1.4.1:src/migration.ts`). The two differ if widths are mixed.
- **Headers.** Lines at the top matching `^--! ([A-Z][a-zA-Z0-9_]*)(?::(.*))?$` (`parseMigrationText`). A committed file needs `Previous` (`-` for the first) and `Hash`, optionally `Message` and `AllowInvalidHash`. A blank line must follow the headers, else `there should be two newlines after the headers section`. Unknown capitalised headers are kept and passed through.
- **Down sections.** None. The README says migrations are "roll-forward only". `uncommit` is a development command that moves the last file back to `current.sql`.
- **No-transaction.** `--! no-transaction` as the first line of the body, after the blank line (`src/header.ts`, `isNoTransactionDefined` tests the first line). It starts with a lowercase letter, so the header regex does not parse it as a header: it stays in the body and is hashed with it. The file must hold one statement (README "Disable Transaction").
- **Other constructs in committed files.** `:PLACEHOLDER` tokens replaced at run time from `.gmrc` `placeholders`, with `:DATABASE_NAME` and `:DATABASE_OWNER` built in (`slowGeneratePlaceholderReplacement`). `--!include` lines are expanded when `commit` runs, wrapped in `--! Included <path>` / `--! EndIncluded <path>` markers (`compileIncludes`). Hooks in `.gmrc` run at migrate time and are not in the migration files: `beforeAllMigrations`, `afterAllMigrations`, `beforeReset`, `afterReset`, `beforeCurrent`, `afterCurrent`.
- **Files are mode 440** after `commit` (`fsp.chmod(..., "440")`).
- **Locking.** `pg_try_advisory_lock('4727445306447283')`; if taken, the run fails with `Failed to get exclusive lock`, it does not wait (`src/pgReal.ts`). dbmate and ours differ.

### Applied-state table and hash

- **DDL** (`_migrateMigrationSchema`, `src/migration.ts`):
  ```sql
  create schema if not exists graphile_migrate;
  create table if not exists graphile_migrate.migrations (
    hash text primary key,
    previous_hash text references graphile_migrate.migrations,
    filename text not null,
    date timestamptz not null default now()
  );
  create table if not exists graphile_migrate.current (
    filename text primary key default 'current.sql',
    content text not null,
    date timestamptz not null default now()
  );
  ```
  The schema name is fixed. `graphile_migrate.current` holds the last-run `current.sql` for `watch` and is not part of committed state.
- **Row.** `hash` and `previous_hash` copy the file's headers. `filename` is the number plus `.sql` with the slug dropped (`000001.sql`; `getMigrationListings`: `migrationNumberString + ".sql"`). `date` is the apply time. One insert runs in the same transaction as the file, or on its own for a no-transaction file (`runStringMigration`).
- **Hash function** (`src/hash.ts`, `calculateHash`): `"sha1:" + sha1( (previousHash || "") + "\n" + body.trim() ).trim() + "\n")`. In bytes, the input is `previousHash`, `\n`, the trimmed body, `\n`, with the whole string trimmed first, so a first file has no leading newline.
  - `previousHash` is the previous file's `Hash` header value including the `sha1:` prefix (`commit.ts`: `calculateHash(body, lastMigration && lastMigration.hash)`).
  - `body` is the text below the headers, with `.trim()` and a trailing `\n` (`parseMigrationText`). `Previous`, `Hash`, `Message` and any other `--! Capitalised` header are outside it. `--! no-transaction` is inside it.
  - It runs over the file after `--!include` expansion but before placeholder replacement (`commit.ts` hashes `contents.compiled`; placeholders are replaced later, at run time).
- **Algorithm is fixed to SHA-1.** `calculateHash` has an `algorithm` parameter, but `readMigration`/`runCommittedMigration` and `commit` call it without one.

### Relation to ADR-0008

I ran the formulas on sample bodies. The bytes our migrator hashes (ADR-0008, `migrationHash` in `src/runtime/internal/migration-file.ts`) equal Graphile's input except for two things:

1. **First file.** Ours is `"\n" + body`; Graphile's is `body`, because its outer `.trim()` removes the leading newline. For later files, and for no-transaction files, the inputs are byte-identical (`previous\n` + optional `--! no-transaction\n` + body).
2. **Algorithm.** Ours is `sha256:`, Graphile's is `sha1:`.

So an eject must rehash the entire chain with SHA-1 and rewrite every `Previous` and `Hash`. An import must do the opposite.

### When files and table disagree

All from `src/migration.ts` (`getAllMigrations`, `getMigrationsAfter`, `getLastMigration`, `runCommittedMigration`) and `src/commands/migrate.ts`.

- **How the tool picks pending files.** It reads one row: `select ... from graphile_migrate.migrations order by filename desc limit 1`. Pending files are those with `filename > last.filename` (string compare of `000001.sql`). **The stored hash is never compared with the file's hash**, and no other row is read. This holds in v1.4.1 as well.
- **Chain check.** `getAllMigrations` verifies every file's `Previous` equals the prior file's `Hash` header, and the first has `-` (`Migration ... expected a previous migration`). It reads headers only; it does not recompute hashes.
- **Hash recheck.** `runCommittedMigration` recomputes the hash of each pending file and throws `Hash for <file> does not match ... has the file been tampered with?` unless the file carries `--! AllowInvalidHash`. Already-applied files are not rechecked at `migrate`; a full replay (`commit` runs `reset` and `migrate` on Graphile's scratch database) rechecks them all.
- **Empty table, files present.** Every file runs. Pointing Graphile at an existing database without a backfill re-runs the history.
- **Row ahead of the files, or a file gap.** A row whose filename sorts after every file means nothing is pending and no error. Files may skip numbers.
- **Foreign key.** `previous_hash` references `migrations(hash)`. The next apply inserts the last file's hash as `previous_hash`, so that row must exist. A backfill must insert in order, and the last applied file's row at minimum.
- **What an eject must leave.** Every file rewritten with `sha1:` hashes. `--! no-transaction` moved below the blank line into the body, since our placement (directly under `--! Hash`, no blank line) is a `two newlines` error in Graphile. A `.gmrc` with at least `connectionString`, or `DATABASE_URL` in the environment (`parseSettings`; `migrate` calls it with `shadow` false, so the shadow connection string is not required, and `rootConnectionString` defaults to `postgres:///template1`). `databaseOwner` must be derivable from the connection string user or set. A `graphile_migrate.migrations` row per applied file in order, with `filename` as `NNNNNN.sql`, `hash`, `previous_hash`, and `date` from our `applied_at`. `commit`, `reset` and `watch` need the shadow and root databases; `migrate` does not.

### What import drops or keeps

| Graphile has                                            | Our format                                          | Consequence                                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SHA-1 chain                                             | SHA-256 chain                                       | Rehash. A tampered Graphile file (hash header not matching its body) can only be spotted before rehashing. Import should verify the SHA-1 chain first. |
| `--! AllowInvalidHash`                                  | no override in v0.1 (ADR-0008)                      | The file's header is stale by design. Import must refuse or rehash and drop the flag.                                                                  |
| `--! Message`                                           | none; the slug is in the file name                  | Keep as the slug source.                                                                                                                               |
| `:PLACEHOLDER` tokens                                   | none; files run as plain SQL (ADR-0002)             | Import must refuse, or substitute values at import and lose the portability.                                                                           |
| `--! Included`/`EndIncluded` markers                    | none                                                | Harmless text in a comment; an import can leave it or strip it, but stripping changes the hash input.                                                  |
| `--!include` in `current.sql`                           | none                                                | Current is out of any committed-state import.                                                                                                          |
| Actions (`afterReset` etc.)                             | none                                                | No equivalent. They are not files in `committed/`. An import cannot carry them and must say so.                                                        |
| `current.sql` content                                   | Current migration, our own format (`--! Generated`) | Can be carried over as-is only if it is a plain body. `UNVERIFIED`: how `current/` folders (several numbered files) map.                               |
| Missing slug (`000001.sql`)                             | slug required                                       | Invent one.                                                                                                                                            |
| Number gaps, mixed widths                               | gapless from 1 (ADR-0008)                           | Renumber.                                                                                                                                              |
| `date`                                                  | `applied_at`                                        | Direct.                                                                                                                                                |
| Files with a body that starts with `--! no-transaction` | header `--! no-transaction` under `--! Hash`        | Move the line. Both allow one statement. Our hash includes the line, as theirs does.                                                                   |
| `previous_hash` FK                                      | `previous_hash` FK (same shape)                     | Direct, after rehash.                                                                                                                                  |

### What an eject loses

- Placeholders, includes and hooks, if they were ever used; ours had none to lose.
- Nothing structural otherwise: the chain, headers and no-transaction option all map. The loss is the SHA-256 chain, replaced by a weaker SHA-1 one, and our `current` and `smonn_db` schema, which Graphile ignores.

## Compatibility summary

|                           | dbmate                                 | Graphile Migrate                                                                           |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Our file name valid as is | yes                                    | yes (slug alphabet permitting)                                                             |
| Our headers valid as is   | yes, as comments above `-- migrate:up` | no: sha256 fails the hash check; `--! no-transaction` placement fails the blank-line check |
| Hash chain                | none                                   | SHA-1, same input as ours except for the first file                                        |
| Down sections             | required marker, empty is fine         | none                                                                                       |
| Applied state             | one `version` column                   | `hash`, `previous_hash`, `filename`, `date`                                                |
| Drift tolerance           | high: any applied set, edits unseen    | tolerates holes and mismatched hashes at `migrate`, refuses a bad hash on a pending file   |
| No-transaction            | per-section `transaction:false`        | first body line `--! no-transaction`, one statement                                        |
| Lock                      | opt-in, key 48372615, waits            | always, key 4727445306447283, fails fast                                                   |

## Open questions for later tickets

For the codemod-set ticket:

1. **Which direction first?** dbmate's table holds only versions and its files carry no hash, so an eject is nearly lossless and an import is where the mapping questions sit. Graphile's hash chain is ours with a different digest, so both directions are mechanical but need a full rehash. ADR-0008 sketches only the eject to dbmate.
2. **Is Graphile in v0.6 at all?** It is a Git tag `2.0.0-rc.7` with npm `latest` at 1.4.1 and `rc` at 2.0.0-rc.6. Which version does the codemod target, and does it test against both? The file format and table are the same in 1.4.1 and rc.7; the listing order differs.
3. **Graphile imports and placeholders.** Refuse a project that uses placeholders, `--!include`, or hooks, or convert and warn? Does the codemod need to read `.gmrc` (JSON5 or JS) to find out?

For the command surface and conversion tickets:

4. **dbmate multi-section files.** Concatenate or split? Splitting changes the applied-state mapping (one dbmate row, several of ours). The README and code disagree about atomicity.
5. **dbmate mixed or multi-statement `transaction:false`.** Refuse, split, or leave to the user?
6. **dbmate down sections.** Drop silently, drop with a warning, or refuse when non-empty?
7. **Renumbering and the applied table.** Timestamp versions become 1..N. Does the import also rewrite the project's applied table (in a database the user points the codemod at), or only files, leaving the user to run `reset`? A dbmate project where the applied set is not a prefix of file order cannot satisfy ADR-0008's prefix rule as is.
8. **Where does the codemod touch the database?** Files only, or files plus the applied-state backfill (ADR-0008 says eject "backfills `schema_migrations`")? Import needs read access to the other tool's table to learn which files are applied, and our migrator creates `smonn_db.migrations` on first run.
9. **Eject output.** Does eject overwrite in place or write to a new folder? For Graphile it must rewrite every file's headers, and for dbmate it only adds markers. Does it write a `.gmrc`?
10. **Eject and the Current migration.** An uncommitted `current.sql` has no place in either tool's committed layout (Graphile has its own `current.sql`, dbmate has none). Refuse, commit first, or copy?
11. **Table name flags.** dbmate's `--migrations-table` and `search_path`, and Graphile's fixed schema. Does a codemod flag exist for a non-default table?
12. **Locking.** The three keys differ and none excludes another. Does the eject or import require no running migrator?

## Not checked

- Behavior of either tool against a live database.
- `lib/pq`'s simple-versus-extended protocol choice for a plain `Exec` (see the dbmate table).
- Whether the maintainer's projects use placeholders, includes or hooks.
- Prisma, Drizzle and other tools (tickets elsewhere in the map).
