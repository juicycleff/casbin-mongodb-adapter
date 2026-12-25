# Changelog

All notable changes to this project will be documented in this file.

## 2.0.0 (2026-12-24)

The [upgrade section](README.md#upgrading-from-1x) of the README lists what to check before you update.

### Breaking changes

- Node.js 22 or later is required.
- `isFiltered` tells you about the last load. It is no longer always `true` with the `filtered` option.
- `removeFilteredPolicy` throws if any value is `undefined` or `null`. Use a blank string to match anything.
- Plain objects and arrays as rule values throw a `TypeError` everywhere, also when you add a rule.
- Errors from the MongoDB driver reach you unchanged, and `createDBIndex` throws when it fails.
- Only the package itself can be imported, not files inside `build`.

### Features

- `updatePolicy` works: the adapter implements the Casbin `UpdatableAdapter`.
- mongodb driver 4.9 to 8 is supported ([#25](https://github.com/juicycleff/casbin-mongodb-adapter/issues/25)).
- Node.js can import the package as an ES module, with its own types.
- `addPolicies` adds all of the rules or none, and accepts an empty list.
- `MongoAdapterOptions` and `CasbinRule` are exported. `database` and `collection` are optional.

### Other changes

- The package has no dependencies of its own now. `logdown` and `sha.js` are gone.
- A rule that is stored twice loads once.

### 1.3.2 (2026-12-24)

A safety release. Upgrade from any earlier version. There is nothing to migrate.

### Bug Fixes

- rules can have any number of values
- values are stored and matched as text, the way Casbin compares them
- `removeFilteredPolicy` accepts only text values, and refuses a filter without any value
- `savePolicy` writes only what changed, new rules first, and keeps your indexes
- `savePolicy` throws for a policy that is filtered or did not load completely
- `loadFilteredPolicy` applies the filter you pass, also without the `filtered` option, and `isFiltered` is then `true`

### 1.3.1 (2026-12-24)

Upgrade from any earlier version, then check your stored rules. See the release notes.

### Bug Fixes

- removing a rule now deletes the stored rule and any duplicates ([#23](https://github.com/juicycleff/casbin-mongodb-adapter/issues/23), [#26](https://github.com/juicycleff/casbin-mongodb-adapter/pull/26))
- removing a short rule no longer matches a longer one
- `removeFilteredPolicy` treats a blank value as "any", does nothing without values, and refuses a filter of only blanks
- `savePolicy` no longer deletes every rule when the model has no roles
- rules load exactly as stored, including values with commas, quotes, spaces and blanks ([#27](https://github.com/juicycleff/casbin-mongodb-adapter/issues/27))

### 1.1.13 (2021-02-23)

### Bug Fixes

- isFilter ([3b21251](https://github.com/juicycleff/casbin-mongodb-adapter/commit/3b21251))

### [1.1.13](https://github.com/juicycleff/casbin-mongodb-adapter/compare/v1.1.15...v1.1.13) (2021-02-23)

### [1.1.15](https://github.com/juicycleff/casbin-mongodb-adapter/compare/v1.1.13...v1.1.15) (2021-02-23)

### 1.1.13 (2021-02-23)

### Bug Fixes

- isFilter ([3b21251](https://github.com/juicycleff/casbin-mongodb-adapter/commit/3b21251))

### 1.1.10 (2020-03-23)
