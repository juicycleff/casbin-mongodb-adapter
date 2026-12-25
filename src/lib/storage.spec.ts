// Checks what is really in the database, by reloading with a second enforcer.
import test from 'ava';
import { newEnforcer, newModel } from 'casbin';
import type { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { connect, open } = useDatabase(test, 'storage_spec');

const later = () => new Promise((resolve) => setTimeout(resolve, 5));

test('removePolicy removes the stored rule and no other', async (t) => {
  const e = await open('remove_one');
  await e.addPolicies([
    ['alice', 'data1', 'read'],
    ['bob', 'data1', 'read'],
  ]);
  await later();
  await e.removePolicy('alice', 'data1', 'read');
  const reloaded = await open('remove_one');
  t.deepEqual(await reloaded.getPolicy(), [['bob', 'data1', 'read']]);
});

test('removePolicies removes every stored rule given', async (t) => {
  const e = await open('remove_many');
  const rules = [
    ['alice', 'data1', 'read'],
    ['alice', 'data2', 'read'],
  ];
  await e.addPolicies(rules);
  await later();
  await e.removePolicies(rules);
  t.deepEqual(await (await open('remove_many')).getPolicy(), []);
});

test('a removed role stays removed', async (t) => {
  const e = await open('remove_role');
  await e.addPolicy('admin', 'data1', 'write');
  await e.addRoleForUser('alice', 'admin');
  await later();
  await e.deleteRoleForUser('alice', 'admin');
  const reloaded = await open('remove_role');
  t.false(await reloaded.enforce('alice', 'data1', 'write'));
});

test('duplicate rows for one rule are all removed', async (t) => {
  const e = await open('duplicates');
  const adapter = e.getAdapter() as MongoAdapter;
  await adapter.addPolicy('p', 'p', ['alice', 'data1', 'read']);
  await adapter.addPolicy('p', 'p', ['alice', 'data1', 'read']);
  await e.loadPolicy();
  await e.removePolicy('alice', 'data1', 'read');
  t.deepEqual(await (await open('duplicates')).getPolicy(), []);
});

test('a blank value in a filter matches anything', async (t) => {
  const e = await open('filter_blank');
  await e.addPolicies([
    ['alice', 'data1', 'read'],
    ['alice', 'data1', 'write'],
  ]);
  await e.removeFilteredPolicy(0, 'alice', '', 'read');
  t.deepEqual(await (await open('filter_blank')).getPolicy(), [
    ['alice', 'data1', 'write'],
  ]);
});

test('an empty filter never empties the collection', async (t) => {
  const e = await open('filter_empty');
  await e.addPolicy('alice', 'data1', 'read');
  await e.removeFilteredPolicy(0);
  await t.throwsAsync(e.removeFilteredPolicy(0, ''));
  t.is((await (await open('filter_empty')).getPolicy()).length, 1);
});

test('savePolicy keeps the rules of a model without roles', async (t) => {
  const e = await open('save_no_roles', { roles: false });
  await e.addPolicy('alice', 'data1', 'read');
  t.true(await e.savePolicy());
  t.is(
    (await (await open('save_no_roles', { roles: false })).getPolicy()).length,
    1,
  );
});

test('a value with a comma loads as one value', async (t) => {
  const e = await open('comma');
  await e.addPolicy('alice', 'data1, read', 'write');
  const reloaded = await open('comma');
  t.deepEqual(await reloaded.getPolicy(), [['alice', 'data1, read', 'write']]);
  t.false(await reloaded.enforce('alice', 'data1', 'read'));
});

test('unusual values load unchanged and can be removed', async (t) => {
  const values = [' lead', 'trail ', '"quoted"', 'say ""hi""', '[1,2]', ''];
  const rules = values.map((v) => ['alice', v, 'read']);
  const e = await open('unusual');
  await e.addPolicies(rules);
  const reloaded = await open('unusual');
  t.deepEqual(await reloaded.getPolicy(), rules);
  for (const rule of rules) {
    await reloaded.removePolicy(...rule);
  }
  t.deepEqual(await (await open('unusual')).getPolicy(), []);
});

test('a role with a blank domain loads unchanged and can be removed', async (t) => {
  const start = async () => {
    const m = newModel();
    m.addDef('r', 'r', 'sub, dom, obj, act');
    m.addDef('p', 'p', 'sub, dom, obj, act');
    m.addDef('g', 'g', '_, _, _');
    m.addDef('e', 'e', 'some(where (p.eft == allow))');
    m.addDef('m', 'm', 'g(r.sub, p.sub, r.dom) && r.obj == p.obj');
    return newEnforcer(m, await connect({ collection: 'blank_role' }));
  };
  await (await start()).addGroupingPolicy('alice', 'admin', '');
  const e = await start();
  t.deepEqual(await e.getGroupingPolicy(), [['alice', 'admin', '']]);
  t.true(await e.removeGroupingPolicy('alice', 'admin', ''));
  t.deepEqual(await (await start()).getGroupingPolicy(), []);
});
