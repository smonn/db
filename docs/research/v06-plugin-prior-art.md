# Prior art for plugin interfaces in database tooling

Research for #942, under the v0.6 map #939. It feeds the plugin scope and plugin shape grilling tickets. It decides nothing. Every fact cites a primary source: official docs, source at a pinned tag, or a changelog. Anything I could not confirm sits under [Unverified](#unverified).

Read first: ADR-0006, ADR-0009, ADR-0014, ADR-0022, `docs/architecture/README.md` (Import rules), `docs/architecture/cli.md` (Config), and `GLOSSARY.md`.

## Summary

- Vite, ESLint, Kysely, and Prisma 8 take a plugin as an object imported into the config or constructor, and none looks one up by name. Prisma's `generator` provider and Graphile Migrate's hooks run a separate command instead. ADR-0014's plain `import()` already covers the object case.
- The database tools are the thin ones. Drizzle Kit has no plugin type and its config is plain data. Graphile Migrate offers lifecycle hooks that run SQL files or shell commands, not functions. Prisma has two plugin kinds, and the older one (client extensions) is gone in Prisma 8.
- Extension kinds differ by where the host runs them: build-time transforms (Vite), lint rules (ESLint), query rewrites (Kysely), file emitters over a stdio protocol (Prisma generators), and lifecycle shell hooks (Graphile Migrate). None of the surveyed docs defines a new-command extension.
- Interface versioning is mostly informal. Only Prisma 8 writes a maturity level into package versions and API names. ESLint and Vite broke plugin authors at majors: ESLint 9 and 10 removed `context` methods and the eslintrc format, and Vite 8 removed three hooks. Prisma's `@prisma/generator-helper` says it follows no SemVer. Kysely is 0.x, and one release says custom plugins are affected by an internal node-tree change.
- Prisma bundles its own generators in process and runs third-party ones over JSON-RPC (`InProcessGenerator` and `JsonRpcGenerator` in `getGenerators.ts`). That split is the closest prior art for an internal seam now with an external protocol later.
- On Node, a plugin package under `node_modules` cannot ship `.ts` source, because Node refuses to strip types there. Deno and Bun differ from Node in ways that matter for config loading.

## Versions read

| Tool             | Version read                                    | Commit                                                                                 | Notes                                                                                                |
| ---------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Vite             | v8.4.4                                          | `c88b7c42d606c79af71a43bb9275f72fdd1145ab`                                             | Latest stable on 2026-12-19 ([releases][vite-rel]).                                                  |
| ESLint           | v10.17.0                                        | `730fb46b00b2ab6dc1b977b685972d8b6389950a`                                             | Docs `latest`; `@eslint/core` 1.2.1 and `eslint/rewrite` `main` at `a897882` hold the `Plugin` type. |
| Kysely           | v0.29.10                                        | `8ac6765dd59d7d962c7e62bb7aefbc670df3ded4`                                             | 0.x line. A 0.30.0 beta exists.                                                                      |
| Prisma 7         | 7.10.1                                          | `97ea359250335c1a174504c9b2b7e5fe030ab937`                                             | Latest stable ([releases][prisma-rel]).                                                              |
| Prisma 8         | v8.0.0-rc.29                                    | `1fd95d4c301bc0c0627c2c1da1017ca53fcf7b51`                                             | Release candidate. A rewrite whose docs and ADRs sit in the repo.                                    |
| Drizzle Kit      | 0.31.11 (`drizzle-kit@0.31.11`)                 | `15454dbe49d827c6081f3d0231e2e7985e517295`                                             | Latest stable.                                                                                       |
| Drizzle Kit 1.0  | v1.0.0-rc.6                                     | `f163324decffcc67b47c6f3dda43ca7bb5aaec49`                                             | Release candidate. The docs site already describes the 1.0 config (`mssql`, `cockroach`).            |
| Graphile Migrate | v1.4.1 (latest stable, 2023-03-10), v2.0.0-rc.7 | `9036b1cd2200cac0e03faedc8b9cd458a35ab55d`, `2cfadbbdb8865ff86db029d04b406a6c808b52b1` | v2.0 has been a release candidate since 2024.                                                        |

