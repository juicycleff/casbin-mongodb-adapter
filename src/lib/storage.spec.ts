// tslint:disable:no-expression-statement no-implicit-dependencies
// Checks what is really in the database, by reloading with a second enforcer.
// Set MONGO_URI to use a running MongoDB instead of the in-memory one.
import test from 'ava';
import { Enforcer, newEnforcer, newModel } from 'casbin';
import { Collection, MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoAdapter } from './adapter';

const database = `storage_spec_${process.pid}`;
let uri: string;
let mongod: MongoMemoryServer | undefined;
let client: MongoClient;

test.before(async () => {
  if (process.env.MONGO_URI) {
    uri = process.env.MONGO_URI;
  } else {
    mongod = await MongoMemoryServer.create();
    uri = mongod.getUri();
  }
  client = await new MongoClient(uri).connect();
});

test.after.always(async () => {
  await client.db(database).dropDatabase();
  await client.close();
  if (mongod) {
    await mongod.stop();
  }
});

/** The stored documents, without going through the adapter. */
const rows = (collection: string): Collection<any> =>
  client.db(database).collection(collection);

async function open(
  collection: string,
  roles = true,
  definition = 'sub, obj, act',
  effect = 'some(where (p.eft == allow))',
  filtered?: boolean
): Promise<Enforcer> {
  const m = newModel();
  m.addDef('r', 'r', 'sub, obj, act');
  m.addDef('p', 'p', definition);
  m.addDef('e', 'e', effect);
  if (roles) {
    m.addDef('g', 'g', '_, _');
  }
  const sub = roles ? 'g(r.sub, p.sub)' : 'r.sub == p.sub';
  m.addDef('m', 'm', `${sub} && r.obj == p.obj && r.act == p.act`);
  return newEnforcer(
    m,
    await MongoAdapter.newAdapter({ uri, database, collection, filtered })
  );
}

const later = () => new Promise(resolve => setTimeout(resolve, 5));

test('removePolicy removes the stored rule and no other', async t => {
  const e = await open('remove_one');
  await e.addPolicies([
    ['alice', 'data1', 'read'],
    ['bob', 'data1', 'read']
  ]);
  await later();
  await e.removePolicy('alice', 'data1', 'read');
  const reloaded = await open('remove_one');
  t.deepEqual(await reloaded.getPolicy(), [['bob', 'data1', 'read']]);
});

test('removePolicies removes every stored rule given', async t => {
  const e = await open('remove_many');
  const rules = [
    ['alice', 'data1', 'read'],
    ['alice', 'data2', 'read']
  ];
  await e.addPolicies(rules);
  await later();
  await e.removePolicies(rules);
  t.deepEqual(await (await open('remove_many')).getPolicy(), []);
});

test('a removed role stays removed', async t => {
  const e = await open('remove_role');
  await e.addPolicy('admin', 'data1', 'write');
  await e.addRoleForUser('alice', 'admin');
  await later();
  await e.deleteRoleForUser('alice', 'admin');
  const reloaded = await open('remove_role');
  t.false(await reloaded.enforce('alice', 'data1', 'write'));
});

test('duplicate rows for one rule are all removed', async t => {
  const e = await open('duplicates');
  const adapter = e.getAdapter() as MongoAdapter;
  await adapter.addPolicy('p', 'p', ['alice', 'data1', 'read']);
  await adapter.addPolicy('p', 'p', ['alice', 'data1', 'read']);
  await e.loadPolicy();
  await e.removePolicy('alice', 'data1', 'read');
  t.deepEqual(await (await open('duplicates')).getPolicy(), []);
});

test('a blank value in a filter matches anything', async t => {
  const e = await open('filter_blank');
  await e.addPolicies([
    ['alice', 'data1', 'read'],
    ['alice', 'data1', 'write']
  ]);
  await e.removeFilteredPolicy(0, 'alice', '', 'read');
  t.deepEqual(await (await open('filter_blank')).getPolicy(), [
    ['alice', 'data1', 'write']
  ]);
});

test('an empty filter never empties the collection', async t => {
  const e = await open('filter_empty');
  await e.addPolicy('alice', 'data1', 'read');
  await e.removeFilteredPolicy(0);
  await t.throwsAsync(e.removeFilteredPolicy(0, ''));
  t.is((await (await open('filter_empty')).getPolicy()).length, 1);
});

test('savePolicy keeps the rules of a model without roles', async t => {
  const e = await open('save_no_roles', false);
  await e.addPolicy('alice', 'data1', 'read');
  t.true(await e.savePolicy());
  t.is((await (await open('save_no_roles', false)).getPolicy()).length, 1);
});

test('a value with a comma loads as one value', async t => {
  const e = await open('comma');
  await e.addPolicy('alice', 'data1, read', 'write');
  const reloaded = await open('comma');
  t.deepEqual(await reloaded.getPolicy(), [['alice', 'data1, read', 'write']]);
  t.false(await reloaded.enforce('alice', 'data1', 'read'));
});

