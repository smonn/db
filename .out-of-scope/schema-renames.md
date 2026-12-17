# Schema renames and name overrides

A schema takes its SQL name from its key, cased when `casing` is on. It has no `name` override and no `renamedFrom` marker.

## Why this is out of scope

ADR-0024 decided that schemas don't rename. Tables, columns, enums, and domains take markers because their names change in ordinary work. A schema's rarely does, and most schema names (`public`, `auth`) are already lowercase, so casing leaves them alone.

The cost falls on a project with an existing camelCase schema that wants `casing: "snake_case"`. Generate plans a drop and create of that schema, flagged as data loss. Such a project can leave casing off and give its tables and columns explicit names with `.name()`.

Reconsider when someone needs casing on a database that has a camelCase schema. That change amends ADR-0024, and must order the rename before any change inside the schema.

## Prior requests

- #562: "Schemas can't map or rename their names"
