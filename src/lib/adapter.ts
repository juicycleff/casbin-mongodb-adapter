import type {
  BatchAdapter,
  FilteredAdapter,
  Model,
  UpdatableAdapter,
} from 'casbin';
import {
  type Collection,
  type Document,
  type Filter,
  MongoClient,
  type MongoClientOptions,
  ObjectId,
} from 'mongodb';
import {
  exactFilter,
  isMissing,
  partialFilter,
  toRow,
  toRule,
  toUpdate,
} from './casbin-rule.entity.js';

export interface MongoAdapterOptions {
  /** MongoDB connection string. */
  readonly uri: string;
  /** Options for the MongoDB client. */
  readonly option?: MongoClientOptions;
  /** Defaults to `casbindb`. */
  readonly database?: string;
  /** Defaults to `casbin`. */
  readonly collection?: string;
  /**
   * What `isFiltered` returns until a policy is loaded.
   * `loadFilteredPolicy` works without it.
   */
  readonly filtered?: boolean;
  /** Prints index problems to the console. */
  readonly debug?: boolean;
}

/** How many rows one delete by id names, to stay far below the size limit. */
const DELETE_BATCH = 10_000;

/**
 * Stores Casbin policy rules in a MongoDB collection, one document per rule.
 */
export class MongoAdapter
  implements FilteredAdapter, BatchAdapter, UpdatableAdapter
{
  /**
   * Creates an adapter and connects it.
   */
  public static async newAdapter(
    adapterOption: MongoAdapterOptions,
  ): Promise<MongoAdapter> {
    const adapter = new MongoAdapter(adapterOption);
    try {
      await adapter.open();
    } catch (error) {
      await adapter.close().catch(() => undefined);
      throw error;
    }
    return adapter;
  }

  /** Whether the last policy was loaded with a filter. */
  public useFilter: boolean;

  private readonly mongoClient: MongoClient;
  private readonly databaseName: string;
  private readonly collectionName: string;
  private readonly debug: boolean;

  /**
   * Models that hold only a part of the stored rules, because of a filter or a
   * failed load. Saving one of them would delete all the other rules. This is
   * kept per model, because enforcers can share an adapter.
   */
  private readonly partialModels = new WeakSet<Model>();

  private constructor({
    uri,
    option,
    database = 'casbindb',
    collection = 'casbin',
    filtered = false,
    debug = false,
  }: MongoAdapterOptions) {
    if (!uri) {
      throw new Error('you must provide mongo URI to connect to!');
    }
    this.mongoClient = new MongoClient(uri, option);
    this.databaseName = database;
    this.collectionName = collection;
    this.useFilter = filtered;
    this.debug = debug;
  }

  /**
   * Tells Casbin whether the loaded policy is filtered. Casbin does not save a
   * filtered policy.
   */
  public isFiltered(): boolean {
    return this.useFilter;
  }

  /**
   * Connects and creates the indexes. The adapter works without the indexes, so
   * a database user who may not create them can still connect.
   */
  public async open(): Promise<void> {
    await this.mongoClient.connect();
    try {
      await this.createDBIndex();
    } catch (error) {
      if (this.debug) {
        console.warn('casbin-mongodb-adapter: indexes not created', error);
      }
    }
  }

  public async close(): Promise<void> {
    await this.mongoClient.close();
  }

  /**
   * Creates an index on each of the common fields.
   */
  public async createDBIndex(): Promise<void> {
    const fields = ['ptype', 'v0', 'v1', 'v2', 'v3', 'v4', 'v5'];
    await this.getCollection().createIndexes(
      fields.map((name) => ({ key: { [name]: 1 } })),
    );
  }

  /**
   * Loads all rules into the model.
   */
  public async loadPolicy(model: Model): Promise<void> {
    await this.load(model, {});
  }

  /**
   * Loads the rules that match a MongoDB filter into the model. Without a
   * filter it loads all rules.
   *
   * The filter goes to MongoDB as it is. Do not build it from unchecked input.
   */
  public async loadFilteredPolicy(
    model: Model,
    filter?: Filter<Document> | null,
  ): Promise<void> {
    await this.load(model, filter ?? {});
  }

  /**
   * Makes the collection hold exactly the rules of the model. Rows that are
   * already right are not touched. New rows are written before old ones are
   * deleted, so a save that fails never leaves fewer rules than before.
   */
  public async savePolicy(model: Model): Promise<boolean> {
    const policies = model.model.get('p');
    if (!policies) {
      return false;
    }
    if (this.partialModels.has(model)) {
      throw new Error(
        'Cannot save a policy that is filtered or did not load completely',
      );
    }

    // Models without roles have no 'g' section. That is not an error.
    const roles = model.model.get('g') ?? [];
    const missing = new Map(
      [...policies, ...roles].map(([ptype, ast]) => {
        const size = definitionSize(ast);
        const rows = ast.policy.map((rule) => toRow(ptype, rule));
        const byKey = new Map(
          rows.map((row) => [JSON.stringify(toRule(row, size)), row]),
        );
        return [ptype, { size, rows: byKey }];
      }),
    );

    // With a priority effect the first matching rule wins, so the stored order
    // must follow the model: a row is kept only if it is next in line.
    const ordered = [...(model.model.get('e')?.values() ?? [])].some((ast) =>
      /priority/i.test(ast.value),
    );
    const outdated: ObjectId[] = [];
    const stored = this.getCollection().find(
      {},
      // A secondary may not have the latest rows.
      { readPreference: 'primary' },
    );
    for (const row of await stored.toArray()) {
      const wanted = missing.get(String(row.ptype));
      const key = wanted && JSON.stringify(toRule(row, wanted.size));
      const keep =
        key !== undefined &&
        (ordered
          ? wanted?.rows.keys().next().value === key
          : wanted?.rows.has(key));
      if (keep) {
        wanted?.rows.delete(key);
      } else {
        outdated.push(row._id);
      }
    }

    await this.insertAll(
      [...missing.values()].flatMap(({ rows }) => [...rows.values()]),
    );
    await this.deleteByIds(outdated);
    return true;
  }

  /**
   * Adds a rule.
   */
  public async addPolicy(
    _sec: string,
    ptype: string,
    rule: string[],
  ): Promise<void> {
    await this.getCollection().insertOne(toRow(ptype, rule));
  }

  /**
   * Adds many rules, or none of them if one cannot be stored.
   */
  public async addPolicies(
    _sec: string,
    ptype: string,
    rules: string[][],
  ): Promise<void> {
    await this.insertAll(rules.map((rule) => toRow(ptype, rule)));
  }

  /**
   * Replaces a rule with another one.
   */
  public async updatePolicy(
    _sec: string,
    ptype: string,
    oldRule: string[],
    newRule: string[],
  ): Promise<void> {
    // updateMany, because there can be duplicate rows for the same rule.
    const { matchedCount } = await this.getCollection().updateMany(
      exactFilter(ptype, oldRule),
      toUpdate(oldRule, newRule),
    );
    if (matchedCount === 0) {
      throw new Error('The rule to update is not in the database');
    }
  }

  /**
   * Removes a rule and any duplicates of it.
   */
  public async removePolicy(
    _sec: string,
    ptype: string,
    rule: string[],
  ): Promise<void> {
    await this.getCollection().deleteMany(exactFilter(ptype, rule));
  }

  /**
   * Removes many rules and any duplicates of them.
   */
  public async removePolicies(
    _sec: string,
    ptype: string,
    rules: string[][],
  ): Promise<void> {
    if (rules.length === 0) {
      return;
    }
    await this.getCollection().bulkWrite(
      rules.map((rule) => ({
        deleteMany: { filter: exactFilter(ptype, rule) },
      })),
      { ordered: false },
    );
  }

  /**
   * Removes the rules that match the given values. A blank value matches
   * anything, as it does in Casbin. A filter made only of blanks would match
   * every rule, so it is refused before anything is removed.
   */
  public async removeFilteredPolicy(
    _sec: string,
    ptype: string,
    fieldIndex: number,
    ...fieldValues: string[]
  ): Promise<void> {
    if (fieldValues.length === 0) {
      return;
    }
    if (fieldValues.some(isMissing)) {
      throw new Error(
        'removeFilteredPolicy got a missing value. Use a blank string to match anything',
      );
    }
    if (fieldValues.every((value) => value === '')) {
      throw new Error('removeFilteredPolicy needs at least one value');
    }
    await this.getCollection().deleteMany(
      partialFilter(ptype, fieldIndex, fieldValues),
    );
  }

  private getCollection(): Collection {
    return this.mongoClient
      .db(this.databaseName)
      .collection(this.collectionName);
  }

  private async load(model: Model, filter: Filter<Document>): Promise<void> {
    const filtered = Object.keys(filter).length > 0;
    this.partialModels.add(model);
    if (filtered) {
      this.useFilter = true;
    }

    const rows = await this.getCollection().find(filter).toArray();

    // A rule can be stored twice, or be in the model already when a filtered
    // policy is loaded in steps. Casbin expects it once.
    const known = new Map<unknown, Set<string>>();
    for (const row of rows) {
      const ptype = String(row.ptype);
      const ast = model.model.get(ptype.substring(0, 1))?.get(ptype);
      if (!ast) {
        continue;
      }
      let keys = known.get(ast);
      if (!keys) {
        keys = new Set(ast.policy.map((rule) => JSON.stringify(rule)));
        known.set(ast, keys);
      }
      const rule = toRule(row, definitionSize(ast));
      const key = JSON.stringify(rule);
      if (!keys.has(key)) {
        keys.add(key);
        ast.policy.push(rule);
      }
    }

    if (!filtered) {
      this.useFilter = false;
      this.partialModels.delete(model);
    }
  }

  /** Inserts all rows. If that fails, removes the ones already written. */
  private async insertAll(rows: Document[]): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    const withIds = rows.map((row) => ({ _id: new ObjectId(), ...row }));
    try {
      await this.getCollection().insertMany(withIds);
    } catch (error) {
      // The insert error is the one to report, also if this fails too.
      await this.deleteByIds(withIds.map((row) => row._id)).catch(
        () => undefined,
      );
      throw error;
    }
  }

  private async deleteByIds(ids: ObjectId[]): Promise<void> {
    for (let i = 0; i < ids.length; i += DELETE_BATCH) {
      const batch = ids.slice(i, i + DELETE_BATCH);
      const filter: Filter<Document> = { _id: { $in: batch } };
      await this.getCollection().deleteMany(filter);
    }
  }
}

/** The number of values in the definition of a policy or role type. */
function definitionSize(ast: { readonly value: string }): number {
  return ast.value.split(',').length;
}
