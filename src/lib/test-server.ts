// Helpers for the tests. This file is not part of the published package.
import type { TestFn } from 'ava';
import { type Enforcer, newEnforcer, newModel } from 'casbin';
import { type Collection, MongoClient } from 'mongodb';
import { MongoAdapter, type MongoAdapterOptions } from './adapter.js';

export interface EnforcerOptions {
  /** Policy definition. */
  readonly p?: string;
  /** Policy effect. */
  readonly effect?: string;
  readonly roles?: boolean;
  readonly adapter?: Partial<MongoAdapterOptions>;
}

/**
 * Gives a test file its own database, and drops it when the tests are done.
 * Set MONGO_URI to use a running MongoDB instead of the in-memory one.
 */
export function useDatabase(test: TestFn, name: string) {
  const database = `${name}_${process.pid}`;
  const adapters: MongoAdapter[] = [];
  let uri: string;
  let client: MongoClient;
  let stop = () => Promise.resolve();

  // Serial, so it is done before the setup of the test file itself starts.
  test.serial.before(async () => {
    if (process.env.MONGO_URI) {
      uri = process.env.MONGO_URI;
    } else {
      const { MongoMemoryServer } = await import('mongodb-memory-server-core');
      const mongod = await MongoMemoryServer.create();
      uri = mongod.getUri();
      stop = async () => {
        await mongod.stop();
      };
    }
    client = await new MongoClient(uri).connect();
  });

  test.after.always(async () => {
    await Promise.all(adapters.map((adapter) => adapter.close()));
    await client?.db(database).dropDatabase();
    await client?.close();
    await stop();
  });

  const connect = async (options: Partial<MongoAdapterOptions> = {}) => {
    const adapter = await MongoAdapter.newAdapter({
      uri,
      database,
      ...options,
    });
    adapters.push(adapter);
    return adapter;
  };

  return {
    /** A new adapter on the test database. */
    connect,

    /** The stored documents, without going through the adapter. */
    rows: (collection: string): Collection =>
      client.db(database).collection(collection),

    /** Makes MongoDB refuse new rows with this object. */
    refuse: async (collection: string, object: string): Promise<void> => {
      await client.db(database).command({
        collMod: collection,
        validator: { v1: { $ne: object } },
      });
    },

    /** A new enforcer that loads its policy from the collection. */
    open: async (
      collection: string,
      {
        p = 'sub, obj, act',
        effect = 'some(where (p.eft == allow))',
        roles = true,
        adapter = {},
      }: EnforcerOptions = {},
    ): Promise<Enforcer> => {
      const m = newModel();
      m.addDef('r', 'r', 'sub, obj, act');
      m.addDef('p', 'p', p);
      m.addDef('e', 'e', effect);
      if (roles) {
        m.addDef('g', 'g', '_, _');
      }
      const sub = roles ? 'g(r.sub, p.sub)' : 'r.sub == p.sub';
      m.addDef('m', 'm', `${sub} && r.obj == p.obj && r.act == p.act`);
      return newEnforcer(m, await connect({ collection, ...adapter }));
    },
  };
}
