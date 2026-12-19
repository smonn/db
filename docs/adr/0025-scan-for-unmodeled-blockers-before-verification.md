---
status: accepted
---

# Generate scans for Unmodeled blockers before verification

Before verifying the Current migration in the Shadow, generate walks `pg_depend` from each table, column, constraint, index, enum, or domain the diff drops or retypes, and stops with every Unmodeled object in the way. Verification runs the body as one query and reports only the first failing statement's blockers, so the user fixes one and reruns to find the next, a loop v0.2's foreign keys, index rebuilds, and type swaps make longer. Verification stays the backstop and Postgres keeps the final word, since a hand-rolled walk can disagree with it.

## Considered Options

- **Scan instead of mapping Postgres's errors**: one reporter, but the scan misses inheritance children and can name a different retype blocker than Postgres, so its gaps would reach the user as unmapped errors.
- **Pre-check in `migrate` against another Database**: the only place a scan sees blockers the Shadow lacks, but it puts introspection in the zero-dependency runtime, while the per-file transaction already rolls a blocked file back. A dev-side command suits it better, if anyone asks.
- **Scan a hand-edited `current.sql`**: the edit is usually the fix for a blocker, so scanning the generated actions reports blockers it removed, and scanning the edit means parsing or running it, which verification does.

## Consequences

- The scan runs in `diffInShadow` after `diff`, reading the Shadow. When it finds blockers, generate stops without running verification. When it finds none, verification runs as before, and its mapped error covers what the scan missed. Amended 2026-12-19: generate's Dev database catch-up also runs the scan, on both the diff and the replay path, reading the Dev database and skipping objects the files it already ran built. For the catch-up this overrides the Consequence "Generate's hint stays a hand edit of the Current migration": its hint names the Dev database fix, then `reset` as the lossy option, and `--json` reports `unmodeled_blocker` with the file. ADR-0005 promises Unmodeled objects are left alone, and the Dev database is the only place that holds the hand-written ones a catch-up would silently drop.
- Drops use the transitive walk from the `pg_depend` research, where only `n` edges block. Column type changes, including each column a type swap retypes, use a second query over direct dependents, which mirrors `ALTER COLUMN TYPE`'s refusals. Defaults, identity, `NOT NULL`, and expression changes get no scan. Amended 2026-12-18: a column the plan drops and adds back also stops on its automatic (`a`) dependents other than its own default and `NOT NULL`, since they would drop with it and not come back. A silent drop of a hand-written object is worse than a refusal the user can hand-edit around, and ADR-0005 promises Unmodeled objects are left alone. Amended 2026-12-19: that column also stops on its column-level grants and its comment, read from `pg_attribute.attacl` and `pg_description`, since neither is a `pg_depend` edge and both would be lost with it. A table-level grant covers the re-added column, so it is not reported.
- A dependent is a blocker unless the plan itself drops or rebuilds it, so a modeled foreign key or index that generate drops first is not reported. The scan reads the set of actions, not their order.
- The scan reads no `pg_inherits`. Inheriting children and partitions reach the user through verification until the Definition models them.
- Messages name each blocker by kind and qualified name from `pg_identify_object`, which ignores `lc_messages`, in our own English. They don't say which version plans to model the kind, which ADR-0005 allows, since that table would drift with the roadmap.
- The `2BP01` and `0A000` mapping moves into `runtime/` as pure code shared by generate and `migrate`, and covers every `0A000` "cannot alter type of a column used by" variant, not only views. Generate's hint stays a hand edit of the Current migration. `migrate`'s names the file and its blockers, says the file rolled back, and points to a new migration, since a Committed file is hashed.
- ADR-0005 holds: the scan only reports, and generated SQL still never uses `CASCADE` (ADR-0013).
