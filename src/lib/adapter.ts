import { Model, BatchAdapter, FilteredAdapter } from 'casbin';
import {
  Collection,
  MongoClient,
  MongoClientOptions,
  Db,
  Filter
} from 'mongodb';
import logdown from 'logdown';
import { CasbinRule, createCasbinRule } from './casbin-rule.entity';

interface MongoAdapterOptions {
  readonly uri: string;
  readonly option?: MongoClientOptions;
  readonly database: string;
  readonly collection: string;
  readonly filtered?: boolean;
  readonly debug?: boolean;
}

const logger = logdown('CasbinMongoAdapter');

const isMissing = (value: unknown) => value === undefined || value === null;

/**
 * TypeORMAdapter represents the TypeORM adapter for policy storage.
 */
export class MongoAdapter implements FilteredAdapter, BatchAdapter {
  /**
   * newAdapter is the constructor.
   * @param adapterOption
   */
  public static async newAdapter(adapterOption: MongoAdapterOptions) {
    const {
      uri,
      option,
      collection = 'casbin',
      database = 'casbindb',
      filtered = false,
      debug = false
    } = adapterOption;

    logger.state.isEnabled = debug;

    const a = new MongoAdapter(uri, database, collection, filtered, option);
    await a.open();
    return a;
  }

  public useFilter: boolean = false;

  private readonly databaseName: string;
  private readonly mongoClient: MongoClient;
  private readonly collectionName: string;

  private constructor(
    uri: string,
    database: string,
    collection: string,
    filtered: boolean,
    option?: MongoClientOptions
  ) {
    if (!uri) {
      throw new Error('you must provide mongo URI to connect to!');
    }

    // Cache the mongo uri and db name for later use
    this.databaseName = database;
    this.collectionName = collection;
    this.useFilter = filtered;

    try {
      // Create a new MongoClient
      this.mongoClient = new MongoClient(uri, option);
    } catch (error) {
      throw new Error((error as Error).message);
    }
  }

  isFiltered(): boolean {
    return this.useFilter;
  }

  public async close() {
    try {
      await this.mongoClient.close();
    } catch (error) {
      throw new Error('MongoDB is not connected');
    }
  }

  /**
   * loadPolicy loads all policy rules from the storage.
   */
  public async loadPolicy(model: Model) {
    await this.loadFilteredPolicy(model);
  }

  /**
   * loadPolicy loads filtered policy rules from the storage.
   */
  public async loadFilteredPolicy(model: Model, filter?: Filter<any>) {
    try {
      let lines;

      if (this.useFilter) {
        lines = await this.getCollection()
          .find(filter as Filter<any>)
          .toArray();
      } else {
        lines = await this.getCollection()
          .find()
          .toArray();
      }

      for (const line of lines) {
        this.loadPolicyLine(line as CasbinRule, model);
      }
    } catch (e) {
      logger.error(e);
      throw new Error((e as Error).message);
    }
  }

  /**
   * savePolicy saves all policy rules to the storage.
   */
  public async savePolicy(model: Model) {
    const policies = model.model.get('p');
    if (!policies) {
      return false;
    }

    // Models without roles have no 'g' section. That is not an error.
    const roles = model.model.get('g');
    const lines: CasbinRule[] = [];

    for (const astMap of roles ? [policies, roles] : [policies]) {
      for (const [ptype, ast] of astMap) {
        for (const rule of ast.policy) {
          lines.push(this.savePolicyLine(ptype, rule));
        }
      }
    }

    // Clear only once the new rows are ready to be written.
    await this.clearCollection();

    if (lines.length > 0) {
      await this.getCollection().insertMany(lines);
    }

    return true;
  }

  /**
   * addPolicy adds a policy rule to the storage.
   */
  public async addPolicy(_sec: string, ptype: string, rule: string[]) {
    const line = this.savePolicyLine(ptype, rule);
    await this.getCollection().insertOne(line);
  }

  /**
   * removePolicy removes a policy rule from the storage.
   */
  public async removePolicy(_sec: string, ptype: string, rule: string[]) {
    // deleteMany, because 1.3.0 could leave duplicate rows for the same rule.
    await this.getCollection().deleteMany(this.exactRuleFilter(ptype, rule));
  }

