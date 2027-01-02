---
status: superseded by ADR-0037
---

# Migration file format, hash chain, and bookkeeping

Each Committed migration is one file named with a fixed-width sequence and a slug, such as `000001-create-users.sql`, holding two headers, `--! Previous: sha256:<hex>` (`-` for the first file) and `--! Hash: sha256:<hex>`, above plain SQL. The hash chain links each file to the one before it, so two branches that each add a Migration on top of the same tip fail loudly instead of applying in an order nobody tested. The format is our own rather than dbmate's or Graphile Migrate's, because following another tool binds the project to every change that tool makes; moving between tools is left to codemods.

## Considered Options

- **dbmate markers (`-- migrate:up`, `-- migrate:down`)**: lets dbmate run the files unchanged, but ties the format and its options to dbmate.
- **Graphile Migrate's headers with SHA-1**: same header syntax, but the files can't match Graphile byte for byte anyway, so SHA-1 buys nothing.
- **Hashing the filename too**: renaming a slug would break the chain.
- **Timestamped names without a chain (dbmate's default)**: parallel branches merge silently in whatever order git produces.
- **A lock table**: works beyond Postgres but leaves a stale lock when a process dies, which an advisory lock does not.

## Consequences

- The hash is SHA-256 over the previous hash (empty for the first file, as Git's root commit has no parent), a newline, and the body below the headers with CRLF turned to LF, trimmed, plus a trailing newline. ADR-0020 adds the `--! no-transaction` header to the hash when a file has it: the previous hash, a newline, the header and a newline, then the body.
- The migrator records each run in `smonn_db.migrations (sequence integer primary key, filename text not null, hash text not null unique, previous_hash text references smonn_db.migrations (hash), applied_at timestamptz not null default now())`, creating the schema on first run. The schema name is configurable, and the Diff always skips it. ADR-0020 adds `status` and `error` columns to `migrations`.
- In the Dev database, a one-row `smonn_db.current (hash text not null, applied_at timestamptz not null default now())` records the Current migration last applied, so generate can skip an unchanged reapply and notice a Dev database out of step with the file.
- Before applying anything, the migrator recomputes every hash, checks each Previous against the prior Hash, and requires the recorded rows to be a prefix of the file chain, refusing on any mismatch. There is no override for an edited Committed migration in v0.1.
- Sequences start at 1 and run without gaps or repeats, and `verify` refuses otherwise.
- Two branches that each commit a Migration on the same tip leave a Forked chain, which `verify` names and `rebase` resolves. `rebase` moves every Committed migration that a base ref lacks onto that ref's tip, renumbering and rehashing it, and leaves the ref's own files byte for byte. The ref is `--onto <ref>`, by default the remote's default branch, read from git. Git ancestry decides what moves, not a file argument, which couldn't run unattended in CI, and not the Dev database's rows, which record the branch's own files, the very ones that move. So a Dev database that applied a moved file fails the prefix check afterward, and `rebase` points to `reset`.
- Each file runs in its own transaction together with its tracking row. In v0.1 every file is transactional, so `CREATE INDEX CONCURRENTLY` waits for a later `--! no-transaction` header. ADR-0020 adds that header.
- The migrator holds a session-level `pg_advisory_lock(76666326447283)` ("SMONNDBMIGRATE" on a phone keypad) on one connection for the whole run. A second instance waits, then finds nothing left to apply, and a crash rolls back the file in flight and releases the lock. ADR-0020 polls for the lock instead of blocking, and records a file that runs outside a transaction before it runs.
- Ejecting to dbmate means a codemod that adds its markers and backfills `schema_migrations`.
