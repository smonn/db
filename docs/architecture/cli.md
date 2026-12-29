# CLI

Config and command dependencies for `smonndb` (ADR-0014, ADR-0015, ADR-0016). [Diff engine](diff-engine.md) covers how generate builds SQL.

## Config

`--config <path>` defaults to `smonndb.config.ts` in the working directory. Config and Definition use erasable TypeScript (ADR-0014). `definition` and `migrations` resolve from the config folder. The Definition exports `defineDatabase(...)` as default (ADR-0010).

```ts
export default defineConfig({
  definition: "./db/definition.ts",
  migrations: "./db/migrations",
  url: process.env.DATABASE_URL,
  trackingSchema: "smonn_db", // optional, the default
  strict: false, // optional, the default
});
```

Commands use `util.parseArgs`. Select the Database through config or the environment it reads.

## Output

Text results go to stdout and errors to stderr. Exit codes are 0 on success, 1 on refusal or failure, and 2 on misuse.

`generate --watch` prints an append-only log on stdout; a failed run's error and `kept the Dev database` line go to stderr. Colors need both streams on a TTY; non-empty `NO_COLOR` disables them, non-empty `FORCE_COLOR` overrides (`0` and `false` are off).

`--json` prints one document to stdout, including for usage errors (ADR-0033). The document carries `command`, `ok`, and a failure's `error`. `@smonn/db/dev` exports document types and dev errors.