test('unusual values load unchanged and can be removed', async t => {
  const values = [' lead', 'trail ', '"quoted"', 'say ""hi""', '[1,2]', ''];
  const rules = values.map(v => ['alice', v, 'read']);
  const e = await open('unusual');
  await e.addPolicies(rules);
  const reloaded = await open('unusual');
  t.deepEqual(await reloaded.getPolicy(), rules);
  for (const rule of rules) {
    await reloaded.removePolicy(...rule);
  }
  t.deepEqual(await (await open('unusual')).getPolicy(), []);
});

test('a role with a blank domain loads unchanged and can be removed', async t => {
  const start = async () => {
    const m = newModel();
    m.addDef('r', 'r', 'sub, dom, obj, act');
    m.addDef('p', 'p', 'sub, dom, obj, act');
    m.addDef('g', 'g', '_, _, _');
    m.addDef('e', 'e', 'some(where (p.eft == allow))');
    m.addDef('m', 'm', 'g(r.sub, p.sub, r.dom) && r.obj == p.obj');
    return newEnforcer(
      m,
      await MongoAdapter.newAdapter({ uri, database, collection: 'blank_role' })
    );
  };
  await (await start()).addGroupingPolicy('alice', 'admin', '');
  const e = await start();
  t.deepEqual(await e.getGroupingPolicy(), [['alice', 'admin', '']]);
  t.true(await e.removeGroupingPolicy('alice', 'admin', ''));
  t.deepEqual(await (await start()).getGroupingPolicy(), []);
});

const two = [
  ['alice', 'data1', 'read'],
  ['bob', 'data2', 'read']
];

/** Makes MongoDB refuse new rows with the object "refused". */
const refuse = (collection: string) =>
  client.db(database).command({
    collMod: collection,
    validator: { v1: { $ne: 'refused' } }
  });

test('rules can have any number of values', async t => {
  const start = () =>
    open(
      'long',
      true,
      'sub, obj, act, a, b, c, eft',
      'some(where (p.eft == allow)) && !some(where (p.eft == deny))'
    );
  const allow = ['alice', 'data1', 'read', '1', '2', '3', 'allow'];
  const deny = ['alice', 'data1', 'read', '1', '2', '3', 'deny'];
  await (await start()).addPolicies([allow, deny]);

  const e = await start();
  t.deepEqual(await e.getPolicy(), [allow, deny]);
  t.false(await e.enforce('alice', 'data1', 'read'));
  t.true(await e.savePolicy());
  t.deepEqual(await (await start()).getPolicy(), [allow, deny]);

  await e.removePolicy(...allow);
  t.deepEqual(await (await start()).getPolicy(), [deny]);
});

test('removing a rule does not remove a longer one', async t => {
  const adapter = (await open('longer')).getAdapter() as MongoAdapter;
  const six = ['1', '2', '3', '4', '5', '6'];
  await adapter.addPolicies('p', 'p', [six, [...six, '7']]);
  await adapter.removePolicy('p', 'p', six);
  const left = await rows('longer')
    .find()
    .toArray();
  t.deepEqual(
    left.map(row => row.v6),
    ['7']
  );
});

test('rows with other value types load as text and can be removed', async t => {
  const id = new ObjectId();
  await rows('typed').insertMany([
    { ptype: 'p', v0: id, v1: 'data1', v2: 'read' },
    { ptype: 'p', v0: 'alice', v1: 5, v2: true },
    { ptype: 'p', v0: 'bob', v1: 1.5, v2: 'read' },
    { ptype: 'g', v0: id, v1: 'admin' }
  ]);
  const e = await open('typed');
  const hex = id.toHexString();
  t.true(await e.removePolicy(hex, 'data1', 'read'));
  t.true(await e.removePolicies([['alice', '5', 'true']]));
  t.true(await e.removeFilteredPolicy(1, '1.5'));
  t.true(await e.deleteUser(hex));
  t.is(await rows('typed').countDocuments(), 0);
});

test('values are stored as text', async t => {
  const id: any = new ObjectId();
  const five: any = 5;
  const e = await open('text');
  await e.addPolicy(id, five, 'read');
  const row = await rows('text').findOne({});
  t.deepEqual([row.v0, row.v1, row.v2], [id.toHexString(), '5', 'read']);
  await e.removePolicy(id, five, 'read');
  t.is(await rows('text').countDocuments(), 0);
});

test('removeFilteredPolicy takes values, not queries', async t => {
  const e = await open('query');
  await e.addPolicies(two);
  const values: any[] = [{ $ne: null }, { $gt: '' }, ['alice']];
  for (const value of values) {
    await t.throwsAsync(e.removeFilteredPolicy(0, value), {
      instanceOf: TypeError
    });
  }
  t.is(await rows('query').countDocuments(), 2);
});

