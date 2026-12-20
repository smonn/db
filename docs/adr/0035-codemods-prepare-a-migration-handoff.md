---
status: proposed
---

# Codemods prepare a migration handoff

Use `smonndb import <tool>` and `smonndb eject <tool>` to convert migration history for one Database. The top-level verbs and apply-by-default behavior follow the existing CLI. Write the destination beside the source so the operator can inspect it before switching runners, and refuse ambiguous state before making changes.

## Command

```text
smonndb import dbmate --dbmate-dir <path> [--config <path>] [--dry-run] [--json]
smonndb eject dbmate --dbmate-dir <path> [--config <path>] [--dry-run] [--json]
```

`--config` selects the Database, smonndb migration directory, and bookkeeping Schema using the existing CLI rules. `--dbmate-dir` is required and resolves from the working directory. It is the source on import and the destination on eject. Requiring it makes the caller choose the path, since the two tools can use the same default path. v0.6 supports one dbmate directory and dbmate's default resolution of `schema_migrations` on the configured Database.

`--dry-run` runs preflight and reports the same plan with read-only Database access and no filesystem writes. Report the source and destination, file mapping, applied and pending membership, bookkeeping changes, and named losses. With `--json`, emit one document on stdout under [ADR-0033](0033-json-prints-one-document-per-command.md), including on usage errors and refusals. Use `import` or `eject` as the command name, and retain exit codes 0 for success, 1 for refusal or failure, and 2 for usage errors. Use `chain_broken` for a broken chain and `failed` for state or conversion refusals without a more specific existing code.

## Writes and cutover

- Import writes Committed files in dbmate's replay order, renumbers them into a gapless chain, and backfills the configured smonndb bookkeeping with applied rows for the matching prefix. Preserve forward SQL and transaction settings under [ADR-0008](0008-migration-file-format.md) and [ADR-0020](0020-migrations-without-a-transaction.md). Report renumbering, discarded non-empty down sections, and unavailable original applied timestamps. The new `applied_at` records backfill time.
- Eject writes dbmate files with forward sections, matching transaction settings, and empty down sections. Backfill `schema_migrations` with the version strings of the applied files. Report the loss of applied timestamps and the fact that dbmate does not enforce the source hash chain.
- Neither direction runs migration SQL. Both retain source files and bookkeeping. Eject also leaves the runtime migrator and deployment wiring in place. The operator stops both migration runners and pauses changes to the migration files during the handoff, then verifies the destination and switches runners.

For example, with two ordered files and only the first applied, both directions write two destination files and one applied row. The destination runner sees the second file as pending. Dry run reports the same mapping before any writes.

## Refusals and retries

Refuse an on-disk Current migration or recorded Current state, a broken Committed chain, overlapping migration directories, and an absent source bookkeeping table. An existing empty source table means every file is pending. Refuse applied rows that disagree with the ordered source files, including dbmate versions with no source file, a non-prefix applied set, and any smonndb row still marked `started` or `failed`. Refuse input whose forward replay, transaction boundaries, or applied membership cannot be preserved, and name the file or row responsible. dbmate's rows establish version membership. They carry no content hash.

Preflight checks the entire plan before writing. Publish destination files without overwrites, then backfill the destination rows in one Database transaction. An interrupted run may resume from byte-identical planned files with no destination rows. If all planned files and applied rows already match, return success with no writes. Refuse unexpected migration files or rows and any conflict with the plan. There is no force override.

## Considered options

- Group both verbs under `smonndb codemod`. That gives conversions their own help section and adds a word to every call.
- Default the dbmate directory. This leaves the caller's choice implicit and can select the smonndb migration directory.
- Convert in place and switch the runner. This couples conversion to deployment edits and removes the chance to inspect both histories before cutover.

The v0.6 order and named losses come from [#944](https://github.com/smonn/db/issues/944). [#946](https://github.com/smonn/db/issues/946) owns the plugin type and registration.
