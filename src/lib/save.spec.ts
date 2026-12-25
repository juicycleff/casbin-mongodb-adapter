// What savePolicy leaves in the database, also when something goes wrong.
import test from 'ava';
import type { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { connect, open, refuse, rows } = useDatabase(test, 'save_spec');

const rules = [
  ['alice', 'data1', 'read'],
  ['bob', 'data2', 'write'],
];

test('savePolicy writes changes made without auto save', async (t) => {
  const e = await open('changes');
  await e.addPolicies(rules);
  await e.addRoleForUser('carol', 'alice');
  e.enableAutoSave(false);
  await e.removePolicy(...rules[0]);
  await e.addPolicy('dave', 'data3', 'read');
  await e.deleteRoleForUser('carol', 'alice');
  await e.addRoleForUser('carol', 'dave');
  t.true(await e.savePolicy());

  const reloaded = await open('changes');
  t.deepEqual(await reloaded.getPolicy(), [
    rules[1],
    ['dave', 'data3', 'read'],
  ]);
  t.deepEqual(await reloaded.getGroupingPolicy(), [['carol', 'dave']]);
});

test('savePolicy does not touch rows that are already right', async (t) => {
  const e = await open('untouched');
  await e.addPolicies(rules);
  const before = await rows('untouched').find().toArray();
  await e.savePolicy();
  t.deepEqual(await rows('untouched').find().toArray(), before);
});

test('savePolicy keeps the indexes', async (t) => {
  const e = await open('indexes');
  await e.addPolicies(rules);
  await rows('indexes').createIndex({ ptype: 1, v0: 1 }, { name: 'own' });
  const before = await rows('indexes').indexes();
  await e.savePolicy();
  t.deepEqual(await rows('indexes').indexes(), before);
  t.is(before.length, 9);
});

test('savePolicy works with a unique index', async (t) => {
  const e = await open('unique');
  await rows('unique').createIndex(
    { ptype: 1, v0: 1, v1: 1, v2: 1 },
    { unique: true },
  );
  await e.addPolicies(rules);
  e.enableAutoSave(false);
  await e.updatePolicy(rules[0], ['alice', 'data1', 'write']);
  t.true(await e.savePolicy());
  t.deepEqual((await (await open('unique')).getPolicy()).sort(), [
    ['alice', 'data1', 'write'],
    rules[1],
  ]);
});

test('savePolicy stores an empty policy', async (t) => {
  const e = await open('empty');
  await e.addPolicies(rules);
  e.clearPolicy();
  t.true(await e.savePolicy());
  t.is(await rows('empty').countDocuments(), 0);
});

test('savePolicy removes duplicate rows', async (t) => {
  const adapter = await connect({ collection: 'duplicates' });
  await adapter.addPolicies('p', 'p', [...rules, ...rules]);
  const e = await open('duplicates');
  t.deepEqual(await e.getPolicy(), rules);
  await e.savePolicy();
  t.is(await rows('duplicates').countDocuments(), rules.length);
});

test('savePolicy keeps the order that a priority effect needs', async (t) => {
  const options = {
    p: 'sub, obj, act, eft',
    effect: 'priority(p.eft) || deny',
  };
  const allow = ['alice', 'data1', 'read', 'allow'];
  const deny = ['alice', 'data1', 'read', 'deny'];
  const e = await open('order', options);
  await e.addPolicies([allow, deny]);
  t.true(await e.enforce('alice', 'data1', 'read'));

  e.enableAutoSave(false);
  await e.removePolicy(...allow);
  await e.addPolicy(...allow);
  await e.savePolicy();

  const reloaded = await open('order', options);
  t.deepEqual(await reloaded.getPolicy(), [deny, allow]);
  t.false(await reloaded.enforce('alice', 'data1', 'read'));
});

test('a failed savePolicy leaves the stored rules as they were', async (t) => {
  const e = await open('failed_save');
  await e.addPolicies(rules);
  await refuse('failed_save', 'refused');
  const before = await rows('failed_save').find().toArray();

  e.enableAutoSave(false);
  await e.removePolicy(...rules[0]);
  await e.addPolicies([
    ['carol', 'data1', 'read'],
    ['carol', 'refused', 'read'],
  ]);
  await t.throwsAsync(e.savePolicy(), { message: /validation/ });
  t.deepEqual(await rows('failed_save').find().toArray(), before);
});

test('a failed addPolicies adds nothing', async (t) => {
  const e = await open('failed_add');
  await e.addPolicies(rules);
  await refuse('failed_add', 'refused');
  await t.throwsAsync(
    e.addPolicies([
      ['carol', 'data1', 'read'],
      ['carol', 'refused', 'read'],
    ]),
    { message: /validation/ },
  );
  t.deepEqual(await (await open('failed_add')).getPolicy(), rules);
});

test('addPolicies accepts an empty list', async (t) => {
  const e = await open('empty_list');
  t.true(await e.addPolicies([]));
  t.is(await rows('empty_list').countDocuments(), 0);
});

test('a policy that did not load is not saved', async (t) => {
  const e = await open('failed_load');
  await e.addPolicies(rules);
  const adapter = e.getAdapter() as MongoAdapter;
  Object.assign(adapter, {
    getCollection: () => {
      throw new Error('no connection');
    },
  });
  await t.throwsAsync(e.loadPolicy(), { message: 'no connection' });
  Reflect.deleteProperty(adapter, 'getCollection');

  await t.throwsAsync(e.savePolicy(), { message: /did not load completely/ });
  t.is(await rows('failed_load').countDocuments(), rules.length);

  await e.loadPolicy();
  t.true(await e.savePolicy());
  t.deepEqual(await (await open('failed_load')).getPolicy(), rules);
});

test('a model that was never loaded can be saved', async (t) => {
  const source = await open('import_source');
  await source.addPolicies(rules);
  const target = await connect({ collection: 'import_target' });
  t.true(await target.savePolicy(source.getModel()));
  t.deepEqual(await (await open('import_target')).getPolicy(), rules);
});
