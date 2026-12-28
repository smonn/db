# Turning off postgres.js `fetch_types`

`postgresJsConnect` leaves postgres.js's `fetch_types` on, its default. The adapter doesn't turn it off to skip loading the type catalog.

## Why this is out of scope

The adapter kept `fetch_types` on because postgres.js 3 hung on a cold `reserve()` without it. postgres.js 4.3.0 and later, which the peer range requires, settle `reserve()` and `begin` on a cold pool with `fetch_types: false`.

Turning it off would now save only a little. v4 loads the catalog when a query first meets a type it doesn't know, not on every connect. It would also change what raw `sql` returns, just after the v4 breaking release:

- Enum and domain arrays, and a scalar domain over a non-text base, would read differently.
- postgres.js refuses custom types given by name when `fetch_types` is off.
- The jsonb domain writes from #864 were tested against a client that loads types.

Reconsider with a measurement that shows the catalog load costs something real, such as connect latency on a serverless cold start.

## Prior requests

- #614: "Postgres.js reserve hangs with fetch_types off, so it stays on"