## How each defines and registers a plugin

### Vite (8.4.4)

- A plugin is an object. Vite plugins "extend Rolldown's plugin interface with a few extra Vite-specific options". `name` is required ([Plugin API][vite-api]).
- Vite-specific hooks: `config` (runs before the config resolves), `configResolved`, `configureServer`, `configurePreviewServer`, `closeServer`, `transformIndexHtml`, `handleHotUpdate`. Rolldown hooks (`resolveId`, `load`, `transform`, ...) run in dev and build ([Plugin API][vite-api]).
- Extra fields: `enforce: 'pre' | 'post'` orders it, and `apply: 'build' | 'serve'` or a function limits it to one command ([Plugin API][vite-api]).
- Registration: the `plugins` array in `vite.config`. Falsy entries are ignored and nested arrays are flattened. The convention is a factory function that takes options and returns the object ([Plugin API][vite-api]).
- A plugin can rewrite the config. The `config` hook runs before resolution and the docs list it among the Vite-specific hooks ([Plugin API][vite-api]).

### ESLint (10.17.0)

- A plugin is an object with `meta` (`name`, `version`, `namespace`), `rules`, `processors`, and `configs` ([Create plugins][eslint-plugins]). The `Plugin` type in `@eslint/core` 1.2.1 also has `environments` and `languages` ([types.ts][eslint-core-type]). The docs page as I read it lists four properties, so the two sources disagree. See [Unverified](#unverified).
- Registration: `plugins: { example: examplePlugin }` in a flat config object. The key becomes the rule prefix, so rules read `example/rule-id`. A config object's `files` limits where the plugin applies ([Configuration files][eslint-config]).
- Plugin `configs` are applied through `extends`. "Plugins cannot force a specific configuration to be used" ([Create plugins][eslint-plugins]).
- `meta.version` exists for "easier debugging and more effective caching of plugins" and should match the npm version. The docs tell authors to list ESLint as a peer dependency, with `"eslint": ">=10.0.0"` as the example ([Create plugins][eslint-plugins]).

### Kysely (0.29.10)

- The plugin type is a two-method interface: `transformQuery({ queryId, node }): RootOperationNode` and `transformResult({ queryId, result }): Promise<QueryResult>`. `transformQuery` is "not always matched by a call to `transformResult`", so per-query state belongs in a `WeakMap` keyed by `queryId` ([kysely-plugin.ts][kysely-plugin]).
- Registration: `new Kysely({ dialect, plugins: [new CamelCasePlugin()] })`, or `.withPlugin(...)` on an instance or query builder ([Plugins docs][kysely-docs], [0.29.0 notes][kysely-029], and `plugins` in [kysely.ts][kysely-src]). There is no config file.
- The executor loops over the plugin list and chains each plugin's `transformQuery` ([query-executor-base.ts][kysely-exec]).
- Kysely also accepts injected providers that are not called plugins. `Migrator` takes a `MigrationProvider` (`getMigrations()`), and a `Migration` has `up` and an optional `down` ([migrator.ts][kysely-migrator]). That is the same shape as our `MigrationSource` port.

### Prisma 7 (7.10.1): generators and config

- A generator is a block in `schema.prisma`: `provider`, `output`, `previewFeatures`, `binaryTargets`, and free-form `config` keys of type string or string array ([configuration.ts][prisma-conf]). Built-in providers are `prisma-client` and the deprecated `prisma-client-js` ([Generators docs][prisma-gen-docs]).
- The host resolves a provider in `getGenerators`: `registry[providerValue] ?? { type: 'rpc', generatorPath: providerValue }`. A registry hit may be `in-process`, so a bundled generator runs inside the CLI, and anything else becomes a `JsonRpcGenerator` ([getGenerators.ts L148-L165][prisma-getgen]).
- The RPC generator is a child process. With `isNode` it uses `fork`, else `spawn(pathOrCommand, { shell: true })`, with `PRISMA_GENERATOR_INVOCATION=true` in its environment ([GeneratorProcess.ts][prisma-gp]). The protocol is JSON-RPC 2.0, one line per message, with the methods `getManifest` and `generate`. Responses go to stderr ([generatorHandler.ts][prisma-gh], [json-rpc.ts][prisma-rpc]).
- An author calls `generatorHandler({ onManifest?, onGenerate })`. `onGenerate` receives `GeneratorOptions`: the generator's config, `schemaPath`, the parsed `dmmf`, datasources, the schema text, and a version hash. The manifest holds `prettyName`, `defaultOutput`, `requiresGenerators`, and `requiresEngines` ([configuration.ts][prisma-conf]).
- `prisma.config.ts` is a data object (`schema`, `migrations`, `datasource`, `views`, `typedSql`, `experimental`) built with `defineConfig` ([PrismaConfig.ts][prisma-pc], [config reference][prisma-config-docs]). The 7.10.1 source also has an `extensions` key typed `any`, gated by `experimental.extensions`. I found no docs for it.
- Client extensions (`$extends`) have four component kinds: `model`, `client`, `query`, `result` ([Client extensions][prisma-ext]).

### Prisma 8 (8.0.0-rc.29)

- Extensions are descriptor objects imported into `prisma.config.ts` and listed in `extensions: [audit, featureFlags]` under `ormConfig({...})` ([example config][prisma8-cfg]).
- The README says Prisma 8's core is minimal and "Everything around it, including Postgres support itself, is built on the same public SPI that's available to any author" ([README][prisma8-readme]).
- An extension can carry its own contract space: a table contract plus its own migrations, applied "extensions first, app last" in one transaction ([example README][prisma8-ex]).
- Prisma 8 drops `$extends`: "Never. Prisma 8 has no `$extends`". Behavior is extended through packages and middleware on the runtime's lifecycle events (ADR 289, Accepted 2026-10-22, [ADR 289][prisma8-289]).

### Drizzle Kit (0.31.11 and 1.0.0-rc.6)

- There is no plugin type. The config is data: `dialect`, `schema`, `out`, `dbCredentials`, `migrations`, `tablesFilter`, `schemaFilter`, `extensionsFilters`, `entities`, `breakpoints` ([config docs][drizzle-config]). The 0.31.11 schema ends in `.passthrough()`, so unknown keys survive ([common.ts][drizzle-common]).
- `extensionsFilters` is not an extension point. The code checks for the literal `'postgis'` and returns three hardcoded table filters ([getTablesFilterByExtensions.ts][drizzle-ext]).
- The docs page lists no hooks, plugins, or extension mechanism ([config docs][drizzle-config]).

### Graphile Migrate (1.4.1, 2.0.0-rc.7)

- Extension is by hook, not by plugin type. `Settings` has `beforeReset`, `afterReset`, `beforeAllMigrations`, `afterAllMigrations`, `beforeCurrent`, `afterCurrent`, each an `Actions` list ([settings.ts][gm-settings]).
- An action is `{ _: "sql", file }` or `{ _: "command", command }`, or a bare string. A command runs through `child_process.exec` with `GM_DBURL`, `GM_DBNAME`, and `GM_SHADOW` in its environment ([actions.ts][gm-actions], [README Configuration][gm-readme]).
- Config is `.gmrc` (JSON5) or `.gmrc.js` / `.gmrc.cjs`, which Node `require()`s. A `.mjs` file is refused with "ES module imports aren't currently supported" ([_common.ts at v1.4.1][gm-common]).

## How each loads a TypeScript config

| Tool                 | Mechanism                                                                                                                                                                                                                                                                                                                            | Deno / Bun                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint 10.17         | `jiti` (optional peer, 2.2.0 or newer) on Node. Opt-in `unstable_native_nodejs_ts_config` flag uses native Node, if `process.features.typescript` is `strip` or `transform` ([config-loader.js][eslint-loader]).                                                                                                                     | The loader checks `globalThis.Deno` and `globalThis.Bun`, and the code comment says both "allow native importing of TypeScript files" ([config-loader.js][eslint-loader]). |
| Drizzle Kit 1.0 rc.6 | `jiti` with `tsconfigPaths` for `.ts`, `.mts`, `.cts` ([utils-node.ts][drizzle-load]). Stable 0.31.11 used `tsx/cjs/api` `register()` ([cli/commands/utils.ts][drizzle-tsx]).                                                                                                                                                        | Both versions skip the loader when `isBun \|\| isDeno`: 1.0 `import()`s the file, 0.31.11 `require`s it.                                                                   |
| Prisma 7.10.1        | `c12`, called with `jitiOptions` (including `extensions`) ([loadConfigFromFile.ts][prisma-load]).                                                                                                                                                                                                                                    | Docs say `.env` loads itself on Bun and recommend `bunx --bun prisma` so Prisma runs on Bun, not Node. Deno is not mentioned ([config reference][prisma-config-docs]).     |
| Vite 8.4.4           | `--configLoader bundle` (default: Rolldown bundles the config to a temp file), `runner`, or `native` (`import()` with a `?t=` cache-buster) ([config.ts][vite-config-src]). Docs: native "is planned to become the default in a future major version" and needs, for TypeScript, "Node.js 22.18+" ([config docs][vite-config-docs]). | The docs name only Node. I found no Deno or Bun handling in the loader. One comment mentions "Deno projects using npm packages" for a cache folder.                        |
| Graphile Migrate     | `require()` of `.js` / `.cjs` at 1.4.1. At 2.0.0-rc.7 it uses `import()` and returns `module.default ?? module` ([_common.ts at rc.7][gm-common-rc]). No TypeScript.                                                                                                                                                                 | Not addressed.                                                                                                                                                             |
| Kysely               | No config file. Plugins are constructed in code.                                                                                                                                                                                                                                                                                     | Docs consolidate "Deno guidance in getting started" (release note 0.29.7).                                                                                                 |
| This repo            | Plain `import()` on Node's type stripping, no loader (ADR-0014).                                                                                                                                                                                                                                                                     | The CLI is the Node composition root (ADR-0009). Nothing I read says the CLI must run on Deno or Bun.                                                                      |

What differs between runtimes, from each runtime's docs:

- **Node 26.** Type stripping is stable (added 22.6.0, unflagged in 22.18.0 and 23.6.0, stable in 24.12.0 and 25.2.0). It runs erasable syntax only: no enums, parameter properties, or `namespace` blocks with runtime code. It requires `.ts` in import paths, ignores `tsconfig.json`, and needs `import type`. "Node.js refuses to handle TypeScript files inside folders under a `node_modules` path"; `--experimental-strip-private-modules` relaxes this only for `"private": true` packages. `--experimental-transform-types` was removed in 26.0.0 ([Node TypeScript docs][node-ts]).
- **Deno.** Runs enums, parameter properties, and `namespace` blocks with runtime code, no flag. It does not type-check on run. Bare specifiers need a local `node_modules` (from a `package.json` or `"nodeModulesDir": "auto"`) or per-import `@ts-types` ([Deno TypeScript docs][deno-ts]).
- **Bun.** Executes TypeScript source directly, remaps `compilerOptions.paths`, accepts extensionless relative imports, and resolves bare specifiers through `node_modules` with the package's `exports` ([Bun module resolution][bun-res]).

So a config or plugin that works on Bun (path aliases, extensionless imports) or Deno (enums) can fail on Node. ADR-0014's rule (erasable TypeScript, `.ts` extensions in relative imports) is the common subset. Two tools, ESLint and Drizzle Kit, sniff `globalThis.Bun` or `globalThis.Deno` and skip their loader there.

A plugin published to npm has to ship JavaScript (plus `.d.ts`), because of Node's `node_modules` rule. A plugin inside the user's repo can be `.ts`. ADR-0014's TypeScript guidance covers only the second case.

## How each versions the interface, and what broke

| Tool             | Version signal on the plugin interface                                                                                                                                                                                                                                                                                                                                                            | What broke plugin authors                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vite             | No version field on a plugin. A hook can read `this.meta.viteVersion`, and `this.meta.rolldownVersion` exists "only available for Rolldown powered Vite (i.e. Vite 8+)" ([Plugin API][vite-api]). Planned breaks sit on a [Breaking Changes][vite-changes] page and most can be opted into early through a `future` option.                                                                       | Vite 8 (Rolldown): hooks `shouldTransformCachedModule`, `resolveImportMeta`, `renderDynamicImport` unsupported; "All parallel hooks in Rollup work as sequential hooks"; `build.rollupOptions` renamed `rolldownOptions`; `transformWithEsbuild` deprecated for `transformWithOxc`; plugins that emit non-JS from `load` or `transform` may need `moduleType: 'js'` ([migration][vite-mig]).                                               |
| ESLint           | `meta.version` is informational. Compatibility is a peer-dependency range on `eslint` ([Create plugins][eslint-plugins]).                                                                                                                                                                                                                                                                         | v9: flat config is the default, function-style rules unsupported, `meta.schema` required for rules with options, many `context` methods moved to `SourceCode` ([migrate to 9][eslint-9]). v10: eslintrc removed, `context.getFilename()`, `getCwd()`, `getSourceCode()`, `parserOptions`, `parserPath` removed, and Node below 20.19 dropped ([migrate to 10][eslint-10]).                                                                 |
| Kysely           | None. The package is 0.x and the interface carries no marker. The 0.29.10 interface has two methods.                                                                                                                                                                                                                                                                                              | 0.21.0: "The internal 'operation node tree' changed... This only affects you if you've implemented a custom plugin" (new `SchemableIdentifier` node) ([0.21.0][kysely-021]). 0.28.0: `DefaultQueryExecutor.compileQuery` requires a `queryId` ([0.28.0][kysely-028]). 0.29.0: `db.executeQuery`'s second argument changed to an options object ([0.29.0][kysely-029]). I did not trace whether either touched the plugin interface itself. |
| Prisma           | `@prisma/generator-helper` README: "intended for Prisma's internal use. Its release cycle does not follow SemVer" ([README][prisma-gh-readme]). Prisma 8: a four-level maturity scale written into package versions and into function names (ADR 330, [ADR 330][prisma8-330]). CI checks each package's exports against the last release (`api.txt`, `pnpm api:compat`, [guide][prisma8-compat]). | Prisma 7: `prisma-client-js` deprecated for `prisma-client`, which requires `output` ([docs][prisma-gen-docs]). Prisma 8: `$extends` removed outright (ADR 289). A third-party conformance policy names "Hook API v1" as a normative contract ([ADR 017][prisma8-017]).                                                                                                                                                                    |
| Drizzle Kit      | None, since there is no plugin type.                                                                                                                                                                                                                                                                                                                                                              | The loader changed from `tsx` (0.31.11) to `jiti` (1.0 rc.6), which only matters to config authors.                                                                                                                                                                                                                                                                                                                                        |
| Graphile Migrate | None.                                                                                                                                                                                                                                                                                                                                                                                             | A bare `command` action without `_: "command"` gets back-filled with a deprecation warning ([actions.ts][gm-actions]). Config loading moved from `require` to `import` in 2.0 rc.                                                                                                                                                                                                                                                          |

## Extension kinds and where they would sit in this repo

Which tool allows which kind, from the sections above:

| Kind                                    | Allowed by                                                                       | Receives                                               |
| --------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Lifecycle hooks around commands         | Graphile Migrate (shell or SQL), Vite (`configResolved`, `configureServer`)      | Env vars (Graphile); resolved config and server (Vite) |
| Emitters of files from the model        | Prisma generators                                                                | The parsed schema (`dmmf`), config, output path        |
| Lint-style checks                       | ESLint rules and processors; Prisma 8 extension guardrails (ADR 115, not read)   | A rule context and AST (ESLint; not read in detail)    |
| Query rewrite and result transform      | Kysely plugins; Prisma 7 `$extends`; Prisma 8 runtime middleware                 | An operation-node tree (Kysely)                        |
| Value codecs                            | Not a plugin in any surveyed tool I read; here it is a column feature (ADR-0022) | n/a                                                    |
| New types, functions, operators, spaces | Prisma 8 extension packs                                                         | A descriptor the framework reads at authoring time     |
| New commands                            | Not found in any surveyed docs                                                   | n/a                                                    |
| Host-access adapters                    | Kysely `MigrationProvider`; here, ports                                          | n/a                                                    |

How these meet this repo's layers (my reading of ADR-0006, ADR-0009, and the Import rules, not a source fact):

- **`runtime/` allows no host access and no npm packages.** A Kysely-style query plugin would live here. ADR-0012 makes a Statement a value with no client attached, so the seam would be the client, not the builder. ADR-0022 already covers value transforms with a Codec that is "not a port" and ADR-0024 rejected a result-key transform of Kysely's `CamelCasePlugin` kind. A runtime plugin would also reopen the question of what `runtime/` may import, since a plugin package brings dependencies.
- **`dev/` (without `dev/cli`) may import `runtime/` and its own modules and reach disk through the FileSystem port.** Emitters, codemods, and checks fit here: `generate`, `diff`, `introspect`, and the Hazard kinds all sit in `dev/`. A check over the diff would extend the Hazard kinds that `commit --accept` names (ADR-0015).
- **`dev/cli` is the composition root and the only `dev/` code with Node access.** It already imports the config and the Definition. It is the natural place to load and validate plugin objects, and the only place a hook that runs a shell command could live.
- **Adapters implement ports.** Kysely's `MigrationProvider` sits at the same seam as our `MigrationSource` port. A bundled adapter needs no plugin type. A third-party adapter is a port implementation and is wired in by the composition root today.
- **The dbmate case in ADR-0008** needs reads of the Committed migration files and the `smonn_db.migrations` table, and writes of files and tracking rows. That is `FileSystem` plus `Driver` access, which `dev/` already has.

## Open questions for the scope and shape tickets

Scope:

1. Should the seam cover only import and eject codemods, or also emitters, checks, and hooks? The surveyed tools allow one to three kinds each, and the database tools allow fewer.
2. Does any kind reach `runtime/`? Only Kysely and Prisma 7 had query-time plugins, and Prisma 8 chose to remove its own. ADR-0022 and ADR-0024 already answered the transform cases. Should the seam stop at `dev/` and the composition root?
3. Is a Commit or Generate hook a plugin kind here, or are shell hooks (Graphile style) enough? Hooks avoid any interface and keep the CLI dependency-free.
4. Does an eject codemod need Driver access (to backfill a tracking table), or can it emit SQL for the user to run? That decides what the plugin receives.

Shape:

5. Plugin as an object in `defineConfig` (Vite, ESLint, Prisma 8) or as a command the host spawns (Prisma generators, Graphile)? Objects need no protocol. Spawned processes run under any runtime and any language, and cost a protocol you then version.
6. What does the object receive: the loaded Definition, the Catalog, ports (`FileSystem`, `Driver`), or the config? Prisma passes a parsed model; ESLint passes a context; Kysely passes an AST. Which of ours is stable enough to hand out?
7. How is a plugin's input validated, given Node ignores types at load time? Prisma validates config with a schema, Drizzle's schema is `.passthrough()`, and our `dev/config` already checks a loaded config.
8. Should bundled codemods use the same loading path as third-party ones? Prisma bundles in-process and runs others over RPC. Prisma 8 states the opposite goal, one SPI for everyone.
9. How is a plugin named and discovered: an import in the config only, or a package-name convention (ESLint's `eslint-plugin-` prefix, Prisma 8's extension naming ADR 153)?

Versioning and loading:

10. Which marker would an internal seam carry before 1.0: none (Kysely, Drizzle), a `meta.version` (ESLint, informational), a maturity level in the package version (Prisma 8), or an `@internal` export path with no SemVer promise (generator-helper)?
11. Does a plugin package ship JavaScript only? Node's `node_modules` rule says yes for npm. Do in-repo `.ts` plugins stay supported under the erasable subset?
12. Must a plugin run on Deno and Bun? ESLint and Drizzle Kit load config natively there, Prisma and Vite use their own loaders, and ADR-0009 only promises Deno and Bun for `runtime/`.
13. What does a plugin's own dependency do to ADR-0006? A plugin package is a separate install, so the zero-dependency runtime holds, but the plugin type itself must live in a zero-dependency entry point.

## Unverified

- The docs claims above came through a fetch tool that summarizes a page with a small model. Quotes were checked against that summary, not the page text. Source-file claims (Kysely, Prisma, Drizzle, ESLint, Vite, Graphile) I read directly at the tags listed.
- ESLint: the docs page lists four plugin properties and the `@eslint/core` type has six. I did not find a docs page that reconciles them.
- Kysely: I read only the 0.29.10 interface and release notes that mention plugins. I did not diff the interface across releases, so I can't say when `transformResult`'s `AbortableOperationOptions` base appeared.
- Prisma: the docs say any npm package complying with the generator specification can be a generator. In source, a non-registry provider is passed as a command to `spawn` with `shell: true`. I did not trace where an npm package name becomes a path.
- Prisma 7.10.1: the `extensions` config key and `experimental.extensions` exist in source. I found no docs for them.
- Prisma 8: ADR 289 cites a planning document (`prisma/orm`, `planning/decisions.md`) that I did not read. ADR 115 (guardrails) and ADR 014 (Hook API) I only know by title.
- Vite on Deno and Bun: no first-party statement found.
- Bun: the docs page did not say whether Bun type-checks. Other Bun pages (enums, decorators) were not reachable through the fetch tool.
- Deno: the docs do not say how `import()` of a `.ts` file is checked.

[vite-rel]: https://github.com/vitejs/vite/releases
[vite-api]: https://vite.dev/guide/api-plugin
[vite-config-docs]: https://vite.dev/config/
[vite-config-src]: https://github.com/vitejs/vite/blob/v8.4.4/packages/vite/src/node/config.ts#L2433-L2535
[vite-changes]: https://vite.dev/changes/
[vite-mig]: https://vite.dev/guide/migration
[eslint-plugins]: https://eslint.org/docs/latest/extend/plugins
[eslint-config]: https://eslint.org/docs/latest/use/configure/configuration-files
[eslint-core-type]: https://github.com/eslint/rewrite/blob/a8978826e51d5066457e9f23b83519185772cc5f/packages/core/src/types.ts#L1120-L1131
[eslint-loader]: https://github.com/eslint/eslint/blob/v10.17.0/lib/config/config-loader.js#L96-L260
[eslint-9]: https://eslint.org/docs/latest/use/migrate-to-9.0.0
[eslint-10]: https://eslint.org/docs/latest/use/migrate-to-10.0.0
[kysely-plugin]: https://github.com/kysely-org/kysely/blob/v0.29.10/src/plugin/kysely-plugin.ts
[kysely-src]: https://github.com/kysely-org/kysely/blob/v0.29.10/src/kysely.ts
[kysely-exec]: https://github.com/kysely-org/kysely/blob/v0.29.10/src/query-executor/query-executor-base.ts#L28-L60
[kysely-migrator]: https://github.com/kysely-org/kysely/blob/v0.29.10/src/migration/migrator.ts#L19-L28
[kysely-docs]: https://kysely.dev/docs/plugins
[kysely-021]: https://github.com/kysely-org/kysely/releases/tag/0.21.0
[kysely-028]: https://github.com/kysely-org/kysely/releases/tag/0.28.0
[kysely-029]: https://github.com/kysely-org/kysely/releases/tag/v0.29.0
[prisma-rel]: https://github.com/prisma/prisma/releases
[prisma-gen-docs]: https://www.prisma.io/docs/orm/prisma-schema/overview/generators
[prisma-getgen]: https://github.com/prisma/prisma/blob/7.10.1/packages/internals/src/get-generators/getGenerators.ts#L148-L165
[prisma-gp]: https://github.com/prisma/prisma/blob/7.10.1/packages/generator-helper/src/GeneratorProcess.ts#L62-L80
[prisma-gh]: https://github.com/prisma/prisma/blob/7.10.1/packages/generator-helper/src/generatorHandler.ts
[prisma-rpc]: https://github.com/prisma/prisma/blob/7.10.1/packages/generator-helper/src/json-rpc.ts
[prisma-gh-readme]: https://github.com/prisma/prisma/blob/7.10.1/packages/generator-helper/README.md
[prisma-conf]: https://github.com/prisma/prisma/blob/7.10.1/packages/generator/src/configuration.ts
[prisma-pc]: https://github.com/prisma/prisma/blob/7.10.1/packages/config/src/PrismaConfig.ts
[prisma-load]: https://github.com/prisma/prisma/blob/7.10.1/packages/config/src/loadConfigFromFile.ts#L214-L250
[prisma-config-docs]: https://www.prisma.io/docs/orm/reference/prisma-config-reference
[prisma-ext]: https://www.prisma.io/docs/orm/prisma-client/client-extensions
[prisma8-cfg]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/examples/multi-extension-monorepo/app/prisma.config.ts
[prisma8-ex]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/examples/multi-extension-monorepo/README.md
[prisma8-readme]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/README.md#for-extension-authors
[prisma8-289]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/docs/architecture%20docs/adrs/ADR%20289%20-%20Prisma%208%20has%20no%20%24extends%20client%20extensions.md
[prisma8-330]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/docs/architecture%20docs/adrs/ADR%20330%20-%20A%20maturity%20level%20is%20written%20in%20a%20package%27s%20version%20and%20an%20API%27s%20name.md
[prisma8-017]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/docs/architecture%20docs/adrs/ADR%20017%20-%20Extension%20Compatibility%20Policy.md
[prisma8-compat]: https://github.com/prisma/prisma/blob/v8.0.0-rc.29/docs/Public%20API%20Compatibility.md
[drizzle-config]: https://orm.drizzle.team/docs/drizzle-config-file
[drizzle-common]: https://github.com/drizzle-team/drizzle-orm/blob/15454dbe49d827c6081f3d0231e2e7985e517295/drizzle-kit/src/cli/validations/common.ts#L103-L116
[drizzle-ext]: https://github.com/drizzle-team/drizzle-orm/blob/15454dbe49d827c6081f3d0231e2e7985e517295/drizzle-kit/src/extensions/getTablesFilterByExtensions.ts
[drizzle-tsx]: https://github.com/drizzle-team/drizzle-orm/blob/15454dbe49d827c6081f3d0231e2e7985e517295/drizzle-kit/src/cli/commands/utils.ts#L85-L100
[drizzle-load]: https://github.com/drizzle-team/drizzle-orm/blob/f163324decffcc67b47c6f3dda43ca7bb5aaec49/drizzle-kit/src/utils/utils-node.ts#L382-L420
[gm-settings]: https://github.com/graphile/migrate/blob/v1.4.1/src/settings.ts#L66-L103
[gm-actions]: https://github.com/graphile/migrate/blob/v1.4.1/src/actions.ts
[gm-readme]: https://github.com/graphile/migrate/blob/v1.4.1/README.md#configuration
[gm-common]: https://github.com/graphile/migrate/blob/v1.4.1/src/commands/_common.ts#L60-L112
[gm-common-rc]: https://github.com/graphile/migrate/blob/2cfadbbdb8865ff86db029d04b406a6c808b52b1/src/commands/_common.ts#L70-L125
[node-ts]: https://nodejs.org/docs/latest-v26.x/api/typescript.html
[deno-ts]: https://docs.deno.com/runtime/fundamentals/typescript/
[bun-res]: https://bun.com/docs/runtime/module-resolution
