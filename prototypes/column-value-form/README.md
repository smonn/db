# PROTOTYPE: how one module should decide a column's value form

Throwaway code, never merged. It lives only on `prototype/column-value-form`.

## Question

How a column's value enters and leaves SQL is decided per use, in `codecs.ts`, `json-params.ts`, `array-text.ts`, `comparable.ts`, `refs.ts`, and `clauses.ts`. One module will own it. Which shape does that module take?

- **`a-by-kind/`** classifies a column once into a closed set of 12 kinds. One table states each kind's form for every use.
- **`b-by-rule/`** has no kinds. A column's forms are what four rules and the Codec add up to, applied in one order.

`shared.ts` holds what both need either way: errors, JSON text, and the element parsers.

## Run it

From the repo root:

```sh
node scripts/test-db.ts
pnpm --dir prototypes/column-value-form run baseline   # today's builder, every kind by every use
pnpm --dir prototypes/column-value-form run demo       # both variants against today
node scripts/test-db.ts stop
```

Each takes about 15 seconds and drops its own scratch databases. `output/` holds the last run of each. The empty `pnpm-lock.yaml` is there because `pnpm run` writes one.

`kinds.ts` holds 78 kinds: 16 base types, a domain over each, a domain over `json`, six columns with a Codec, and the array of each. A factory with no kind is a compile error and a run-time throw. Every cell runs all its sample values on three postgres.js clients: one that loaded its types before the domains existed, one that loaded them after, and one with `infer: true`. The expected answer comes from raw SQL on the base type.

**No factory makes a `json` column.** The domain over `json` is forged past the types, because `codecs.ts` has code for it (`isJsonDomain`). Its cells are counted apart.

## Baseline

1,404 cells: 1,120 ok, 265 not offered by the types, 19 failing.

