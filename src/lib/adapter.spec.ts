// tslint:disable:no-expression-statement no-implicit-dependencies
import test from 'ava';
import { newEnforcer, Enforcer, newModel } from 'casbin';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoAdapter } from './adapter';

// Set MONGO_URI to use a running MongoDB instead of the in-memory one.
let mongod: MongoMemoryServer | undefined;

// The tests share one enforcer, so they run one after the other.
let adapter: MongoAdapter;
let e: Enforcer;

const m = newModel();
m.addDef('r', 'r', 'sub, obj, act');
m.addDef('p', 'p', 'sub, obj, act');
m.addDef('g', 'g', '_, _');
m.addDef('e', 'e', 'some(where (p.eft == allow))');
m.addDef('m', 'm', 'g(r.sub, p.sub) && r.obj == p.obj && r.act == p.act');

test.before('Setting up Casbin and Adapter', async () => {
  try {
    let uri = process.env.MONGO_URI;
    if (!uri) {
      mongod = await MongoMemoryServer.create();
      uri = mongod.getUri();
    }
    adapter = await MongoAdapter.newAdapter({
      uri,
      collection: 'casbin',
      database: `adapter_spec_${process.pid}`
    });
    e = await newEnforcer(m, adapter);
  } catch (error) {
    throw new Error((error as Error).message);
  }
});

test.serial('Missing Mongo URI', async t => {
  const error = await t.throwsAsync(
    MongoAdapter.newAdapter({
      // @ts-ignore
      uri: null,
      collection: 'casbin',
      database: 'casbindb'
    })
  );
  t.is(error.message, 'you must provide mongo URI to connect to!');
});

test.serial('Wrong Mongo Connection String', async t => {
  const error = await t.throwsAsync(
    MongoAdapter.newAdapter({
      uri: 'wrong',
      collection: 'casbin',
      database: 'casbindb'
    })
  );
  // The text depends on the driver version.
  t.regex(error.message, /^Invalid (connection string|scheme)/);
});

test.serial('Open adapter connection', async t => {
  await t.notThrowsAsync(adapter.open());
});

test.serial('Creates DB indexes', async t => {
  await t.notThrowsAsync(adapter.createDBIndex());
});

test.serial('Add policy', async t => {
  t.true(await e.addPolicy('alice', 'data3', 'read'));
});

test.serial('Save the policy back to DB', async t => {
  t.true(await e.savePolicy());
});

test.serial('Load policy', async t => {
  t.deepEqual(await e.loadPolicy(), undefined);
});

test.serial('Check alice permission', async t => {
  t.falsy(await e.enforce('alice', 'data1', 'read'));
});

test.serial('Save policy against adapter', async t => {
  t.true(await adapter.savePolicy(m));
});

test.serial('Add policy against adapter', async t => {
  await t.notThrowsAsync(adapter.addPolicy('alice', 'data5', ['read']));
});

test.serial('Add policies successfully', async t => {
  await t.notThrowsAsync(
    adapter.addPolicies('', 'john', [['create'], ['write']])
  );
});

test.serial('Removes policies successfully', async t => {
  await t.notThrowsAsync(
    adapter.removePolicies('', 'john', [['create'], ['write']])
  );
});

test.serial('Remove filtered policy against adapter', async t => {
  await t.notThrowsAsync(
    adapter.removeFilteredPolicy('alice', 'data5', 0, 'read')
  );
});

test.serial('Remove policy against adapter', async t => {
  await t.notThrowsAsync(adapter.removePolicy('alice', 'data5', ['read']));
});

test.after.always('Close connection', async t => {
  await t.notThrowsAsync(adapter.close());
  if (mongod) {
    await mongod.stop();
  }
});
