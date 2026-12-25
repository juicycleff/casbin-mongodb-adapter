# casbin-mongodb-adapter

MongoDB policy storage for [node-casbin](https://github.com/casbin/node-casbin). Each rule is one document in a collection, and Casbin keeps that collection up to date when you add, change or remove rules.

[![NPM version](https://img.shields.io/npm/v/casbin-mongodb-adapter)](https://www.npmjs.com/package/casbin-mongodb-adapter)
[![NPM downloads](https://img.shields.io/npm/dm/casbin-mongodb-adapter)](https://www.npmjs.com/package/casbin-mongodb-adapter)
[![CI](https://github.com/juicycleff/casbin-mongodb-adapter/actions/workflows/ci.yml/badge.svg)](https://github.com/juicycleff/casbin-mongodb-adapter/actions/workflows/ci.yml)

## Getting started

You install the adapter next to Casbin and the MongoDB driver:

```bash
npm install casbin-mongodb-adapter casbin mongodb
```

You'll need Node.js 22 or later, casbin 5.17 or later, and mongodb 4.9, 5, 6, 7 or 8. Check which Node.js version your mongodb driver asks for, since version 8 needs 22.24 or later. Use mongodb 7.9 or later if you can: older drivers have [open security advisories](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c).

```javascript
import { newEnforcer } from 'casbin';
import { MongoAdapter } from 'casbin-mongodb-adapter';

const adapter = await MongoAdapter.newAdapter({
  uri: 'mongodb://localhost:27017',
  database: 'node-casbin-official',
  collection: 'casbin',
});

// This also loads the policy.
const e = await newEnforcer('rbac_model.conf', adapter);

// Check a permission.
await e.enforce('alice', 'data1', 'read');

// Changes go to the database right away.
await e.addPolicy('alice', 'data1', 'read');
await e.updatePolicy(['alice', 'data1', 'read'], ['alice', 'data1', 'write']);
await e.removePolicy('alice', 'data1', 'write');

// Close the connection when your app stops.
await adapter.close();
```

If you use CommonJS, `require('casbin-mongodb-adapter')` works too.

## Options

| Option       | Default    | What it does                                                                                    |
| ------------ | ---------- | ----------------------------------------------------------------------------------------------- |
| `uri`        | required   | The MongoDB connection string.                                                                  |
| `database`   | `casbindb` | The database name.                                                                              |
| `collection` | `casbin`   | The collection name. Don't keep anything else in it.                                            |
| `option`     | none       | [Options](https://mongodb.github.io/node-mongodb-native/) for the MongoDB client.               |
| `filtered`   | `false`    | What `isFiltered` returns before the first load. You don't need it to use `loadFilteredPolicy`. |
| `debug`      | `false`    | Prints a warning if the indexes can't be created.                                               |

## Saving the whole policy

Casbin has auto save on by default, so you normally don't need `savePolicy` at all. If you turn auto save off, `await e.savePolicy()` makes the collection hold exactly the rules in your enforcer. That includes deleting rules that another process added after you loaded yours, so reload first if more than one process writes. New rules are written before old ones are deleted, and if the write fails you still have the rules you had.

## Loading a part of the policy

If you only need some of the rules, pass a MongoDB filter. A rule is stored with its type in `ptype` and its values in `v0`, `v1` and so on:

```javascript
// Only the rules of one tenant, when the tenant is the second value.
await e.loadFilteredPolicy({ ptype: 'p', v1: 'tenant1' });
```

Casbin refuses to save a filtered policy, because that would delete all the rules you didn't load. Load the whole policy again before you call `savePolicy`. And give each enforcer its own adapter if you filter, since `isFiltered` is about the last load of the adapter.

The filter goes to MongoDB as it is, so never build it from input you haven't checked.

## Good to know

- Rule values are text. Numbers, booleans and ObjectIds are stored as text, and plain objects and arrays are refused.
- `removeFilteredPolicy` treats a blank string as "anything", and throws if every value is blank or one is missing.
- If the order of your rules matters, put a `priority` value in your policy definition. MongoDB doesn't promise an order for a filtered load.
- Casbin has no way to pass a MongoDB session, so rule changes can't be part of your own transactions.

## Upgrading from 1.x

Your stored rules stay as they are, there is nothing to migrate. Check these points in your code:

1. You need Node.js 22 or later.
2. If you call `loadFilteredPolicy` without `filtered: true`, you now get only the rules that match. Versions before 1.3.2 loaded everything. `savePolicy` then throws until you load the whole policy.
3. `savePolicy` also throws if the last load failed. Call `loadPolicy` again first.
4. `removeFilteredPolicy` throws if you pass `undefined` or `null`. Use `''` for the values you don't care about.
5. Objects and arrays as rule values throw a `TypeError`.
6. If you catch errors, you now get the ones from the MongoDB driver. Their messages depend on the driver version.
7. If you import a file from `build`, import from `casbin-mongodb-adapter` instead.

## Contributing

```bash
npm install
npm test
```

The tests download and start a MongoDB for you. If you already have one running, set `MONGO_URI` and they'll use that, in databases of their own. `npm run test:package` checks the packed file and always needs `MONGO_URI`.

## License

[MIT](./LICENSE)
