# Type cost budget

CI does not fail a pull request for making the library's types more expensive to check.

## Why this is out of scope

ADR-0026, ADR-0028, and ADR-0029 accept extra `tsc` work so that misuse fails to compile. The worry was that the cost could grow unnoticed. Measured on 2026-12-16 over `src/` without its tests, it is too small to guard:

| Version | Instantiations | Check time |
| ------- | -------------- | ---------- |
| v0.1.0  | 26,622         | 0.015 s    |
| v0.2.0  | 67,205         | 0.029 s    |
| v0.3.0  | 78,545         | 0.032 s    |
| v0.4.0  | 81,012         | 0.032 s    |

A gate would also need a limit, a way to accept an increase, and upkeep. `scripts/tsc-cost.ts` already compares a branch with its base when a type-level design needs a number.

These figures cover the library alone, not a project with many tables and queries. Reconsider if someone reports slow type checking in their own project, or if the library's check time reaches a second.

## Prior requests

- #861: "Type-checking cost can grow without a check failing"
