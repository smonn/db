---
status: proposed
---

# Roll up a verified prefix of Committed migrations

A roll-up replaces the longest safe prefix of the Committed migrations with one baseline file, so fresh databases, Shadow databases, and test runs stop replaying the whole history. The baseline keeps the sequence and Hash of the last file it replaces, lists every Hash it covers, and carries its own checksum, because verifying every existing Database is worth some extra metadata. It folds only SQL it recognizes and only when two clean replays match, since leaving a file alone costs speed while folding it wrongly loses data or a hand-written object.

## Settled rules

Once accepted, this supersedes [ADR-0008](0008-migration-file-format.md). ADR-0008's other rules carry over, and a history without a baseline keeps its format and hashes. The maintainer settled the rules in this section in the [design decision](https://github.com/smonn/db/issues/110#issuecomment-8258118716) and by approving the [pg_dump requirement](https://github.com/smonn/db/issues/110#issuecomment-8269082087).

### What rolls up

- One baseline starts the chain and covers the longest safe prefix up to the requested cutoff. The first file that can't fold and every file after it stay as written. With no safe prefix, nothing changes.
- A preview reports that prefix and the first blocker, with its reason, and writes nothing.
- The roll-up must recognize every statement in the prefix, and a clean replay of the baseline must match an independent clean replay of the files it replaces. The comparison alone isn't enough, because `pg_dump` [omits roles and tablespaces](https://www.postgresql.org/docs/18/app-pgdump.html).
- The comparison covers which column owns each sequence, not only sequence names. In the [prototype](https://github.com/smonn/db/issues/110#issuecomment-8269021907), folding an identity column into its table's creation swapped the sequence names of `a.b_c` and `a_b.c`. Comparing dumps caught it.
- Preview and creation need a `pg_dump` that can read the server, and otherwise stop before any file changes. `migrate`, app startup, and every other command never call it.
- Creation deletes the files it replaces. Git keeps them, so there is no archive.
- A later roll-up may cover an earlier baseline. The new one keeps every original Hash and each earlier baseline's sequence and checksum, so a Database that started from any of them still verifies.

### Numbering and recorded rows

Sequences stay six digits, and later files stay byte for byte. The next sequence is the last file's plus one, not the file count: a baseline at 100 with files through 103 makes 000104 next.

A fresh Database records one row for the baseline. Before running migration SQL, `migrate` checks every recorded row's sequence, Hash, predecessor, and status, then acts on where the rows end:

| Recorded rows                                     | `migrate`                                                                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| None                                              | Applies the baseline, then later files                                                        |
| End at or after the cutoff                        | Applies files with a higher sequence than the last row                                        |
| End before the cutoff                             | Refuses, naming the missing range, such as 000074 to 000100, to apply from an earlier release |
| Diverge, have a gap, or include an unfinished row | Refuses                                                                                       |

### Warnings

Above 100 active files, `generate` and `migrate` report the count and the known blocker, or suggest checking eligibility. Programmatic `migrate()` stays silent unless the caller opts in.

## Proposed choices

The maintainer hasn't approved these yet. Accepting this ADR accepts them.

### Baseline encoding

```text
--! Previous: -
--! Hash: sha256:<Hash of 000100>
--! Baseline: sha256:<checksum>
--! Covers: 000001 sha256:<Hash of 000001>
...
--! Covers: 000100 sha256:<Hash of 000100>
--! Prior-baseline: 000050 sha256:<checksum of the baseline at 000050>

create table ...
```

- The file is named `<cutoff>-baseline.sql`. The checksum is SHA-256 over everything below the `--! Baseline` line, normalized like an ADR-0008 body, so it covers both lists and the SQL. `tail -n +4 000100-baseline.sql | shasum -a 256` reproduces it without the library.
- `verify` recomputes the checksum. It requires `Previous` to be `-`, the covered sequences to run from 1 to the filename's sequence without a gap, and the last covered Hash to equal `Hash`. Prior baselines must strictly ascend and sit below the cutoff, so each sequence has one checksum. A second baseline, or any other file at or below the cutoff, fails.
- `Hash` identifies the history and no longer hashes this file's body. Git's copy of a retired file still reproduces its covered Hash. Like the chain, the checksum catches an edit but doesn't prove who made it.
- `migrations` gains a nullable `baseline_checksum text`, added with `add column if not exists`. Only a baseline's row sets it. That row must come first, and its sequence and checksum must together match the baseline file's own pair or one `Prior-baseline` line. A known checksum at another sequence fails.

### Recognized SQL and comparison

- Start with the generated forms the prototypes replayed: `create table` and `add column` with `integer`, `bigint`, `text`, or `boolean` columns, `not null`, single-column primary keys, and identity columns without options. Everything else blocks, including a `--! no-transaction` file. Each new form lands with a replay comparison test.
- Create two databases as ADR-0011 creates a Shadow database. Replay the files being replaced, an earlier baseline included, into one and the new baseline into the other. Leave the Tracking schema out of both.
- Compare full dumps, data included, from the same `pg_dump`, ignoring its random `\restrict` and `\unrestrict` lines. On a mismatch, drop the last file from the prefix and compare again. That file becomes the blocker.
- Find `pg_dump` on `PATH` and check its major version first, since it refuses a newer server.
- Compare at the cutoff only. Later files can hold SQL such as `now()`, whose data differs between any two replays.

### Commands

- `smonndb rollup --through <sequence> [--dry-run] [--json]` applies by default, like ADR-0035's commands, and `--dry-run` previews. When the safe prefix ends before `--through`, creation refuses and names the sequence that would work.
- A roll-up must cover at least one file after an existing baseline. A `--through` at or below that baseline's sequence reports nothing to do, exits 0, and leaves the file untouched. Rewriting it at the same sequence would change its checksum, and every Database that recorded the old one would stop verifying.
- Creation refuses, as `rebase` does, unless git holds the migration files. It renames the finished baseline into place before deleting anything. `verify` refuses the mix of files an interrupted run leaves, and its message says how to restore them from git.
- `rebase` never moves a baseline. It refuses when the branch has a baseline the base ref lacks, or still has files the base ref's baseline covers. It can't tell by Hash alone, because a baseline shares its last file's Hash.
- `generate` keeps ADR-0030's paths. A Dev database with no rows, or whose rows verify at or after the cutoff, takes the path it would take today, even if it started from an earlier baseline. One whose rows end before the cutoff, diverge, or include an unfinished one takes the diff path, which keeps its data, runs no migration file, and names the skipped ones. It then replaces the recorded rows with the baseline's row and the later files' rows.
- `commit` still needs the Dev database's rows to match the whole chain. `reset` replays the baseline as the first file.
- `eject` converts the baseline to one file, applied when the recorded rows reach the cutoff, and refuses a Database that ends before it. `import` still writes a chain from 1.
- The warning checks recognized SQL only and never compares replays.

## Considered Options

- **Rehashing the baseline as an ordinary first file**: keeps one hash rule, but every later file needs new headers and every recorded row stops matching.
- **Several baselines around hand-written files**: saves more when a seed comes early, but adds upgrade boundaries and data-dependent safety questions.
- **Comparing catalogs with our own queries**: needs no extra tool, but can miss whatever the library doesn't model.

## Rollout

Published 0.6.0 [refused a prototype baseline](https://github.com/smonn/db/issues/110#issuecomment-8269021907), and refused original files against a Database started from one. It accepted the extra column. So the order matters:

1. Ship a release that reads baselines, and upgrade every runner: app startup, deploy scripts, and CI.
2. Bring every Database to at least the cutoff.
3. Roll up, then deploy the baseline.
4. For rollback, keep an app release that reads baselines and ships this one. An older release can't start against a Database created from it.

Before the command ships, rerun that probe with the final encoding and the latest release, and benchmark the final code on representative histories, synthetic if need be.

## Consequences

- The gain depends on where the first blocker sits. In a synthetic 120-file history with a cutoff of 100, median replay fell from 174.5 ms to 32.5 ms. With a seed at file 21 it fell only from 164.5 ms to 135.5 ms.
- The starting SQL list leaves out foreign keys, indexes, and defaults, so many real histories may stop near their first file until it grows.
- A developer whose Postgres runs only in Docker needs the Postgres client tools on the machine that rolls up.
- Creation proves once that the baseline equals the files it retires. Later roll-ups compare against the earlier baseline.
- The migrator, `commit`, `rebase`, and the codemod checks count files or rows today. They must go by sequence before any baseline exists.
