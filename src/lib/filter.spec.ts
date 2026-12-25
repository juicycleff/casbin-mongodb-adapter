// Loading and removing a part of the stored rules.
import test from 'ava';
import type { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { connect, open, rows } = useDatabase(test, 'filter_spec');

const one = ['alice', 'tenant1', 'read'];
const two = ['bob', 'tenant2', 'read'];

test('loadFilteredPolicy loads only the matching rules', async (t) => {
  for (const [name, filtered] of [
    ['load', undefined],
    ['load_option', true],
  ] as const) {
    await (await open(name)).addPolicies([one, two]);
    const e = await open(name, { adapter: { filtered } });
    t.is((await e.getPolicy()).length, 2);
    await e.loadFilteredPolicy({ v1: 'tenant1' });
    t.deepEqual(await e.getPolicy(), [one]);
    t.false(await e.enforce(...two));
  }
});

test('isFiltered follows the last load', async (t) => {
  await (await open('state')).addPolicies([one, two]);
  t.true((await connect({ filtered: true })).isFiltered());

  const e = await open('state');
  t.false(e.isFiltered());
  await e.loadFilteredPolicy({ v1: 'tenant1' });
  t.true(e.isFiltered());
  await e.loadPolicy();
  t.false(e.isFiltered());
  t.true(await e.savePolicy());
  t.deepEqual(await (await open('state')).getPolicy(), [one, two]);
});

test('a filtered policy is never saved, also with a shared adapter', async (t) => {
  const full = await open('shared');
  await full.addPolicies([one, two]);
  const adapter = full.getAdapter() as MongoAdapter;

  const part = await open('shared');
  part.setAdapter(adapter);
  await part.loadFilteredPolicy({ v1: 'tenant1' });
  await t.throwsAsync(part.savePolicy(), { message: /filtered policy/ });

  // The other enforcer loads everything, so the adapter is not filtered now.
  await full.loadPolicy();
  t.false(adapter.isFiltered());
  await t.throwsAsync(part.savePolicy(), { message: /filtered/ });
  t.is(await rows('shared').countDocuments(), 2);
});

test('loading in steps adds rules once', async (t) => {
  await (await open('steps')).addPolicies([one, two]);
  const e = await open('steps');
  await e.loadFilteredPolicy({ v1: 'tenant1' });
  await e.loadIncrementalFilteredPolicy({ v1: 'tenant2' });
  await e.loadIncrementalFilteredPolicy({ v2: 'read' });
  t.deepEqual(await e.getPolicy(), [one, two]);
});

test('removeFilteredPolicy takes values, not queries', async (t) => {
  const e = await open('query');
  await e.addPolicies([one, two]);
  for (const value of [{ $ne: null }, { $gt: '' }, ['alice'], [null]]) {
    await t.throwsAsync(e.removeFilteredPolicy(0, value as never), {
      instanceOf: TypeError,
    });
  }
  t.is(await rows('query').countDocuments(), 2);
});

test('removeFilteredPolicy refuses missing values', async (t) => {
  const e = await open('missing');
  await e.addPolicies([one, two]);
  for (const args of [
    [0, undefined],
    [0, null],
    [3, undefined],
    [0, 'alice', undefined],
  ]) {
    await t.throwsAsync(e.removeFilteredPolicy(...(args as [number, string])), {
      message: /missing value/,
    });
  }
  t.deepEqual(await (await open('missing')).getPolicy(), [one, two]);
});
