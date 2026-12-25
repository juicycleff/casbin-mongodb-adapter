// Rules must load as they were stored, whatever their length and value types.
import test from 'ava';
import { ObjectId } from 'mongodb';
import type { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { open, rows } = useDatabase(test, 'values_spec');

test('rules can have any number of values', async (t) => {
  const options = {
    p: 'sub, obj, act, a, b, c, d, eft',
    effect: 'some(where (p.eft == allow)) && !some(where (p.eft == deny))',
  };
  const allow = ['alice', 'data1', 'read', '1', '2', '3', '4', 'allow'];
  const deny = ['alice', 'data1', 'read', '1', '2', '3', '4', 'deny'];
  await (await open('long', options)).addPolicies([allow, deny]);

  const e = await open('long', options);
  t.deepEqual(await e.getPolicy(), [allow, deny]);
  t.false(await e.enforce('alice', 'data1', 'read'));

  await e.savePolicy();
  t.deepEqual(await (await open('long', options)).getPolicy(), [allow, deny]);

  await e.removePolicy(...allow);
  t.deepEqual(await (await open('long', options)).getPolicy(), [deny]);
  await e.removeFilteredPolicy(7, 'deny');
  t.deepEqual(await (await open('long', options)).getPolicy(), []);
});

test('removing a rule does not remove a longer one', async (t) => {
  const e = await open('longer');
  const adapter = e.getAdapter() as MongoAdapter;
  const six = ['1', '2', '3', '4', '5', '6'];
  await adapter.addPolicies('p', 'p', [six.slice(0, 2), six, [...six, '7']]);
  await adapter.removePolicy('p', 'p', six);
  await adapter.removePolicy('p', 'p', six.slice(0, 2));
  const left = await rows('longer').find().toArray();
  t.deepEqual(
    left.map((row) => row.v6 as string),
    ['7'],
  );
});

test('values are stored as text', async (t) => {
  const id = new ObjectId();
  const e = await open('text');
  await e.addPolicy(id as never, 5 as never, true as never);
  const row = await rows('text').findOne();
  t.deepEqual([row?.v0, row?.v1, row?.v2], [id.toHexString(), '5', 'true']);
  await e.removePolicy(id as never, 5 as never, true as never);
  t.is(await rows('text').countDocuments(), 0);
});

test('rows with other value types can be changed and removed', async (t) => {
  const id = new ObjectId();
  const typed = [
    { ptype: 'p', v0: id, v1: 'data1', v2: 'read' },
    { ptype: 'p', v0: 'alice', v1: 5, v2: 'read' },
    { ptype: 'p', v0: 'alice', v1: 1.5, v2: true },
    { ptype: 'p', v0: 'bob', v1: 7, v2: 'read' },
    { ptype: 'g', v0: id, v1: 'admin' },
  ];
  await rows('typed').insertMany(typed);
  const e = await open('typed');
  const hex = id.toHexString();
  t.deepEqual(await e.getPolicy(), [
    [hex, 'data1', 'read'],
    ['alice', '5', 'read'],
    ['alice', '1.5', 'true'],
    ['bob', '7', 'read'],
  ]);

  t.true(await e.removePolicy(hex, 'data1', 'read'));
  t.true(await e.removePolicies([['alice', '1.5', 'true']]));
  t.true(await e.removeFilteredPolicy(1, '5'));
  t.true(await e.updatePolicy(['bob', '7', 'read'], ['bob', '8', 'read']));
  t.true(await e.deleteUser(hex));
  const reloaded = await open('typed');
  t.deepEqual(await reloaded.getPolicy(), [['bob', '8', 'read']]);
  t.deepEqual(await reloaded.getGroupingPolicy(), []);
});

test('a value without a text form is refused', async (t) => {
  const e = await open('refused');
  await t.throwsAsync(e.addPolicy('alice', { a: 1 } as never, 'read'), {
    instanceOf: TypeError,
  });
  t.is(await rows('refused').countDocuments(), 0);
});
