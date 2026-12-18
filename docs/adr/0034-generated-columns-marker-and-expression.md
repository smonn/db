---
status: proposed
---

# Generated columns: a marker on the column, the expression in the second callback

A column says Postgres generates it with `.generatedAs()`, which takes `"stored"` (the default) or `"virtual"`, and the table's second callback gives each such column's expression under `generated`, as an `sql` expression over the table's references. Every SQL expression that names columns, index keys and predicates included, then goes through `sql` with references, so there is one way to write one. Stored is the default, though Postgres 18 defaults to virtual, because a stored column works wherever a plain column does (an index, a key, any immutable function), so the default never fails at verification; virtual is an opt-in that saves disk.

## Considered Options

- **A string on the column** (`.generatedAs("price * qty")`), like `.default()`: one place per column, but the string spells SQL names by hand. A casing (ADR-0024) or a `renamedFrom` leaves it stale while Postgres rewrites its own copy, so the next generate plans a rewrite or a rebuild.
- **The expression in the second callback, with no marker**: as safe under renames, but the column's own line doesn't say that insert and update can't write it, and a clash with `.default()` or `.identity()` becomes a load error instead of a compile error.
- **Virtual by default, as Postgres 18 has it**: matches the server, but `.index()`, a key, or a user-defined type or function on the column fails at verification.

## Consequences

- ADR-0005 needs no exception. The expression is a child fact of a column, which the Definition models, so generate drops a generated column's expression that the Definition doesn't declare, as it drops an undeclared default. Before this decision it stripped every generated column, since none could be declared.
- `.generatedAs()` excludes `.default()` and `.identity()`, as Postgres does. Insert and update can't set the column: naming it is a compile error.
- A table with a marked column passes the second callback with a `generated` entry for each marked column, and names no other column there. The types enforce both; `defineTable` refuses either mistake at load for code the types don't reach.
- An index or key on a virtual column fails when generate builds the Definition database, since Postgres 18 can't index one.
- The diff orders drops, adds, and retypes by the columns each expression reads, which `introspect` takes from `pg_depend` on both sides (ADR-0013), so no TypeScript parses an expression.
