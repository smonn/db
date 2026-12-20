---
status: accepted
---

# Bundled codemods convert migration formats

Use pure, direction-specific format adapters for the bundled v0.6 codemods in [ADR-0035](0035-codemods-prepare-a-migration-handoff.md). The host owns applied membership and writes, so each adapter only needs to know how to convert migration files. The CLI registers each direction as it ships, starting with dbmate eject.

## Interface

- An import adapter's `decode` method takes the tool's migration filenames and contents. It returns ordered replay steps with source filenames, tool versions, forward SQL, transaction settings, and named losses. The host assigns Committed filenames and builds the hash chain.
- An eject adapter's `encode` method takes the verified Committed migrations in replay order, with filenames, forward SQL, and transaction settings. It returns one destination filename, version, and file body per input in the same order, plus named losses.

An adapter that cannot preserve forward replay or transaction settings reports a refusal naming the offending file. The host reads and validates source bookkeeping before mapping applied membership onto the destination. The dbmate bookkeeping code uses the configured Database and dbmate's default `schema_migrations` resolution. The host owns the remaining preflight checks, no-overwrite publication, transactional backfill, and retries from ADR-0035. Dry run reports the same plan using read-only Database access. The CLI reports the plan and refusals through the existing text and JSON outputs.

## Registration and placement

`src/dev/cli/` maps each supported verb and tool to its bundled adapter. The Database's TypeScript config selects the Database, migration directory, and Tracking schema under [ADR-0014](0014-one-typescript-config-per-database.md). The CLI supplies the host with resolved paths, the Tracking schema, the run mode, filesystem capabilities, and the existing `Driver`. The adapter receives only the migration data described above.

The host and adapter types live behind the package-private `src/dev/codemod/index.ts` module entry. This dev-layer placement follows the package split and import direction in [ADR-0006](0006-zero-dependency-runtime.md) and [ADR-0009](0009-module-layout-and-ports.md).

## Considered options

A direction-specific planner can propose destination files and bookkeeping directly. That gives adapters more freedom and makes the host validate more of each proposal. The [two prototypes](https://github.com/smonn/db/issues/946#issuecomment-7886872821) produced the same plans for a two-file fixture. The format adapter keeps applied membership in one place.

## Consequences

Before exposing this seam to third parties, require a concrete external codemod, a working out-of-tree fixture, and a documented contract for registration, version compatibility, filesystem access, and Database access. See the [scope decision](https://github.com/smonn/db/issues/943#issuecomment-7885505243).