test('removeFilteredPolicy needs at least one value', async t => {
  const e = await open('missing');
  await e.addPolicies(two);
  const missing: any[] = [undefined, null];
  for (const value of missing) {
    await t.throwsAsync(e.removeFilteredPolicy(0, value));
    await t.throwsAsync(e.removeFilteredPolicy(3, value, ''));
  }
  t.is(await rows('missing').countDocuments(), 2);

  // A missing value after a real one still matches an unused field.
  t.true(await e.removeFilteredPolicy(0, 'alice', 'data1', 'read', missing[0]));
  t.deepEqual(await (await open('missing')).getPolicy(), [two[1]]);
});

test('savePolicy writes changes and leaves other rows alone', async t => {
  const e = await open('save');
  await e.addPolicies(two);
  await e.addRoleForUser('carol', 'alice');
  await rows('save').createIndex({ ptype: 1, v0: 1 }, { name: 'own' });
  const before = await rows('save')
    .find({ v0: { $ne: 'alice' } })
    .toArray();
  const indexes = await rows('save').indexes();

  e.enableAutoSave(false);
  await e.removePolicy(...two[0]);
  await e.addPolicy('dave', 'data3', 'read');
  t.true(await e.savePolicy());

  const reloaded = await open('save');
  t.deepEqual(await reloaded.getPolicy(), [two[1], ['dave', 'data3', 'read']]);
  t.deepEqual(await reloaded.getGroupingPolicy(), [['carol', 'alice']]);
  t.deepEqual(
    await rows('save')
      .find({ v0: { $ne: 'dave' } })
      .toArray(),
    before
  );
  t.deepEqual(await rows('save').indexes(), indexes);
});

test('savePolicy works with a unique index and an empty policy', async t => {
  const e = await open('unique');
  await rows('unique').createIndex(
    { ptype: 1, v0: 1, v1: 1, v2: 1 },
    { unique: true }
  );
  await e.addPolicies(two);
  t.true(await e.savePolicy());
  t.is(await rows('unique').countDocuments(), 2);
  e.clearPolicy();
  t.true(await e.savePolicy());
  t.is(await rows('unique').countDocuments(), 0);
});

test('savePolicy keeps the order that a priority effect needs', async t => {
  const start = () =>
    open('order', true, 'sub, obj, act, eft', 'priority(p.eft) || deny');
  const allow = ['alice', 'data1', 'read', 'allow'];
  const deny = ['alice', 'data1', 'read', 'deny'];
  const e = await start();
  await e.addPolicies([allow, deny]);
  e.enableAutoSave(false);
  await e.removePolicy(...allow);
  await e.addPolicy(...allow);
  await e.savePolicy();
  t.deepEqual(await (await start()).getPolicy(), [deny, allow]);
});

test('a failed savePolicy leaves the stored rules as they were', async t => {
  const e = await open('failed_save');
  await e.addPolicies(two);
  await refuse('failed_save');
  const before = await rows('failed_save')
    .find()
    .toArray();
  e.enableAutoSave(false);
  await e.removePolicy(...two[0]);
  await e.addPolicies([
    ['carol', 'data1', 'read'],
    ['carol', 'refused', 'x']
  ]);
  await t.throwsAsync(e.savePolicy(), { message: /validation/ });
  t.deepEqual(
    await rows('failed_save')
      .find()
      .toArray(),
    before
  );
});

test('a policy that did not load is not saved', async t => {
  const e = await open('failed_load');
  await e.addPolicies(two);
  const adapter: any = e.getAdapter();
  adapter.getCollection = () => {
    throw new Error('no connection');
  };
  await t.throwsAsync(e.loadPolicy(), { message: 'no connection' });
  delete adapter.getCollection;
  await t.throwsAsync(e.savePolicy(), { message: /did not load completely/ });
  t.is(await rows('failed_load').countDocuments(), 2);

  await e.loadPolicy();
  t.true(await e.savePolicy());
  t.is(await rows('failed_load').countDocuments(), 2);
});

test('loadFilteredPolicy loads only the matching rules', async t => {
  await (await open('filter')).addPolicies(two);
  const effect = 'some(where (p.eft == allow))';
  for (const option of [undefined, true]) {
    const e = await open('filter', true, 'sub, obj, act', effect, option);
    t.is((await e.getPolicy()).length, 2);
    await e.loadFilteredPolicy({ v1: 'data1' });
    t.deepEqual(await e.getPolicy(), [two[0]]);
    t.true(e.isFiltered());
    await t.throwsAsync(e.savePolicy(), { message: /filtered policy/ });
    await t.throwsAsync(e.getAdapter().savePolicy(e.getModel()), {
      message: /filtered/
    });
    await e.loadPolicy();
    // With the option, isFiltered is always true in 1.x.
    t.is(e.isFiltered(), option === true);
  }
  t.is(await rows('filter').countDocuments(), 2);
});
