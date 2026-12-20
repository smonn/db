# Codemod interface prototype

Throwaway probe for [#946](https://github.com/smonn/db/issues/946). It compares where to put history conversion and applied-membership mapping.

- Direction planners return a complete plan. Each planner carries membership into the destination and reports losses. The host still has to verify the proposed membership and restrict the destination effects.
- A format adapter decodes or encodes migrations. The host assembles the plan. The CLI can register only the encoder for an eject-only release, and TypeScript rejects passing that registration to import.

Run `npm install`, `npm run check`, and `npm run demo`. Run `npm run demo:compare` to print both plans. The fixture has two files with one applied version, one pending non-transactional migration, and a down section that import reports as discarded. It uses in-memory migration records and fixed example filenames. Real dbmate parsing, Postgres, hash-chain validation, file publication, and retries need implementation tests.

The format adapter leaves one host in charge of applied membership and keeps the tool-specific conversion interface small. Direction planners make unusual destination plans easier to express and increase what the host needs to check. Both demos produce identical plans for the fixture.

TypeScript reports the missing `down` field when either importer receives Committed migrations. It reports the missing `decode` method when an eject-only registration reaches the format importer. All four plan assertions fail if expected applied keys are changed to numbers. The combined check took 0.194 seconds on Node 26.15.1.
