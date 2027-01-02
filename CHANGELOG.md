# Changelog

## [0.7.0](https://github.com/smonn/db/compare/v0.6.0...v0.7.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **queries:** reject named objects and tables as orderBy terms ([#1088](https://github.com/smonn/db/issues/1088))
* **queries:** reject refs and expressions as filter values ([#1087](https://github.com/smonn/db/issues/1087))
* **queries:** reject refs and expressions in JSONB predicate values ([#1085](https://github.com/smonn/db/issues/1085))
* **queries:** reject incompatible and out-of-scope column operands ([#1081](https://github.com/smonn/db/issues/1081))
* **queries:** type nullable comparisons and boolean operators ([#1079](https://github.com/smonn/db/issues/1079))
* **driver:** require postgres.js 4.4 ([#1038](https://github.com/smonn/db/issues/1038))

### Features

* **definition:** support PostgreSQL json columns ([#1070](https://github.com/smonn/db/issues/1070)) ([d313592](https://github.com/smonn/db/commit/d313592486101a153aefb51556c99266d69536e8))
* **diff:** return type refusals from diff ([#1055](https://github.com/smonn/db/issues/1055)) ([35b2564](https://github.com/smonn/db/commit/35b25646af8e771f288dd9ece23108d54f657ddd))
* **queries:** export insert builder and SQL class types ([#1076](https://github.com/smonn/db/issues/1076)) ([ea66c58](https://github.com/smonn/db/commit/ea66c585606623a4062f023e4b75b20c85405c5b))
* **runtime:** export migration errors from the package root ([#1080](https://github.com/smonn/db/issues/1080)) ([2eb4821](https://github.com/smonn/db/commit/2eb4821391c0bde5178aa495fa10e1696d23200a))


### Bug Fixes

* **cli:** name the file and line in definition load errors ([#1054](https://github.com/smonn/db/issues/1054)) ([17d3ce2](https://github.com/smonn/db/commit/17d3ce246b5cf9bac57d4662718a97020f9cb7bd))
* **cli:** report missing Hazard kinds per statement ([#1067](https://github.com/smonn/db/issues/1067)) ([81a2025](https://github.com/smonn/db/commit/81a202563552390c9803caf5dcfd4b2b05cadc0a))
* **definition:** clarify compile-time misuse errors ([#1073](https://github.com/smonn/db/issues/1073)) ([4f7af0c](https://github.com/smonn/db/commit/4f7af0cab58b89ac733979a0368d237b5aff9bf2))
* **definition:** reject unknown table callback keys ([#1020](https://github.com/smonn/db/issues/1020)) ([34e0642](https://github.com/smonn/db/commit/34e06428c1bb53a387d1c5ec15d1d1e4ec3f1da5))
* **diff:** classify default volatility by function OID ([#1065](https://github.com/smonn/db/issues/1065)) ([9cbfddc](https://github.com/smonn/db/commit/9cbfddc721923bc6987e719cc8e67131cfe661df))
* **driver:** require postgres.js 4.4 ([#1038](https://github.com/smonn/db/issues/1038)) ([67f5837](https://github.com/smonn/db/commit/67f5837ce95330773f0d7e53533eb7a3536f2e06))
* **generate:** check column survival during Dev replay ([#1035](https://github.com/smonn/db/issues/1035)) ([95db673](https://github.com/smonn/db/commit/95db67364d19f6241f4dfa1a1e883b25f566174c))
* **generate:** check the Dev database again before generate wipes it ([#1051](https://github.com/smonn/db/issues/1051)) ([14c8d04](https://github.com/smonn/db/commit/14c8d0422af0748054658a9ca952871276200eef))
* **generate:** explain how to recover from a new enum default ([#1063](https://github.com/smonn/db/issues/1063)) ([5480ca3](https://github.com/smonn/db/commit/5480ca305624604727e5f942fc38103efb2fde97))
* **generate:** prove supported Dev replay updates ([#1036](https://github.com/smonn/db/issues/1036)) ([95db673](https://github.com/smonn/db/commit/95db67364d19f6241f4dfa1a1e883b25f566174c))
* **generate:** report strict leftovers once ([#1077](https://github.com/smonn/db/issues/1077)) ([c0fc882](https://github.com/smonn/db/commit/c0fc8829f5fc03f2481b679764c692344c5c4f42))
* **generate:** resolve replay scan renames per database ([#1034](https://github.com/smonn/db/issues/1034)) ([d1510d1](https://github.com/smonn/db/commit/d1510d1370e29dce4547dd9ac829696909ab9adf))
* **generate:** scan a Dev diff under its declared renames ([#1052](https://github.com/smonn/db/issues/1052)) ([b53e9bd](https://github.com/smonn/db/commit/b53e9bdf4824f9e34cc5e8c90196f8f40312664f))
* **generate:** start watch runs from what changed on disk ([#1045](https://github.com/smonn/db/issues/1045)) ([7dac413](https://github.com/smonn/db/commit/7dac413c5ee4215737f9de885e4aa45ef3d9ca2c))
* **queries:** explain invalid builder arguments ([#1074](https://github.com/smonn/db/issues/1074)) ([322aaa5](https://github.com/smonn/db/commit/322aaa57d2bf471d226a48b1306a6c26aac988d7))
* **queries:** name params in raw SQL array element errors ([#1069](https://github.com/smonn/db/issues/1069)) ([1948886](https://github.com/smonn/db/commit/1948886871239b889688ae88153b9810e441bd45))
* **queries:** preserve negative zero in float parameters ([#1075](https://github.com/smonn/db/issues/1075)) ([30bd375](https://github.com/smonn/db/commit/30bd37507ad7833bb144a19d24d1c446ce350b3d))
* **queries:** reject incompatible and out-of-scope column operands ([#1081](https://github.com/smonn/db/issues/1081)) ([f34669e](https://github.com/smonn/db/commit/f34669e96d3bb165a89ff09371d32e7f633cddb2))
* **queries:** reject named objects and tables as orderBy terms ([#1088](https://github.com/smonn/db/issues/1088)) ([2c70ecd](https://github.com/smonn/db/commit/2c70ecd7b0f5c0493bc747af4a56a2884dd9a311))
* **queries:** reject refs and expressions as filter values ([#1087](https://github.com/smonn/db/issues/1087)) ([8370f58](https://github.com/smonn/db/commit/8370f58457d8c310ffc54d75317685baca83b8d3))
* **queries:** reject refs and expressions in JSONB predicate values ([#1085](https://github.com/smonn/db/issues/1085)) ([f647710](https://github.com/smonn/db/commit/f6477105dbca4ae986ba7fb4193ebcb6295db8b7))
* **queries:** type nullable comparisons and boolean operators ([#1079](https://github.com/smonn/db/issues/1079)) ([24305e0](https://github.com/smonn/db/commit/24305e0fa9adf2ec1adbb571f20598c396b5ec00))
* **query:** match elements in enum-domain arrays ([#1022](https://github.com/smonn/db/issues/1022)) ([5a13b5d](https://github.com/smonn/db/commit/5a13b5d673bef97e3bdc33c4fb2d91f77d305b71))


### Performance Improvements

* **diff:** compute the enum swaps once per diff ([#1053](https://github.com/smonn/db/issues/1053)) ([1c0d36a](https://github.com/smonn/db/commit/1c0d36a701621af8230a674e26c203936f7e8f2e))

## [0.6.0](https://github.com/smonn/db/compare/v0.5.0...v0.6.0) (2026-12-26)


### Features

* **cli:** preview a dbmate handoff ([#985](https://github.com/smonn/db/issues/985)) ([637ccb2](https://github.com/smonn/db/commit/637ccb2d723d2ad93c54b7e6989d219177ce0046))
* **cli:** preview an import from dbmate ([#993](https://github.com/smonn/db/issues/993)) ([b070fae](https://github.com/smonn/db/commit/b070fae9707e3543730d5de5008ece07e663183c))
* **cli:** publish a dbmate handoff ([#991](https://github.com/smonn/db/issues/991)) ([637ccb2](https://github.com/smonn/db/commit/637ccb2d723d2ad93c54b7e6989d219177ce0046))
* **cli:** publish a migration handoff from dbmate ([#996](https://github.com/smonn/db/issues/996)) ([1582656](https://github.com/smonn/db/commit/15826562eb0bfde6b8ef55cbad9af34513b39fff))


### Bug Fixes

* **query:** compare jsonb domain values as JSON ([#983](https://github.com/smonn/db/issues/983)) ([bdb536d](https://github.com/smonn/db/commit/bdb536d2c9186149ce542ca4f956545365818cf2))

## [0.5.0](https://github.com/smonn/db/compare/v0.4.0...v0.5.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **queries:** read escape-format bytea and drop the bytea_output pin ([#906](https://github.com/smonn/db/issues/906))
* **driver:** the postgres.js adapter needs `postgres` `^4.3.0`.
    - A statement running when its backend ends rejects with the server's
    `FATAL` error, such as `57P01`.
    - A socket error rejects as `CONNECTION_CLOSED`, with the socket error
    as its cause.
    - After a column type change that keeps its type (such as `varchar(10)`
    to `varchar(20)`), or a column rename read through `select *`, cached
    queries outside a transaction fail with `cached plan must not change
    result type` until their connection closes (v3 recovered).
    - A param postgres.js can't serialize, such as `undefined`, aborts its
    transaction. v3 skipped the statement and committed the rest.
    - Raw `sql` params store different values. `1`, `"1"`, `"t"`, and
    `"true"` store true in a boolean column (v3: false). A string starting
    `\x` stores its text in a domain over bytea. Stringified JSON stores a
    JSON string in a domain over jsonb. An array or object in a text column
    stores array text or JSON (v3: `String(value)`).

### Features

* **definition:** declare generated columns with generatedAs ([#913](https://github.com/smonn/db/issues/913)) ([f0b2973](https://github.com/smonn/db/commit/f0b297341505db1badcac0b82731e5868cb00cfa))
* **definition:** let a composite foreign key target a unique entry ([#912](https://github.com/smonn/db/issues/912)) ([378e638](https://github.com/smonn/db/commit/378e6386053ee91ffaa0a952bd792693e774d3ac))
* **driver:** require postgres.js v4 ([#697](https://github.com/smonn/db/issues/697)) ([b5a85a9](https://github.com/smonn/db/commit/b5a85a9ebb8cd36865ba96410d40433a0bcc6d58))
* **introspect:** model an expression index key's inherited collation ([#898](https://github.com/smonn/db/issues/898)) ([2086f0c](https://github.com/smonn/db/commit/2086f0cd80f06ac20f5c6b54904a76b71ffe37da))


### Bug Fixes

* **cli:** exit 1 when watch loses its lock session ([#916](https://github.com/smonn/db/issues/916)) ([7c3d77c](https://github.com/smonn/db/commit/7c3d77ca43e446856c0f5948ce55002feb5dd51c))
* **cli:** honor FORCE_COLOR and empty NO_COLOR in watch ([#905](https://github.com/smonn/db/issues/905)) ([8f30cef](https://github.com/smonn/db/commit/8f30cefd411100d176917b4ed0641218a941dfae))
* **cli:** report the run in flight at Ctrl-C before stopped in watch ([#894](https://github.com/smonn/db/issues/894)) ([b374537](https://github.com/smonn/db/commit/b37453741517df87992d09a9fbb99484116192ee))
* **cli:** watch reruns only on files a failed load reached ([#904](https://github.com/smonn/db/issues/904)) ([8f30cef](https://github.com/smonn/db/commit/8f30cefd411100d176917b4ed0641218a941dfae))
* **cli:** watch reruns only on files a failed load reached ([#904](https://github.com/smonn/db/issues/904)) ([b374537](https://github.com/smonn/db/commit/b37453741517df87992d09a9fbb99484116192ee))
* **definition:** accept a parameterless second callback with generated ([#930](https://github.com/smonn/db/issues/930)) ([18d60d0](https://github.com/smonn/db/commit/18d60d0bd433542d21193224259f9e6d67e3bf6b))
* **diff:** close the enum retype and type replacement gaps ([#893](https://github.com/smonn/db/issues/893)) ([b374537](https://github.com/smonn/db/commit/b37453741517df87992d09a9fbb99484116192ee))
* **diff:** drop a generation expression before the columns it reads ([#899](https://github.com/smonn/db/issues/899)) ([3da0d21](https://github.com/smonn/db/commit/3da0d219450012e0fe8b14e7e656d38d2240b6f0))
* **diff:** order around the columns a generated expression reads ([#917](https://github.com/smonn/db/issues/917)) ([1df70c0](https://github.com/smonn/db/commit/1df70c0f5c3cc0d887fe7fd872b47ccd8c11be61))
* **diff:** skip derived renames to names held in a shared name space ([#896](https://github.com/smonn/db/issues/896)) ([5b9cc78](https://github.com/smonn/db/commit/5b9cc7884cdf9c1a4eff3d4413429a8a6b39f5e7))
* **driver:** reject a transaction that Postgres rolled back at commit ([#878](https://github.com/smonn/db/issues/878)) ([f7160c3](https://github.com/smonn/db/commit/f7160c3d49a5271037955377594ed72014d8691b))
* **generate:** refuse a declared index that reads back as Unmodeled ([#931](https://github.com/smonn/db/issues/931)) ([712b09a](https://github.com/smonn/db/commit/712b09a21a855995c10f6179c746c0ee0e9829ec))
* **generate:** scan the Dev database for blockers before a catch-up ([#929](https://github.com/smonn/db/issues/929)) ([91bf833](https://github.com/smonn/db/commit/91bf83305412b628f413d73120d2818cc53c4e78))
* **generate:** stop on a rebuilt column's grants and comments ([#922](https://github.com/smonn/db/issues/922)) ([f3f087c](https://github.com/smonn/db/commit/f3f087c9885be4024bb89fc779c058f0c41c97a2))
* **output:** close the --json contract's export, type, and test gaps ([#897](https://github.com/smonn/db/issues/897)) ([8f30cef](https://github.com/smonn/db/commit/8f30cefd411100d176917b4ed0641218a941dfae))
* **output:** close the --json contract's export, type, and test gaps ([#897](https://github.com/smonn/db/issues/897)) ([b374537](https://github.com/smonn/db/commit/b37453741517df87992d09a9fbb99484116192ee))
* **queries:** read escape-format bytea and drop the bytea_output pin ([#906](https://github.com/smonn/db/issues/906)) ([03b7c2d](https://github.com/smonn/db/commit/03b7c2d854466898603a007d5e6dc852814852e1))
* **query:** compare an enum domain column as its enum ([#892](https://github.com/smonn/db/issues/892)) ([d240c76](https://github.com/smonn/db/commit/d240c769ea10054c837f1f007b4f6934f653bdbc))
* **query:** refuse a ref, a wrapped statement, and nested Exprs in sql ([#886](https://github.com/smonn/db/issues/886)) ([3cdb39e](https://github.com/smonn/db/commit/3cdb39eeab687f956d2dbd36dc7c47c7fb0f9997))
* **query:** write a JSON array element of a json[] column as one value ([#884](https://github.com/smonn/db/issues/884)) ([c1252d5](https://github.com/smonn/db/commit/c1252d58dcbf632c50eb22a31b40a76ce526b8df))
* **query:** write a jsonb value as JSON text ([#895](https://github.com/smonn/db/issues/895)) ([3d8203d](https://github.com/smonn/db/commit/3d8203dd6fad70f82de00438ad2946d9bccd30aa))
* **query:** write domain params correctly on postgres.js v4 ([#864](https://github.com/smonn/db/issues/864)) ([e39bfd7](https://github.com/smonn/db/commit/e39bfd74763161c1be88bc315b54e3a4f8512f98))
* **rebase:** refuse an ignored migrations folder, hint tracked restores ([#885](https://github.com/smonn/db/issues/885)) ([80d813a](https://github.com/smonn/db/commit/80d813a74226dd291fb55984a4e7a07004509db6))
* **runtime:** keep non-ASCII whitespace at array element edges ([#882](https://github.com/smonn/db/issues/882)) ([2e45a6c](https://github.com/smonn/db/commit/2e45a6c16592f1df3b17969b1a69b65617fbdf41))

## [0.4.0](https://github.com/smonn/db/compare/v0.3.0...v0.4.0) (2026-11-13)


### Features

* **cli:** add generate --watch ([#812](https://github.com/smonn/db/issues/812)) ([1cf5d6f](https://github.com/smonn/db/commit/1cf5d6f27bee95245ebf59da8ef0168ddb5da37b))
* **cli:** print a line while generate, reset, and commit wait on the migrator lock ([#793](https://github.com/smonn/db/issues/793)) ([9976513](https://github.com/smonn/db/commit/9976513bc05f77e0e15189d7a05295b8105a4947))
* **cli:** print an append-only log in generate --watch ([#818](https://github.com/smonn/db/issues/818)) ([1cf5d6f](https://github.com/smonn/db/commit/1cf5d6f27bee95245ebf59da8ef0168ddb5da37b))
* **cli:** print NDJSON events in generate --watch --json ([#820](https://github.com/smonn/db/issues/820)) ([1cf5d6f](https://github.com/smonn/db/commit/1cf5d6f27bee95245ebf59da8ef0168ddb5da37b))
* **cli:** print one JSON document with --json for commit, reset, migrate, verify, and rebase ([#789](https://github.com/smonn/db/issues/789)) ([6143c89](https://github.com/smonn/db/commit/6143c895fef7fb04407b189b861ebf149d0b793a))
* **generate:** print one JSON document with --json ([#816](https://github.com/smonn/db/issues/816)) ([1cf5d6f](https://github.com/smonn/db/commit/1cf5d6f27bee95245ebf59da8ef0168ddb5da37b))
* **generate:** print the hand-edit diff as unified hunks ([#824](https://github.com/smonn/db/issues/824)) ([cddb1b9](https://github.com/smonn/db/commit/cddb1b968c7ab3ad4cc201c49378f50068aa7559))
* **generate:** refuse a hand edit's leftover under strict: true ([#795](https://github.com/smonn/db/issues/795)) ([6763335](https://github.com/smonn/db/commit/6763335474d645c9a9179a0eb1510a397b880089))
* **runtime:** stop a migrator lock wait with an AbortSignal ([#791](https://github.com/smonn/db/issues/791)) ([9976513](https://github.com/smonn/db/commit/9976513bc05f77e0e15189d7a05295b8105a4947))


### Bug Fixes

* **commit:** hold the migrator lock through the Dev database check ([#786](https://github.com/smonn/db/issues/786)) ([f486e14](https://github.com/smonn/db/commit/f486e14300892d216aa73e041928de57adafa8ab))
* **generate:** diff the Dev database against the Shadow instead of resetting ([#794](https://github.com/smonn/db/issues/794)) ([6763335](https://github.com/smonn/db/commit/6763335474d645c9a9179a0eb1510a397b880089))
* **generate:** print a failed catch-up's Hazards, fix the refusal ([#811](https://github.com/smonn/db/issues/811)) ([48b53b4](https://github.com/smonn/db/commit/48b53b47515dfcb3acaf77f439160744862738bd))
* **generate:** replay new files into the Dev database instead of resetting ([#792](https://github.com/smonn/db/issues/792)) ([6763335](https://github.com/smonn/db/commit/6763335474d645c9a9179a0eb1510a397b880089))
* **rebase:** hint how to restore the stashed files ([#819](https://github.com/smonn/db/issues/819)) ([27af925](https://github.com/smonn/db/commit/27af9253d2ac13c95987382a9e84b2f952d4df81))

## [0.3.0](https://github.com/smonn/db/compare/v0.2.0...v0.3.0) (2026-11-03)


### ⚠ BREAKING CHANGES

* **queries:** `values` takes one row. Pass an array to `valuesMany`.
* **definition:** `Column` takes one flags object after `V`, not eight positional booleans, and the flags type isn't exported, so replace a spelled-out `Column<string, true>` with an inferred type. `defineDomain`'s second type parameter is now the SQL class, not `Int`.
* **queries:** Write `Refs<Row<typeof t>>` for `Refs<typeof t>`, and likewise for `SelectQuery` and `InsertStatement`.

### Features

* **definition:** carry a SQL type class on every column ([#731](https://github.com/smonn/db/issues/731)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))
* **definition:** carry the identity mode on every column ([#734](https://github.com/smonn/db/issues/734)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))
* **queries:** add update with set, where, and allRows ([#742](https://github.com/smonn/db/issues/742)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** delete rows with where or allRows ([#740](https://github.com/smonn/db/issues/740)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** join tables with innerJoin and leftJoin over positional refs ([#743](https://github.com/smonn/db/issues/743)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** match sets, patterns, and array elements in a where ([#739](https://github.com/smonn/db/issues/739)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** order and page a select ([#736](https://github.com/smonn/db/issues/736)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))
* **queries:** put sql.expr fragments in where, select, orderBy, and values ([#741](https://github.com/smonn/db/issues/741)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** resolve an insert's unique key conflict with onConflict ([#744](https://github.com/smonn/db/issues/744)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** select plain columns by name with pick ([#737](https://github.com/smonn/db/issues/737)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))
* **queries:** split insert values into values and valuesMany ([#738](https://github.com/smonn/db/issues/738)) ([183834d](https://github.com/smonn/db/commit/183834d0e01b5398c4d035a9e4d525060bb89edf))
* **queries:** type the select and insert builders over their row ([#727](https://github.com/smonn/db/issues/727)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))


### Bug Fixes

* **queries:** let an insert skip a NOT NULL column with a default or identity ([#688](https://github.com/smonn/db/issues/688)) ([0c4bb22](https://github.com/smonn/db/commit/0c4bb22679511694183ef5e7745aedf377fd9dc5))
* **queries:** refuse a table defineDatabase never named ([#730](https://github.com/smonn/db/issues/730)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))
* **queries:** write a json domain column's inserted value as JSON ([#721](https://github.com/smonn/db/issues/721)) ([eb8eddc](https://github.com/smonn/db/commit/eb8eddc64143f25eef205beb20a490cd22553f31))


### Code Refactoring

* **definition:** take Column's flags as one named object ([#725](https://github.com/smonn/db/issues/725)) ([9fa9593](https://github.com/smonn/db/commit/9fa959379ae7845c06d237f2f41468d0a70c7da4))

## [0.2.0](https://github.com/smonn/db/compare/v0.1.0...v0.2.0) (2026-10-28)


### ⚠ BREAKING CHANGES

* **queries:** parse and send arrays through NULL-aware array text ([#613](https://github.com/smonn/db/issues/613))
* **migrations:** FileSystem requires rename(from, to)

### Features

* **cli:** rebase a forked migration chain onto the base ref's tip ([#386](https://github.com/smonn/db/issues/386)) ([0487c81](https://github.com/smonn/db/commit/0487c81120acb12ae1ef01913638d632c44f6670))
* **definition:** add array columns with .array() ([#531](https://github.com/smonn/db/issues/531)) ([98148e3](https://github.com/smonn/db/commit/98148e3dd998b808dc1ba6b1624eaad2e35336a5))
* **definition:** add composite and self-referencing foreign keys ([#535](https://github.com/smonn/db/issues/535)) ([b688bc9](https://github.com/smonn/db/commit/b688bc9dbc2f033baee3771eab21159e1a00807e))
* **definition:** add one-column foreign keys ([#508](https://github.com/smonn/db/issues/508)) ([9828213](https://github.com/smonn/db/commit/982821377e422b629e85a3ecb787a29982a0b904))
* **definition:** declare a multi-column unique in the second callback ([#532](https://github.com/smonn/db/issues/532)) ([4917348](https://github.com/smonn/db/commit/4917348fe9471eb82e3c34bb428f5f2a25087aa9))
* **definition:** declare domains with defineDomain ([#537](https://github.com/smonn/db/issues/537)) ([15d4cb4](https://github.com/smonn/db/commit/15d4cb4295b9a01cfa9f71420a20520b43690df4))
* **definition:** declare enums with defineEnum ([#509](https://github.com/smonn/db/issues/509)) ([a651c6f](https://github.com/smonn/db/commit/a651c6f82445ec5ba0eefc9379c75208828d203e))
* **definition:** declare indexes over columns ([#536](https://github.com/smonn/db/issues/536)) ([8c100b8](https://github.com/smonn/db/commit/8c100b8990e1690fdd9f36aa7de8c55091df635d))
* **definition:** index on expressions and a WHERE predicate ([#542](https://github.com/smonn/db/issues/542)) ([20b0210](https://github.com/smonn/db/commit/20b0210ee057849d09eeb5815dc1695ee0e322db))
* **definition:** map keys to SQL names with casing and name overrides ([#553](https://github.com/smonn/db/issues/553)) ([e7973bf](https://github.com/smonn/db/commit/e7973bf99f8e06ff4900a429aff52dae1ee52add))
* **definition:** reject a column reference from another table ([#342](https://github.com/smonn/db/issues/342)) ([0a2a6bc](https://github.com/smonn/db/commit/0a2a6bce7d2109324bd5019af10e4ea5f82746aa))
* **definition:** rename enums, labels, and domains with markers ([#546](https://github.com/smonn/db/issues/546)) ([01a1505](https://github.com/smonn/db/commit/01a1505826ad39678f3e6e58958be234b5465d0b))
* **diff:** order actions by the nine v0.2 phases ([#494](https://github.com/smonn/db/issues/494)) ([09c95d0](https://github.com/smonn/db/commit/09c95d0bb2ea24fe4aec94ff728cb1951197e5e1))
* **diff:** rebuild an unchanged foreign key around a changed key or column ([#594](https://github.com/smonn/db/issues/594)) ([7b25f04](https://github.com/smonn/db/commit/7b25f0460a8a6a8a4c183249339306766cd895de))
* **diff:** rename constraints, indexes, and sequences by payload ([#586](https://github.com/smonn/db/issues/586)) ([28e20d1](https://github.com/smonn/db/commit/28e20d18d4761d178fbecab2e546c8c6984b6e46))
* **diff:** swap an enum type for a removed or reordered label ([#533](https://github.com/smonn/db/issues/533)) ([7bd86e7](https://github.com/smonn/db/commit/7bd86e75a4719fc402073d39d5bbf6fefe04d4e1))
* **diff:** turn renamedFrom markers into RENAMEs ([#507](https://github.com/smonn/db/issues/507)) ([ca76660](https://github.com/smonn/db/commit/ca766607d0f938bd800fddf7a3205f8a1d5dda5c))
* **generate:** scan for every Unmodeled blocker before verification ([#589](https://github.com/smonn/db/issues/589)) ([31d82b0](https://github.com/smonn/db/commit/31d82b0dafaeffdd38438de22ab4e17448944024))
* **lint:** catch aliased spawns and require isolateGitEnv in beforeEach ([#575](https://github.com/smonn/db/issues/575)) ([58d7b6c](https://github.com/smonn/db/commit/58d7b6c209f0efbfdfa18b0f7d0f0953df349c39))
* **migrator:** add status and error to tracking rows ([#463](https://github.com/smonn/db/issues/463)) ([306fa06](https://github.com/smonn/db/commit/306fa06805093227751b2d7b4f3c65634804eb7f))
* **migrator:** name a forked migration chain in verify ([#358](https://github.com/smonn/db/issues/358)) ([5ecfd49](https://github.com/smonn/db/commit/5ecfd498755aff966b21b4dd4a286cf6468050ed))
* **migrator:** run a --! no-transaction file outside a transaction ([#478](https://github.com/smonn/db/issues/478)) ([17e70d6](https://github.com/smonn/db/commit/17e70d6f78e5fbfcda83ed626823b8082df0fd76))
* **mutation:** state a survivor count in each Stryker disable ([#640](https://github.com/smonn/db/issues/640)) ([34a780f](https://github.com/smonn/db/commit/34a780f1ca2894d25407bd6812813c91e7fc23ff))
* **queries:** run a column's codec on each array element ([#617](https://github.com/smonn/db/issues/617)) ([074e311](https://github.com/smonn/db/commit/074e3118a45f5f7e5863d857c4b015fde57ea6c9))
* **query:** add column codecs and plainDate ([#460](https://github.com/smonn/db/issues/460)) ([4468dd9](https://github.com/smonn/db/commit/4468dd90ee904c9309474c319366772aa1f025f5))
* **scripts:** add a one-command complexity report ([#527](https://github.com/smonn/db/issues/527)) ([9cd4b2f](https://github.com/smonn/db/commit/9cd4b2fd755ada4055ac45fde0e5cb1261b99ec1))
* **scripts:** flag a sub-issue whose parent covers another area ([#581](https://github.com/smonn/db/issues/581)) ([929f5ac](https://github.com/smonn/db/commit/929f5ac2c8a828ae61c426a4d1fdefb4c9f3a33b))
* **scripts:** warn when a closed child is missing from its map body ([#474](https://github.com/smonn/db/issues/474)) ([c00e900](https://github.com/smonn/db/commit/c00e90091e9abed7c6f9da1b921cbf708c1b8ca8))
* **tooling:** check the branch name on pre-push ([#403](https://github.com/smonn/db/issues/403)) ([cf81637](https://github.com/smonn/db/commit/cf81637a4de7f8b2d8588088dc5b98bb4ee3fabb))
* **tooling:** comment on ready issues that lack a priority or category label ([#341](https://github.com/smonn/db/issues/341)) ([4e16482](https://github.com/smonn/db/commit/4e1648287ac9c75c80521aec68cabbea94f61629))
* **tooling:** dry-run Stryker in CI and report a failed Mutation run ([#579](https://github.com/smonn/db/issues/579)) ([4a66c91](https://github.com/smonn/db/commit/4a66c9154c630e9868341d529b24dd197c37e175))
* **tooling:** hold @types/node to the Node runtime major ([#651](https://github.com/smonn/db/issues/651)) ([8a7a486](https://github.com/smonn/db/commit/8a7a48685df1e80115cea610a57f5ad11e70a2bf))
* **tooling:** run Stryker weekly and keep a rolling mutation report ([#555](https://github.com/smonn/db/issues/555)) ([8efaecb](https://github.com/smonn/db/commit/8efaecb9f33a7bb2b542a2f0bd6b9d675ea325d4))
* **tooling:** run the fta and import-cycle checks in pre-commit ([#577](https://github.com/smonn/db/issues/577)) ([c04808c](https://github.com/smonn/db/commit/c04808c2b21a1354a305a0c247f9804a600a6503))
* **tooling:** typecheck the README's TypeScript examples ([#639](https://github.com/smonn/db/issues/639)) ([b2a5b23](https://github.com/smonn/db/commit/b2a5b23508e7650f3c6ca93a5349bdb10110fb56))


### Bug Fixes

* **adapters:** bind Date arrays as arrays and each use of a Date param on its own ([#356](https://github.com/smonn/db/issues/356)) ([f1a649a](https://github.com/smonn/db/commit/f1a649aa2c2ca0e5978a5732101db1f83bf96fbe))
* **ci:** refuse YAML forms that hide an id-token grant ([#387](https://github.com/smonn/db/issues/387)) ([bd99653](https://github.com/smonn/db/commit/bd996532f7e65a198a761df295b81e56d033048f))
* **ci:** split PR metadata checks into their own workflow ([#361](https://github.com/smonn/db/issues/361)) ([78af517](https://github.com/smonn/db/commit/78af517aed2664526f473784984facefa08870be))
* **definition:** name keys explicitly and refuse colliding constraint names ([#346](https://github.com/smonn/db/issues/346)) ([98076ff](https://github.com/smonn/db/commit/98076ff2f96e62efdd790da63ca371e06700681a))
* **definition:** refuse a domain check name that is empty or over 63 bytes ([#585](https://github.com/smonn/db/issues/585)) ([fe2dcd5](https://github.com/smonn/db/commit/fe2dcd59424fe22bd39882cefbc8c4f080b4d20d))
* **definition:** refuse index options the access method cannot take ([#587](https://github.com/smonn/db/issues/587)) ([2e37dcd](https://github.com/smonn/db/commit/2e37dcde13bb1b75d0558223c189796e38bbcb44))
* **dev:** check the Dev database under the migrator lock in reset ([#490](https://github.com/smonn/db/issues/490)) ([df3e558](https://github.com/smonn/db/commit/df3e5583fe99497b1a647e418b5ed94e910fe3d4))
* **diff:** cast enum retypes through text and move a replaced type aside ([#603](https://github.com/smonn/db/issues/603)) ([3cfa578](https://github.com/smonn/db/commit/3cfa578e8ab2e129de9d0136d0723a2400aa3e9e))
* **diff:** drop then add a fact that changes kind at the same key ([#383](https://github.com/smonn/db/issues/383)) ([0c044b0](https://github.com/smonn/db/commit/0c044b0a53a1fb62a88fdb6f48d1a34bc477d5dd))
* **diff:** drop then add a key that changes kind at the same name ([#340](https://github.com/smonn/db/issues/340)) ([4ea0cbb](https://github.com/smonn/db/commit/4ea0cbbb3be9a4ee2b9f89cde50c9e27077364f8))
* **diff:** read generation expressions into the catalog and diff them ([#362](https://github.com/smonn/db/issues/362)) ([67a80b3](https://github.com/smonn/db/commit/67a80b3d004408b63820c716d904a8a54790efde))
* **diff:** refuse an enum swap under a stored generated column ([#584](https://github.com/smonn/db/issues/584)) ([336a4cc](https://github.com/smonn/db/commit/336a4cca55babd818b4f305694a7d8eaf35e9127))
* **diff:** switch an identity between always and by default in place ([#345](https://github.com/smonn/db/issues/345)) ([5576c89](https://github.com/smonn/db/commit/5576c89474cca7dfa165345bde992a4bef2d7d30))
* **generate:** name the no-transaction header when the Shadow check raises 25001 ([#491](https://github.com/smonn/db/issues/491)) ([30f2b8c](https://github.com/smonn/db/commit/30f2b8c9f6475ee17b63d0bab4d8f5319c478b5c))
* **generate:** refuse commit when the tracking table lacks earlier rows ([#637](https://github.com/smonn/db/issues/637)) ([15100d2](https://github.com/smonn/db/commit/15100d2b13c4e411581ab878fbbdb82c0a73d730))
* **generate:** take the migrator lock before checking the Dev database ([#588](https://github.com/smonn/db/issues/588)) ([52c7713](https://github.com/smonn/db/commit/52c7713ead3f9496b3335e85d2144debed23a30d))
* **migrations:** keep every body safe when rebase fails or stops ([#409](https://github.com/smonn/db/issues/409)) ([ddb99f6](https://github.com/smonn/db/commit/ddb99f6bec7aa5b3e44353491b4a502fcbfc1df5))
* **migrator:** map Unmodeled blocker errors in migrate and fix the hints ([#459](https://github.com/smonn/db/issues/459)) ([92e3259](https://github.com/smonn/db/commit/92e325946f31d5768f7a2c427d17dfad6b320a20))
* **migrator:** take the migration lock by polling ([#462](https://github.com/smonn/db/issues/462)) ([d3dc3e9](https://github.com/smonn/db/commit/d3dc3e962de9cb5983baf06542b5d99a20c92011))
* **package:** skip instance fields and pure-annotated calls in the import side-effect check ([#385](https://github.com/smonn/db/issues/385)) ([fc74e6d](https://github.com/smonn/db/commit/fc74e6da4fff461e9cd8a07c64665d46435c40eb))
* **queries:** parse and send arrays through NULL-aware array text ([#613](https://github.com/smonn/db/issues/613)) ([a3a2dc0](https://github.com/smonn/db/commit/a3a2dc07b238c16dcd0db27a63f5fb507f844674))
* **queries:** read enum and domain arrays from text in the query layer ([#616](https://github.com/smonn/db/issues/616)) ([db78007](https://github.com/smonn/db/commit/db78007a66f171cb9821b1a0c167de5b11f67f41))
* **rebase:** block only on the files rebase touches, gitignored ones included ([#461](https://github.com/smonn/db/issues/461)) ([fa12e81](https://github.com/smonn/db/commit/fa12e813281e2bf0783e29c0238c2fb41444b024))
* **rebase:** hint a stash that sets gitignored blockers aside ([#472](https://github.com/smonn/db/issues/472)) ([3da3e71](https://github.com/smonn/db/commit/3da3e717d9495f453a6c9a6c9832d791db460480))
* **renovate:** bump the devEngines.runtime range for in-range Node releases ([#468](https://github.com/smonn/db/issues/468)) ([4991309](https://github.com/smonn/db/commit/4991309af1c744b71d452032ee538105304910f8))
* **renovate:** bump the pnpm range so the lockfile moves with the pin ([#406](https://github.com/smonn/db/issues/406)) ([efaa789](https://github.com/smonn/db/commit/efaa78973bb36dd1df507a976297a21b77c56c2a))
* **reset:** roll back the wipe when the replay fails ([#360](https://github.com/smonn/db/issues/360)) ([3a08a48](https://github.com/smonn/db/commit/3a08a48d071df2141c0e64c4ef1b3a0eafb0f716))
* **reset:** share the migrator's apply step and lock ([#473](https://github.com/smonn/db/issues/473)) ([07a4f1b](https://github.com/smonn/db/commit/07a4f1b91145971cf1c14a59d974ede91a266176))
* **scripts:** fail a PR body whose closing keyword names another repository ([#518](https://github.com/smonn/db/issues/518)) ([ae04aaf](https://github.com/smonn/db/commit/ae04aafb4c271415a0dc19ddbe73d0fe3d6109c4))
* **scripts:** fail a PR that adds an ADR number another open PR adds ([#476](https://github.com/smonn/db/issues/476)) ([a0bbf2f](https://github.com/smonn/db/commit/a0bbf2f5e9fb94dffe62f28d9452ce13088219a9))
* **scripts:** fail an ADR PR whose title verb contradicts its status ([#471](https://github.com/smonn/db/issues/471)) ([890d136](https://github.com/smonn/db/commit/890d136fe9aa4fd5eff1c0b49b96f9299c6f42b3))
* **scripts:** fail coverage with the test-db hint when no database is set ([#429](https://github.com/smonn/db/issues/429)) ([258218d](https://github.com/smonn/db/commit/258218d07277cc6715a920e757dde33761f13aa9))
* **scripts:** fail pnpm check's coverage when the test database is unreachable ([#477](https://github.com/smonn/db/issues/477)) ([743fb31](https://github.com/smonn/db/commit/743fb3120d5d22a1282a51db62060092c9e77827))
* **scripts:** judge only ADRs whose status the PR changes in the title check ([#514](https://github.com/smonn/db/issues/514)) ([09093c6](https://github.com/smonn/db/commit/09093c6088444d4a83a0a0bf8121ec4f6fc83b3a))
* **scripts:** run the parent area check after the wait for qualifying and unmatched issues ([#583](https://github.com/smonn/db/issues/583)) ([ee6401c](https://github.com/smonn/db/commit/ee6401c23d8b45188d62b39cab5b11f69d2bb981))
* **scripts:** say how to fix a failed format check ([#467](https://github.com/smonn/db/issues/467)) ([8dfbae4](https://github.com/smonn/db/commit/8dfbae4e4112fc038ca1e2421f7d90eb39489a7f))
* **scripts:** wait and re-check before the missing-parent comment ([#502](https://github.com/smonn/db/issues/502)) ([7102972](https://github.com/smonn/db/commit/7102972bbdc6b540075f0775f0a2f9f5922a6446))
* **tooling:** flag computed method keys in the import side-effect check ([#410](https://github.com/smonn/db/issues/410)) ([502fd50](https://github.com/smonn/db/commit/502fd5045b0f902b6a6ae95e3d54c8ccc5d346d4))
* **tooling:** let research and prototype branches pass the pre-push name check ([#405](https://github.com/smonn/db/issues/405)) ([f33cdb0](https://github.com/smonn/db/commit/f33cdb0a19a40844bbd0afdc95bc1610521c8e89))
* **tooling:** read an absent parent_issue_url as no parent ([#354](https://github.com/smonn/db/issues/354)) ([a31bcd1](https://github.com/smonn/db/commit/a31bcd12a922dbc16ce5de44d7adf6bdd03557b2))
* **tooling:** treat an empty DATABASE_URL as unset in the test lookup ([#517](https://github.com/smonn/db/issues/517)) ([ac5ec18](https://github.com/smonn/db/commit/ac5ec18ecab6c198761f7f4e678fe1a5c5d983bc))

## 0.1.0 (2026-10-23)


### Features

* **adapters:** add the Driver port and a per-file test database ([#92](https://github.com/smonn/db/issues/92)) ([8b4cc5f](https://github.com/smonn/db/commit/8b4cc5f3cf67108329d6fbdbed9941ced6d3db66))
* **cli:** add smonndb verify to check the migration hash chain offline ([#211](https://github.com/smonn/db/issues/211)) ([f19cc1f](https://github.com/smonn/db/commit/f19cc1f1c038f15a58832eb31071fae0a0ceff73))
* **cli:** add the reset command and --erase ([#210](https://github.com/smonn/db/issues/210)) ([c13d8d3](https://github.com/smonn/db/commit/c13d8d316e3abde219ffafdfa1edc2996229b791))
* **cli:** gate commit on Hazards named by --accept ([#240](https://github.com/smonn/db/issues/240)) ([14e7459](https://github.com/smonn/db/commit/14e74592e7bfbd9fdb06e9268d4c10ca6777e192))
* **cli:** print Hazards and the reset, word a missing folder, add a getting-started README ([#223](https://github.com/smonn/db/issues/223)) ([dcb9e71](https://github.com/smonn/db/commit/dcb9e71f746cf28cee37561db6fbc726a02de38f))
* **cli:** reset the Dev database only when behind, with a shared try-lock ([#215](https://github.com/smonn/db/issues/215)) ([5614959](https://github.com/smonn/db/commit/5614959aaafbd8250c1296ab5a809e8406222552))
* **cli:** run generate, commit, and migrate from a terminal ([#196](https://github.com/smonn/db/issues/196)) ([c82bafc](https://github.com/smonn/db/commit/c82bafc9ceeafeb5327678e067c3f88e4ea122cc))
* **definition:** add all 15 v0.1 column types ([#107](https://github.com/smonn/db/issues/107)) ([cd3daf3](https://github.com/smonn/db/commit/cd3daf3bf55b110c70cd63f275d2b75810907cfe))
* **definition:** declare defaults, identity, and keys ([#267](https://github.com/smonn/db/issues/267)) ([ca63fca](https://github.com/smonn/db/commit/ca63fca900be94d8fbbcfce047344fc11a585d17))
* **diff:** carry all 15 column types through the diff ([#208](https://github.com/smonn/db/issues/208)) ([1f70cf7](https://github.com/smonn/db/commit/1f70cf77c3779b857a12f93f09f72ca9cd63ab12))
* **diff:** classify Hazards per action kind and write them as comments ([#222](https://github.com/smonn/db/issues/222)) ([f92cfa6](https://github.com/smonn/db/commit/f92cfa6b0a8a7b26f3b6f94d70a101337130c31a))
* **diff:** diff NOT NULL, defaults, and identity on columns ([#213](https://github.com/smonn/db/issues/213)) ([200d110](https://github.com/smonn/db/commit/200d11078f47904aaeb2eae41da4f2ad4379b4ee))
* **diff:** diff primary keys and single-column unique constraints ([#218](https://github.com/smonn/db/issues/218)) ([e03c102](https://github.com/smonn/db/commit/e03c10257b8d49f381609cb566aeff70e6c7dcc0))
* **diff:** drop, retype, and order every action by phase ([#219](https://github.com/smonn/db/issues/219)) ([9e27699](https://github.com/smonn/db/commit/9e276995be69fc294c7d944bd2d1a1d2c55da060))
* **diff:** generate writes current.sql from the Definition ([#109](https://github.com/smonn/db/issues/109)) ([c93c80f](https://github.com/smonn/db/commit/c93c80f7c05ce8e7132b758b592f5975a30d818f))
* **generate:** explain 2BP01 and 42804 errors from shadow verification ([#270](https://github.com/smonn/db/issues/270)) ([f519ac6](https://github.com/smonn/db/commit/f519ac63c4b157faf93ba728b4f999dfb16edf1a))
* **generate:** keep and replay a hand-edited current.sql ([#212](https://github.com/smonn/db/issues/212)) ([4ff072a](https://github.com/smonn/db/commit/4ff072a46af0bf37b13a23d33f1494908606beab))
* **generate:** verify migrations in the Shadow and guard the Postgres version ([#214](https://github.com/smonn/db/issues/214)) ([a87b4d7](https://github.com/smonn/db/commit/a87b4d71e016f55f251f3c6df977bd077fc5fa10))
* **migrations:** apply Committed migrations from a folder ([#98](https://github.com/smonn/db/issues/98)) ([d3ae1e3](https://github.com/smonn/db/commit/d3ae1e34086c13f4965804074e1482dcda2b3e9c))
* **migrations:** refuse a Dev database and take a tracking schema name ([#104](https://github.com/smonn/db/issues/104)) ([db80751](https://github.com/smonn/db/commit/db807512171ce92aa02ccfa8671353593501c0cf))
* **migrations:** refuse history that does not match the files ([#108](https://github.com/smonn/db/issues/108)) ([5a265c9](https://github.com/smonn/db/commit/5a265c9da3e9305acb846bdeba5cc8a7a0e19e4b))
* **queries:** add insert, client.one, and client.run ([#105](https://github.com/smonn/db/issues/105)) ([3b1f168](https://github.com/smonn/db/commit/3b1f168e6b34fb73a45ebb00e6fef444e244344e))
* **queries:** filter rows with where, and, or, and not ([#106](https://github.com/smonn/db/issues/106)) ([62619b1](https://github.com/smonn/db/commit/62619b135a1c69cdbc5dc05196d0c6314a6eda66))
* **queries:** read typed rows from a hand-made table ([#97](https://github.com/smonn/db/issues/97)) ([1cacac0](https://github.com/smonn/db/commit/1cacac0a866f41f9c5f1c21cd5cb6d3fe3a6bc06))
* **queries:** type hand-written sql statements for all and one ([#176](https://github.com/smonn/db/issues/176)) ([f584331](https://github.com/smonn/db/commit/f584331c8d17615e01f1fb48ac3122836aa6bf0d))
* **scripts:** check the Node version across asdf, devEngines, and the lockfile ([#328](https://github.com/smonn/db/issues/328)) ([9ac9560](https://github.com/smonn/db/commit/9ac95606f9252b6c23ca996b7bf17ca34b305db5))
* **tooling:** comment on a parentless issue whose milestone has a parent for its area ([#274](https://github.com/smonn/db/issues/274)) ([5c10107](https://github.com/smonn/db/commit/5c1010729fd794a37ceba06b03e33eaf44d3f8ca))
* **tooling:** flag unquoted dotted names in error messages ([#269](https://github.com/smonn/db/issues/269)) ([f91190b](https://github.com/smonn/db/commit/f91190bb548ccb84d6b46e9b94e3d948e192efe9))
* **tooling:** list the frontier across all open issues when frontier.ts gets no map ([#135](https://github.com/smonn/db/issues/135)) ([a73ec63](https://github.com/smonn/db/commit/a73ec6350c41c3b644a22cc2a52ccb3b3080b25a))


### Bug Fixes

* **adapters:** reset a reserved connection's session state before it returns to the pool ([#186](https://github.com/smonn/db/issues/186)) ([50e797c](https://github.com/smonn/db/commit/50e797cab2a64aa137e1be587b142ee5f4dad98b))
* **adapters:** retry a session reset a leaked statement_timeout cancels, and close the connection when the reset fails ([#194](https://github.com/smonn/db/issues/194)) ([b3fdf3b](https://github.com/smonn/db/commit/b3fdf3ba16070e24073761d07d9a4a92b3a30700))
* **cli:** refuse commit on near-miss Hazard comments ([#260](https://github.com/smonn/db/issues/260)) ([60fe16f](https://github.com/smonn/db/commit/60fe16fc34cbd62fadb219afaf7407e1ee8b87bc))
* **definition:** declare a composite primary key in a table-level callback ([#291](https://github.com/smonn/db/issues/291)) ([4bf50cd](https://github.com/smonn/db/commit/4bf50cdd54043c474c6edc3d21827bf686e2a4fa))
* **diff:** key catalog facts so names containing a dot don't collide ([#158](https://github.com/smonn/db/issues/158)) ([57c18ec](https://github.com/smonn/db/commit/57c18ec3acc02cc3bf275bf3d49f8e4b42b11678))
* **diff:** refuse a Definition schema that introspect skips ([#163](https://github.com/smonn/db/issues/163)) ([9b45aad](https://github.com/smonn/db/commit/9b45aad3edd13eda3ffd8fc6395d336b242e459d))
* **diff:** use the configured tracking schema in generate ([#123](https://github.com/smonn/db/issues/123)) ([d33b1a9](https://github.com/smonn/db/commit/d33b1a93f190bbf3b848a53db5b42ceb470e5233))
* **driver:** send nothing more once a session's backend has ended ([#209](https://github.com/smonn/db/issues/209)) ([563e83c](https://github.com/smonn/db/commit/563e83c03daf9e393afc8f4e04c5f6524242ae20))
* **generate:** explain a view-column type change blocked in Shadow verification ([#293](https://github.com/smonn/db/issues/293)) ([04f1ef2](https://github.com/smonn/db/commit/04f1ef2ba70d75f22bf33cacb50da948ee56ea7b))
* **generate:** verify a hand-edited current.sql instead of the generated body ([#272](https://github.com/smonn/db/issues/272)) ([8b93070](https://github.com/smonn/db/commit/8b9307061409850dbadbc577a866a80e9aaf76c7))
* **migrations:** own the migration file format in one module and refuse repeated headers ([#167](https://github.com/smonn/db/issues/167)) ([c9e97c9](https://github.com/smonn/db/commit/c9e97c99de77b52b21fc882af957cfe780fe315e))
* **migrations:** quote the current table in Dev database refusals ([#197](https://github.com/smonn/db/issues/197)) ([a5ec7ca](https://github.com/smonn/db/commit/a5ec7ca63efbf93083f741ab8980020714c3f48d))
* **migrations:** quote the database in Dev database refusals ([#204](https://github.com/smonn/db/issues/204)) ([9ec7498](https://github.com/smonn/db/commit/9ec74986dbed0a748cdd8b79b86ab17cc4164956))
* **migrations:** refuse a misnamed or vanished migration file in generate ([#178](https://github.com/smonn/db/issues/178)) ([22a7731](https://github.com/smonn/db/commit/22a773127b1c14c216b40c59e00a87ae263b8da4))
* **migrator:** say sequences start at 1 when a migration is numbered 0 ([#181](https://github.com/smonn/db/issues/181)) ([88f0608](https://github.com/smonn/db/commit/88f06089d3e93775fed4da9543f0e846e34d088f))
* **queries:** keep a Date's value in a timestamp column in any session zone ([#180](https://github.com/smonn/db/issues/180)) ([168e2d5](https://github.com/smonn/db/commit/168e2d5f8cde8fcdb2c31dd3fe828d6e248153d7))
* **queries:** pin DateStyle and bytea_output, and read BC and infinite timestamps ([#168](https://github.com/smonn/db/issues/168)) ([bc49e2f](https://github.com/smonn/db/commit/bc49e2fd8721f9214c2ec6dbf71462f1d3eef646))
* **queries:** refuse a select with no columns ([#164](https://github.com/smonn/db/issues/164)) ([ffa7b23](https://github.com/smonn/db/commit/ffa7b239fb45fa12bf38fb903cb024b2f2b87ce9))
* **reset:** refuse a Postgres server older than 18 ([#283](https://github.com/smonn/db/issues/283)) ([0eb3c69](https://github.com/smonn/db/commit/0eb3c6979917082d15cd19cbfcc6375db8fba9a8))
* **reset:** verify the hash chain before wiping the Dev database ([#238](https://github.com/smonn/db/issues/238)) ([a33dbfd](https://github.com/smonn/db/commit/a33dbfde3bc86eec0b0616e8a9d981a67ebdcc20))
* **shadow:** check the server version before creating throwaway databases ([#268](https://github.com/smonn/db/issues/268)) ([ee62130](https://github.com/smonn/db/commit/ee621309d7c0f7a151b24220f3e6d7a87dc8db6c))
* **test:** kill the interrupt test's child on failure and report its stderr ([#299](https://github.com/smonn/db/issues/299)) ([b2ce6b5](https://github.com/smonn/db/commit/b2ce6b5ecb7db7da9dee0352c2a1845d9299bd3d))
* **test:** name scripts/test-db.ts when DATABASE_URL is unset ([#319](https://github.com/smonn/db/issues/319)) ([95565bd](https://github.com/smonn/db/commit/95565bd7dd9058893ab4f9d9fad0621c3439d359))
* **tooling:** check the parent against the fetched issue ([#307](https://github.com/smonn/db/issues/307)) ([e1809d8](https://github.com/smonn/db/commit/e1809d829a194dcf445b3739c9d99878ab1d8b3a))
* **tooling:** clear stale review labels when review:needed is added ([#295](https://github.com/smonn/db/issues/295)) ([791c568](https://github.com/smonn/db/commit/791c568c83afd7ec1d0298cb9464dbc39245170f))
* **tooling:** end sessions holding an advisory lock after each DB test ([#294](https://github.com/smonn/db/issues/294)) ([86156bb](https://github.com/smonn/db/commit/86156bb4e3f4700b832d7c78f751f3f3446009a9))
* **tooling:** install dependencies when a subagent starts ([#296](https://github.com/smonn/db/issues/296)) ([3549242](https://github.com/smonn/db/commit/3549242a2fdba19efe5350c830a44ebd3c584263))
* **tooling:** isolate session-start tests from hook git env ([#266](https://github.com/smonn/db/issues/266)) ([ead3d1f](https://github.com/smonn/db/commit/ead3d1faef1f879af75c5b70d62ee632219ac680))
* **tooling:** remove the test database's volume on stop ([#297](https://github.com/smonn/db/issues/297)) ([603e2bc](https://github.com/smonn/db/commit/603e2bcbf9b5b0754f39488292c4a3866d3120fa))
* **tooling:** run the test Postgres without fsync and check readiness over TCP ([#273](https://github.com/smonn/db/issues/273)) ([1463687](https://github.com/smonn/db/commit/14636877557afeda5448fb822efcf3ec69ea374c))
* **tooling:** skip the milestone comment when the issue is already needs-triage ([#141](https://github.com/smonn/db/issues/141)) ([0f0aab4](https://github.com/smonn/db/commit/0f0aab4503dc71bae62e15d70002d51ef0ae086e))
* **tooling:** stop the test Postgres colliding with other local servers ([#102](https://github.com/smonn/db/issues/102)) ([876c99d](https://github.com/smonn/db/commit/876c99df8b14f8eb569a912eb2b5c3e2f9361984))
