import { Model, BatchAdapter, FilteredAdapter } from 'casbin';
import {
  Collection,
  MongoClient,
  MongoClientOptions,
  Filter,
  ObjectId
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
 * The fields every rule query looks at, whatever the length of the rule.
 */
const commonFields = 6;

/**
 * How many rows one delete by id names, to stay far below the size limit.
 */
const deleteBatch = 10000;

/**
 * Every stored value that loads as the given one. Rows can hold numbers,
 * booleans and ObjectIds, and those load as text.
 */
function storedForms(value: unknown): unknown[] {
  if (isMissing(value) || value === '') {
    return [null, ''];
  }
  const text = String(value);
  const forms: unknown[] = [text];
  if (String(Number(text)) === text) {
    forms.push(Number(text));
  }
  if (text === 'true' || text === 'false') {
    forms.push(text === 'true');
  }
  if (/^[0-9a-f]{24}$/.test(text)) {
    forms.push(new ObjectId(text));
  }
  return forms;
}

/**
 * The number of values in the definition of a policy or role type.
 */
const definitionSize = (ast: { value: string }) => ast.value.split(',').length;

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
  private lastLoadFiltered: boolean = false;

  /**
   * Models that hold only a part of the stored rules, because of a filter or a
   * failed load. Saving one of them would delete all the other rules. This is
   * kept per model, because enforcers can share an adapter.
   */
  private readonly partialModels = new WeakSet<Model>();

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
    return this.useFilter || this.lastLoadFiltered;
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
   * loadFilteredPolicy loads the policy rules that match a MongoDB filter.
   * Without a filter it loads all rules.
   */
  public async loadFilteredPolicy(model: Model, filter?: Filter<any>) {
    const query: Filter<any> = filter || {};
    const filtered = Object.keys(query).length > 0;

    this.partialModels.add(model);
    if (filtered) {
      this.lastLoadFiltered = true;
    }

    try {
      const lines = await this.getCollection()
        .find(query)
        .toArray();

      for (const line of lines) {
        this.loadPolicyLine(line as CasbinRule, model);
      }
    } catch (e) {
      logger.error(e);
      throw new Error((e as Error).message);
    }

    if (!filtered) {
      this.lastLoadFiltered = false;
      this.partialModels.delete(model);
    }
  }

  /**
   * savePolicy makes the collection hold exactly the rules of the model. Rows
   * that are already right are not touched. New rows are written before old
   * ones are deleted, so a save that fails never leaves fewer rules than before.
   */
  public async savePolicy(model: Model) {
    const policies = model.model.get('p');
    if (!policies) {
      return false;
    }

    if (this.partialModels.has(model)) {
      throw new Error(
        'Cannot save a policy that is filtered or did not load completely'
      );
    }

    // Models without roles have no 'g' section. That is not an error.
    const roles = model.model.get('g');
    const missing = new Map<
      string,
      { size: number; rows: Map<string, CasbinRule> }
    >();

    for (const astMap of roles ? [policies, roles] : [policies]) {
      for (const [ptype, ast] of astMap) {
        const size = definitionSize(ast);
        const rows = new Map<string, CasbinRule>();
        for (const rule of ast.policy) {
          const line = this.savePolicyLine(ptype, rule);
          rows.set(JSON.stringify(this.readRule(line, size)), line);
        }
        missing.set(ptype, { size, rows });
      }
    }

    // With a priority effect the first matching rule wins, so the stored order
    // must follow the model: a row is kept only if it is next in line.
    let ordered = false;
    for (const ast of (model.model.get('e') || new Map()).values()) {
      ordered = ordered || /priority/i.test(ast.value);
    }

    const outdated: ObjectId[] = [];
    const stored = await this.getCollection()
      // A secondary may not have the latest rows.
      .find({}, { readPreference: 'primary' })
      .toArray();
    for (const row of stored) {
      const wanted = missing.get(String(row.ptype));
      const key =
        wanted && JSON.stringify(this.readRule(row as CasbinRule, wanted.size));
      if (
        wanted &&
        key !== undefined &&
        (ordered
          ? wanted.rows.keys().next().value === key
          : wanted.rows.has(key))
      ) {
        wanted.rows.delete(key);
      } else {
        outdated.push(row._id);
      }
    }

    const added: (CasbinRule & { _id: any })[] = [];
    for (const { rows } of missing.values()) {
      for (const line of rows.values()) {
        added.push({ _id: new ObjectId() as any, ...line });
      }
    }

    if (added.length > 0) {
      try {
        await this.getCollection().insertMany(added);
      } catch (error) {
        // The insert error is the one to report, also if this fails too.
        await this.deleteByIds(added.map(row => row._id)).catch(
          () => undefined
        );
        throw error;
      }
    }
    await this.deleteByIds(outdated);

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
   * blank or missing values could match every rule, so it is refused before
   * anything is removed. Values are text: objects and arrays are refused.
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

    if (fieldValues.every(value => isMissing(value) || value === '')) {
      throw new Error('removeFilteredPolicy needs at least one value');
    }

    const filter: Filter<any> = { ptype: String(ptype) };
    fieldValues.forEach((value: unknown, i) => {
      if (Array.isArray(value) || String(value) === '[object Object]') {
        throw new TypeError('removeFilteredPolicy values must be text');
      }
      if (value !== '') {
        filter[`v${fieldIndex + i}`] = { $in: storedForms(value) };
      }
    });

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

  private async deleteByIds(ids: ObjectId[]) {
    for (let i = 0; i < ids.length; i += deleteBatch) {
      await this.getCollection().deleteMany({
        _id: { $in: ids.slice(i, i + deleteBatch) }
      });
    }
  }

  /**
   * Adds a stored row to the model.
   */
  private loadPolicyLine(line: CasbinRule, model: Model) {
    const ptype = line.ptype || '';
    const section = model.model.get(ptype.substring(0, 1));
    const ast = section && section.get(ptype);
    if (ast) {
      ast.policy.push(this.readRule(line, definitionSize(ast)));
    }
  }

  /**
   * Reads a rule from a row field by field. Going through a line of text would
   * split values with commas and trim or unquote others, and a changed value
   * can no longer be matched when the rule is removed.
   */
  private readRule(line: CasbinRule, size: number): string[] {
    const stored: unknown[] = [];
    for (let i = 0; i < commonFields || `v${i}` in line; i++) {
      stored.push(line[`v${i}`]);
    }
    while (stored.length > 0 && isMissing(stored[stored.length - 1])) {
      stored.pop();
    }

    const rule = stored.map(value => (isMissing(value) ? '' : String(value)));
    // Some tools fill unused fields with blanks. Drop those past the definition.
    while (rule.length > size && rule[rule.length - 1] === '') {
      rule.pop();
    }
    return rule;
  }

  /**
   * Stores every value of a rule as text, without gaps between the fields.
   */
  private savePolicyLine(ptype: string, rule: string[]): CasbinRule {
    const line = createCasbinRule({ includeTimestamps: true });
    line.ptype = ptype;

    let size = rule.length;
    while (size > 0 && isMissing(rule[size - 1])) {
      size--;
    }
    for (let i = 0; i < size; i++) {
      line[`v${i}`] = isMissing(rule[i]) ? '' : String(rule[i]);
    }
    return line;
  }

  /**
   * Matches the stored rows for exactly this rule. Unused fields must be empty,
   * so removing a short rule never removes a longer one.
   */
  private exactRuleFilter(ptype: string, rule: string[]): Filter<any> {
    const filter: Filter<any> = { ptype: String(ptype) };
    for (let i = 0; i <= Math.max(commonFields, rule.length); i++) {
      filter[`v${i}`] = { $in: storedForms(rule[i]) };
    }
    return filter;
  }
}
