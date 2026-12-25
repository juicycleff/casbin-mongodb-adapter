import test from 'ava';
import { MongoServerError } from 'mongodb';
import { MongoAdapter } from './adapter.js';
import { useDatabase } from './test-server.js';

const { connect, rows } = useDatabase(test, 'connection_spec');

test('the database and collection have defaults', (t) => {
  // Not connected, so the test does not write to a default database.
  const adapter = Reflect.construct(MongoAdapter, [
    { uri: 'mongodb://localhost' },
  ]) as object;
  t.like(adapter, { databaseName: 'casbindb', collectionName: 'casbin' });
});

test('connecting creates the indexes, also a second time', async (t) => {
  await connect({ collection: 'twice' });
  await connect({ collection: 'twice' });
  const names = (await rows('twice').indexes()).map(({ name }) => name);
  t.deepEqual(names.sort(), [
    '_id_',
    'ptype_1',
    ...[0, 1, 2, 3, 4, 5].map((i) => `v${i}_1`),
  ]);
});

test('connecting works when the indexes cannot be created', async (t) => {
  // The same index with other options is a conflict.
  await rows('conflict').createIndex({ v0: 1 }, { sparse: true });
  const adapter = await connect({ collection: 'conflict' });
  await t.notThrowsAsync(adapter.addPolicy('p', 'p', ['alice']));
  await t.throwsAsync(adapter.createDBIndex(), {
    instanceOf: MongoServerError,
  });
});

test('a failed connection reports the error of the driver', async (t) => {
  const error = await t.throwsAsync(
    connect({
      uri: 'mongodb://127.0.0.1:1',
      option: { serverSelectionTimeoutMS: 200 },
    }),
  );
  t.is(error?.name, 'MongoServerSelectionError');
});
