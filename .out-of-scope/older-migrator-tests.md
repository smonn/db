# Tests of older migrator releases

CI does not run a published release's migrator against a tracking table that the current code wrote.

## Why this is out of scope

Apps run the migrator at startup (ADR-0007), so an older library version can meet a newer table during a deploy. The fear was that v0.1, which predates the `status` column (ADR-0020), would carry on past a failed migration.

A probe with a fake session showed it doesn't. Only a `--! no-transaction` file leaves a `failed` row, and v0.1.0 refuses a chain holding one with `unknown header --! no-transaction`, before it applies anything. No other failure is known, so the test would guard against a change nobody has planned.

Reconsider when a change touches the tracking table's columns or the migration file format (ADR-0008). That pull request should show what the last release does with the new shape, since a published version can't be fixed.

## Prior requests

- #859: "Older migrator releases are never tested on a newer tracking table"