| Failing kind                   | Uses                                                            | Error                                                                            |
| ------------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Array of a domain over an enum | `includes`                                                      | `operator does not exist: unknown = type_lib.dom_enum` (#1011)                   |
| The same with a Codec          | `includes`                                                      | the same                                                                         |
| Domain over `json`, forged     | `eq`, `lt`, both column compares, `on`, `in`, `notIn`, order by | Postgres has no such operator for `json` at all                                  |
| Array of that domain, forged   | `eq`, `lt`, both column compares, `on`, `includes`, order by    | the same                                                                         |
| Array of that domain, forged   | select, `returning`                                             | wrong value: elements stay JSON text, since `array-text.ts` has no `json` parser |

So #1011 is the only bug left on a kind a user can write.

The harness does catch this class of bug. Run on `src/` from just before each past fix, it reports these failing cells on kinds a user can write:

| Before        | #864 | #884 | #892 | #895 | #983 | today |
| ------------- | ---- | ---- | ---- | ---- | ---- | ----- |
| Failing cells | 81   | 60   | 34   | 20   | 8    | 2     |

#1011's cell fails in every one of those runs. To repeat one, extract `git archive <fix>^ src package.json tsconfig.json` to a scratch folder, copy this folder in, and link `node_modules`.

## Verdict

Both variants render today's exact SQL and params for all 3,903 statements, apart from cells that fail today. Both give today's verdict on all 6,084 column pairs. Both leave no failing cell on a kind a user can write.

|                                                 | A, by kind                   | B, by rule                                                       |
| ----------------------------------------------- | ---------------------------- | ---------------------------------------------------------------- |
| Implementation, without `shared.ts` (163 lines) | 375 lines                    | 152 lines                                                        |
| Largest file, against the 300-line cap          | `forms.ts`, 221              | `shared.ts`, 163; `rules.ts`, 108                                |
| Names a caller imports                          | `valueForm`, with 13 members | `assigned`, `sides`, `columnSides`, `alone`, `output`, `decoded` |

The four files today are 451 lines. About 45 of those attach decoders to queries, which neither variant takes over.

### What a caller must know

- **A:** call the member named after the use, passing the column as the statement names it. It returns the whole predicate, so a caller can't pair the wrong halves.
- **B:** what meets the column (`value`, `list`, `element`, `pattern`), which returned side goes where, and the operator to write between them.
- **Both:** `output` and its decoder go together.

### Adding a column kind: a range type

Measured with `walks/range.patch`, which adds `int4range` and `int8range` as strings.

|                                                       | A                                                                               | B                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------- |
| Forgotten                                             | Throws `No kind for a column of type int4range` on every use. No compile error. | Silent. All 116 cells pass. |
| Trap: `int4range = int8range`, which Postgres refuses | Accepted if the author files ranges under `plain`                               | Accepted                    |
| Done right                                            | 17 lines: a union member, two entries, two branches, a table row                | 3 lines in one rule         |

Only a check over **pairs of kinds** catches the trap. A kind-by-use test does not. Today's code has the same gap. A range whose value is an object, not a string, was not built: it needs its own element text and parser in both variants, plus a table row for its scalar, array, domain, and domain array in A.

### Adding a use: array overlap, `&&`

|                  | A                                               | B                                                           |
| ---------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| Touches          | A key on the row type, 7 array rows, one member | Nothing. The caller asks for `value` sides and writes `&&`. |
| Forgotten        | 7 compile errors                                | Nothing to forget in the module                             |
| Answered wrongly | Compiles, fails the kind-by-use test            | Compiles, fails the kind-by-use test                        |

`walks/overlap.ts` runs `&&` on every array kind through B's sides, 570 of 570 right. A's `compare` form renders the same SQL.

A's compile error asks for an answer. It can't tell a right one from a wrong one: `includes: [bare, value]` on an enum domain array satisfies the row type and brings #1011 back. So does passing `value` for `element` in B, which breaks 9 cells.

### #1011's cell

- **A: a special case.** `asEnumArray` exists for that one cell. The compiler made me fill the cell, not get it right.
- **B: by the rule.** "Read a domain over an enum as its enum wherever an operator resolves on the element" covers `eq`, `in`, and `includes`. Comparability reads the same answer, so the rule `comparable.ts` repeats is gone. I knew about the bug when I wrote the rule.

The cast costs no index: Postgres uses none for `= any(column)`, even on a GIN-indexed enum array (`output/overlap.txt`).

### Edge cases

- **The variants disagree on no cell the types offer.** The first version of each slipped on operands the types refuse, and only the demo showed it. B bound `includes(undefined)` and `eq(undefined)` differently; A skipped the Codec for a non-array given to an array column.
- **`undefined` fits neither shape.** Today a plain `jsonb` column binds it as NULL, and a domain over `jsonb` leaves it to the driver. A needs a whole kind for that (`jsonDomain`); B needs two conditions. Giving both one behavior would shrink either variant.
- **Today `includes(null)` and `in([null])` pass NULL to the Codec**, against ADR-0022. Only plain JavaScript can reach it. Both variants skip it.
- **A ref in a `sql.expr` template still renders bare**, so comparing a domain over an enum there fails. The comment on `refSql` in `refs.ts` says it renders as a comparison does, which stopped being true with #892.
- **A table row must not spread another row.** A spread hands a new use the other kind's form without a compile error.

## Recommendation

Take **B**: it covers the same cells in under half the code, and #1011 and comparability both follow from one rule rather than from cells someone must remember. Land the kind-by-use test first and include pairs of kinds, since that test, not either shape, is what would have caught all five past bugs and #1011.

What would change my mind:

- The test won't be a required check. Then A's compile errors and its throw on an unknown type are the only guards.
- Coming column types need forms that differ by use in ways no rule states, such as composites. Then B's rules fill with per-type conditions, and A's table reads better.

The baseline doesn't justify the restructure by bug count: one live bug, one cast to fix it. The case for it is one place to change and `codecs.ts` off its cap.
