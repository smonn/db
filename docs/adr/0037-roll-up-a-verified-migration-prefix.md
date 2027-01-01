---
status: proposed
---

# Roll up a verified prefix of Committed migrations

A roll-up replaces the longest safe prefix of the Committed migrations with one baseline file, so fresh databases, Shadow databases, and test runs stop replaying the whole history. The baseline keeps the sequence and Hash of the last file it replaces, lists every Hash it covers, and carries its own checksum, because verifying every existing Database is worth some extra metadata. It folds only SQL it recognizes and only when two clean replays match, since leaving a file alone costs speed while folding it wrongly loses data or a hand-written object.

## Settled rules

Once accepted, this supersedes [ADR-0008](0008-migration-file-format.md). ADR-0008's other rules carry over, and a history without a baseline keeps its format and hashes. The maintainer settled the rules in this section in the [design decision](https://github.com/smonn/db/issues/110#issuecomment-8258118716) and by approving the [pg_dump requirement](https://github.com/smonn/db/issues/110#issuecomment-8269082087).

### What rolls up

- One baseline starts the chain and covers a safe prefix. The first file that can't fold and every file after it stay as written. With no safe prefix, nothing changes.
- A preview finds the longest safe prefix up to the requested cutoff, reports it with the first blocker and its reason, and changes no files.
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
- `verify` recomputes the checksum. It requires `Previous` to be `-`, the covered sequences to run from 1 to the filename's sequence without a gap, and the last covered Hash to equal `Hash`. Prior baselines must strictly ascend and sit below the cutoff, so each sequence has one checksum. No other file may sit at or below the cutoff.
- `Hash` identifies the history and no longer hashes this file's body. Git's copy of a retired file still reproduces its covered Hash. Like the chain, the checksum catches an edit but doesn't prove who made it.
- `migrations` gains a nullable `baseline_checksum text`, added with `add column if not exists` by whichever command first records a baseline. Commands that only read rows, such as `commit` and `eject`, treat a missing column as null and never add it. Only a baseline's row sets it. That row must come first, and its sequence and checksum must together match the baseline file's own pair or one `Prior-baseline` line. A known checksum at another sequence fails, and so does a first row above 1 with none.

### Recognized SQL and comparison

- Start with the generated forms the prototypes replayed: `create table` and `add column` with `integer`, `bigint`, `text`, or `boolean` columns, `not null`, single-column primary keys, and identity columns without options. Everything else blocks, including a `--! no-transaction` file. Each new form lands with a replay comparison test.
- Create two databases as ADR-0011 creates a Shadow database. Replay the files being replaced, an earlier baseline included, into one and the new baseline into the other. Leave the Tracking schema out of both.
- Compare full dumps, data included, from the same `pg_dump`, ignoring its random `\restrict` and `\unrestrict` lines. On a mismatch, drop the last file from the prefix and compare again. That file becomes the blocker.
- Find `pg_dump` on `PATH` and check its major version first, since it refuses a newer server.
- Compare at the cutoff only. Later files can hold SQL such as `now()`, whose data differs between any two replays.

### The command

- `smonndb rollup --through <sequence> [--dry-run] [--json]` applies by default, like ADR-0035's commands, and `--dry-run` previews.
- When the safe prefix adds files but ends before `--through`, creation refuses and names the sequence that would work.
- When `--through` is at or below an existing baseline, or the first file after it can't fold, there is nothing new to cover. The command says so, names any blocker, exits 0, and changes no files. Rewriting a baseline at the same sequence would change its checksum, and every Database that recorded the old one would stop verifying.
- Creation refuses, as `rebase` does, unless git holds the migration files. It renames the finished baseline into place, then deletes the files it replaced. It never deletes the baseline itself, even when the last retired file was also named `000100-baseline.sql`.

### Other files at or below the cutoff

An interrupted creation leaves retired files beside the baseline, and a branch that forked before the cutoff can add its own. `verify` refuses both, deletes nothing, and tells them apart by content:

| File beside the baseline                               | Meaning                           | Remedy                                                                          |
| ------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------- |
| Its body matches its Hash, which the baseline covers   | A retired original                | If the roll-up is committed, delete the file; if not, undo the roll-up as below |
| Its body matches its Hash, which the baseline lacks    | Work from a branch                | Keep it and run `rebase`                                                        |
| A baseline whose sequence and checksum are listed here | An earlier baseline               | Same as a retired original                                                      |
| Any other baseline                                     | Two branches rolled up separately | Keep the base ref's baseline and recover the branch's work as below             |
| Its body doesn't match its Hash                        | An edited file                    | Keep it and compare it with git                                                 |

To undo an uncommitted roll-up, delete the new baseline and restore the retired files from git by name. Restoring the whole folder would also discard edits to `current.sql`.

`rebase` lets a moving file follow any Hash the base ref holds or its baseline covers, and moves it onto the base ref's tip. `rebase` never moves or deletes a retired original or a baseline. It refuses, changing nothing, while a retired original or a second baseline remains, or while the branch lacks the base ref's baseline. It compares baselines by checksum, because a baseline shares its last file's Hash.

If files must move and the base ref lacks the branch's baseline, `rebase` also refuses before changing anything. The baseline may include work that forked from the base ref. A clean git merge doesn't rule that out.

Keep the base ref's baseline if it has one. Before removing the competing baseline, locate its originals in git. Restore only those whose Hashes the base ref's baseline doesn't cover, or all of them if it has no baseline. Run `rebase` if the histories forked. Roll up again only if files remain to cover.

### Dev databases

`generate` picks its path by ADR-0030's rules, with one new refusal. When a Dev database has rows that verify but end before the cutoff, and those rules would have replayed the missing files, `generate` stops before running any SQL. It names the missing range and says to run `generate` from a checkout containing every missing file through the cutoff, then come back. `reset` is the other way out, and loses the data.

The files it would replay are gone, and a diff isn't an equal substitute. Take a Dev database at 90, a baseline at 100, and a rename in 102 that the Definition doesn't declare. Replay keeps the column's data, while a diff drops the column and adds an empty one. A diff also records files whose seeds, backfills, and triggers never ran.

ADR-0030's diff path stays where it applies today: a recorded Current migration, diverged or unfinished rows, or a `no-transaction` file to apply. It still loses data in those cases, prints its Hazards, and names the skipped files. It then records the baseline's row and the later files' rows.

**For review:** the settled rule says to stop inside retired history and doesn't mention Dev databases. This proposal stops only the runs that would have replayed. A stricter reading also stops a Dev database with a recorded Current migration, which `generate` diffs today.

### Other commands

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
- The migrator, `generate`'s catch-up and its Shadow replay, `commit`, `rebase`, and the codemod checks count files or rows today. They must go by sequence before any baseline exists. Otherwise 100 original rows against a baseline and 000101 would skip 000101.
