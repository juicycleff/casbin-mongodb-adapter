# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

### 1.3.1 (2026-12-24)

Upgrade from any earlier version, then check your stored rules. See the release notes.


### Bug Fixes

* removing a rule now deletes the stored rule and any duplicates ([#23](https://github.com/juicycleff/casbin-mongodb-adapter/issues/23), [#26](https://github.com/juicycleff/casbin-mongodb-adapter/pull/26))
* removing a short rule no longer matches a longer one
* `removeFilteredPolicy` treats a blank value as "any", does nothing without values, and refuses a filter of only blanks
* `savePolicy` no longer deletes every rule when the model has no roles
* rules load exactly as stored, including values with commas, quotes, spaces and blanks ([#27](https://github.com/juicycleff/casbin-mongodb-adapter/issues/27))



### 1.1.13 (2021-02-23)


### Bug Fixes

* isFilter ([3b21251](https://github.com/juicycleff/casbin-mongodb-adapter/commit/3b21251))



### [1.1.13](https://github.com/juicycleff/casbin-mongodb-adapter/compare/v1.1.15...v1.1.13) (2021-02-23)



### [1.1.15](https://github.com/juicycleff/casbin-mongodb-adapter/compare/v1.1.13...v1.1.15) (2021-02-23)



### 1.1.13 (2021-02-23)


### Bug Fixes

* isFilter ([3b21251](https://github.com/juicycleff/casbin-mongodb-adapter/commit/3b21251))



### 1.1.10 (2020-03-23)