`generate --watch --json` prints NDJSON, one `WatchEvent` per line, told apart by `event`: `started` (`at`, `definition`, `migrations`), a `run` per run, then `stopped` (`at`). A `run` holds `at`, `trigger` (the paths that started it, empty at start), `durationMs`, and `ok`. A good run adds `outcome` (`initial`, `changed`, `unchanged`, `fixed`) and the `GenerateDocument`. A failed run adds `keptFrom` (the last good run's `at`, null before one) and a `FailureDocument`, whose `catch_up_failed` or catch-up `unmodeled_blocker` error holds the file and Hazards generate settled. `stopped` is the last event, and the plain log's `stopped` line the last, printed only after `started`. A second watcher prints one `locked` failure document (`lock: "watch"`), a lost watcher-lock session a `failed` one, not `stopped`; both exit 1.

## generate

ADR-0003, ADR-0011, ADR-0013, ADR-0016, and ADR-0025.

```mermaid
sequenceDiagram
  participant CLI as dev/cli
  participant Gen as dev/generate
  participant Shadow as dev/shadow
  participant Diff as dev/diff
  participant FS as FileSystem port
  participant DB as Driver port

  CLI->>Gen: Definition, config
  Gen->>FS: read Committed migrations
  Gen->>Shadow: build Shadow database from them
  Shadow->>DB: run Committed migrations
  Gen->>Shadow: build Definition database from the Definition's DDL
  Gen->>DB: introspect both databases
  Gen->>Diff: Shadow catalog vs Definition catalog
  Diff-->>Gen: Current migration SQL, what it drops or retypes
  Gen->>DB: scan the Shadow's pg_depend from those, stop on any Unmodeled blocker
  Gen->>DB: apply it to the Shadow, introspect, require no diff
  Gen->>FS: write Current migration
  Gen->>DB: if behind, replay the new files, or diff it against the Shadow
```

A fresh Worker loads the Definition within 10 seconds. Generate writes `<migrations>/current.sql`, or deletes it on no diff, then catches up the Dev database. It prints the file and its Hazards, then a Dev database line and each Hazard it applied; a failed catch-up prints the file and Hazards, then exits 1. `--json` prints `GenerateDocument`: `file`, `hazards`, `hints`, `devDatabase`.

### Hand edits

Generate writes `--! Generated: sha256:<hex>` over the body it produced. A body that no longer matches counts as hand-edited, and generate stops overwriting it (ADR-0003): it keeps the file, replays it as written, and prints how it differs from the generation. It runs the edit in the Shadow instead of the generated body, so a SQL error fails before the Dev database is touched, and a leftover difference from the Definition prints as a warning (ADR-0013), or under `strict: true` fails the run first (ADR-0031). Deleting `current.sql` resumes generation.

### Dev database catch-up

Generate compares the hashes in `smonn_db.migrations` with the Committed chain, as `commit` does, and `smonn_db.current` with the Current migration. Matching markers mean no work; an empty, unmarked Database resets (ADR-0016). With no Current migration recorded and rows prefixing the chain, it replays the new Committed files and `current.sql` as written. Otherwise it diffs the Dev database against the Shadow holding the Current migration, keeping data, and names files that skipped replay. Steps, markers, and the zero-diff check share one transaction, which a failure rolls back, naming `reset`.

An Unmodeled blocker on the Dev database stops both paths (ADR-0025) as `unmodeled_blocker`, with the file, naming the lossy `reset` last. A replay skips objects its files built.

The diff runs nothing from a skipped file, so a rename or backfill only it made, undeclared in the Definition, lands as a drop and add with a `data_loss` Hazard (ADR-0030).

### Watch

`--watch` runs generate at start, then after each change (ADR-0032). File events and a 250 ms timer prompt file-stat checks, which decide what runs after 100 ms of quiet. Changes mid-run queue one rerun. Watch ignores `current.sql` holding its own last write. A failed run keeps the last good Dev database. Ctrl-C lets a run in flight report before `stopped`; a second exits at once.

## commit

ADR-0003, ADR-0008, and ADR-0015.

```mermaid
sequenceDiagram
  participant CLI as dev/cli
  participant Gen as dev/generate
  participant FS as FileSystem port
  participant DB as Driver port

  CLI->>Gen: commit, accepted Hazard kinds
  Gen->>DB: require smonn_db.current to match the Current migration
  Gen->>FS: write next Committed migration with hash-chain header, delete the Current migration
  Gen->>DB: record it in smonn_db.migrations, clear smonn_db.current
```

`commit <slug>` freezes `current.sql` into `<next>-<slug>.sql`, with a kebab-case slug, and replaces the Generated header with ADR-0008's Previous and Hash headers. It refuses with no `current.sql`, when dev hasn't replayed the file, for any Hazard kind missing from `--accept <kind,...>`, or for a near-miss Hazard comment ([Hazards](diff-engine.md#hazards)). It runs no Shadow replay, because the user decides when dev resets, and the `smonn_db.current` check already shows dev replayed this same file. It records the new file and clears `smonn_db.current` in one dev transaction.

## migrate

ADR-0007, ADR-0016, and ADR-0025.

```mermaid
sequenceDiagram
  participant CLI as dev/cli
  participant Mig as runtime/migrator
  participant DB as Driver port

  CLI->>Mig: MigrationSource, Driver
  Mig->>DB: take advisory lock, read which Committed migrations ran
  Mig->>Mig: verify hash chain, plan the rest
  Mig->>DB: refuse if smonn_db.current holds a row and any are pending
  Mig->>DB: run each remaining Committed migration
```

`migrate` runs the runtime migrator against `url`. When an object outside the Definition blocks a drop or retype (`2BP01`, `0A000`), the error names the file and its blockers, through the mapping in `runtime/internal` that generate's Shadow check shares.

## reset

ADR-0016.

```mermaid
sequenceDiagram
  participant CLI as dev/cli
  participant Gen as dev/generate
  participant FS as FileSystem port
  participant DB as Driver port

  CLI->>Gen: reset, --erase if given
  Gen->>DB: require a marked or empty Database, unless --erase
  Gen->>DB: drop every non-system schema
  Gen->>DB: create smonn_db.current, marking it a Dev database
  Gen->>FS: read Committed migrations and the Current migration
  Gen->>DB: replay them as written
```

`reset` drops the extensions that live outside `pg_catalog` or own a schema, then every non-system schema. It recreates `public` as template0 ships it, so the Dev database starts where the Shadow does, then replays the Committed migrations and `current.sql` as written, without regenerating. `--erase` lets it run on an unmarked, non-empty Database.

## verify

`verify` checks the hash chain of the Committed migration files offline, with no database.

## rebase

ADR-0008.

```mermaid
sequenceDiagram
  participant CLI as dev/cli
  participant Gen as dev/generate
  participant Src as MigrationSource port
  participant Git as git
  participant FS as FileSystem port

  CLI->>FS: require the migrations folder
  CLI->>Git: resolve --onto, or the remote's default branch
  CLI->>Git: list the folder's changed, untracked, and gitignored paths
  CLI->>Gen: rebase, with those paths and a MigrationSource that dev/cli builds over git
  Gen->>Gen: refuse any top-level .sql or .sql.tmp path but current.sql
  Gen->>Src: list the base ref's Committed migrations
  Src->>Git: ls-tree and cat-file at the base ref
  Gen->>FS: read the Committed migrations
  Gen->>Gen: require every base file, check the moving files' chain, rewrite them onto the base tip, verify the result
  Gen->>FS: write each moved file to a temporary name and rename it into place, each after any moving file at its new name, then remove their old names
```

`rebase` moves the Committed migrations that the base ref lacks onto its tip, rewriting their sequence and headers offline and with no database. `--onto <ref>` names the ref, by default `refs/remotes/origin/HEAD`. `dev/cli` reads the ref's files with `git ls-tree` and `git cat-file`, and needs git 2.30 or newer for `rev-parse --end-of-options`. It writes nothing and refuses when:

- the folder is missing or gitignored;
- git shows a changed, untracked, or gitignored top-level `.sql` or `.sql.tmp` file in it other than `current.sql`;
- the base ref's chain is broken;
- the folder lacks a base file, or holds a same-named file with different content;
- a moving file no longer matches its Hash, or the moving files don't chain from a base file;
- the result fails the final verify.

## eject

`eject dbmate` preflights with read-only Database access (ADR-0035, ADR-0036). `--dry-run` previews the plan. `--json` emits an `EjectDocument`.

The Node adapter publishes or keeps byte-identical files. The host creates missing bookkeeping and backfills applied versions in one transaction. Eject runs no migration SQL.

`bookkeeping.createSchema` names a missing schema, quoted, or is `null`. An existing `schema_migrations.version` must be non-generated `text` or `varchar`, wide enough for all planned versions including leading zeros.

## import

`import dbmate` splits each dbmate `up` section into a Committed file, keeping its transaction setting and applied status. Files are renumbered from `000001` in dbmate filename order. `--dry-run` previews the plan after read-only preflight. `--json` emits an `ImportDocument`.

Import publishes files without overwrites, then backfills the applied prefix in one Tracking schema transaction. It keeps dbmate's files and ledger, runs no migration SQL, and creates no `current` table. A retry fills missing files if there are no destination rows. A matching destination needs no writes. Conflicts cause a refusal.

Backfill refuses required columns supplied only by triggers.

## No-transaction files

A hand edit can open `current.sql` with `--! no-transaction` (ADR-0020). Commit places it below `--! Hash` and hashes it. Use one statement per file. Postgres runs multi-statement scripts in an implicit transaction and refuses `CONCURRENTLY` with 25001.

`migrate` records the file as `started`, runs it in autocommit, then sets `applied`, or `failed` with Postgres's message, and refuses to run anything while the last row is `started` or `failed`. The Shadow check runs a hand edit without the header inside a transaction, so it fails there as it would in `migrate`, with a hint to add the header.

`reset` commits what it replayed so far, runs the file in autocommit, and replays the rest in a new transaction, so a failure after such a file leaves the Dev database wiped and partly replayed. Generate never emits `CONCURRENTLY` and never splits a diff across files, so changes that need two Committed files take two `commit`s.

## Concurrency

`generate`, `commit`, and `reset` share a Dev database `pg_try_advisory_lock`. A second run exits at once and names the lock. Reset also takes the migrator's lock so `migrate` waits for its wipe and replay. Commands polling for that lock print `waiting for the migrator's lock` to stderr.

`generate` holds the migrator's lock from its Dev database check until the run ends, Shadow work included, and `commit` from before its check until the run ends.

Under `--watch`, each run takes the Dev and migrator locks on its own session, and a third advisory key, `WATCH_LOCK_KEY`, held for the whole watch, refuses a second watcher.
