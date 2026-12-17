# NULLS NOT DISTINCT on a column's `.unique()`

A column's `.unique()` takes no `nullsNotDistinct` option, so the Definition can't declare a one-column `UNIQUE NULLS NOT DISTINCT` constraint.

## Why this is out of scope

ADR-0021 keeps the column methods small and puts options in the second callback. The rule itself is already available there as a unique index:

```ts
indexes: [{ columns: [t.email], unique: true, nullsNotDistinct: true }];
```

Postgres enforces the same rule either way. The difference is that this makes an index, not a constraint. Generate leaves an existing one-column constraint of this kind alone as Unmodeled, and refuses a plan that drops or retypes its column.

Reconsider when someone needs the constraint itself, such as to adopt a database that already has one and change its column. That change amends ADR-0021.

## Prior requests

- #569: "Column unique can't express NULLS NOT DISTINCT"
