import test from 'ava';
import type { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { open, rows } = useDatabase(test, 'update_spec');

test('updatePolicy replaces the stored rule in place', async (t) => {
  const e = await open('replace');
  await e.addPolicies([
    ['alice', 'data1', 'read'],
    ['bob', 'data1', 'read'],
  ]);
  const before = await rows('replace').findOne({ v0: 'alice' });
  t.true(
    await e.updatePolicy(
      ['alice', 'data1', 'read'],
      ['alice', 'data2', 'write'],
    ),
  );
  t.deepEqual(await (await open('replace')).getPolicy(), [
    ['alice', 'data2', 'write'],
    ['bob', 'data1', 'read'],
  ]);
  const after = await rows('replace').findOne({ v0: 'alice' });
  t.deepEqual(after?._id, before?._id);
  t.is(after?.createdAt, before?.createdAt);
});

test('updatePolicy changes every duplicate', async (t) => {
  const e = await open('duplicates');
  const adapter = e.getAdapter() as MongoAdapter;
  const rule = ['alice', 'data1', 'read'];
  await adapter.addPolicies('p', 'p', [rule, rule]);
  await e.loadPolicy();
  await e.updatePolicy(rule, ['alice', 'data1', 'write']);
  t.false(await e.enforce(...rule));
  t.false(await (await open('duplicates')).enforce(...rule));
});

test('updatePolicy clears the values a shorter rule does not use', async (t) => {
  const e = await open('shorter');
  const adapter = e.getAdapter() as MongoAdapter;
  const long = ['1', '2', '3', '4', '5', '6', '7', '8'];
  await adapter.addPolicy('p', 'p', long);
  await adapter.updatePolicy('p', 'p', long, ['1', '2', '9']);
  const row = await rows('shorter').findOne();
  t.deepEqual(
    Object.keys(row ?? {}).filter((key) => key.startsWith('v')),
    ['v0', 'v1', 'v2'],
  );
});

test('updatePolicy fails if the rule is not stored', async (t) => {
  const e = await open('gone');
  await e.addPolicy('alice', 'data1', 'read');
  await rows('gone').deleteMany({});
  await t.throwsAsync(
    e.updatePolicy(['alice', 'data1', 'read'], ['alice', 'data1', 'write']),
    { message: 'The rule to update is not in the database' },
  );
  t.false(await e.enforce('alice', 'data1', 'write'));
  t.is(await rows('gone').countDocuments(), 0);
});