  /**
   * addPolicies adds many policies with rules to the storage.
   */
  public async addPolicies(
    _sec: string,
    ptype: string,
    rules: string[][]
  ): Promise<void> {
    const lines = [];
    for (const r of rules) {
      lines.push(this.savePolicyLine(ptype, r));
    }
    await this.getCollection().insertMany(lines);
  }

  /**
   * removePolicies removes many policy rules from the storage.
   */
  public async removePolicies(
    _sec: string,
    ptype: string,
    rules: string[][]
  ): Promise<void> {
    await Promise.all(
      rules.map(rule =>
        this.getCollection().deleteMany(this.exactRuleFilter(ptype, rule))
      )
    );
  }

  /**
   * removeFilteredPolicy removes policy rules that match the filter from the storage.
   * A blank value matches anything, as it does in casbin. A filter made only of
   * blanks would match every rule, so it is refused before anything is removed.
   */
  public async removeFilteredPolicy(
    _sec: string,
    ptype: string,
    fieldIndex: number,
    ...fieldValues: string[]
  ) {
    if (fieldValues.length === 0) {
      return;
    }

    const filter: Filter<any> = { ptype };
    fieldValues.forEach((value, i) => {
      if (value !== '') {
        filter[`v${fieldIndex + i}`] = value;
      }
    });

    if (Object.keys(filter).length === 1) {
      throw new Error('removeFilteredPolicy needs at least one value');
    }

    await this.getCollection().deleteMany(filter);
  }

  public async createDBIndex() {
    try {
      const indexFields: string[] = [
        'ptype',
        'v0',
        'v1',
        'v2',
        'v3',
        'v4',
        'v5'
      ];

      for (const name of indexFields) {
        await this.getCollection().createIndex({ [name]: 1 });
      }
      logger.info('Indexes created');
    } catch (e) {
      logger.error(e);
    }
  }

  async open() {
    try {
      await this.mongoClient.connect();
      await this.createDBIndex();
    } catch (error) {
      throw new Error((error as Error).message);
    }
  }

  private getCollection(): Collection {
    try {
      return this.mongoClient
        .db(this.databaseName)
        .collection(this.collectionName);
    } catch {
      throw new Error('MongoDB is not connected');
    }
  }

  private getDatabase(): Db {
    try {
      return this.mongoClient.db(this.databaseName);
    } catch {
      throw new Error('MongoDB is not connected');
    }
  }

  private async clearCollection() {
    try {
      const list = await this.getDatabase()
        .listCollections({ name: this.collectionName })
        .toArray();

      if (list && list.length > 0) {
        await this.getCollection().drop();
      }
      return;
    } catch {
      return;
    }
  }

  /**
   * Adds a stored row to the model field by field. Going through a line of text
   * would split values with commas and trim or unquote others, and a changed
   * value can no longer be matched when the rule is removed.
   */
  private loadPolicyLine(line: CasbinRule, model: Model) {
    const ptype = line.ptype || '';
    const section = model.model.get(ptype.substring(0, 1));
    const ast = section && section.get(ptype);
    if (!ast) {
      return;
    }

    const stored = [line.v0, line.v1, line.v2, line.v3, line.v4, line.v5];
    while (stored.length > 0 && isMissing(stored[stored.length - 1])) {
      stored.pop();
    }

    const rule = stored.map(value => (isMissing(value) ? '' : String(value)));
    // Some tools fill unused fields with blanks. Drop those past the definition.
    const size = ast.value.split(',').length;
    while (rule.length > size && rule[rule.length - 1] === '') {
      rule.pop();
    }
    ast.policy.push(rule);
  }

  private populateCasbinRule(
    line: CasbinRule,
    ptype: string,
    rule: string[]
  ): void {
    line.ptype = ptype;
    for (let i = 0; i < rule.length && i < 6; i++) {
      line[`v${i}` as keyof CasbinRule] = rule[i]!;
    }
  }

  private savePolicyLine(ptype: string, rule: string[]): CasbinRule {
    const line = createCasbinRule({ includeTimestamps: true });
    this.populateCasbinRule(line, ptype, rule);
    return line;
  }

  /**
   * Matches the stored rows for exactly this rule. Unused fields must be empty,
   * so removing a short rule never removes a longer one.
   */
  private exactRuleFilter(ptype: string, rule: string[]): Filter<any> {
    const filter: Filter<any> = { ptype };
    for (let i = 0; i < 6; i++) {
      filter[`v${i}`] = rule[i] ? rule[i] : { $in: [null, ''] };
    }
    return filter;
  }
}
